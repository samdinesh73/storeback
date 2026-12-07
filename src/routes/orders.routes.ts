import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';
import { generateOrderNumber } from '../utils/slug';
import { calculateCouponDiscount } from './coupons.routes';

const router = Router();
router.use(authenticate);

const createOrderSchema = z.object({
  shippingName: z.string().trim().min(2).max(120),
  shippingPhone: z.string().trim().min(5).max(30),
  shippingAddress: z.string().trim().min(5).max(500),
  shippingCity: z.string().trim().min(2).max(100),
  shippingState: z.string().trim().min(2).max(100),
  shippingPostal: z.string().trim().min(3).max(20),
  shippingCountry: z.string().trim().min(2).max(100),
  paymentMethod: z.enum(['COD', 'CARD_SIMULATED', 'BANK_TRANSFER']).default('COD'),
  couponCode: z.string().trim().toUpperCase().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = createOrderSchema.parse(req.body);
    const userId = req.user!.id;

    const createdOrder = await prisma.$transaction(async (tx) => {
      const cartItems = await tx.cartItem.findMany({
        where: { userId },
        include: { product: true, variant: true },
      });

      if (cartItems.length === 0) {
        throw new HttpError(400, 'Your cart is empty');
      }

      let subtotal = 0;
      const lineItems: {
        productId: number;
        variantId: number | null;
        variantName: string | null;
        productName: string;
        productImage: string;
        unitPrice: number;
        quantity: number;
        lineTotal: number;
      }[] = [];

      for (const item of cartItems) {
        if (!item.product.isActive || (item.variant && !item.variant.isActive)) {
          throw new HttpError(400, `${item.product.name} is no longer available`);
        }

        const availableStock = item.variant ? item.variant.stock : item.product.stock;
        const label = item.variant
          ? `${item.product.name} (${item.variant.name})`
          : item.product.name;

        if (availableStock < item.quantity) {
          throw new HttpError(
            400,
            `Insufficient stock for ${label} (${availableStock} remaining)`
          );
        }

        const unitPrice = item.variant ? Number(item.variant.price) : Number(item.product.price);
        const lineTotal = Number((unitPrice * item.quantity).toFixed(2));
        subtotal += lineTotal;

        lineItems.push({
          productId: item.productId,
          variantId: item.variantId ?? null,
          variantName: item.variant?.name ?? null,
          productName: item.product.name,
          productImage: item.variant?.imageUrl || item.product.imageUrl,
          unitPrice,
          quantity: item.quantity,
          lineTotal,
        });

        if (item.variantId) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stock: { decrement: item.quantity } },
          });
        } else {
          await tx.product.update({
            where: { id: item.productId },
            data: { stock: { decrement: item.quantity } },
          });
        }
      }

      subtotal = Number(subtotal.toFixed(2));

      let discountAmount = 0;
      let appliedCouponCode: string | null = null;

      if (data.couponCode) {
        const coupon = await tx.coupon.findUnique({ where: { code: data.couponCode } });
        if (!coupon) {
          throw new HttpError(404, 'Coupon code not found');
        }
        discountAmount = calculateCouponDiscount(coupon, subtotal);
        appliedCouponCode = coupon.code;

        await tx.coupon.update({
          where: { id: coupon.id },
          data: { usedCount: { increment: 1 } },
        });
      }

      const setting = await tx.storeSetting.upsert({
        where: { id: 1 },
        update: {},
        create: { id: 1 },
      });

      const discountedSubtotal = Math.max(0, subtotal - discountAmount);
      const shippingFee =
        discountedSubtotal >= Number(setting.freeShippingThreshold)
          ? 0
          : Number(setting.flatShippingFee);
      const taxAmount = Number(
        ((discountedSubtotal * Number(setting.taxRatePercent)) / 100).toFixed(2)
      );
      const total = Number((discountedSubtotal + shippingFee + taxAmount).toFixed(2));

      const order = await tx.order.create({
        data: {
          orderNumber: generateOrderNumber(),
          userId,
          status: 'PENDING',
          paymentStatus: data.paymentMethod === 'CARD_SIMULATED' ? 'PAID' : 'UNPAID',
          paymentMethod: data.paymentMethod,
          subtotal,
          discountAmount,
          shippingFee,
          taxAmount,
          total,
          couponCode: appliedCouponCode,
          shippingName: data.shippingName,
          shippingPhone: data.shippingPhone,
          shippingAddress: data.shippingAddress,
          shippingCity: data.shippingCity,
          shippingState: data.shippingState,
          shippingPostal: data.shippingPostal,
          shippingCountry: data.shippingCountry,
          notes: data.notes ?? null,
          items: {
            create: lineItems,
          },
        },
        include: {
          items: true,
        },
      });

      await tx.cartItem.deleteMany({ where: { userId } });

      return order;
    });

    res.status(201).json({ order: createdOrder });
  })
);

router.get(
  '/my',
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: 'desc' },
      include: { items: true },
    });

    res.json({
      orders: orders.map((o) => ({
        ...o,
        subtotal: Number(o.subtotal),
        discountAmount: Number(o.discountAmount),
        shippingFee: Number(o.shippingFee),
        taxAmount: Number(o.taxAmount),
        total: Number(o.total),
        items: o.items.map((item) => ({
          ...item,
          unitPrice: Number(item.unitPrice),
          lineTotal: Number(item.lineTotal),
        })),
      })),
    });
  })
);

router.get(
  '/:orderNumber',
  asyncHandler(async (req, res) => {
    const orderNumber = String(req.params.orderNumber);
    const order = await prisma.order.findFirst({
      where: {
        orderNumber,
        userId: req.user!.id,
      },
      include: { items: true },
    });

    if (!order) {
      throw new HttpError(404, 'Order not found');
    }

    res.json({
      order: {
        ...order,
        subtotal: Number(order.subtotal),
        discountAmount: Number(order.discountAmount),
        shippingFee: Number(order.shippingFee),
        taxAmount: Number(order.taxAmount),
        total: Number(order.total),
        items: order.items.map((item) => ({
          ...item,
          unitPrice: Number(item.unitPrice),
          lineTotal: Number(item.lineTotal),
        })),
      },
    });
  })
);

router.patch(
  '/:orderNumber/cancel',
  asyncHandler(async (req, res) => {
    const orderNumber = String(req.params.orderNumber);
    const order = await prisma.order.findFirst({
      where: {
        orderNumber,
        userId: req.user!.id,
      },
      include: { items: true },
    });

    if (!order) {
      throw new HttpError(404, 'Order not found');
    }

    if (order.status !== 'PENDING') {
      throw new HttpError(400, 'Only pending orders can be cancelled');
    }

    const updated = await prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        if (item.variantId) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stock: { increment: item.quantity } },
          });
        } else {
          await tx.product.update({
            where: { id: item.productId },
            data: { stock: { increment: item.quantity } },
          });
        }
      }

      return tx.order.update({
        where: { id: order.id },
        data: {
          status: 'CANCELLED',
          paymentStatus: order.paymentStatus === 'PAID' ? 'REFUNDED' : order.paymentStatus,
        },
        include: { items: true },
      });
    });

    res.json({ order: updated });
  })
);

export default router;

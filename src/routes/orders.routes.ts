import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';
import { finalizeOrderTransaction } from '../services/orderCheckout.service';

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
    const createdOrder = await finalizeOrderTransaction(req.user!.id, {
      shippingName: data.shippingName,
      shippingPhone: data.shippingPhone,
      shippingAddress: data.shippingAddress,
      shippingCity: data.shippingCity,
      shippingState: data.shippingState,
      shippingPostal: data.shippingPostal,
      shippingCountry: data.shippingCountry,
      paymentMethod: data.paymentMethod,
      paymentStatus: data.paymentMethod === 'CARD_SIMULATED' ? 'PAID' : 'UNPAID',
      couponCode: data.couponCode ?? null,
      notes: data.notes ?? null,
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

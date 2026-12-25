import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';
import { finalizeOrderTransaction } from '../services/orderCheckout.service';

const router = Router();

const trackOrderSchema = z.object({
  orderNumber: z.string().trim().min(4, 'Order number is required').max(40),
  contact: z.string().trim().min(4, 'Email or mobile number is required').max(191),
});

function last10Digits(raw?: string | null): string {
  if (!raw) return '';
  const d = raw.replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d;
}

router.post(
  '/track',
  asyncHandler(async (req, res) => {
    const { orderNumber, contact } = trackOrderSchema.parse(req.body);
    const order = await prisma.order.findUnique({
      where: { orderNumber: orderNumber.toUpperCase() },
      include: {
        items: true,
        user: { select: { email: true, phone: true } },
      },
    });

    if (!order) {
      throw new HttpError(404, 'No order found with that reference number');
    }

    const cleanContact = contact.trim().toLowerCase();
    const isEmail = cleanContact.includes('@');
    let verified = false;

    if (isEmail) {
      verified = order.user.email.toLowerCase() === cleanContact;
    } else {
      const contactLast10 = last10Digits(contact);
      const shippingLast10 = last10Digits(order.shippingPhone);
      const userLast10 = last10Digits(order.user.phone);
      verified =
        contactLast10.length >= 6 &&
        (contactLast10 === shippingLast10 || contactLast10 === userLast10);
    }

    if (!verified) {
      throw new HttpError(
        403,
        'Order reference does not match the email or mobile number provided'
      );
    }

    res.json({
      tracking: {
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        shippingName: order.shippingName,
        shippingCity: order.shippingCity,
        shippingState: order.shippingState,
        shippingCountry: order.shippingCountry,
        total: Number(order.total),
        items: order.items.map((item) => ({
          id: item.id,
          productId: item.productId,
          productName: item.productName,
          variantName: item.variantName,
          productImage: item.productImage,
          quantity: item.quantity,
          lineTotal: Number(item.lineTotal),
        })),
      },
    });
  })
);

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

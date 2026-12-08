import { Router } from 'express';
import crypto from 'crypto';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { HttpError } from '../middleware/errorHandler';
import { asyncHandler } from '../utils/asyncHandler';
import {
  computeCheckoutSummary,
  finalizeOrderTransaction,
} from '../services/orderCheckout.service';

const router = Router();
router.use(authenticate);

function getRazorpayClient(): Razorpay {
  if (!env.razorpayKeyId || !env.razorpayKeySecret) {
    throw new HttpError(500, 'Razorpay credentials are not configured in backend/.env');
  }
  return new Razorpay({
    key_id: env.razorpayKeyId,
    key_secret: env.razorpayKeySecret,
  });
}

const createRazorpayOrderSchema = z.object({
  couponCode: z.string().trim().toUpperCase().optional().nullable(),
});

router.post(
  '/razorpay/order',
  asyncHandler(async (req, res) => {
    const { couponCode } = createRazorpayOrderSchema.parse(req.body ?? {});
    const summary = await computeCheckoutSummary(prisma, req.user!.id, couponCode);

    const amountInSmallestUnit = Math.round(summary.total * 100);
    if (amountInSmallestUnit < 100) {
      throw new HttpError(400, 'Order total must be at least 1.00 to pay via Razorpay');
    }

    const rzp = getRazorpayClient();
    const rzpOrder = await rzp.orders.create({
      amount: amountInSmallestUnit,
      currency: env.razorpayCurrency,
      receipt: `rcpt_${req.user!.id}_${Date.now()}`,
    });

    res.json({
      razorpayOrderId: rzpOrder.id,
      amount: rzpOrder.amount,
      currency: rzpOrder.currency,
      keyId: env.razorpayKeyId,
      summary: {
        subtotal: summary.subtotal,
        discountAmount: summary.discountAmount,
        shippingFee: summary.shippingFee,
        taxAmount: summary.taxAmount,
        total: summary.total,
      },
    });
  })
);

const verifyRazorpaySchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
  shippingName: z.string().trim().min(2).max(120),
  shippingPhone: z.string().trim().min(5).max(30),
  shippingAddress: z.string().trim().min(5).max(500),
  shippingCity: z.string().trim().min(2).max(100),
  shippingState: z.string().trim().min(2).max(100),
  shippingPostal: z.string().trim().min(3).max(20),
  shippingCountry: z.string().trim().min(2).max(100),
  couponCode: z.string().trim().toUpperCase().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

router.post(
  '/razorpay/verify',
  asyncHandler(async (req, res) => {
    const data = verifyRazorpaySchema.parse(req.body);

    if (!env.razorpayKeySecret) {
      throw new HttpError(500, 'Razorpay secret is not configured');
    }

    const expectedSignature = crypto
      .createHmac('sha256', env.razorpayKeySecret)
      .update(`${data.razorpay_order_id}|${data.razorpay_payment_id}`)
      .digest('hex');

    const providedBuf = Buffer.from(data.razorpay_signature, 'utf8');
    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const isValid =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isValid) {
      throw new HttpError(400, 'Invalid Razorpay payment signature');
    }

    const order = await finalizeOrderTransaction(req.user!.id, {
      shippingName: data.shippingName,
      shippingPhone: data.shippingPhone,
      shippingAddress: data.shippingAddress,
      shippingCity: data.shippingCity,
      shippingState: data.shippingState,
      shippingPostal: data.shippingPostal,
      shippingCountry: data.shippingCountry,
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PAID',
      razorpayOrderId: data.razorpay_order_id,
      razorpayPaymentId: data.razorpay_payment_id,
      couponCode: data.couponCode ?? null,
      notes: data.notes ?? null,
    });

    res.status(201).json({ order });
  })
);

export default router;

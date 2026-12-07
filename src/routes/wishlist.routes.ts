import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const items = await prisma.wishlistItem.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: 'desc' },
      include: {
        product: {
          include: {
            category: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });

    res.json({
      items: items
        .filter((w) => w.product.isActive)
        .map((w) => ({
          id: w.id,
          productId: w.productId,
          product: {
            ...w.product,
            price: Number(w.product.price),
            compareAtPrice: w.product.compareAtPrice
              ? Number(w.product.compareAtPrice)
              : null,
          },
        })),
    });
  })
);

router.post(
  '/toggle',
  asyncHandler(async (req, res) => {
    const { productId } = z.object({ productId: z.number().int().positive() }).parse(req.body);
    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.isActive) {
      throw new HttpError(404, 'Product not found');
    }

    const existing = await prisma.wishlistItem.findUnique({
      where: { userId_productId: { userId: req.user!.id, productId } },
    });

    if (existing) {
      await prisma.wishlistItem.delete({ where: { id: existing.id } });
      res.json({ saved: false, productId });
    } else {
      await prisma.wishlistItem.create({
        data: { userId: req.user!.id, productId },
      });
      res.json({ saved: true, productId });
    }
  })
);

export default router;

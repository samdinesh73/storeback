import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';

const router = Router();
router.use(authenticate);

const addSchema = z.object({
  productId: z.number().int().positive(),
  variantId: z.number().int().positive().optional().nullable(),
  quantity: z.number().int().min(1).max(99).default(1),
});

const updateSchema = z.object({
  variantId: z.number().int().positive().optional().nullable(),
  quantity: z.number().int().min(0).max(99),
});

const syncSchema = z.object({
  items: z.array(
    z.object({
      productId: z.number().int().positive(),
      variantId: z.number().int().positive().optional().nullable(),
      quantity: z.number().int().min(1).max(99),
    })
  ),
});

function toVariantKey(variantId?: number | null): string {
  return variantId ? String(variantId) : 'default';
}

async function getFormattedCart(userId: number) {
  const items = await prisma.cartItem.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    include: {
      product: {
        include: {
          category: { select: { id: true, name: true, slug: true } },
        },
      },
      variant: true,
    },
  });

  const formatted = items
    .filter((item) => item.product.isActive && (!item.variant || item.variant.isActive))
    .map((item) => {
      const availableStock = item.variant ? item.variant.stock : item.product.stock;
      const unitPrice = item.variant ? Number(item.variant.price) : Number(item.product.price);
      const compareAtPrice = item.variant
        ? item.variant.compareAtPrice
          ? Number(item.variant.compareAtPrice)
          : null
        : item.product.compareAtPrice
        ? Number(item.product.compareAtPrice)
        : null;

      return {
        id: item.id,
        productId: item.productId,
        variantId: item.variantId,
        quantity: Math.min(item.quantity, Math.max(1, availableStock)),
        variant: item.variant
          ? {
              ...item.variant,
              price: Number(item.variant.price),
              compareAtPrice: item.variant.compareAtPrice
                ? Number(item.variant.compareAtPrice)
                : null,
            }
          : null,
        product: {
          ...item.product,
          price: unitPrice,
          compareAtPrice,
          stock: availableStock,
          imageUrl: item.variant?.imageUrl || item.product.imageUrl,
        },
      };
    });

  const subtotal = formatted.reduce(
    (sum, item) => sum + item.product.price * item.quantity,
    0
  );

  return {
    items: formatted,
    subtotal: Number(subtotal.toFixed(2)),
    totalQuantity: formatted.reduce((sum, item) => sum + item.quantity, 0),
  };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const cart = await getFormattedCart(req.user!.id);
    res.json(cart);
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const { productId, variantId, quantity } = addSchema.parse(req.body);
    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.isActive) {
      throw new HttpError(404, 'Product not found');
    }

    let availableStock = product.stock;
    if (variantId) {
      const variant = await prisma.productVariant.findFirst({
        where: { id: variantId, productId, isActive: true },
      });
      if (!variant) {
        throw new HttpError(404, 'Selected variation not found');
      }
      availableStock = variant.stock;
    }

    if (availableStock < 1) {
      throw new HttpError(400, 'Selected option is out of stock');
    }

    const variantKey = toVariantKey(variantId);
    const existing = await prisma.cartItem.findUnique({
      where: {
        userId_productId_variantKey: {
          userId: req.user!.id,
          productId,
          variantKey,
        },
      },
    });

    const nextQty = Math.min((existing?.quantity ?? 0) + quantity, availableStock);

    await prisma.cartItem.upsert({
      where: {
        userId_productId_variantKey: {
          userId: req.user!.id,
          productId,
          variantKey,
        },
      },
      update: { quantity: nextQty },
      create: {
        userId: req.user!.id,
        productId,
        variantId: variantId ?? null,
        variantKey,
        quantity: nextQty,
      },
    });

    const cart = await getFormattedCart(req.user!.id);
    res.status(201).json(cart);
  })
);

router.post(
  '/sync',
  asyncHandler(async (req, res) => {
    const { items } = syncSchema.parse(req.body);

    for (const item of items) {
      const product = await prisma.product.findUnique({ where: { id: item.productId } });
      if (!product || !product.isActive) continue;

      let availableStock = product.stock;
      if (item.variantId) {
        const variant = await prisma.productVariant.findFirst({
          where: { id: item.variantId, productId: item.productId, isActive: true },
        });
        if (!variant) continue;
        availableStock = variant.stock;
      }
      if (availableStock < 1) continue;

      const variantKey = toVariantKey(item.variantId);
      const existing = await prisma.cartItem.findUnique({
        where: {
          userId_productId_variantKey: {
            userId: req.user!.id,
            productId: item.productId,
            variantKey,
          },
        },
      });

      const mergedQty = Math.min((existing?.quantity ?? 0) + item.quantity, availableStock);
      await prisma.cartItem.upsert({
        where: {
          userId_productId_variantKey: {
            userId: req.user!.id,
            productId: item.productId,
            variantKey,
          },
        },
        update: { quantity: mergedQty },
        create: {
          userId: req.user!.id,
          productId: item.productId,
          variantId: item.variantId ?? null,
          variantKey,
          quantity: mergedQty,
        },
      });
    }

    const cart = await getFormattedCart(req.user!.id);
    res.json(cart);
  })
);

router.patch(
  '/:productId',
  asyncHandler(async (req, res) => {
    const productId = Number(req.params.productId);
    const { quantity, variantId } = updateSchema.parse(req.body);
    const variantKey = toVariantKey(variantId);

    if (quantity === 0) {
      await prisma.cartItem.deleteMany({
        where: { userId: req.user!.id, productId, variantKey },
      });
    } else {
      const product = await prisma.product.findUnique({ where: { id: productId } });
      if (!product || !product.isActive) {
        throw new HttpError(404, 'Product not found');
      }

      let availableStock = product.stock;
      if (variantId) {
        const variant = await prisma.productVariant.findFirst({
          where: { id: variantId, productId, isActive: true },
        });
        if (!variant) {
          throw new HttpError(404, 'Selected variation not found');
        }
        availableStock = variant.stock;
      }

      if (availableStock < quantity) {
        throw new HttpError(400, `Only ${availableStock} left in stock`);
      }

      await prisma.cartItem.upsert({
        where: {
          userId_productId_variantKey: {
            userId: req.user!.id,
            productId,
            variantKey,
          },
        },
        update: { quantity },
        create: {
          userId: req.user!.id,
          productId,
          variantId: variantId ?? null,
          variantKey,
          quantity,
        },
      });
    }

    const cart = await getFormattedCart(req.user!.id);
    res.json(cart);
  })
);

router.delete(
  '/:productId',
  asyncHandler(async (req, res) => {
    const productId = Number(req.params.productId);
    const variantIdParam = req.query.variantId ? Number(req.query.variantId) : null;
    const variantKey = toVariantKey(
      variantIdParam && !Number.isNaN(variantIdParam) ? variantIdParam : null
    );
    await prisma.cartItem.deleteMany({
      where: { userId: req.user!.id, productId, variantKey },
    });
    const cart = await getFormattedCart(req.user!.id);
    res.json(cart);
  })
);

router.delete(
  '/',
  asyncHandler(async (req, res) => {
    await prisma.cartItem.deleteMany({ where: { userId: req.user!.id } });
    res.json({ items: [], subtotal: 0, totalQuantity: 0 });
  })
);

export default router;

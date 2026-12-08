import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';
import {
  buildVariantKey,
  collectLineVariantIds,
  normalizeSelectedOptions,
  resolveLineVariantImage,
} from '../utils/variants';

const router = Router();
router.use(authenticate);

const selectedOptionSchema = z.object({
  key: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(120),
  variantId: z.number().int().positive().optional().nullable(),
});

const addSchema = z.object({
  productId: z.number().int().positive(),
  variantId: z.number().int().positive().optional().nullable(),
  variantIds: z.array(z.number().int().positive()).optional(),
  selectedOptions: z.array(selectedOptionSchema).optional(),
  variantKey: z.string().trim().min(1).max(120).optional().nullable(),
  quantity: z.number().int().min(1).max(99).default(1),
});

const updateSchema = z.object({
  variantId: z.number().int().positive().optional().nullable(),
  variantKey: z.string().trim().min(1).max(120).optional().nullable(),
  quantity: z.number().int().min(0).max(99),
});

const syncSchema = z.object({
  items: z.array(
    z.object({
      productId: z.number().int().positive(),
      variantId: z.number().int().positive().optional().nullable(),
      variantIds: z.array(z.number().int().positive()).optional(),
      selectedOptions: z.array(selectedOptionSchema).optional(),
      variantKey: z.string().trim().min(1).max(120).optional().nullable(),
      quantity: z.number().int().min(1).max(99),
    })
  ),
});

async function getFormattedCart(userId: number) {
  const items = await prisma.cartItem.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    include: {
      product: {
        include: {
          category: { select: { id: true, name: true, slug: true } },
          variants: { where: { isActive: true }, orderBy: { id: 'asc' } },
        },
      },
      variant: true,
    },
  });

  const formatted = items
    .filter((item) => item.product.isActive && (!item.variant || item.variant.isActive))
    .map((item) => {
      const selectedOptions = normalizeSelectedOptions(item.selectedOptions, item.variant);
      const referencedIds = collectLineVariantIds(item.variantId, selectedOptions);
      const referencedVariants = item.product.variants.filter((v) =>
        referencedIds.includes(v.id)
      );

      const availableStock =
        referencedVariants.length > 0
          ? Math.min(...referencedVariants.map((v) => v.stock))
          : item.variant
          ? item.variant.stock
          : item.product.stock;

      const unitPrice = item.variant ? Number(item.variant.price) : Number(item.product.price);
      const compareAtPrice = item.variant
        ? item.variant.compareAtPrice
          ? Number(item.variant.compareAtPrice)
          : null
        : item.product.compareAtPrice
        ? Number(item.product.compareAtPrice)
        : null;

      const resolvedImage = resolveLineVariantImage(
        item.variant,
        selectedOptions,
        item.product.variants,
        item.product.imageUrl
      );

      const { variants: _productVariants, ...productRest } = item.product;

      return {
        id: item.id,
        productId: item.productId,
        variantId: item.variantId,
        variantKey: item.variantKey,
        selectedOptions,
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
          ...productRest,
          price: unitPrice,
          compareAtPrice,
          stock: availableStock,
          imageUrl: resolvedImage,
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

async function resolveAddLineVariants(
  productId: number,
  productStock: number,
  variantId?: number | null,
  variantIds?: number[],
  selectedOptions?: z.infer<typeof selectedOptionSchema>[],
  explicitKey?: string | null
) {
  const normalizedOptions = normalizeSelectedOptions(selectedOptions, null);
  const allIds = Array.from(
    new Set([
      ...(variantId ? [variantId] : []),
      ...(variantIds ?? []),
      ...normalizedOptions
        .map((o) => o.variantId)
        .filter((id): id is number => Boolean(id && id > 0)),
    ])
  );

  let availableStock = productStock;
  if (allIds.length > 0) {
    const matched = await prisma.productVariant.findMany({
      where: { id: { in: allIds }, productId, isActive: true },
    });
    if (matched.length !== allIds.length) {
      throw new HttpError(404, 'Selected variation not found');
    }
    availableStock = Math.min(...matched.map((v) => v.stock));
  }

  const primaryVariantId = variantId ?? allIds[0] ?? null;
  const primaryVariant = primaryVariantId
    ? await prisma.productVariant.findFirst({
        where: { id: primaryVariantId, productId, isActive: true },
      })
    : null;

  const finalOptions =
    normalizedOptions.length > 0
      ? normalizedOptions
      : normalizeSelectedOptions(null, primaryVariant);

  const variantKey = buildVariantKey(
    primaryVariantId,
    finalOptions,
    allIds,
    explicitKey
  );

  return {
    availableStock,
    primaryVariantId,
    variantKey,
    selectedOptions: finalOptions,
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
    const {
      productId,
      variantId,
      variantIds,
      selectedOptions,
      variantKey: explicitKey,
      quantity,
    } = addSchema.parse(req.body);
    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.isActive) {
      throw new HttpError(404, 'Product not found');
    }

    const resolved = await resolveAddLineVariants(
      productId,
      product.stock,
      variantId,
      variantIds,
      selectedOptions,
      explicitKey
    );

    if (resolved.availableStock < 1) {
      throw new HttpError(400, 'Selected option is out of stock');
    }

    const existing = await prisma.cartItem.findUnique({
      where: {
        userId_productId_variantKey: {
          userId: req.user!.id,
          productId,
          variantKey: resolved.variantKey,
        },
      },
    });

    const nextQty = Math.min((existing?.quantity ?? 0) + quantity, resolved.availableStock);
    const optionsJson =
      resolved.selectedOptions.length > 0
        ? (resolved.selectedOptions as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull;

    await prisma.cartItem.upsert({
      where: {
        userId_productId_variantKey: {
          userId: req.user!.id,
          productId,
          variantKey: resolved.variantKey,
        },
      },
      update: {
        quantity: nextQty,
        variantId: resolved.primaryVariantId,
        selectedOptions: optionsJson,
      },
      create: {
        userId: req.user!.id,
        productId,
        variantId: resolved.primaryVariantId,
        variantKey: resolved.variantKey,
        selectedOptions: optionsJson,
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

      let resolved;
      try {
        resolved = await resolveAddLineVariants(
          item.productId,
          product.stock,
          item.variantId,
          item.variantIds,
          item.selectedOptions,
          item.variantKey
        );
      } catch {
        continue;
      }

      if (resolved.availableStock < 1) continue;

      const existing = await prisma.cartItem.findUnique({
        where: {
          userId_productId_variantKey: {
            userId: req.user!.id,
            productId: item.productId,
            variantKey: resolved.variantKey,
          },
        },
      });

      const mergedQty = Math.min((existing?.quantity ?? 0) + item.quantity, resolved.availableStock);
      const optionsJson =
        resolved.selectedOptions.length > 0
          ? (resolved.selectedOptions as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull;

      await prisma.cartItem.upsert({
        where: {
          userId_productId_variantKey: {
            userId: req.user!.id,
            productId: item.productId,
            variantKey: resolved.variantKey,
          },
        },
        update: {
          quantity: mergedQty,
          variantId: resolved.primaryVariantId,
          selectedOptions: optionsJson,
        },
        create: {
          userId: req.user!.id,
          productId: item.productId,
          variantId: resolved.primaryVariantId,
          variantKey: resolved.variantKey,
          selectedOptions: optionsJson,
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
    const { quantity, variantId, variantKey: explicitKey } = updateSchema.parse(req.body);
    const variantKey = buildVariantKey(variantId, undefined, undefined, explicitKey);

    if (quantity === 0) {
      await prisma.cartItem.deleteMany({
        where: { userId: req.user!.id, productId, variantKey },
      });
    } else {
      const product = await prisma.product.findUnique({
        where: { id: productId },
        include: { variants: { where: { isActive: true } } },
      });
      if (!product || !product.isActive) {
        throw new HttpError(404, 'Product not found');
      }

      const existing = await prisma.cartItem.findUnique({
        where: {
          userId_productId_variantKey: {
            userId: req.user!.id,
            productId,
            variantKey,
          },
        },
      });

      const selectedOpts = existing
        ? normalizeSelectedOptions(existing.selectedOptions, null)
        : [];
      const referencedIds = collectLineVariantIds(variantId, selectedOpts);
      const matchedVariants = product.variants.filter((v) => referencedIds.includes(v.id));

      let availableStock = product.stock;
      if (referencedIds.length > 0) {
        if (matchedVariants.length !== referencedIds.length) {
          throw new HttpError(404, 'Selected variation not found');
        }
        availableStock = Math.min(...matchedVariants.map((v) => v.stock));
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
    const explicitKey =
      typeof req.query.variantKey === 'string' ? req.query.variantKey : null;
    const variantKey = buildVariantKey(
      variantIdParam && !Number.isNaN(variantIdParam) ? variantIdParam : null,
      undefined,
      undefined,
      explicitKey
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

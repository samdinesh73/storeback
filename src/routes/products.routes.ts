import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { asyncHandler } from '../utils/asyncHandler';
import { authenticate } from '../middleware/auth';
import { HttpError } from '../middleware/errorHandler';
import { imageUpload } from '../utils/upload';

function normalizeReviewImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((u): u is string => typeof u === 'string' && u.trim().length > 0);
}

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const featured = req.query.featured === 'true';
    const inStock = req.query.inStock === 'true';
    const minPrice = req.query.minPrice ? Number(req.query.minPrice) : undefined;
    const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : undefined;
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';
    const page = Math.max(1, Number(req.query.page ?? 1));
    const limit = Math.min(48, Math.max(1, Number(req.query.limit ?? 12)));

    const where: Prisma.ProductWhereInput = {
      isActive: true,
      category: { isActive: true },
    };

    if (search) {
      where.OR = [
        { name: { contains: search } },
        { description: { contains: search } },
        { brand: { contains: search } },
        { sku: { contains: search } },
      ];
    }

    if (category) {
      where.category = { slug: category, isActive: true };
    }

    if (featured) {
      where.isFeatured = true;
    }

    if (inStock) {
      where.stock = { gt: 0 };
    }

    if (minPrice !== undefined && !Number.isNaN(minPrice)) {
      where.price = { ...(where.price as Prisma.DecimalFilter), gte: minPrice };
    }

    if (maxPrice !== undefined && !Number.isNaN(maxPrice)) {
      where.price = { ...(where.price as Prisma.DecimalFilter), lte: maxPrice };
    }

    let orderBy: Prisma.ProductOrderByWithRelationInput = { createdAt: 'desc' };
    if (sort === 'price_asc') orderBy = { price: 'asc' };
    if (sort === 'price_desc') orderBy = { price: 'desc' };
    if (sort === 'name_asc') orderBy = { name: 'asc' };

    const [total, products] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          variants: { where: { isActive: true }, orderBy: { id: 'asc' } },
          reviews: { select: { rating: true } },
        },
      }),
    ]);

    const items = products.map((p) => {
      const reviewCount = p.reviews.length;
      const avgRating =
        reviewCount > 0
          ? Number((p.reviews.reduce((sum, r) => sum + r.rating, 0) / reviewCount).toFixed(1))
          : 0;
      const { reviews: _reviews, ...rest } = p;
      return {
        ...rest,
        price: Number(p.price),
        compareAtPrice: p.compareAtPrice ? Number(p.compareAtPrice) : null,
        variants: p.variants.map((v) => ({
          ...v,
          price: Number(v.price),
          compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null,
        })),
        reviewCount,
        avgRating,
      };
    });

    res.json({
      products: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  })
);

router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const slug = String(req.params.slug);
    const numericId = Number(slug);

    const product = await prisma.product.findFirst({
      where: {
        isActive: true,
        OR: Number.isInteger(numericId) && numericId > 0 ? [{ id: numericId }, { slug }] : [{ slug }],
      },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        variants: { where: { isActive: true }, orderBy: { id: 'asc' } },
        reviews: {
          orderBy: { createdAt: 'desc' },
          include: {
            user: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!product) {
      throw new HttpError(404, 'Product not found');
    }

    const reviewCount = product.reviews.length;
    const avgRating =
      reviewCount > 0
        ? Number((product.reviews.reduce((sum, r) => sum + r.rating, 0) / reviewCount).toFixed(1))
        : 0;

    const related = await prisma.product.findMany({
      where: {
        isActive: true,
        categoryId: product.categoryId,
        NOT: { id: product.id },
      },
      take: 4,
      orderBy: { isFeatured: 'desc' },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        variants: { where: { isActive: true }, orderBy: { id: 'asc' } },
      },
    });

    res.json({
      product: {
        ...product,
        price: Number(product.price),
        compareAtPrice: product.compareAtPrice ? Number(product.compareAtPrice) : null,
        variants: product.variants.map((v) => ({
          ...v,
          price: Number(v.price),
          compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null,
        })),
        reviews: product.reviews.map((r) => ({
          ...r,
          images: normalizeReviewImages(r.images),
        })),
        reviewCount,
        avgRating,
      },
      related: related.map((r) => ({
        ...r,
        price: Number(r.price),
        compareAtPrice: r.compareAtPrice ? Number(r.compareAtPrice) : null,
        variants: r.variants.map((v) => ({
          ...v,
          price: Number(v.price),
          compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null,
        })),
      })),
    });
  })
);

router.post(
  '/reviews/upload',
  authenticate,
  imageUpload.array('images', 5),
  (req, res) => {
    const files = req.files as Express.Multer.File[] | undefined;
    if (!files || files.length === 0) {
      throw new HttpError(400, 'No image files provided');
    }
    const urls = files.map((file) => `/uploads/${file.filename}`);
    res.status(201).json({ urls });
  }
);

const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).optional(),
  images: z.array(z.string().trim().min(1).max(500)).max(5).optional(),
});

router.post(
  '/:id/reviews',
  authenticate,
  asyncHandler(async (req, res) => {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      throw new HttpError(400, 'Invalid product ID');
    }

    const data = reviewSchema.parse(req.body);
    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product || !product.isActive) {
      throw new HttpError(404, 'Product not found');
    }

    const cleanImages = (data.images ?? [])
      .map((u) => u.trim())
      .filter((u) => u.length > 0)
      .slice(0, 5);
    const imagesJson =
      cleanImages.length > 0
        ? (cleanImages as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull;

    const review = await prisma.review.upsert({
      where: {
        userId_productId: {
          userId: req.user!.id,
          productId,
        },
      },
      update: {
        rating: data.rating,
        comment: data.comment ?? null,
        images: imagesJson,
      },
      create: {
        userId: req.user!.id,
        productId,
        rating: data.rating,
        comment: data.comment ?? null,
        images: imagesJson,
      },
      include: {
        user: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({
      review: {
        ...review,
        images: normalizeReviewImages(review.images),
      },
    });
  })
);

export default router;

import { Router } from 'express';
import multer from 'multer';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, requireAdmin } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../middleware/errorHandler';
import { toSlug } from '../utils/slug';
import { parseCsvRecords, SAMPLE_PRODUCTS_CSV, serializeProductsToCsv } from '../utils/csv';
import { env } from '../config/env';
import { imageUpload } from '../utils/upload';

const router = Router();
router.use(authenticate, requireAdmin);

router.post('/upload', imageUpload.single('image'), (req, res) => {
  if (!req.file) {
    throw new HttpError(400, 'No image file provided');
  }
  const url = `/uploads/${req.file.filename}`;
  res.status(201).json({ url, filename: req.file.filename });
});

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxFileSizeMb * 1024 * 1024 },
});

router.post('/upload-multiple', imageUpload.array('images', 10), (req, res) => {
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files || files.length === 0) {
    throw new HttpError(400, 'No image files provided');
  }
  const urls = files.map((file) => `/uploads/${file.filename}`);
  res.status(201).json({ urls });
});

// ---------------- DASHBOARD ----------------
router.get(
  '/dashboard',
  asyncHandler(async (_req, res) => {
    const [
      totalProducts,
      activeProducts,
      totalCustomers,
      totalOrders,
      revenueAgg,
      ordersByStatus,
      lowStockProducts,
      recentOrders,
      topOrderItems,
    ] = await Promise.all([
      prisma.product.count(),
      prisma.product.count({ where: { isActive: true } }),
      prisma.user.count({ where: { role: 'CUSTOMER' } }),
      prisma.order.count(),
      prisma.order.aggregate({
        where: { status: { not: 'CANCELLED' } },
        _sum: { total: true },
      }),
      prisma.order.groupBy({
        by: ['status'],
        _count: { status: true },
      }),
      prisma.product.findMany({
        where: { stock: { lte: 10 }, isActive: true },
        orderBy: { stock: 'asc' },
        take: 6,
        select: { id: true, name: true, sku: true, stock: true, imageUrl: true, price: true },
      }),
      prisma.order.findMany({
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: {
          user: { select: { id: true, name: true, email: true } },
          _count: { select: { items: true } },
        },
      }),
      prisma.orderItem.groupBy({
        by: ['productId', 'productName'],
        _sum: { quantity: true, lineTotal: true },
        orderBy: { _sum: { lineTotal: 'desc' } },
        take: 5,
      }),
    ]);

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    const recentSalesOrders = await prisma.order.findMany({
      where: {
        createdAt: { gte: sevenDaysAgo },
        status: { not: 'CANCELLED' },
      },
      select: { createdAt: true, total: true },
    });

    const dailyMap = new Map<string, number>();
    for (let i = 0; i < 7; i++) {
      const d = new Date(sevenDaysAgo);
      d.setDate(sevenDaysAgo.getDate() + i);
      dailyMap.set(d.toISOString().slice(0, 10), 0);
    }

    for (const o of recentSalesOrders) {
      const key = o.createdAt.toISOString().slice(0, 10);
      dailyMap.set(key, Number(((dailyMap.get(key) ?? 0) + Number(o.total)).toFixed(2)));
    }

    res.json({
      kpis: {
        totalRevenue: Number(revenueAgg._sum.total ?? 0),
        totalOrders,
        totalCustomers,
        totalProducts,
        activeProducts,
      },
      ordersByStatus: ordersByStatus.map((s) => ({
        status: s.status,
        count: s._count.status,
      })),
      lowStockProducts: lowStockProducts.map((p) => ({
        ...p,
        price: Number(p.price),
      })),
      recentOrders: recentOrders.map((o) => ({
        ...o,
        total: Number(o.total),
      })),
      topProducts: topOrderItems.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        unitsSold: item._sum.quantity ?? 0,
        revenue: Number(item._sum.lineTotal ?? 0),
      })),
      salesTrend: Array.from(dailyMap.entries()).map(([date, revenue]) => ({
        date,
        revenue,
      })),
    });
  })
);

// ---------------- PRODUCTS ----------------
const variantInputSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120),
  attributes: z.record(z.string()).optional().nullable(),
  sku: z.string().trim().min(2).max(80),
  price: z.number().positive(),
  compareAtPrice: z.number().positive().optional().nullable(),
  stock: z.number().int().min(0).default(0),
  imageUrl: z.string().trim().max(500).optional().nullable(),
  gallery: z.array(z.string().trim()).optional().nullable(),
  isActive: z.boolean().default(true),
});

const productSchema = z.object({
  name: z.string().trim().min(2).max(180),
  slug: z.string().trim().optional(),
  sku: z.string().trim().min(2).max(80),
  description: z.string().trim().min(5),
  price: z.number().positive(),
  compareAtPrice: z.number().positive().optional().nullable(),
  stock: z.number().int().min(0),
  imageUrl: z.string().trim().min(1).max(500),
  gallery: z.array(z.string().trim()).optional().nullable(),
  brand: z.string().trim().max(100).optional().nullable(),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean().default(true),
  categoryId: z.number().int().positive(),
  variants: z.array(variantInputSchema).optional(),
});

router.get(
  '/products',
  asyncHandler(async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : undefined;
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
    const selectedIds = rawIds
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);

    const where: Prisma.ProductWhereInput = {};
    if (selectedIds.length > 0) {
      where.id = { in: selectedIds };
    }
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { sku: { contains: search } },
        { brand: { contains: search } },
      ];
    }
    if (categoryId && !Number.isNaN(categoryId)) {
      where.categoryId = categoryId;
    }

    const products = await prisma.product.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        variants: { orderBy: { id: 'asc' } },
      },
    });

    res.json({
      products: products.map((p) => ({
        ...p,
        price: Number(p.price),
        compareAtPrice: p.compareAtPrice ? Number(p.compareAtPrice) : null,
        variants: p.variants.map((v) => ({
          ...v,
          price: Number(v.price),
          compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null,
        })),
      })),
    });
  })
);

router.post(
  '/products',
  asyncHandler(async (req, res) => {
    const data = productSchema.parse(req.body);
    const slug = data.slug && data.slug.length > 0 ? toSlug(data.slug) : toSlug(data.name);

    const product = await prisma.product.create({
      data: {
        name: data.name,
        slug,
        sku: data.sku.toUpperCase(),
        description: data.description,
        price: data.price,
        compareAtPrice: data.compareAtPrice ?? null,
        stock: data.stock,
        imageUrl: data.imageUrl,
        gallery: data.gallery ?? Prisma.JsonNull,
        brand: data.brand ?? null,
        isFeatured: data.isFeatured,
        isActive: data.isActive,
        categoryId: data.categoryId,
        ...(data.variants && data.variants.length > 0
          ? {
              variants: {
                create: data.variants.map((v) => ({
                  name: v.name,
                  attributes: v.attributes ?? Prisma.JsonNull,
                  sku: v.sku.toUpperCase(),
                  price: v.price,
                  compareAtPrice: v.compareAtPrice ?? null,
                  stock: v.stock,
                  imageUrl: v.imageUrl ?? null,
                  gallery: v.gallery && v.gallery.length > 0 ? v.gallery : Prisma.JsonNull,
                  isActive: v.isActive,
                })),
              },
            }
          : {}),
      },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        variants: { orderBy: { id: 'asc' } },
      },
    });

    res.status(201).json({
      product: {
        ...product,
        price: Number(product.price),
        compareAtPrice: product.compareAtPrice ? Number(product.compareAtPrice) : null,
        variants: product.variants.map((v) => ({
          ...v,
          price: Number(v.price),
          compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : null,
        })),
      },
    });
  })
);

router.put(
  '/products/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const data = productSchema.parse(req.body);
    const slug = data.slug && data.slug.length > 0 ? toSlug(data.slug) : toSlug(data.name);

    const product = await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: {
          name: data.name,
          slug,
          sku: data.sku.toUpperCase(),
          description: data.description,
          price: data.price,
          compareAtPrice: data.compareAtPrice ?? null,
          stock: data.stock,
          imageUrl: data.imageUrl,
          gallery: data.gallery ?? Prisma.JsonNull,
          brand: data.brand ?? null,
          isFeatured: data.isFeatured,
          isActive: data.isActive,
          categoryId: data.categoryId,
        },
      });

      if (data.variants !== undefined) {
        const keepIds = data.variants
          .map((v) => v.id)
          .filter((vid): vid is number => typeof vid === 'number');

        await tx.productVariant.deleteMany({
          where: {
            productId: id,
            ...(keepIds.length > 0 ? { id: { notIn: keepIds } } : {}),
          },
        });

        for (const v of data.variants) {
          if (v.id) {
            await tx.productVariant.update({
              where: { id: v.id },
              data: {
                name: v.name,
                attributes: v.attributes ?? Prisma.JsonNull,
                sku: v.sku.toUpperCase(),
                price: v.price,
                compareAtPrice: v.compareAtPrice ?? null,
                stock: v.stock,
                imageUrl: v.imageUrl ?? null,
                gallery: v.gallery && v.gallery.length > 0 ? v.gallery : Prisma.JsonNull,
                isActive: v.isActive,
              },
            });
          } else {
            await tx.productVariant.create({
              data: {
                productId: id,
                name: v.name,
                attributes: v.attributes ?? Prisma.JsonNull,
                sku: v.sku.toUpperCase(),
                price: v.price,
                compareAtPrice: v.compareAtPrice ?? null,
                stock: v.stock,
                imageUrl: v.imageUrl ?? null,
                gallery: v.gallery && v.gallery.length > 0 ? v.gallery : Prisma.JsonNull,
                isActive: v.isActive,
              },
            });
          }
        }
      }

      return tx.product.findUniqueOrThrow({
        where: { id },
        include: {
          category: { select: { id: true, name: true, slug: true } },
          variants: { orderBy: { id: 'asc' } },
        },
      });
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
      },
    });
  })
);

router.get('/products/sample-csv', (_req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sample-products-import.csv"');
  res.send(SAMPLE_PRODUCTS_CSV);
});

router.get(
  '/products/export-csv',
  asyncHandler(async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : undefined;
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
    const selectedIds = rawIds
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);

    const where: Prisma.ProductWhereInput = {};
    if (selectedIds.length > 0) {
      where.id = { in: selectedIds };
    }
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { sku: { contains: search } },
        { brand: { contains: search } },
      ];
    }
    if (categoryId && !Number.isNaN(categoryId)) {
      where.categoryId = categoryId;
    }

    const products = await prisma.product.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        category: { select: { name: true } },
        variants: { orderBy: { id: 'asc' } },
      },
    });

    const csv = serializeProductsToCsv(
      products.map((p) => ({
        name: p.name,
        sku: p.sku,
        categoryName: p.category?.name ?? 'General',
        price: Number(p.price),
        compareAtPrice: p.compareAtPrice ? Number(p.compareAtPrice) : null,
        stock: p.stock,
        brand: p.brand,
        imageUrl: p.imageUrl,
        gallery: Array.isArray(p.gallery)
          ? p.gallery.filter((u): u is string => typeof u === 'string')
          : [],
        description: p.description,
        isFeatured: p.isFeatured,
        isActive: p.isActive,
        variants: p.variants.map((v) => ({
          name: v.name,
          attributes:
            v.attributes && typeof v.attributes === 'object' && !Array.isArray(v.attributes)
              ? (v.attributes as Record<string, string>)
              : null,
          sku: v.sku,
          price: Number(v.price),
          stock: v.stock,
        })),
      }))
    );

    const dateTag = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="products-export-${dateTag}.csv"`);
    res.send(csv);
  })
);

function parseBoolCell(raw?: string, fallback = false): boolean {
  if (!raw) return fallback;
  const v = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(v)) return true;
  if (['false', '0', 'no', 'n'].includes(v)) return false;
  return fallback;
}

router.post(
  '/products/import-csv',
  csvUpload.single('file'),
  asyncHandler(async (req, res) => {
    const csvText = req.file
      ? req.file.buffer.toString('utf8')
      : typeof req.body?.csv === 'string'
      ? req.body.csv
      : '';

    if (!csvText.trim()) {
      throw new HttpError(400, 'Please provide a valid non-empty CSV file');
    }

    const rows = parseCsvRecords(csvText);
    if (rows.length === 0) {
      throw new HttpError(400, 'CSV must contain a header row and at least one product row');
    }

    let createdCount = 0;
    let updatedCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 2;

      try {
        const name = (row.name || '').trim();
        const sku = (row.sku || '').trim().toUpperCase();
        const categoryInput = (row.category || '').trim();
        const price = Number(row.price);

        if (!name || !sku || !categoryInput || Number.isNaN(price) || price <= 0) {
          errors.push(`Row ${rowNum}: Missing valid name, sku, category, or positive price.`);
          continue;
        }

        const compareAtRaw = (row.compareAtPrice || '').trim();
        const compareAtPrice =
          compareAtRaw && !Number.isNaN(Number(compareAtRaw)) && Number(compareAtRaw) > 0
            ? Number(compareAtRaw)
            : null;

        const stockRaw = Number(row.stock ?? 0);
        const stock = Number.isNaN(stockRaw) || stockRaw < 0 ? 0 : Math.floor(stockRaw);

        const imageUrl = (row.imageUrl || '').trim() || '/images/products/headphones.svg';
        const galleryRaw = (row.gallery || '').trim();
        const gallery = galleryRaw
          ? Array.from(
              new Set(
                galleryRaw
                  .split(/[|;]/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              )
            )
          : [imageUrl];

        const description =
          (row.description || '').trim() || `${name} — curated quality product.`;
        const brand = (row.brand || '').trim() || null;
        const isFeatured = parseBoolCell(row.isFeatured, false);
        const isActive = parseBoolCell(row.isActive, true);

        const catSlug = toSlug(categoryInput) || 'general';
        let category = await prisma.category.findFirst({
          where: {
            OR: [{ slug: catSlug }, { name: categoryInput }],
          },
        });
        if (!category) {
          category = await prisma.category.create({
            data: {
              name: categoryInput,
              slug: catSlug,
              isActive: true,
            },
          });
        }

        const existingBySku = await prisma.product.findUnique({ where: { sku } });
        let slug = toSlug(name) || sku.toLowerCase();
        if (!existingBySku) {
          const slugCollision = await prisma.product.findUnique({ where: { slug } });
          if (slugCollision) {
            slug = `${slug}-${toSlug(sku)}`;
          }
        }

        // Optional variants format: Type:Value:VariantSKU:Price:Stock|...
        const rawVariants = (row.variants || '').trim();
        const parsedVariants = rawVariants
          ? rawVariants
              .split('|')
              .map((entry, idx) => {
                const parts = entry.split(':').map((p) => p.trim());
                if (parts.length < 2) return null;
                const attrKey = parts[0] || 'Option';
                const val = parts[1];
                if (!val) return null;
                const vSku = (parts[2] || `${sku}-V${idx + 1}`).toUpperCase();
                const vPrice =
                  parts[3] && !Number.isNaN(Number(parts[3])) && Number(parts[3]) > 0
                    ? Number(parts[3])
                    : price;
                const vStock =
                  parts[4] && !Number.isNaN(Number(parts[4])) && Number(parts[4]) >= 0
                    ? Math.floor(Number(parts[4]))
                    : stock;
                return {
                  name: val,
                  attributes: { [attrKey]: val },
                  sku: vSku,
                  price: vPrice,
                  stock: vStock,
                };
              })
              .filter((v): v is NonNullable<typeof v> => Boolean(v))
          : [];

        if (existingBySku) {
          await prisma.product.update({
            where: { id: existingBySku.id },
            data: {
              name,
              description,
              price,
              compareAtPrice,
              stock,
              imageUrl,
              gallery,
              brand,
              isFeatured,
              isActive,
              categoryId: category.id,
            },
          });

          for (const v of parsedVariants) {
            await prisma.productVariant.upsert({
              where: { sku: v.sku },
              update: {
                productId: existingBySku.id,
                name: v.name,
                attributes: v.attributes,
                price: v.price,
                stock: v.stock,
              },
              create: {
                productId: existingBySku.id,
                name: v.name,
                attributes: v.attributes,
                sku: v.sku,
                price: v.price,
                stock: v.stock,
              },
            });
          }
          updatedCount++;
        } else {
          await prisma.product.create({
            data: {
              name,
              slug,
              sku,
              description,
              price,
              compareAtPrice,
              stock,
              imageUrl,
              gallery,
              brand,
              isFeatured,
              isActive,
              categoryId: category.id,
              ...(parsedVariants.length > 0
                ? {
                    variants: {
                      create: parsedVariants.map((v) => ({
                        name: v.name,
                        attributes: v.attributes,
                        sku: v.sku,
                        price: v.price,
                        stock: v.stock,
                      })),
                    },
                  }
                : {}),
            },
          });
          createdCount++;
        }
      } catch (err) {
        errors.push(
          `Row ${rowNum} (${row.sku || row.name || 'unknown'}): ${
            err instanceof Error ? err.message : 'Import failed'
          }`
        );
      }
    }

    res.json({
      importedCount: createdCount + updatedCount,
      createdCount,
      updatedCount,
      skippedCount: errors.length,
      errors,
    });
  })
);

router.patch(
  '/products/:id/stock',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { stock } = z.object({ stock: z.number().int().min(0) }).parse(req.body);
    const product = await prisma.product.update({
      where: { id },
      data: { stock },
    });
    res.json({ product: { ...product, price: Number(product.price) } });
  })
);

const bulkProductActionSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
  action: z.enum(['delete', 'activate', 'archive', 'feature', 'unfeature']),
});

router.post(
  '/products/bulk-action',
  asyncHandler(async (req, res) => {
    const { ids, action } = bulkProductActionSchema.parse(req.body);
    const uniqueIds = Array.from(new Set(ids));

    if (action === 'activate') {
      const result = await prisma.product.updateMany({
        where: { id: { in: uniqueIds } },
        data: { isActive: true },
      });
      res.json({
        updatedCount: result.count,
        message: `Activated ${result.count} product(s).`,
      });
      return;
    }

    if (action === 'archive') {
      const result = await prisma.product.updateMany({
        where: { id: { in: uniqueIds } },
        data: { isActive: false },
      });
      res.json({
        updatedCount: result.count,
        message: `Archived ${result.count} product(s).`,
      });
      return;
    }

    if (action === 'feature' || action === 'unfeature') {
      const isFeatured = action === 'feature';
      const result = await prisma.product.updateMany({
        where: { id: { in: uniqueIds } },
        data: { isFeatured },
      });
      res.json({
        updatedCount: result.count,
        message: `${isFeatured ? 'Featured' : 'Unfeatured'} ${result.count} product(s).`,
      });
      return;
    }

    const orderRefs = await prisma.orderItem.findMany({
      where: { productId: { in: uniqueIds } },
      select: { productId: true },
      distinct: ['productId'],
    });
    const referencedIds = new Set(orderRefs.map((r) => r.productId));
    const toArchiveIds = uniqueIds.filter((id) => referencedIds.has(id));
    const toDeleteIds = uniqueIds.filter((id) => !referencedIds.has(id));

    let archivedCount = 0;
    let deletedCount = 0;

    await prisma.$transaction(async (tx) => {
      if (toArchiveIds.length > 0) {
        const resArchive = await tx.product.updateMany({
          where: { id: { in: toArchiveIds } },
          data: { isActive: false },
        });
        archivedCount = resArchive.count;
      }
      if (toDeleteIds.length > 0) {
        const resDelete = await tx.product.deleteMany({
          where: { id: { in: toDeleteIds } },
        });
        deletedCount = resDelete.count;
      }
    });

    const parts: string[] = [];
    if (deletedCount > 0) parts.push(`Deleted ${deletedCount}`);
    if (archivedCount > 0) parts.push(`archived ${archivedCount} with order history`);

    res.json({
      deletedCount,
      archivedCount,
      message: `${parts.join(' and ')} product(s).`,
    });
  })
);

router.delete(
  '/products/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const orderItemCount = await prisma.orderItem.count({ where: { productId: id } });
    if (orderItemCount > 0) {
      const archived = await prisma.product.update({
        where: { id },
        data: { isActive: false },
      });
      res.json({
        archived: true,
        message: 'Product has order history, so it was archived (deactivated) instead of deleted.',
        product: archived,
      });
      return;
    }

    await prisma.product.delete({ where: { id } });
    res.json({ deleted: true });
  })
);

// ---------------- CATEGORIES ----------------
const categorySchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z.string().trim().optional(),
  description: z.string().trim().max(500).optional().nullable(),
  imageUrl: z.string().trim().max(500).optional().nullable(),
  isActive: z.boolean().default(true),
});

router.get(
  '/categories',
  asyncHandler(async (_req, res) => {
    const categories = await prisma.category.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true } } },
    });
    res.json({ categories });
  })
);

router.post(
  '/categories',
  asyncHandler(async (req, res) => {
    const data = categorySchema.parse(req.body);
    const slug = data.slug && data.slug.length > 0 ? toSlug(data.slug) : toSlug(data.name);

    const category = await prisma.category.create({
      data: {
        name: data.name,
        slug,
        description: data.description ?? null,
        imageUrl: data.imageUrl ?? null,
        isActive: data.isActive,
      },
      include: { _count: { select: { products: true } } },
    });
    res.status(201).json({ category });
  })
);

router.put(
  '/categories/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const data = categorySchema.parse(req.body);
    const slug = data.slug && data.slug.length > 0 ? toSlug(data.slug) : toSlug(data.name);

    const category = await prisma.category.update({
      where: { id },
      data: {
        name: data.name,
        slug,
        description: data.description ?? null,
        imageUrl: data.imageUrl ?? null,
        isActive: data.isActive,
      },
      include: { _count: { select: { products: true } } },
    });
    res.json({ category });
  })
);

router.delete(
  '/categories/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const count = await prisma.product.count({ where: { categoryId: id } });
    if (count > 0) {
      throw new HttpError(
        400,
        'Cannot delete category that still has products. Reassign or delete those products first.'
      );
    }
    await prisma.category.delete({ where: { id } });
    res.json({ deleted: true });
  })
);

// ---------------- ORDERS ----------------
router.get(
  '/orders',
  asyncHandler(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const where: Prisma.OrderWhereInput = {};
    if (status && status !== 'ALL') {
      where.status = status as OrderStatus;
    }
    if (search) {
      where.OR = [
        { orderNumber: { contains: search } },
        { shippingName: { contains: search } },
        { user: { email: { contains: search } } },
      ];
    }

    const orders = await prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, email: true } },
        items: true,
      },
    });

    res.json({
      orders: orders.map((o) => ({
        ...o,
        subtotal: Number(o.subtotal),
        discountAmount: Number(o.discountAmount),
        shippingFee: Number(o.shippingFee),
        taxAmount: Number(o.taxAmount),
        total: Number(o.total),
        items: o.items.map((i) => ({
          ...i,
          unitPrice: Number(i.unitPrice),
          lineTotal: Number(i.lineTotal),
        })),
      })),
    });
  })
);

const updateOrderStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  paymentStatus: z.nativeEnum(PaymentStatus).optional(),
});

router.patch(
  '/orders/:id/status',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { status, paymentStatus } = updateOrderStatusSchema.parse(req.body);

    const existing = await prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!existing) {
      throw new HttpError(404, 'Order not found');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (existing.status !== 'CANCELLED' && status === 'CANCELLED') {
        for (const item of existing.items) {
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
      } else if (existing.status === 'CANCELLED' && status !== 'CANCELLED') {
        for (const item of existing.items) {
          if (item.variantId) {
            const variant = await tx.productVariant.findUnique({ where: { id: item.variantId } });
            if (!variant || variant.stock < item.quantity) {
              throw new HttpError(
                400,
                `Cannot reopen order: insufficient stock for ${item.productName}`
              );
            }
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: { decrement: item.quantity } },
            });
          } else {
            const prod = await tx.product.findUnique({ where: { id: item.productId } });
            if (!prod || prod.stock < item.quantity) {
              throw new HttpError(
                400,
                `Cannot reopen order: insufficient stock for ${item.productName}`
              );
            }
            await tx.product.update({
              where: { id: item.productId },
              data: { stock: { decrement: item.quantity } },
            });
          }
        }
      }

      return tx.order.update({
        where: { id },
        data: {
          status,
          ...(paymentStatus ? { paymentStatus } : {}),
        },
        include: {
          user: { select: { id: true, name: true, email: true } },
          items: true,
        },
      });
    });

    res.json({
      order: {
        ...updated,
        subtotal: Number(updated.subtotal),
        discountAmount: Number(updated.discountAmount),
        shippingFee: Number(updated.shippingFee),
        taxAmount: Number(updated.taxAmount),
        total: Number(updated.total),
      },
    });
  })
);

// ---------------- COUPONS ----------------
const couponSchema = z.object({
  code: z.string().trim().min(2).max(50).toUpperCase(),
  description: z.string().trim().max(255).optional().nullable(),
  discountType: z.enum(['PERCENTAGE', 'FIXED']),
  discountValue: z.number().positive(),
  minOrderAmount: z.number().min(0).default(0),
  maxUses: z.number().int().positive().optional().nullable(),
  isActive: z.boolean().default(true),
  expiresAt: z.string().optional().nullable(),
});

router.get(
  '/coupons',
  asyncHandler(async (_req, res) => {
    const coupons = await prisma.coupon.findMany({ orderBy: { createdAt: 'desc' } });
    res.json({
      coupons: coupons.map((c) => ({
        ...c,
        discountValue: Number(c.discountValue),
        minOrderAmount: Number(c.minOrderAmount),
      })),
    });
  })
);

router.post(
  '/coupons',
  asyncHandler(async (req, res) => {
    const data = couponSchema.parse(req.body);
    const coupon = await prisma.coupon.create({
      data: {
        code: data.code,
        description: data.description ?? null,
        discountType: data.discountType,
        discountValue: data.discountValue,
        minOrderAmount: data.minOrderAmount,
        maxUses: data.maxUses ?? null,
        isActive: data.isActive,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      },
    });
    res.status(201).json({
      coupon: {
        ...coupon,
        discountValue: Number(coupon.discountValue),
        minOrderAmount: Number(coupon.minOrderAmount),
      },
    });
  })
);

router.put(
  '/coupons/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const data = couponSchema.parse(req.body);
    const coupon = await prisma.coupon.update({
      where: { id },
      data: {
        code: data.code,
        description: data.description ?? null,
        discountType: data.discountType,
        discountValue: data.discountValue,
        minOrderAmount: data.minOrderAmount,
        maxUses: data.maxUses ?? null,
        isActive: data.isActive,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      },
    });
    res.json({
      coupon: {
        ...coupon,
        discountValue: Number(coupon.discountValue),
        minOrderAmount: Number(coupon.minOrderAmount),
      },
    });
  })
);

router.delete(
  '/coupons/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    await prisma.coupon.delete({ where: { id } });
    res.json({ deleted: true });
  })
);

// ---------------- USERS / CUSTOMERS ----------------
router.get(
  '/users',
  asyncHandler(async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const where: Prisma.UserWhereInput = search
      ? {
          OR: [{ name: { contains: search } }, { email: { contains: search } }],
        }
      : {};

    const users = await prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        city: true,
        country: true,
        isActive: true,
        createdAt: true,
        orders: {
          where: { status: { not: 'CANCELLED' } },
          select: { total: true },
        },
        _count: { select: { orders: true } },
      },
    });

    res.json({
      users: users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        phone: u.phone,
        city: u.city,
        country: u.country,
        isActive: u.isActive,
        createdAt: u.createdAt,
        orderCount: u._count.orders,
        totalSpent: Number(
          u.orders.reduce((sum, o) => sum + Number(o.total), 0).toFixed(2)
        ),
      })),
    });
  })
);

router.patch(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const data = z
      .object({
        isActive: z.boolean().optional(),
        role: z.enum(['CUSTOMER', 'ADMIN']).optional(),
      })
      .parse(req.body);

    if (id === req.user!.id && (data.isActive === false || data.role === 'CUSTOMER')) {
      throw new HttpError(400, 'You cannot deactivate or demote your own admin account');
    }

    const updated = await prisma.user.update({
      where: { id },
      data,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
      },
    });

    res.json({ user: updated });
  })
);

// ---------------- STORE SETTINGS ----------------
router.get(
  '/settings',
  asyncHandler(async (_req, res) => {
    const settings = await prisma.storeSetting.upsert({
      where: { id: 1 },
      update: {},
      create: { id: 1 },
    });
    res.json({
      settings: {
        ...settings,
        taxRatePercent: Number(settings.taxRatePercent),
        flatShippingFee: Number(settings.flatShippingFee),
        freeShippingThreshold: Number(settings.freeShippingThreshold),
      },
    });
  })
);

const settingsSchema = z.object({
  storeName: z.string().trim().min(2).max(120),
  storeTagline: z.string().trim().min(2).max(255),
  supportEmail: z.string().trim().email(),
  currencySymbol: z.string().trim().min(1).max(10),
  taxRatePercent: z.number().min(0).max(50),
  flatShippingFee: z.number().min(0),
  freeShippingThreshold: z.number().min(0),
});

router.put(
  '/settings',
  asyncHandler(async (req, res) => {
    const data = settingsSchema.parse(req.body);
    const settings = await prisma.storeSetting.upsert({
      where: { id: 1 },
      update: data,
      create: { id: 1, ...data },
    });
    res.json({
      settings: {
        ...settings,
        taxRatePercent: Number(settings.taxRatePercent),
        flatShippingFee: Number(settings.flatShippingFee),
        freeShippingThreshold: Number(settings.freeShippingThreshold),
      },
    });
  })
);

// ---------------- VARIATION ATTRIBUTES & VARIANTS ----------------
const variationAttributeSchema = z.object({
  name: z.string().trim().min(1).max(80),
  values: z.array(z.string().trim().min(1)).min(1),
});

router.get(
  '/variations/attributes',
  asyncHandler(async (_req, res) => {
    const attributes = await prisma.variationAttribute.findMany({
      orderBy: { name: 'asc' },
    });
    res.json({ attributes });
  })
);

router.post(
  '/variations/attributes',
  asyncHandler(async (req, res) => {
    const data = variationAttributeSchema.parse(req.body);
    const attribute = await prisma.variationAttribute.create({
      data: {
        name: data.name,
        values: Array.from(new Set(data.values)),
      },
    });
    res.status(201).json({ attribute });
  })
);

router.put(
  '/variations/attributes/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const data = variationAttributeSchema.parse(req.body);
    const attribute = await prisma.variationAttribute.update({
      where: { id },
      data: {
        name: data.name,
        values: Array.from(new Set(data.values)),
      },
    });
    res.json({ attribute });
  })
);

router.delete(
  '/variations/attributes/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    await prisma.variationAttribute.delete({ where: { id } });
    res.json({ deleted: true });
  })
);

router.post(
  '/products/:productId/variants',
  asyncHandler(async (req, res) => {
    const productId = Number(req.params.productId);
    const data = variantInputSchema.parse(req.body);
    const variant = await prisma.productVariant.create({
      data: {
        productId,
        name: data.name,
        attributes: data.attributes ?? Prisma.JsonNull,
        sku: data.sku.toUpperCase(),
        price: data.price,
        compareAtPrice: data.compareAtPrice ?? null,
        stock: data.stock,
        imageUrl: data.imageUrl ?? null,
        gallery: data.gallery && data.gallery.length > 0 ? data.gallery : Prisma.JsonNull,
        isActive: data.isActive,
      },
    });
    res.status(201).json({
      variant: {
        ...variant,
        price: Number(variant.price),
        compareAtPrice: variant.compareAtPrice ? Number(variant.compareAtPrice) : null,
      },
    });
  })
);

router.put(
  '/variants/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const data = variantInputSchema.parse(req.body);
    const variant = await prisma.productVariant.update({
      where: { id },
      data: {
        name: data.name,
        attributes: data.attributes ?? Prisma.JsonNull,
        sku: data.sku.toUpperCase(),
        price: data.price,
        compareAtPrice: data.compareAtPrice ?? null,
        stock: data.stock,
        imageUrl: data.imageUrl ?? null,
        gallery: data.gallery && data.gallery.length > 0 ? data.gallery : Prisma.JsonNull,
        isActive: data.isActive,
      },
    });
    res.json({
      variant: {
        ...variant,
        price: Number(variant.price),
        compareAtPrice: variant.compareAtPrice ? Number(variant.compareAtPrice) : null,
      },
    });
  })
);

router.delete(
  '/variants/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    await prisma.productVariant.delete({ where: { id } });
    res.json({ deleted: true });
  })
);

export default router;

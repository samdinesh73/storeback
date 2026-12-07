import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const setting = await prisma.storeSetting.upsert({
      where: { id: 1 },
      update: {},
      create: { id: 1 },
    });

    res.json({
      settings: {
        ...setting,
        taxRatePercent: Number(setting.taxRatePercent),
        flatShippingFee: Number(setting.flatShippingFee),
        freeShippingThreshold: Number(setting.freeShippingThreshold),
      },
    });
  })
);

export default router;

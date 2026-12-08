import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const adminHash = await bcrypt.hash('Admin@123', 10);
  const customerHash = await bcrypt.hash('Customer@123', 10);

  await prisma.storeSetting.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      storeName: 'Veloce Store',
      storeTagline: 'Curated essentials for modern living',
      supportEmail: 'support@velocestore.local',
      currencySymbol: '₹',
      taxRatePercent: 8.0,
      flatShippingFee: 12.0,
      freeShippingThreshold: 150.0,
    },
  });

  const admin = await prisma.user.upsert({
    where: { email: 'admin@store.local' },
    update: {},
    create: {
      name: 'Store Administrator',
      email: 'admin@store.local',
      passwordHash: adminHash,
      role: 'ADMIN',
      phone: '+1 555 010 0001',
      city: 'San Francisco',
      country: 'United States',
    },
  });

  const customer = await prisma.user.upsert({
    where: { email: 'customer@store.local' },
    update: {},
    create: {
      name: 'Aarav Patel',
      email: 'customer@store.local',
      passwordHash: customerHash,
      role: 'CUSTOMER',
      phone: '+1 555 014 8821',
      address: '420 Market Street, Apt 8B',
      city: 'San Francisco',
      state: 'CA',
      postalCode: '94105',
      country: 'United States',
    },
  });

  const categoriesData = [
    {
      name: 'Audio & Tech',
      slug: 'audio-tech',
      description: 'Wireless acoustics, tactile keyboards, and precision everyday tech.',
      imageUrl: '/images/products/headphones.svg',
    },
    {
      name: 'Workspace',
      slug: 'workspace',
      description: 'Architectural lighting and focused desk essentials.',
      imageUrl: '/images/products/desk-lamp.svg',
    },
    {
      name: 'Carry & Leather',
      slug: 'carry-leather',
      description: 'Vegetable-tanned leather goods built for daily transit.',
      imageUrl: '/images/products/tote-bag.svg',
    },
    {
      name: 'Kitchen & Living',
      slug: 'kitchen-living',
      description: 'Pour-over vessels, glassware, and tactile home pieces.',
      imageUrl: '/images/products/kettle.svg',
    },
  ];

  const categories: Record<string, number> = {};
  for (const cat of categoriesData) {
    const record = await prisma.category.upsert({
      where: { slug: cat.slug },
      update: cat,
      create: cat,
    });
    categories[cat.slug] = record.id;
  }

  const productsData = [
    {
      name: 'Studio ANC Wireless Headphones',
      slug: 'studio-anc-wireless-headphones',
      sku: 'AUD-101',
      description:
        'Closed-back acoustic headphones with 40mm beryllium drivers, hybrid active noise cancellation, and 45-hour battery endurance wrapped in breathable lambskin cushions.',
      price: 249.0,
      compareAtPrice: 299.0,
      stock: 24,
      imageUrl: '/images/products/headphones.svg',
      gallery: ['/images/products/headphones.svg'],
      brand: 'Klangwerk',
      isFeatured: true,
      categoryId: categories['audio-tech'],
    },
    {
      name: 'Chronos Titanium Smartwatch',
      slug: 'chronos-titanium-smartwatch',
      sku: 'AUD-102',
      description:
        'Sapphire-crystal fitness and notification timepiece machined from Grade 5 titanium with 14-day battery autonomy and dual-band GPS.',
      price: 329.0,
      compareAtPrice: 379.0,
      stock: 15,
      imageUrl: '/images/products/smartwatch.svg',
      gallery: ['/images/products/smartwatch.svg'],
      brand: 'Veloce Lab',
      isFeatured: true,
      categoryId: categories['audio-tech'],
    },
    {
      name: 'Tactile 75% Mechanical Keyboard',
      slug: 'tactile-75-mechanical-keyboard',
      sku: 'WRK-201',
      description:
        'Gasket-mounted anodized aluminum mechanical keyboard with hot-swappable tactile switches, PBT dye-sub keycaps, and tri-mode wireless connectivity.',
      price: 169.0,
      compareAtPrice: 195.0,
      stock: 18,
      imageUrl: '/images/products/keyboard.svg',
      gallery: ['/images/products/keyboard.svg'],
      brand: 'Keycraft',
      isFeatured: true,
      categoryId: categories['workspace'],
    },
    {
      name: 'Monolith Wireless Bookshelf Speaker',
      slug: 'monolith-wireless-bookshelf-speaker',
      sku: 'AUD-103',
      description:
        'Room-filling acoustic speaker engineered with dual neodymium woofers, silk-dome tweeter, and lossless Wi-Fi + Bluetooth streaming.',
      price: 199.0,
      compareAtPrice: null,
      stock: 9,
      imageUrl: '/images/products/speaker.svg',
      gallery: ['/images/products/speaker.svg'],
      brand: 'Klangwerk',
      isFeatured: false,
      categoryId: categories['audio-tech'],
    },
    {
      name: 'Atelier Full-Grain Leather Tote',
      slug: 'atelier-full-grain-leather-tote',
      sku: 'CAR-301',
      description:
        'Hand-stitched vegetable-tanned leather work tote with padded 16-inch laptop sleeve, solid brass hardware, and interior zip organizer.',
      price: 215.0,
      compareAtPrice: 250.0,
      stock: 12,
      imageUrl: '/images/products/tote-bag.svg',
      gallery: ['/images/products/tote-bag.svg'],
      brand: 'Atelier Nord',
      isFeatured: true,
      categoryId: categories['carry-leather'],
    },
    {
      name: 'Stahl Gooseneck Pour-Over Kettle',
      slug: 'stahl-gooseneck-pour-over-kettle',
      sku: 'KIT-401',
      description:
        'Precision variable-temperature electric gooseneck kettle with walnut counterweight handle and built-in brew stopwatch.',
      price: 135.0,
      compareAtPrice: 155.0,
      stock: 22,
      imageUrl: '/images/products/kettle.svg',
      gallery: ['/images/products/kettle.svg'],
      brand: 'Morningside',
      isFeatured: false,
      categoryId: categories['kitchen-living'],
    },
    {
      name: 'Helios Brass & Matte Desk Lamp',
      slug: 'helios-brass-matte-desk-lamp',
      sku: 'WRK-202',
      description:
        'High-CRI 97+ architectural task lamp with stepless warm-to-daylight rotary dimmer and counterbalanced spun-brass shade.',
      price: 145.0,
      compareAtPrice: null,
      stock: 7,
      imageUrl: '/images/products/desk-lamp.svg',
      gallery: ['/images/products/desk-lamp.svg'],
      brand: 'Lumen Studio',
      isFeatured: false,
      categoryId: categories['workspace'],
    },
    {
      name: 'Ceramic-Lined Insulated Tumbler',
      slug: 'ceramic-lined-insulated-tumbler',
      sku: 'KIT-402',
      description:
        '12oz double-wall stainless steel coffee tumbler coated internally with true ceramic glaze to preserve aroma without metallic aftertaste.',
      price: 38.0,
      compareAtPrice: 45.0,
      stock: 46,
      imageUrl: '/images/products/tumbler.svg',
      gallery: ['/images/products/tumbler.svg'],
      brand: 'Morningside',
      isFeatured: false,
      categoryId: categories['kitchen-living'],
    },
  ];

  const createdProducts: Record<string, number> = {};
  for (const prod of productsData) {
    const record = await prisma.product.upsert({
      where: { slug: prod.slug },
      update: prod,
      create: prod,
    });
    createdProducts[prod.slug] = record.id;
  }

  await prisma.coupon.upsert({
    where: { code: 'WELCOME10' },
    update: {},
    create: {
      code: 'WELCOME10',
      description: '10% off orders over ₹50',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      minOrderAmount: 50,
      maxUses: 500,
      isActive: true,
    },
  });

  await prisma.coupon.upsert({
    where: { code: 'SAVE25' },
    update: {},
    create: {
      code: 'SAVE25',
      description: '₹25 flat off orders over ₹150',
      discountType: 'FIXED',
      discountValue: 25,
      minOrderAmount: 150,
      maxUses: 200,
      isActive: true,
    },
  });

  const existingOrder = await prisma.order.findUnique({
    where: { orderNumber: 'ORD-20261201-DEMO1' },
  });

  if (!existingOrder) {
    await prisma.order.create({
      data: {
        orderNumber: 'ORD-20261201-DEMO1',
        userId: customer.id,
        status: 'DELIVERED',
        paymentStatus: 'PAID',
        paymentMethod: 'CARD_SIMULATED',
        subtotal: 287.0,
        discountAmount: 28.7,
        shippingFee: 0,
        taxAmount: 20.66,
        total: 278.96,
        couponCode: 'WELCOME10',
        shippingName: customer.name,
        shippingPhone: customer.phone ?? '+1 555 014 8821',
        shippingAddress: customer.address ?? '420 Market Street, Apt 8B',
        shippingCity: customer.city ?? 'San Francisco',
        shippingState: customer.state ?? 'CA',
        shippingPostal: customer.postalCode ?? '94105',
        shippingCountry: customer.country ?? 'United States',
        items: {
          create: [
            {
              productId: createdProducts['studio-anc-wireless-headphones'],
              productName: 'Studio ANC Wireless Headphones',
              productImage: '/images/products/headphones.svg',
              unitPrice: 249.0,
              quantity: 1,
              lineTotal: 249.0,
            },
            {
              productId: createdProducts['ceramic-lined-insulated-tumbler'],
              productName: 'Ceramic-Lined Insulated Tumbler',
              productImage: '/images/products/tumbler.svg',
              unitPrice: 38.0,
              quantity: 1,
              lineTotal: 38.0,
            },
          ],
        },
      },
    });
  }

  await prisma.review.upsert({
    where: {
      userId_productId: {
        userId: customer.id,
        productId: createdProducts['studio-anc-wireless-headphones'],
      },
    },
    update: {},
    create: {
      userId: customer.id,
      productId: createdProducts['studio-anc-wireless-headphones'],
      rating: 5,
      comment: 'Crisp soundstage and remarkably comfortable for all-day studio sessions.',
    },
  });

  console.log(`Seeded store data cleanly. Admin: ${admin.email}, Customer: ${customer.email}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

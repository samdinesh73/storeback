import app from './app';
import { env } from './config/env';
import { prisma } from './lib/prisma';

async function start() {
  try {
    await prisma.$connect();
    console.log('Connected to MySQL via Prisma');
  } catch (err) {
    console.warn(
      'Warning: Could not connect to MySQL on startup. Check DATABASE_URL in backend/.env and ensure MySQL is running.',
      err instanceof Error ? err.message : err
    );
  }

  app.listen(env.port, () => {
    console.log(`Backend API running at http://localhost:${env.port}`);
  });
}

start();

import { PrismaClient } from '@prisma/client';
import { ensureSeedData } from '../src/db/seed';

const prisma = new PrismaClient();

ensureSeedData(prisma)
  .then(async () => {
    console.log('Seed completed.');
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });

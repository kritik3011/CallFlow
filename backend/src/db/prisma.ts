import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as { prismaClient?: PrismaClient };

function createClient(url?: string): PrismaClient {
  return new PrismaClient({
    ...(url ? { datasources: { db: { url } } } : {}),
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });
}

let activeClient: PrismaClient = globalForPrisma.prismaClient ?? createClient();
if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prismaClient = activeClient;
}

export function setPrismaDatabaseUrl(url: string): void {
  process.env.DATABASE_URL = url;
  const oldClient = activeClient;
  activeClient = createClient(url);
  if (process.env.NODE_ENV !== 'production') {
    globalForPrisma.prismaClient = activeClient;
  }
  void oldClient.$disconnect().catch(() => {});
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const value = (activeClient as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof value === 'function' ? value.bind(activeClient) : value;
  },
});

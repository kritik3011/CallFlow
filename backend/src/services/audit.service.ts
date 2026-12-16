import type { Request } from 'express';
import { prisma } from '../db/prisma';

export interface AuditLogInput {
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  status?: 'SUCCESS' | 'DENIED' | 'FAILED';
  ipAddress?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown> | null;
}

/**
 * Persists an immutable audit trail entry without failing the caller's request
 * if audit logging encounters a transient error.
 */
export async function recordAuditLog(input: AuditLogInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: input.actorId ?? null,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        status: input.status ?? 'SUCCESS',
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        details: (input.details ?? undefined) as any,
      },
    });
  } catch {
    // Non-blocking audit logging
  }
}

export function extractRequestMeta(req: Pick<Request, 'ip' | 'headers'>): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const ipAddress = req.ip || null;
  const userAgentHeader = req.headers['user-agent'];
  const userAgent = typeof userAgentHeader === 'string' ? userAgentHeader.slice(0, 500) : null;
  return { ipAddress, userAgent };
}

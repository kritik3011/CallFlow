import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt, { SignOptions } from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { recordAuditLog } from './audit.service';
import { getDashboardRouteForRole, resolveUserPermissions } from './rbac.service';

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseDurationMs(expr: string, fallbackMs: number): number {
  const match = expr.match(/^(\d+)([smhd])$/);
  if (!match) return fallbackMs;
  const val = Number(match[1]);
  const unit = match[2];
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return val * (multipliers[unit] ?? 1000);
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export async function issueSessionTokens(
  user: { id: string; email: string; role: UserRole },
  meta: { userAgent?: string; ipAddress?: string }
): Promise<TokenPair> {
  const accessToken = jwt.sign(
    { sub: user.id, email: user.email, role: user.role, type: 'access' },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN } as SignOptions
  );

  const refreshToken = crypto.randomBytes(48).toString('hex');
  const refreshTokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + parseDurationMs(env.JWT_REFRESH_EXPIRES_IN, 7 * 86400_000));

  await prisma.userSession.create({
    data: {
      userId: user.id,
      refreshTokenHash,
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress,
      expiresAt,
    },
  });

  return {
    accessToken,
    refreshToken,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
  };
}

export async function loginWithPassword(
  email: string,
  password: string,
  meta: { userAgent?: string; ipAddress?: string }
) {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user) {
    await recordAuditLog({
      actorId: null,
      action: 'LOGIN_FAILED',
      resourceType: 'AUTH',
      status: 'FAILED',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      details: { email: normalizedEmail, reason: 'USER_NOT_FOUND' },
    });
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }
  if (!user.isActive) {
    await recordAuditLog({
      actorId: user.id,
      action: 'LOGIN_FAILED',
      resourceType: 'AUTH',
      resourceId: user.id,
      status: 'DENIED',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      details: { email: normalizedEmail, reason: 'ACCOUNT_INACTIVE' },
    });
    throw new AppError('Your account has been deactivated by an administrator', 403, 'ACCOUNT_INACTIVE');
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    await recordAuditLog({
      actorId: user.id,
      action: 'LOGIN_FAILED',
      resourceType: 'AUTH',
      resourceId: user.id,
      status: 'FAILED',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      details: { email: normalizedEmail, reason: 'INVALID_PASSWORD' },
    });
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });

  const [tokens, permissions] = await Promise.all([
    issueSessionTokens(user, meta),
    resolveUserPermissions(user.id, user.role, user.isSuperAdmin, user.canViewAllLeads),
  ]);

  await recordAuditLog({
    actorId: user.id,
    action: 'LOGIN_SUCCESS',
    resourceType: 'AUTH',
    resourceId: user.id,
    status: 'SUCCESS',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    details: { role: user.role, isSuperAdmin: user.isSuperAdmin },
  });

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      phone: user.phone,
      canViewAllLeads: user.canViewAllLeads,
      isSuperAdmin: user.isSuperAdmin,
      managerId: user.managerId,
      dailyCallTarget: user.dailyCallTarget,
      monthlyConversionTarget: user.monthlyConversionTarget,
      darkMode: user.darkMode,
      permissions,
      dashboardRoute: getDashboardRouteForRole(user.role),
    },
    ...tokens,
  };
}

export async function refreshSession(
  refreshToken: string,
  meta: { userAgent?: string; ipAddress?: string }
) {
  const tokenHash = hashToken(refreshToken);
  const session = await prisma.userSession.findUnique({
    where: { refreshTokenHash: tokenHash },
    include: { user: true },
  });

  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    throw new AppError('Session expired or revoked. Please log in again.', 401, 'SESSION_EXPIRED');
  }

  if (!session.user.isActive) {
    throw new AppError('User account is inactive', 403, 'ACCOUNT_INACTIVE');
  }

  // Rotate refresh token atomically
  await prisma.userSession.update({
    where: { id: session.id },
    data: { revokedAt: new Date() },
  });

  const [tokens, permissions] = await Promise.all([
    issueSessionTokens(session.user, meta),
    resolveUserPermissions(
      session.user.id,
      session.user.role,
      session.user.isSuperAdmin,
      session.user.canViewAllLeads,
    ),
  ]);

  return {
    user: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: session.user.role,
      phone: session.user.phone,
      canViewAllLeads: session.user.canViewAllLeads,
      isSuperAdmin: session.user.isSuperAdmin,
      managerId: session.user.managerId,
      dailyCallTarget: session.user.dailyCallTarget,
      monthlyConversionTarget: session.user.monthlyConversionTarget,
      darkMode: session.user.darkMode,
      permissions,
      dashboardRoute: getDashboardRouteForRole(session.user.role),
    },
    ...tokens,
  };
}

export async function revokeSession(refreshToken?: string, userId?: string): Promise<void> {
  if (refreshToken) {
    await prisma.userSession.updateMany({
      where: { refreshTokenHash: hashToken(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return;
  }
  if (userId) {
    await prisma.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

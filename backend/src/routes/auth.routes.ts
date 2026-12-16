import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../db/prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { hashPassword, loginWithPassword, refreshSession, revokeSession } from '../services/auth.service';
import { extractRequestMeta, recordAuditLog } from '../services/audit.service';
import { getDashboardRouteForRole, PERMISSION_KEYS, resolveUserPermissions } from '../services/rbac.service';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const registerSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(100),
  password: z.string().min(6).max(100),
  role: z.nativeEnum(UserRole).optional(),
  phone: z.string().optional(),
  canViewAllLeads: z.boolean().optional(),
  isSuperAdmin: z.boolean().optional(),
  managerId: z.string().uuid().nullable().optional(),
  dailyCallTarget: z.number().int().min(1).max(1000).optional(),
  monthlyConversionTarget: z.number().int().min(0).max(500).optional(),
});

const preferencesSchema = z.object({
  darkMode: z.boolean().optional(),
  name: z.string().min(2).max(100).optional(),
  phone: z.string().nullable().optional(),
});

authRouter.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = loginSchema.parse(req.body);
    const result = await loginWithPassword(body.email, body.password, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = refreshSchema.parse(req.body);
    const result = await refreshSession(body.refreshToken, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
    await revokeSession(refreshToken, refreshToken ? undefined : req.user!.id);
    const meta = extractRequestMeta(req);
    await recordAuditLog({
      actorId: req.user!.id,
      action: 'LOGOUT',
      resourceType: 'AUTH',
      resourceId: req.user!.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        phone: true,
        isActive: true,
        canViewAllLeads: true,
        isSuperAdmin: true,
        managerId: true,
        dailyCallTarget: true,
        monthlyConversionTarget: true,
        lastLoginAt: true,
        darkMode: true,
        createdAt: true,
      },
    });
    if (!user) {
      throw new AppError('Account not found', 404, 'USER_NOT_FOUND');
    }
    const permissions = await resolveUserPermissions(
      user.id,
      user.role,
      user.isSuperAdmin,
      user.canViewAllLeads,
    );
    res.json({
      success: true,
      data: {
        ...user,
        permissions,
        dashboardRoute: getDashboardRouteForRole(user.role),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.patch('/preferences', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = preferencesSchema.parse(req.body);
    const updated = await prisma.user.update({
      where: { id: req.user!.id },
      data: body,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        phone: true,
        canViewAllLeads: true,
        isSuperAdmin: true,
        managerId: true,
        dailyCallTarget: true,
        monthlyConversionTarget: true,
        darkMode: true,
      },
    });
    res.json({
      success: true,
      data: {
        ...updated,
        permissions: req.user!.permissions,
        dashboardRoute: getDashboardRouteForRole(updated.role),
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post(
  '/register',
  requireAuth,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = registerSchema.parse(req.body);
      const targetRole = body.role ?? UserRole.EMPLOYEE;
      if (
        (targetRole === UserRole.CEO || body.isSuperAdmin) &&
        !req.user!.isSuperAdmin &&
        !req.user!.permissions.includes(PERMISSION_KEYS.SUPER_ADMIN)
      ) {
        throw new AppError(
          'Only a Super Admin can create CEO or Super Admin accounts',
          403,
          'SUPER_ADMIN_REQUIRED',
        );
      }
      const email = body.email.trim().toLowerCase();
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        throw new AppError('A user with this email already exists', 409, 'EMAIL_EXISTS');
      }

      const passwordHash = await hashPassword(body.password);
      const created = await prisma.user.create({
        data: {
          email,
          name: body.name.trim(),
          passwordHash,
          role: targetRole,
          phone: body.phone?.trim() || null,
          canViewAllLeads: body.canViewAllLeads ?? false,
          isSuperAdmin: Boolean(body.isSuperAdmin),
          managerId: body.managerId ?? null,
          dailyCallTarget: body.dailyCallTarget ?? 50,
          monthlyConversionTarget: body.monthlyConversionTarget ?? 10,
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          phone: true,
          isActive: true,
          canViewAllLeads: true,
          isSuperAdmin: true,
          managerId: true,
          dailyCallTarget: true,
          monthlyConversionTarget: true,
          createdAt: true,
        },
      });
      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'USER_CREATED',
        resourceType: 'USER',
        resourceId: created.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { role: created.role, email: created.email, isSuperAdmin: created.isSuperAdmin },
      });
      res.status(201).json({ success: true, data: created });
    } catch (err) {
      next(err);
    }
  }
);

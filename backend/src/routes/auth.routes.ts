import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../db/prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { hashPassword, loginWithPassword, refreshSession, revokeSession } from '../services/auth.service';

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
        darkMode: true,
        createdAt: true,
      },
    });
    res.json({ success: true, data: user });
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
        darkMode: true,
      },
    });
    res.json({ success: true, data: updated });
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
          role: body.role ?? UserRole.SALESPERSON,
          phone: body.phone?.trim() || null,
          canViewAllLeads: body.canViewAllLeads ?? false,
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          phone: true,
          isActive: true,
          canViewAllLeads: true,
          createdAt: true,
        },
      });
      res.status(201).json({ success: true, data: created });
    } catch (err) {
      next(err);
    }
  }
);

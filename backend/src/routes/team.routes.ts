import { Router, Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { hashPassword } from '../services/auth.service';
import { disconnectDeviceSocket } from '../services/wsHub';

export const teamRouter = Router();
teamRouter.use(requireAuth);

teamRouter.get('/users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = req.user!.role === UserRole.ADMIN || req.user!.role === UserRole.MANAGER;
    const users = await prisma.user.findMany({
      where: isPrivileged ? undefined : { id: req.user!.id },
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        isActive: true,
        canViewAllLeads: true,
        createdAt: true,
        _count: {
          select: {
            assignedLeads: true,
            callLogs: true,
          },
        },
      },
    });

    res.json({ success: true, data: users });
  } catch (err) {
    next(err);
  }
});

const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(100),
  password: z.string().min(6).max(100),
  role: z.nativeEnum(UserRole).default(UserRole.SALESPERSON),
  phone: z.string().max(24).optional(),
  canViewAllLeads: z.boolean().default(false),
});

teamRouter.post(
  '/users',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = createUserSchema.parse(req.body);
      if (req.user!.role === UserRole.MANAGER && body.role === UserRole.ADMIN) {
        throw new AppError('Managers cannot create Administrator accounts', 403, 'FORBIDDEN');
      }

      const normalizedEmail = body.email.trim().toLowerCase();
      const exists = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (exists) {
        throw new AppError('A user with this email already exists', 409, 'EMAIL_EXISTS');
      }

      const passwordHash = await hashPassword(body.password);
      const user = await prisma.user.create({
        data: {
          email: normalizedEmail,
          name: body.name.trim(),
          passwordHash,
          role: body.role,
          phone: body.phone?.trim() || null,
          canViewAllLeads: body.role === UserRole.SALESPERSON ? false : body.canViewAllLeads,
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          phone: true,
          isActive: true,
          canViewAllLeads: true,
          createdAt: true,
        },
      });

      res.status(201).json({ success: true, data: user });
    } catch (err) {
      next(err);
    }
  }
);

const updateUserSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  role: z.nativeEnum(UserRole).optional(),
  phone: z.string().max(24).nullable().optional(),
  isActive: z.boolean().optional(),
  canViewAllLeads: z.boolean().optional(),
  password: z.string().min(6).max(100).optional(),
});

teamRouter.patch(
  '/users/:id',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = updateUserSchema.parse(req.body);
      const targetId = String(req.params.id);
      const target = await prisma.user.findUnique({ where: { id: targetId } });
      if (!target) {
        throw new AppError('User not found', 404, 'USER_NOT_FOUND');
      }

      if (target.id === req.user!.id && body.isActive === false) {
        throw new AppError('You cannot deactivate your own account', 400, 'CANNOT_SELF_DEACTIVATE');
      }

      if (req.user!.role === UserRole.MANAGER) {
        if (target.role === UserRole.ADMIN || body.role === UserRole.ADMIN) {
          throw new AppError('Managers cannot modify Administrator accounts', 403, 'FORBIDDEN');
        }
      }

      const targetRole = body.role ?? target.role;
      const passwordHash = body.password ? await hashPassword(body.password) : undefined;
      const nextCanViewAll =
        targetRole === UserRole.SALESPERSON
          ? false
          : body.canViewAllLeads !== undefined
            ? body.canViewAllLeads
            : undefined;
      const updated = await prisma.user.update({
        where: { id: targetId },
        data: {
          ...(body.name ? { name: body.name.trim() } : {}),
          ...(body.role ? { role: body.role } : {}),
          ...(body.phone !== undefined ? { phone: body.phone?.trim() || null } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          ...(nextCanViewAll !== undefined ? { canViewAllLeads: nextCanViewAll } : {}),
          ...(passwordHash ? { passwordHash } : {}),
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          phone: true,
          isActive: true,
          canViewAllLeads: true,
          createdAt: true,
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

teamRouter.post(
  '/isolate-all',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await prisma.user.updateMany({
        where: {
          id: { not: req.user!.id },
          role: { not: UserRole.ADMIN },
        },
        data: { canViewAllLeads: false },
      });
      res.json({ success: true, data: { updatedCount: result.count } });
    } catch (err) {
      next(err);
    }
  }
);

const bulkAssignSchema = z.object({
  leadIds: z.array(z.string().uuid()).min(1).max(500),
  assignedToId: z.string().uuid(),
  reason: z.string().max(300).optional(),
});

teamRouter.post(
  '/assign-leads',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bulkAssignSchema.parse(req.body);
      const targetUser = await prisma.user.findUnique({ where: { id: body.assignedToId } });
      if (!targetUser || !targetUser.isActive) {
        throw new AppError('Target salesperson account is missing or inactive', 400, 'INVALID_USER');
      }

      const result = await prisma.$transaction(async (tx) => {
        const updateRes = await tx.lead.updateMany({
          where: { id: { in: body.leadIds } },
          data: { assignedToId: targetUser.id },
        });

        await tx.leadAssignment.createMany({
          data: body.leadIds.map((leadId) => ({
            leadId,
            assignedToId: targetUser.id,
            assignedById: req.user!.id,
            reason: body.reason?.trim() || 'Bulk team assignment',
          })),
        });

        await tx.activityLog.createMany({
          data: body.leadIds.map((leadId) => ({
            leadId,
            userId: req.user!.id,
            actionType: 'LEAD_ASSIGNED',
            title: `Assigned lead to ${targetUser.name}`,
          })),
        });

        return updateRes.count;
      });

      res.json({
        success: true,
        data: { updatedCount: result, assignedTo: { id: targetUser.id, name: targetUser.name } },
      });
    } catch (err) {
      next(err);
    }
  }
);

teamRouter.delete(
  '/users/:id',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetId = String(req.params.id);
      if (targetId === req.user!.id) {
        throw new AppError('You cannot delete your own Administrator account', 400, 'CANNOT_SELF_DELETE');
      }

      const target = await prisma.user.findUnique({
        where: { id: targetId },
        include: { devices: { select: { id: true } } },
      });
      if (!target) {
        throw new AppError('Team member not found', 404, 'USER_NOT_FOUND');
      }

      const reassignToUserId =
        typeof req.query.reassignToUserId === 'string' && req.query.reassignToUserId.trim()
          ? req.query.reassignToUserId.trim()
          : null;

      if (reassignToUserId) {
        if (reassignToUserId === targetId) {
          throw new AppError('Cannot reassign leads to the member being deleted', 400, 'INVALID_REASSIGN');
        }
        const dest = await prisma.user.findUnique({ where: { id: reassignToUserId } });
        if (!dest || !dest.isActive) {
          throw new AppError('Reassignment target user is missing or inactive', 400, 'INVALID_USER');
        }
      }

      for (const dev of target.devices) {
        disconnectDeviceSocket(dev.id, 'Owner account removed');
      }

      const summary = await prisma.$transaction(async (tx) => {
        let reassignedLeads = 0;
        if (reassignToUserId) {
          const moved = await tx.lead.updateMany({
            where: { assignedToId: targetId },
            data: { assignedToId: reassignToUserId },
          });
          reassignedLeads = moved.count;
        }

        await tx.user.delete({ where: { id: targetId } });

        await tx.activityLog.create({
          data: {
            userId: req.user!.id,
            actionType: 'TEAM_MEMBER_DELETED',
            title: `Deleted team member ${target.name} (${target.email})`,
            metadata: { deletedUserId: targetId, reassignedLeads, reassignToUserId },
          },
        });

        return { deletedUserId: targetId, deletedName: target.name, reassignedLeads };
      });

      res.json({ success: true, data: summary });
    } catch (err) {
      next(err);
    }
  }
);

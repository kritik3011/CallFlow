import { Router, Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { hashPassword } from '../services/auth.service';
import { disconnectDeviceSocket } from '../services/wsHub';
import { extractRequestMeta, recordAuditLog } from '../services/audit.service';
import {
  getManagedTeamUserIds,
  hasPermission,
  isEmployeeRole,
  PERMISSION_CATALOG,
  PERMISSION_KEYS,
  requirePermission,
  requireSuperAdmin,
} from '../services/rbac.service';

export const teamRouter = Router();
teamRouter.use(requireAuth);

teamRouter.get('/users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.user!;
    const isBroad =
      user.isSuperAdmin ||
      user.role === UserRole.ADMIN ||
      user.role === UserRole.CEO ||
      hasPermission(user, PERMISSION_KEYS.LEAD_VIEW_ALL);

    let where: any = { id: user.id };
    if (isBroad) {
      where = undefined;
    } else if (user.role === UserRole.MANAGER) {
      const managedIds = await getManagedTeamUserIds(user.id);
      where = { id: { in: managedIds } };
    }

    const users = await prisma.user.findMany({
      where,
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        phone: true,
        isActive: true,
        canViewAllLeads: true,
        isSuperAdmin: true,
        managerId: true,
        dailyCallTarget: true,
        monthlyConversionTarget: true,
        lastLoginAt: true,
        createdAt: true,
        manager: { select: { id: true, name: true } },
        teamMemberships: {
          include: { team: { select: { id: true, name: true } } },
        },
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
  role: z.nativeEnum(UserRole).default(UserRole.EMPLOYEE),
  phone: z.string().max(24).optional(),
  canViewAllLeads: z.boolean().default(false),
  isSuperAdmin: z.boolean().default(false),
  managerId: z.string().uuid().nullable().optional(),
  dailyCallTarget: z.number().int().min(1).max(1000).optional(),
  monthlyConversionTarget: z.number().int().min(0).max(500).optional(),
});

teamRouter.post(
  '/users',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = createUserSchema.parse(req.body);
      const actor = req.user!;
      if (actor.role === UserRole.MANAGER && (body.role === UserRole.ADMIN || body.role === UserRole.CEO)) {
        throw new AppError('Managers cannot create Administrator or CEO accounts', 403, 'FORBIDDEN');
      }
      if (
        (body.role === UserRole.CEO || body.isSuperAdmin) &&
        !actor.isSuperAdmin &&
        !hasPermission(actor, PERMISSION_KEYS.SUPER_ADMIN)
      ) {
        throw new AppError('Only a Super Admin can create CEO or Super Admin accounts', 403, 'SUPER_ADMIN_REQUIRED');
      }

      const normalizedEmail = body.email.trim().toLowerCase();
      const exists = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (exists) {
        throw new AppError('A user with this email already exists', 409, 'EMAIL_EXISTS');
      }

      const effectiveManagerId =
        body.managerId !== undefined
          ? body.managerId
          : actor.role === UserRole.MANAGER && isEmployeeRole(body.role)
            ? actor.id
            : null;

      const passwordHash = await hashPassword(body.password);
      const user = await prisma.user.create({
        data: {
          email: normalizedEmail,
          name: body.name.trim(),
          passwordHash,
          role: body.role,
          phone: body.phone?.trim() || null,
          canViewAllLeads: isEmployeeRole(body.role) ? false : body.canViewAllLeads,
          isSuperAdmin: body.role === UserRole.ADMIN ? Boolean(body.isSuperAdmin) : false,
          managerId: effectiveManagerId,
          dailyCallTarget: body.dailyCallTarget ?? 50,
          monthlyConversionTarget: body.monthlyConversionTarget ?? 10,
        },
        select: {
          id: true,
          name: true,
          email: true,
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

      if (effectiveManagerId && effectiveManagerId !== user.id) {
        await prisma.reportingRelationship.upsert({
          where: {
            supervisorId_subordinateId: {
              supervisorId: effectiveManagerId,
              subordinateId: user.id,
            },
          },
          update: {},
          create: {
            supervisorId: effectiveManagerId,
            subordinateId: user.id,
            relationshipType: 'DIRECT',
          },
        });
      }

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: actor.id,
        action: 'USER_CREATED',
        resourceType: 'USER',
        resourceId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { role: user.role, email: user.email, isSuperAdmin: user.isSuperAdmin },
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
  isSuperAdmin: z.boolean().optional(),
  managerId: z.string().uuid().nullable().optional(),
  dailyCallTarget: z.number().int().min(1).max(1000).optional(),
  monthlyConversionTarget: z.number().int().min(0).max(500).optional(),
  password: z.string().min(6).max(100).optional(),
});

teamRouter.patch(
  '/users/:id',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = updateUserSchema.parse(req.body);
      const targetId = String(req.params.id);
      const actor = req.user!;
      const target = await prisma.user.findUnique({ where: { id: targetId } });
      if (!target) {
        throw new AppError('User not found', 404, 'USER_NOT_FOUND');
      }

      if (target.id === actor.id && body.isActive === false) {
        throw new AppError('You cannot deactivate your own account', 400, 'CANNOT_SELF_DEACTIVATE');
      }

      if (actor.role === UserRole.MANAGER) {
        if (target.role === UserRole.ADMIN || target.role === UserRole.CEO || body.role === UserRole.ADMIN || body.role === UserRole.CEO) {
          throw new AppError('Managers cannot modify Administrator or CEO accounts', 403, 'FORBIDDEN');
        }
        const managedIds = await getManagedTeamUserIds(actor.id);
        if (!actor.canViewAllLeads && !managedIds.includes(targetId)) {
          throw new AppError('Managers can only update members in their own teams', 403, 'FORBIDDEN');
        }
      }

      const actorIsSuperAdmin = actor.isSuperAdmin || hasPermission(actor, PERMISSION_KEYS.SUPER_ADMIN);
      if (
        (body.isSuperAdmin !== undefined || target.isSuperAdmin || target.role === UserRole.CEO || body.role === UserRole.CEO) &&
        !actorIsSuperAdmin
      ) {
        throw new AppError('Only a Super Admin can modify CEO or Super Admin privileges', 403, 'SUPER_ADMIN_REQUIRED');
      }

      const targetRole = body.role ?? target.role;
      const passwordHash = body.password ? await hashPassword(body.password) : undefined;
      const nextCanViewAll =
        isEmployeeRole(targetRole)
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
          ...(body.isSuperAdmin !== undefined ? { isSuperAdmin: targetRole === UserRole.ADMIN ? body.isSuperAdmin : false } : {}),
          ...(body.managerId !== undefined ? { managerId: body.managerId } : {}),
          ...(body.dailyCallTarget !== undefined ? { dailyCallTarget: body.dailyCallTarget } : {}),
          ...(body.monthlyConversionTarget !== undefined ? { monthlyConversionTarget: body.monthlyConversionTarget } : {}),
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
          isSuperAdmin: true,
          managerId: true,
          dailyCallTarget: true,
          monthlyConversionTarget: true,
          createdAt: true,
        },
      });

      if (body.managerId !== undefined) {
        await prisma.reportingRelationship.deleteMany({
          where: { subordinateId: targetId, relationshipType: 'DIRECT' },
        });
        if (body.managerId && body.managerId !== targetId) {
          await prisma.reportingRelationship.upsert({
            where: {
              supervisorId_subordinateId: {
                supervisorId: body.managerId,
                subordinateId: targetId,
              },
            },
            update: {},
            create: {
              supervisorId: body.managerId,
              subordinateId: targetId,
              relationshipType: 'DIRECT',
            },
          });
        }
      }

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: actor.id,
        action: 'USER_UPDATED',
        resourceType: 'USER',
        resourceId: targetId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: {
          updatedFields: Object.keys(body).filter((k) => k !== 'password'),
        },
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

teamRouter.get(
  '/users/:id/permissions',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetId = String(req.params.id);
      const target = await prisma.user.findUnique({
        where: { id: targetId },
        select: { id: true, name: true, role: true, isSuperAdmin: true },
      });
      if (!target) {
        throw new AppError('User not found', 404, 'USER_NOT_FOUND');
      }
      const [rolePermissions, userPermissions] = await Promise.all([
        prisma.rolePermission.findMany({ where: { role: target.role } }),
        prisma.userPermission.findMany({ where: { userId: targetId } }),
      ]);
      res.json({
        success: true,
        data: {
          user: target,
          catalog: PERMISSION_CATALOG,
          rolePermissions,
          userPermissions,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

const userPermissionsPatchSchema = z.object({
  overrides: z.array(
    z.object({
      permissionKey: z.string(),
      allowed: z.boolean().nullable(),
    })
  ),
});

teamRouter.patch(
  '/users/:id/permissions',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetId = String(req.params.id);
      const body = userPermissionsPatchSchema.parse(req.body);
      const actor = req.user!;
      const actorIsSuperAdmin = actor.isSuperAdmin || hasPermission(actor, PERMISSION_KEYS.SUPER_ADMIN);

      for (const item of body.overrides) {
        if (
          (item.permissionKey === PERMISSION_KEYS.SUPER_ADMIN ||
            item.permissionKey === PERMISSION_KEYS.SYSTEM_CONFIG) &&
          !actorIsSuperAdmin
        ) {
          throw new AppError(
            'Only a Super Admin can grant or revoke Super Admin or System Config permissions',
            403,
            'SUPER_ADMIN_REQUIRED',
          );
        }
      }

      await prisma.$transaction(async (tx) => {
        for (const item of body.overrides) {
          if (item.allowed === null) {
            await tx.userPermission.deleteMany({
              where: { userId: targetId, permissionKey: item.permissionKey },
            });
          } else {
            await tx.userPermission.upsert({
              where: {
                userId_permissionKey: { userId: targetId, permissionKey: item.permissionKey },
              },
              update: { allowed: item.allowed },
              create: { userId: targetId, permissionKey: item.permissionKey, allowed: item.allowed },
            });
          }
        }
      });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: actor.id,
        action: 'USER_PERMISSIONS_UPDATED',
        resourceType: 'USER',
        resourceId: targetId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { overrides: body.overrides },
      });

      const updated = await prisma.userPermission.findMany({ where: { userId: targetId } });
      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

teamRouter.get(
  '/role-permissions',
  requireRole(UserRole.ADMIN, UserRole.CEO),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await prisma.rolePermission.findMany();
      res.json({ success: true, data: { catalog: PERMISSION_CATALOG, rolePermissions: rows } });
    } catch (err) {
      next(err);
    }
  }
);

teamRouter.put(
  '/role-permissions',
  requireSuperAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const schema = z.object({
        role: z.nativeEnum(UserRole),
        permissionKey: z.string(),
        allowed: z.boolean(),
      });
      const body = schema.parse(req.body);
      const updated = await prisma.rolePermission.upsert({
        where: { role_permissionKey: { role: body.role, permissionKey: body.permissionKey } },
        update: { allowed: body.allowed },
        create: { role: body.role, permissionKey: body.permissionKey, allowed: body.allowed },
      });
      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'ROLE_PERMISSION_UPDATED',
        resourceType: 'RBAC',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: body,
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
          role: { notIn: [UserRole.ADMIN, UserRole.CEO] },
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
      const actor = req.user!;
      const targetUser = await prisma.user.findUnique({ where: { id: body.assignedToId } });
      if (!targetUser || !targetUser.isActive) {
        throw new AppError('Target salesperson account is missing or inactive', 400, 'INVALID_USER');
      }

      if (actor.role === UserRole.MANAGER && !actor.canViewAllLeads && !actor.isSuperAdmin) {
        const managedIds = await getManagedTeamUserIds(actor.id);
        if (!managedIds.includes(targetUser.id)) {
          throw new AppError('Managers can only assign leads to members of their managed teams', 403, 'TEAM_SCOPE_FORBIDDEN');
        }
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
      if (
        (target.isSuperAdmin || target.role === UserRole.CEO) &&
        !req.user!.isSuperAdmin &&
        !hasPermission(req.user, PERMISSION_KEYS.SUPER_ADMIN)
      ) {
        throw new AppError('Only a Super Admin can delete CEO or Super Admin accounts', 403, 'SUPER_ADMIN_REQUIRED');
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

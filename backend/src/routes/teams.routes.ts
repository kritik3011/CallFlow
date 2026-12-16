import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../db/prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { extractRequestMeta, recordAuditLog } from '../services/audit.service';
import { hasPermission, PERMISSION_KEYS, requirePermission } from '../services/rbac.service';

export const teamsRouter = Router();
teamsRouter.use(requireAuth);

const createTeamSchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(400).optional(),
  managerId: z.string().uuid().nullable().optional(),
  dailyCallTarget: z.number().int().min(1).max(5000).optional(),
  monthlyConversionTarget: z.number().int().min(0).max(2000).optional(),
  memberIds: z.array(z.string().uuid()).optional(),
});

const updateTeamSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  description: z.string().max(400).nullable().optional(),
  managerId: z.string().uuid().nullable().optional(),
  dailyCallTarget: z.number().int().min(1).max(5000).optional(),
  monthlyConversionTarget: z.number().int().min(0).max(2000).optional(),
  isActive: z.boolean().optional(),
});

const teamMembersSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(200),
});

async function assertCanManageTeam(req: Request, teamId: string) {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, name: true, managerId: true },
  });
  if (!team) {
    throw new AppError('Team not found', 404, 'TEAM_NOT_FOUND');
  }
  const user = req.user!;
  const isBroad =
    user.isSuperAdmin ||
    user.role === UserRole.ADMIN ||
    user.role === UserRole.CEO ||
    hasPermission(user, PERMISSION_KEYS.LEAD_VIEW_ALL);
  if (!isBroad && team.managerId !== user.id) {
    throw new AppError('You can only manage teams assigned to you', 403, 'TEAM_SCOPE_FORBIDDEN');
  }
  return team;
}

teamsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.user!;
    const isBroad =
      user.isSuperAdmin ||
      user.role === UserRole.ADMIN ||
      user.role === UserRole.CEO ||
      hasPermission(user, PERMISSION_KEYS.LEAD_VIEW_ALL);

    const where = isBroad
      ? {}
      : user.role === UserRole.MANAGER
        ? { OR: [{ managerId: user.id }, { members: { some: { userId: user.id } } }] }
        : { members: { some: { userId: user.id } } };

    const teams = await prisma.team.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      include: {
        manager: {
          select: { id: true, name: true, email: true, role: true, isActive: true },
        },
        members: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                role: true,
                isActive: true,
                phone: true,
                dailyCallTarget: true,
                monthlyConversionTarget: true,
              },
            },
          },
          orderBy: { joinedAt: 'asc' },
        },
      },
    });

    res.json({ success: true, data: teams });
  } catch (err) {
    next(err);
  }
});

teamsRouter.post(
  '/',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  requirePermission(PERMISSION_KEYS.TEAM_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = createTeamSchema.parse(req.body);
      const user = req.user!;

      const existing = await prisma.team.findUnique({ where: { name: body.name.trim() } });
      if (existing) {
        throw new AppError('A team with this name already exists', 409, 'TEAM_EXISTS');
      }

      // Managers can only create teams managed by themselves unless Admin
      let assignedManagerId = body.managerId ?? null;
      if (user.role === UserRole.MANAGER && !user.isSuperAdmin) {
        assignedManagerId = user.id;
      }

      if (assignedManagerId) {
        const mgr = await prisma.user.findUnique({
          where: { id: assignedManagerId },
          select: { id: true, isActive: true },
        });
        if (!mgr || !mgr.isActive) {
          throw new AppError('Assigned team manager not found or inactive', 400, 'INVALID_MANAGER');
        }
      }

      const uniqueMemberIds = Array.from(new Set(body.memberIds ?? []));

      const created = await prisma.$transaction(async (tx) => {
        const team = await tx.team.create({
          data: {
            name: body.name.trim(),
            description: body.description?.trim() || null,
            managerId: assignedManagerId,
            dailyCallTarget: body.dailyCallTarget ?? 250,
            monthlyConversionTarget: body.monthlyConversionTarget ?? 30,
          },
        });

        if (uniqueMemberIds.length > 0) {
          await tx.teamMember.createMany({
            data: uniqueMemberIds.map((userId) => ({ teamId: team.id, userId })),
            skipDuplicates: true,
          });
          if (assignedManagerId) {
            await tx.user.updateMany({
              where: { id: { in: uniqueMemberIds }, role: { in: [UserRole.EMPLOYEE, UserRole.SALESPERSON] } },
              data: { managerId: assignedManagerId },
            });
            await tx.reportingRelationship.createMany({
              data: uniqueMemberIds
                .filter((id) => id !== assignedManagerId)
                .map((subordinateId) => ({
                  supervisorId: assignedManagerId!,
                  subordinateId,
                  relationshipType: 'TEAM',
                })),
              skipDuplicates: true,
            });
          }
        }

        return tx.team.findUnique({
          where: { id: team.id },
          include: {
            manager: { select: { id: true, name: true, email: true, role: true } },
            members: {
              include: {
                user: { select: { id: true, name: true, email: true, role: true, isActive: true } },
              },
            },
          },
        });
      });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: user.id,
        action: 'TEAM_CREATED',
        resourceType: 'TEAM',
        resourceId: created?.id ?? null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { name: body.name.trim(), managerId: assignedManagerId, memberCount: uniqueMemberIds.length },
      });

      res.status(201).json({ success: true, data: created });
    } catch (err) {
      next(err);
    }
  }
);

teamsRouter.patch(
  '/:id',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  requirePermission(PERMISSION_KEYS.TEAM_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const teamId = String(req.params.id);
      const current = await assertCanManageTeam(req, teamId);
      const body = updateTeamSchema.parse(req.body);
      const user = req.user!;

      if (body.managerId !== undefined && user.role === UserRole.MANAGER && !user.isSuperAdmin && body.managerId !== user.id) {
        throw new AppError('Only an Administrator can reassign a team to another manager', 403, 'FORBIDDEN');
      }

      const updated = await prisma.$transaction(async (tx) => {
        const nextTeam = await tx.team.update({
          where: { id: teamId },
          data: {
            name: body.name?.trim(),
            description: body.description !== undefined ? body.description?.trim() || null : undefined,
            managerId: body.managerId !== undefined ? body.managerId : undefined,
            dailyCallTarget: body.dailyCallTarget,
            monthlyConversionTarget: body.monthlyConversionTarget,
            isActive: body.isActive,
          },
          include: {
            manager: { select: { id: true, name: true, email: true, role: true } },
            members: {
              include: {
                user: { select: { id: true, name: true, email: true, role: true, isActive: true } },
              },
            },
          },
        });

        // Sync reporting link if manager changed
        if (body.managerId && body.managerId !== current.managerId && nextTeam.members.length > 0) {
          const memberIds = nextTeam.members.map((m) => m.userId);
          await tx.user.updateMany({
            where: { id: { in: memberIds }, role: { in: [UserRole.EMPLOYEE, UserRole.SALESPERSON] } },
            data: { managerId: body.managerId },
          });
          await tx.reportingRelationship.createMany({
            data: memberIds
              .filter((id) => id !== body.managerId)
              .map((subordinateId) => ({
                supervisorId: body.managerId!,
                subordinateId,
                relationshipType: 'TEAM',
              })),
            skipDuplicates: true,
          });
        }

        return nextTeam;
      });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: user.id,
        action: 'TEAM_UPDATED',
        resourceType: 'TEAM',
        resourceId: teamId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: body as Record<string, unknown>,
      });

      res.json({ success: true, data: updated });
    } catch (err) {
      next(err);
    }
  }
);

teamsRouter.post(
  '/:id/members',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  requirePermission(PERMISSION_KEYS.TEAM_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const teamId = String(req.params.id);
      const team = await assertCanManageTeam(req, teamId);
      const body = teamMembersSchema.parse(req.body);
      const uniqueIds = Array.from(new Set(body.userIds));

      await prisma.$transaction(async (tx) => {
        await tx.teamMember.createMany({
          data: uniqueIds.map((userId) => ({ teamId, userId })),
          skipDuplicates: true,
        });

        if (team.managerId) {
          await tx.user.updateMany({
            where: {
              id: { in: uniqueIds },
              role: { in: [UserRole.EMPLOYEE, UserRole.SALESPERSON] },
            },
            data: { managerId: team.managerId },
          });
          await tx.reportingRelationship.createMany({
            data: uniqueIds
              .filter((id) => id !== team.managerId)
              .map((subordinateId) => ({
                supervisorId: team.managerId!,
                subordinateId,
                relationshipType: 'TEAM',
              })),
            skipDuplicates: true,
          });
        }
      });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'TEAM_MEMBERS_ADDED',
        resourceType: 'TEAM',
        resourceId: teamId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { userIds: uniqueIds },
      });

      res.json({ success: true, data: { teamId, addedCount: uniqueIds.length } });
    } catch (err) {
      next(err);
    }
  }
);

teamsRouter.delete(
  '/:id/members/:userId',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  requirePermission(PERMISSION_KEYS.TEAM_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const teamId = String(req.params.id);
      const userId = String(req.params.userId);
      await assertCanManageTeam(req, teamId);

      await prisma.teamMember.deleteMany({
        where: { teamId, userId },
      });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'TEAM_MEMBER_REMOVED',
        resourceType: 'TEAM',
        resourceId: teamId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { userId },
      });

      res.json({ success: true, data: { teamId, userId } });
    } catch (err) {
      next(err);
    }
  }
);

teamsRouter.delete(
  '/:id',
  requireRole(UserRole.ADMIN),
  requirePermission(PERMISSION_KEYS.TEAM_MANAGE),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const teamId = String(req.params.id);
      const team = await prisma.team.findUnique({ where: { id: teamId } });
      if (!team) {
        throw new AppError('Team not found', 404, 'TEAM_NOT_FOUND');
      }

      await prisma.team.delete({ where: { id: teamId } });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'TEAM_DELETED',
        resourceType: 'TEAM',
        resourceId: teamId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { name: team.name },
      });

      res.json({ success: true, data: { deletedTeamId: teamId } });
    } catch (err) {
      next(err);
    }
  }
);

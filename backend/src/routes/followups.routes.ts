import { Router, Request, Response, NextFunction } from 'express';
import { FollowUpPriority, FollowUpStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { getAccessibleUserIdsForUser, isEmployeeRole } from '../services/rbac.service';

export const followUpsRouter = Router();
followUpsRouter.use(requireAuth);

async function followUpScope(user: Express.Request['user'], forcePersonal = false): Promise<Prisma.FollowUpWhereInput> {
  if (!user) return {};
  if (forcePersonal || isEmployeeRole(user.role)) return { assignedToId: user.id };
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  if (accessibleIds === null) return {};
  return { assignedToId: { in: accessibleIds } };
}

followUpsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const bucket = typeof req.query.bucket === 'string' ? req.query.bucket.toLowerCase() : 'today';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const assignedToId = typeof req.query.assignedToId === 'string' ? req.query.assignedToId.trim() : '';
    const scopeMine = req.query.scope === 'mine';

    const now = new Date();
    const startToday = new Date(now);
    startToday.setHours(0, 0, 0, 0);
    const endToday = new Date(now);
    endToday.setHours(23, 59, 59, 999);

    const accessibleIds = scopeMine ? [req.user!.id] : await getAccessibleUserIdsForUser(req.user!);
    const resolvedScope = await followUpScope(req.user, scopeMine);
    const canFilterOther =
      !scopeMine &&
      Boolean(assignedToId) &&
      !isEmployeeRole(req.user!.role) &&
      (accessibleIds === null || accessibleIds.includes(assignedToId));

    const baseScope: Prisma.FollowUpWhereInput = {
      ...resolvedScope,
      ...(canFilterOther ? { assignedToId } : {}),
      ...(search
        ? {
            OR: [
              { notes: { contains: search, mode: 'insensitive' } },
              { lead: { name: { contains: search, mode: 'insensitive' } } },
              { lead: { normalizedPhone: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const pendingStatuses = [FollowUpStatus.PENDING, FollowUpStatus.RESCHEDULED, FollowUpStatus.OVERDUE];

    let bucketWhere: Prisma.FollowUpWhereInput = {};
    if (bucket === 'today') {
      bucketWhere = {
        status: { in: pendingStatuses },
        scheduledAt: { gte: startToday, lte: endToday },
      };
    } else if (bucket === 'overdue') {
      bucketWhere = {
        status: { in: pendingStatuses },
        scheduledAt: { lt: startToday },
      };
    } else if (bucket === 'upcoming') {
      bucketWhere = {
        status: { in: pendingStatuses },
        scheduledAt: { gt: endToday },
      };
    } else if (bucket === 'completed') {
      bucketWhere = { status: FollowUpStatus.COMPLETED };
    }

    const [items, todayCount, overdueCount, upcomingCount, completedCount] = await Promise.all([
      prisma.followUp.findMany({
        where: { ...baseScope, ...bucketWhere },
        orderBy: { scheduledAt: bucket === 'completed' ? 'desc' : 'asc' },
        take: 150,
        include: {
          lead: {
            select: {
              id: true,
              name: true,
              normalizedPhone: true,
              status: true,
              lastCallAt: true,
              lastCallOutcome: true,
              course: { select: { id: true, name: true } },
              source: { select: { id: true, name: true } },
            },
          },
          assignedTo: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.followUp.count({
        where: {
          ...followUpScope(req.user),
          status: { in: pendingStatuses },
          scheduledAt: { gte: startToday, lte: endToday },
        },
      }),
      prisma.followUp.count({
        where: {
          ...followUpScope(req.user),
          status: { in: pendingStatuses },
          scheduledAt: { lt: startToday },
        },
      }),
      prisma.followUp.count({
        where: {
          ...followUpScope(req.user),
          status: { in: pendingStatuses },
          scheduledAt: { gt: endToday },
        },
      }),
      prisma.followUp.count({
        where: {
          ...followUpScope(req.user),
          status: FollowUpStatus.COMPLETED,
        },
      }),
    ]);

    res.json({
      success: true,
      data: {
        items,
        counts: {
          today: todayCount,
          overdue: overdueCount,
          upcoming: upcomingCount,
          completed: completedCount,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

followUpsRouter.get('/due-reminders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const now = new Date();
    const soon = new Date(now.getTime() + 15 * 60 * 1000);
    const dueItems = await prisma.followUp.findMany({
      where: {
        assignedToId: req.user!.id,
        status: { in: [FollowUpStatus.PENDING, FollowUpStatus.RESCHEDULED] },
        scheduledAt: { lte: soon },
        reminderNotifiedAt: null,
      },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
      include: {
        lead: { select: { id: true, name: true, normalizedPhone: true } },
      },
    });

    if (dueItems.length > 0) {
      await prisma.followUp.updateMany({
        where: { id: { in: dueItems.map((d) => d.id) } },
        data: { reminderNotifiedAt: now },
      });
    }

    res.json({ success: true, data: dueItems });
  } catch (err) {
    next(err);
  }
});

const createFollowUpSchema = z.object({
  leadId: z.string().uuid(),
  scheduledAt: z.string(),
  priority: z.nativeEnum(FollowUpPriority).default(FollowUpPriority.MEDIUM),
  notes: z.string().max(2000).optional(),
  assignedToId: z.string().uuid().optional(),
});

followUpsRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = createFollowUpSchema.parse(req.body);
    const scheduledAt = new Date(body.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      throw new AppError('Invalid scheduled date/time', 400, 'INVALID_DATE');
    }

    const lead = await prisma.lead.findUnique({ where: { id: body.leadId } });
    if (!lead) {
      throw new AppError('Lead not found', 404, 'LEAD_NOT_FOUND');
    }

    const followUp = await prisma.$transaction(async (tx) => {
      const created = await tx.followUp.create({
        data: {
          leadId: lead.id,
          assignedToId: body.assignedToId ?? lead.assignedToId ?? req.user!.id,
          createdById: req.user!.id,
          scheduledAt,
          priority: body.priority,
          status: FollowUpStatus.PENDING,
          notes: body.notes?.trim() || null,
        },
        include: {
          lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
          assignedTo: { select: { id: true, name: true } },
        },
      });

      await tx.lead.update({
        where: { id: lead.id },
        data: { nextFollowUpAt: scheduledAt },
      });

      await tx.activityLog.create({
        data: {
          leadId: lead.id,
          userId: req.user!.id,
          actionType: 'FOLLOWUP_SCHEDULED',
          title: `Scheduled follow-up for ${scheduledAt.toLocaleString()}`,
          description: body.notes?.trim() || undefined,
        },
      });

      return created;
    });

    res.status(201).json({ success: true, data: followUp });
  } catch (err) {
    next(err);
  }
});

const updateFollowUpSchema = z.object({
  status: z.nativeEnum(FollowUpStatus).optional(),
  scheduledAt: z.string().optional(),
  priority: z.nativeEnum(FollowUpPriority).optional(),
  notes: z.string().max(2000).nullable().optional(),
});

followUpsRouter.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = updateFollowUpSchema.parse(req.body);
    const existing = await prisma.followUp.findUnique({ where: { id: String(req.params.id) } });
    if (!existing) {
      throw new AppError('Follow-up not found', 404, 'NOT_FOUND');
    }

    const accessibleIdsForPatch = await getAccessibleUserIdsForUser(req.user!);
    if (
      accessibleIdsForPatch !== null &&
      (!existing.assignedToId || !accessibleIdsForPatch.includes(existing.assignedToId))
    ) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }

    let nextDate: Date | undefined;
    if (body.scheduledAt) {
      nextDate = new Date(body.scheduledAt);
      if (Number.isNaN(nextDate.getTime())) {
        throw new AppError('Invalid scheduled date/time', 400, 'INVALID_DATE');
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const nextStatus =
        body.status ?? (nextDate ? FollowUpStatus.RESCHEDULED : existing.status);

      const fu = await tx.followUp.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          ...(nextDate ? { scheduledAt: nextDate, reminderNotifiedAt: null } : {}),
          ...(nextStatus === FollowUpStatus.COMPLETED ? { completedAt: new Date() } : {}),
          ...(body.priority ? { priority: body.priority } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
        },
        include: {
          lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
          assignedTo: { select: { id: true, name: true } },
        },
      });

      if (nextDate) {
        await tx.lead.update({
          where: { id: existing.leadId },
          data: { nextFollowUpAt: nextDate },
        });
      }

      await tx.activityLog.create({
        data: {
          leadId: existing.leadId,
          userId: req.user!.id,
          actionType: 'FOLLOWUP_UPDATED',
          title: `Follow-up marked ${nextStatus}`,
          description: body.notes ?? undefined,
        },
      });

      return fu;
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

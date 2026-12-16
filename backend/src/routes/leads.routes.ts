import { Router, Request, Response, NextFunction } from 'express';
import { LeadStatus, Prisma, UserRole } from '@prisma/client';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { normalizeIndianPhone } from '../services/phone.service';
import { broadcastToUserClients } from '../services/wsHub';
import { generateLeadsUpdatesExport } from '../services/leadExport.service';
import { getRecordingPolicy } from '../services/recordingPolicy.service';
import { recordingInclude, serializeRecording } from '../services/recordings.service';
import { getAccessibleUserIdsForUser, hasPermission, isEmployeeRole, PERMISSION_KEYS } from '../services/rbac.service';

export const leadsRouter = Router();
leadsRouter.use(requireAuth);

export async function buildLeadScopeWhere(
  user: Express.Request['user'],
  forcePersonalScope = false
): Promise<Prisma.LeadWhereInput> {
  if (!user) return {};
  if (forcePersonalScope || isEmployeeRole(user.role)) {
    return { assignedToId: user.id };
  }
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  if (accessibleIds === null) return {};
  return { assignedToId: { in: accessibleIds } };
}

async function assertCanAccessLead(user: Express.Request['user'], assignedToId: string | null) {
  if (!user) throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  if (isEmployeeRole(user.role)) {
    if (assignedToId !== user.id) {
      throw new AppError('You do not have permission to access this lead', 403, 'FORBIDDEN');
    }
    return;
  }
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  if (accessibleIds === null) return;
  if (!assignedToId || !accessibleIds.includes(assignedToId)) {
    throw new AppError('You do not have permission to access this lead', 403, 'FORBIDDEN');
  }
}

async function buildLeadQueryOptions(user: Express.Request['user'], query: Request['query']) {
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  const status = typeof query.status === 'string' ? query.status.trim() : '';
  const courseId = typeof query.courseId === 'string' ? query.courseId.trim() : '';
  const sourceId = typeof query.sourceId === 'string' ? query.sourceId.trim() : '';
  const assignedToId = typeof query.assignedToId === 'string' ? query.assignedToId.trim() : '';
  const dateFrom = typeof query.dateFrom === 'string' ? query.dateFrom.trim() : '';
  const dateTo = typeof query.dateTo === 'string' ? query.dateTo.trim() : '';
  const followUpDate = typeof query.followUpDate === 'string' ? query.followUpDate.trim() : '';
  const pendingOnly = query.pendingOnly === 'true';

  const sortByRaw = typeof query.sortBy === 'string' ? query.sortBy : 'createdAt';
  const sortOrder: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

  const allowedSortFields: Record<string, Prisma.LeadOrderByWithRelationInput> = {
    createdAt: { createdAt: sortOrder },
    updatedAt: { updatedAt: sortOrder },
    name: { name: sortOrder },
    status: { status: sortOrder },
    lastCallAt: { lastCallAt: sortOrder },
    nextFollowUpAt: { nextFollowUpAt: sortOrder },
    callCount: { callCount: sortOrder },
  };
  const orderBy = allowedSortFields[sortByRaw] ?? { createdAt: 'desc' };

  const scopeMine = query.scope === 'mine';
  const scopeWhere = await buildLeadScopeWhere(user, scopeMine);
  const accessibleIds = scopeMine ? [user!.id] : await getAccessibleUserIdsForUser(user!);
  const andFilters: Prisma.LeadWhereInput[] = [scopeWhere];

  if (status && Object.values(LeadStatus).includes(status as LeadStatus)) {
    andFilters.push({ status: status as LeadStatus });
  }
  if (courseId) andFilters.push({ courseId });
  if (sourceId) andFilters.push({ sourceId });
  if (!scopeMine && assignedToId && !isEmployeeRole(user!.role)) {
    if (assignedToId === 'UNASSIGNED') {
      if (accessibleIds === null) {
        andFilters.push({ assignedToId: null });
      }
    } else if (assignedToId !== 'ALL') {
      if (accessibleIds === null || accessibleIds.includes(assignedToId)) {
        andFilters.push({ assignedToId });
      }
    }
  }
  if (pendingOnly) {
    andFilters.push({ callCount: 0 });
  }

  if (dateFrom || dateTo) {
    const createdAt: Prisma.DateTimeFilter = {};
    if (dateFrom) {
      const d = new Date(dateFrom);
      if (!Number.isNaN(d.getTime())) {
        d.setHours(0, 0, 0, 0);
        createdAt.gte = d;
      }
    }
    if (dateTo) {
      const d = new Date(dateTo);
      if (!Number.isNaN(d.getTime())) {
        d.setHours(23, 59, 59, 999);
        createdAt.lte = d;
      }
    }
    if (createdAt.gte || createdAt.lte) {
      andFilters.push({ createdAt });
    }
  }

  if (followUpDate) {
    const now = new Date();
    const startToday = new Date(now);
    startToday.setHours(0, 0, 0, 0);
    const endToday = new Date(now);
    endToday.setHours(23, 59, 59, 999);

    if (followUpDate === 'today') {
      andFilters.push({ nextFollowUpAt: { gte: startToday, lte: endToday } });
    } else if (followUpDate === 'overdue') {
      andFilters.push({ nextFollowUpAt: { lt: now } });
    } else if (followUpDate === 'upcoming') {
      andFilters.push({ nextFollowUpAt: { gt: endToday } });
    } else {
      const parsed = new Date(followUpDate);
      if (!Number.isNaN(parsed.getTime())) {
        const s = new Date(parsed);
        s.setHours(0, 0, 0, 0);
        const e = new Date(parsed);
        e.setHours(23, 59, 59, 999);
        andFilters.push({ nextFollowUpAt: { gte: s, lte: e } });
      }
    }
  }

  if (search) {
    andFilters.push({
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { rawPhone: { contains: search, mode: 'insensitive' } },
        { normalizedPhone: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { city: { contains: search, mode: 'insensitive' } },
      ],
    });
  }

  return { where: { AND: andFilters } as Prisma.LeadWhereInput, orderBy };
}

leadsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 20)));
    const { where, orderBy } = await buildLeadQueryOptions(req.user, req.query);

    const [items, total] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          course: { select: { id: true, name: true } },
          source: { select: { id: true, name: true } },
          pipelineStage: { select: { id: true, key: true, name: true, color: true } },
          assignedTo: { select: { id: true, name: true, email: true } },
          tags: { include: { tag: { select: { id: true, name: true, color: true } } } },
        },
      }),
      prisma.lead.count({ where }),
    ]);

    res.json({
      success: true,
      data: {
        items,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scopeMine = req.query.scope === 'mine';
    const scopeWhere = await buildLeadScopeWhere(req.user, scopeMine);
    const accessibleIds = scopeMine ? [req.user!.id] : await getAccessibleUserIdsForUser(req.user!);
    const callScopeWhere: Prisma.CallLogWhereInput =
      accessibleIds === null ? {} : { userId: { in: accessibleIds } };
    const followUpScopeWhere: Prisma.FollowUpWhereInput =
      accessibleIds === null ? {} : { assignedToId: { in: accessibleIds } };

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);

    const [
      totalLeads,
      newLeads,
      pendingCalls,
      interestedLeads,
      convertedLeads,
      unreachableLeads,
      callsToday,
      answeredCallsToday,
      todayTalkAgg,
      followUpsDueToday,
      recentCalls,
      dueFollowUps,
      nextLeadsToCall,
    ] = await Promise.all([
      prisma.lead.count({ where: scopeWhere }),
      prisma.lead.count({ where: { ...scopeWhere, status: LeadStatus.NEW } }),
      prisma.lead.count({ where: { ...scopeWhere, callCount: 0 } }),
      prisma.lead.count({ where: { ...scopeWhere, status: LeadStatus.INTERESTED } }),
      prisma.lead.count({ where: { ...scopeWhere, status: LeadStatus.CONVERTED } }),
      prisma.lead.count({ where: { ...scopeWhere, status: LeadStatus.UNREACHABLE } }),
      prisma.callLog.count({
        where: {
          ...callScopeWhere,
          startedAt: { gte: startOfDay, lte: endOfDay },
        },
      }),
      prisma.callLog.count({
        where: {
          ...callScopeWhere,
          startedAt: { gte: startOfDay, lte: endOfDay },
          OR: [
            { state: 'ANSWERED' },
            { state: 'COMPLETED', durationSeconds: { gt: 0 } },
          ],
        },
      }),
      prisma.callLog.aggregate({
        where: {
          ...callScopeWhere,
          startedAt: { gte: startOfDay, lte: endOfDay },
        },
        _sum: { durationSeconds: true },
      }),
      prisma.followUp.count({
        where: {
          ...followUpScopeWhere,
          status: { in: ['PENDING', 'RESCHEDULED', 'OVERDUE'] },
          scheduledAt: { lte: endOfDay },
        },
      }),
      prisma.callLog.findMany({
        where: callScopeWhere,
        orderBy: { startedAt: 'desc' },
        take: 6,
        include: {
          lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
          device: { select: { id: true, deviceName: true } },
        },
      }),
      prisma.followUp.findMany({
        where: {
          ...followUpScopeWhere,
          status: { in: ['PENDING', 'RESCHEDULED', 'OVERDUE'] },
          scheduledAt: { lte: endOfDay },
        },
        orderBy: { scheduledAt: 'asc' },
        take: 5,
        include: {
          lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
        },
      }),
      prisma.lead.findMany({
        where: { ...scopeWhere, callCount: 0 },
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: {
          course: { select: { id: true, name: true } },
          source: { select: { id: true, name: true } },
        },
      }),
    ]);

    res.json({
      success: true,
      data: {
        totalLeads,
        newLeads,
        pendingCalls,
        callsCompletedToday: callsToday,
        answeredCallsToday,
        totalTalkTimeTodaySeconds: todayTalkAgg._sum.durationSeconds ?? 0,
        interestedProspects: interestedLeads,
        followUpsDueToday,
        convertedLeads,
        unreachableLeads,
        recentCalls,
        dueFollowUps,
        nextLeadsToCall,
      },
    });
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const { where, orderBy } = await buildLeadQueryOptions(req.user, req.query);
    const result = await generateLeadsUpdatesExport(where, format, orderBy);

    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.buffer);
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/catalogs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const accessibleIds = await getAccessibleUserIdsForUser(req.user!);
    const hasBroadScope = accessibleIds === null;

    const [courses, sources, stages, users, tags] = await Promise.all([
      prisma.course.findMany({
        where: {
          isActive: true,
          ...(accessibleIds !== null ? { leads: { some: { assignedToId: { in: accessibleIds } } } } : {}),
        },
        orderBy: { name: 'asc' },
      }),
      prisma.leadSource.findMany({
        where: {
          isActive: true,
          ...(accessibleIds !== null ? { leads: { some: { assignedToId: { in: accessibleIds } } } } : {}),
        },
        orderBy: { name: 'asc' },
      }),
      prisma.pipelineStage.findMany({ orderBy: { sortOrder: 'asc' } }),
      prisma.user.findMany({
        where: accessibleIds === null ? { isActive: true } : { id: { in: accessibleIds }, isActive: true },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { name: 'asc' },
      }),
      prisma.tag.findMany({
        where: !hasBroadScope ? { leads: { some: { lead: { assignedToId: req.user!.id } } } } : undefined,
        orderBy: { name: 'asc' },
      }),
    ]);

    res.json({
      success: true,
      data: { courses, sources, stages, users, tags },
    });
  } catch (err) {
    next(err);
  }
});

const createTagSchema = z.object({
  name: z.string().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

leadsRouter.post('/tags', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = createTagSchema.parse(req.body);
    const tag = await prisma.tag.upsert({
      where: { name: body.name.trim() },
      update: body.color ? { color: body.color } : {},
      create: { name: body.name.trim(), color: body.color ?? '#6366f1' },
    });
    res.status(201).json({ success: true, data: tag });
  } catch (err) {
    next(err);
  }
});

const createLeadSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(8).max(24),
  email: z.string().email().optional().or(z.literal('')),
  city: z.string().max(80).optional(),
  courseName: z.string().max(120).optional(),
  sourceName: z.string().max(120).optional(),
  notes: z.string().max(2000).optional(),
});

leadsRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = createLeadSchema.parse(req.body);
    const phoneRes = normalizeIndianPhone(body.phone);
    if (!phoneRes.isValid || !phoneRes.normalized) {
      throw new AppError(phoneRes.error || 'Invalid Indian mobile number', 400, 'INVALID_PHONE');
    }

    const existing = await prisma.lead.findFirst({
      where: {
        normalizedPhone: phoneRes.normalized,
        assignedToId: req.user!.id,
      },
      select: { id: true, name: true },
    });
    if (existing) {
      throw new AppError(
        `A lead with this phone number already exists in your sheet (${existing.name})`,
        409,
        'DUPLICATE_PHONE'
      );
    }

    const lead = await prisma.$transaction(async (tx) => {
      const defaultStage = await tx.pipelineStage.findFirst({ where: { key: 'NEW_LEAD' } });

      let courseId: string | null = null;
      if (body.courseName?.trim()) {
        const c = await tx.course.upsert({
          where: { name: body.courseName.trim() },
          update: {},
          create: { name: body.courseName.trim() },
        });
        courseId = c.id;
      }

      let sourceId: string | null = null;
      if (body.sourceName?.trim()) {
        const s = await tx.leadSource.upsert({
          where: { name: body.sourceName.trim() },
          update: {},
          create: { name: body.sourceName.trim() },
        });
        sourceId = s.id;
      }

      const created = await tx.lead.create({
        data: {
          name: body.name.trim(),
          rawPhone: body.phone.trim(),
          normalizedPhone: phoneRes.normalized!,
          email: body.email?.trim() || null,
          city: body.city?.trim() || null,
          notes: body.notes?.trim() || null,
          status: LeadStatus.NEW,
          pipelineStageId: defaultStage?.id ?? null,
          courseId,
          sourceId,
          assignedToId: req.user!.id,
          createdById: req.user!.id,
        },
        include: {
          course: { select: { id: true, name: true } },
          source: { select: { id: true, name: true } },
          pipelineStage: { select: { id: true, key: true, name: true, color: true } },
        },
      });

      await tx.activityLog.create({
        data: {
          leadId: created.id,
          userId: req.user!.id,
          actionType: 'LEAD_CREATED',
          title: `Created lead ${created.name}`,
        },
      });

      return created;
    });

    res.status(201).json({ success: true, data: lead });
  } catch (err) {
    next(err);
  }
});

leadsRouter.delete(
  '/all',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawAssignee =
        typeof req.query.assignedToId === 'string'
          ? req.query.assignedToId.trim()
          : typeof req.body?.assignedToId === 'string'
            ? req.body.assignedToId.trim()
            : '';

      let targetUser: { id: string; name: string } | null = null;
      let scope: 'ALL' | 'UNASSIGNED' | 'EMPLOYEE' = 'ALL';
      let scopeLabel = 'all leads across the CRM';

      if (rawAssignee === 'UNASSIGNED') {
        scope = 'UNASSIGNED';
        scopeLabel = 'unassigned leads';
      } else if (rawAssignee && rawAssignee !== 'ALL') {
        targetUser = await prisma.user.findUnique({
          where: { id: rawAssignee },
          select: { id: true, name: true },
        });
        if (!targetUser) {
          throw new AppError('Selected employee not found', 404, 'USER_NOT_FOUND');
        }
        scope = 'EMPLOYEE';
        scopeLabel = `${targetUser.name}'s leads`;
      }

      const deletedCount = await prisma.$transaction(
        async (tx) => {
          if (scope === 'ALL') {
            await tx.autoDialerItem.deleteMany({});
            await tx.callDisposition.deleteMany({});
            await tx.followUp.deleteMany({});
            await tx.leadTag.deleteMany({});
            await tx.leadAssignment.deleteMany({});
            await tx.activityLog.deleteMany({ where: { leadId: { not: null } } });
            const result = await tx.lead.deleteMany({});

            await tx.activityLog.create({
              data: {
                userId: req.user!.id,
                actionType: 'LEADS_CLEARED',
                title: `Admin deleted all ${result.count} leads`,
              },
            });

            return result.count;
          }

          const leadWhere: Prisma.LeadWhereInput =
            scope === 'UNASSIGNED' ? { assignedToId: null } : { assignedToId: targetUser!.id };

          const targetLeads = await tx.lead.findMany({
            where: leadWhere,
            select: { id: true },
          });
          const leadIds = targetLeads.map((l) => l.id);

          if (leadIds.length === 0) {
            return 0;
          }

          await tx.autoDialerItem.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.callDisposition.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.followUp.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.leadTag.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.leadAssignment.deleteMany({ where: { leadId: { in: leadIds } } });
          await tx.activityLog.deleteMany({ where: { leadId: { in: leadIds } } });
          const result = await tx.lead.deleteMany({ where: { id: { in: leadIds } } });

          await tx.activityLog.create({
            data: {
              userId: req.user!.id,
              actionType: 'LEADS_CLEARED',
              title: `Admin deleted ${result.count} leads (${scopeLabel})`,
              metadata: {
                scope,
                assignedToId: targetUser?.id ?? null,
                deletedCount: result.count,
              },
            },
          });

          return result.count;
        },
        { timeout: 120000, maxWait: 15000 }
      );

      broadcastToUserClients(req.user!.id, {
        type: 'DASHBOARD_RESET',
        payload: { deletedLeads: deletedCount, scope },
      });
      if (targetUser && targetUser.id !== req.user!.id) {
        broadcastToUserClients(targetUser.id, {
          type: 'DASHBOARD_RESET',
          payload: { deletedLeads: deletedCount, scope },
        });
      }

      res.json({ success: true, data: { deletedCount, scope, scopeLabel } });
    } catch (err) {
      next(err);
    }
  }
);

leadsRouter.get('/:leadId/recordings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const leadId = String(req.params.leadId);
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      select: { id: true, assignedToId: true },
    });
    if (!lead) {
      throw new AppError('Lead not found', 404, 'LEAD_NOT_FOUND');
    }
    await assertCanAccessLead(req.user, lead.assignedToId);

    const [recordings, policy] = await Promise.all([
      prisma.callRecording.findMany({
        where: { leadId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        include: recordingInclude,
      }),
      getRecordingPolicy(),
    ]);

    res.json({
      success: true,
      data: recordings.map((r) => serializeRecording(r, req.user!, policy)),
    });
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const lead = await prisma.lead.findUnique({
      where: { id: String(req.params.id) },
      include: {
        course: { select: { id: true, name: true } },
        source: { select: { id: true, name: true } },
        pipelineStage: { select: { id: true, key: true, name: true, color: true } },
        assignedTo: { select: { id: true, name: true, email: true, role: true } },
        createdBy: { select: { id: true, name: true, email: true } },
        tags: { include: { tag: { select: { id: true, name: true, color: true } } } },
        callLogs: {
          orderBy: { startedAt: 'desc' },
          take: 50,
          include: {
            user: { select: { id: true, name: true } },
            device: { select: { id: true, deviceName: true } },
            disposition: true,
          },
        },
        followUps: {
          orderBy: { scheduledAt: 'desc' },
          take: 30,
          include: {
            assignedTo: { select: { id: true, name: true } },
          },
        },
        activities: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            user: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!lead) {
      throw new AppError('Lead not found', 404, 'LEAD_NOT_FOUND');
    }
    await assertCanAccessLead(req.user, lead.assignedToId);

    res.json({ success: true, data: lead });
  } catch (err) {
    next(err);
  }
});

const updateLeadSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  email: z.string().email().nullable().optional().or(z.literal('')),
  city: z.string().max(80).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  status: z.nativeEnum(LeadStatus).optional(),
  pipelineStageId: z.string().uuid().nullable().optional(),
  courseId: z.string().uuid().nullable().optional(),
  sourceId: z.string().uuid().nullable().optional(),
  assignedToId: z.string().uuid().nullable().optional(),
  dealValue: z.number().nonnegative().nullable().optional(),
  tagIds: z.array(z.string().uuid()).optional(),
});

leadsRouter.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = updateLeadSchema.parse(req.body);
    const existing = await prisma.lead.findUnique({ where: { id: String(req.params.id) } });
    if (!existing) {
      throw new AppError('Lead not found', 404, 'LEAD_NOT_FOUND');
    }
    await assertCanAccessLead(req.user, existing.assignedToId);

    if (
      body.assignedToId !== undefined &&
      body.assignedToId !== existing.assignedToId &&
      req.user!.role === UserRole.SALESPERSON &&
      body.assignedToId !== req.user!.id
    ) {
      throw new AppError('Only admins or managers can reassign leads to other team members', 403, 'FORBIDDEN');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (body.tagIds) {
        await tx.leadTag.deleteMany({ where: { leadId: existing.id } });
        if (body.tagIds.length > 0) {
          await tx.leadTag.createMany({
            data: body.tagIds.map((tagId) => ({ leadId: existing.id, tagId })),
            skipDuplicates: true,
          });
        }
      }

      if (body.assignedToId && body.assignedToId !== existing.assignedToId) {
        await tx.leadAssignment.create({
          data: {
            leadId: existing.id,
            assignedToId: body.assignedToId,
            assignedById: req.user!.id,
            reason: 'Updated from lead detail view',
          },
        });
      }

      const lead = await tx.lead.update({
        where: { id: existing.id },
        data: {
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.email !== undefined ? { email: body.email?.trim() || null } : {}),
          ...(body.city !== undefined ? { city: body.city?.trim() || null } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.pipelineStageId !== undefined ? { pipelineStageId: body.pipelineStageId } : {}),
          ...(body.courseId !== undefined ? { courseId: body.courseId } : {}),
          ...(body.sourceId !== undefined ? { sourceId: body.sourceId } : {}),
          ...(body.assignedToId !== undefined ? { assignedToId: body.assignedToId } : {}),
          ...(body.dealValue !== undefined ? { dealValue: body.dealValue } : {}),
        },
        include: {
          course: { select: { id: true, name: true } },
          source: { select: { id: true, name: true } },
          pipelineStage: { select: { id: true, key: true, name: true, color: true } },
          assignedTo: { select: { id: true, name: true, email: true } },
          tags: { include: { tag: { select: { id: true, name: true, color: true } } } },
        },
      });

      const changedFields: string[] = [];
      if (body.status && body.status !== existing.status) changedFields.push(`status -> ${body.status}`);
      if (body.notes !== undefined && body.notes !== existing.notes) changedFields.push('notes');
      if (body.assignedToId !== undefined && body.assignedToId !== existing.assignedToId) {
        changedFields.push('assignee');
      }
      if (body.tagIds) changedFields.push('tags');

      await tx.activityLog.create({
        data: {
          leadId: existing.id,
          userId: req.user!.id,
          actionType: 'LEAD_UPDATED',
          title: `Updated lead (${changedFields.join(', ') || 'details'})`,
        },
      });

      return lead;
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

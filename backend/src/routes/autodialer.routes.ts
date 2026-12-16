import { Router, Request, Response, NextFunction } from 'express';
import {
  AutoDialerCampaignStatus,
  AutoDialerItemStatus,
  LeadStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import {
  cancelCampaignCooldown,
  getCampaignSnapshot,
  pauseCampaign,
  resumeCampaign,
  safeNextLead,
  skipLeadInCampaign,
  startCampaign,
  stopCampaign,
  updateCampaignSettings,
} from '../services/autoDialer.service';
import { getAccessibleUserIdsForUser, getManagedTeamUserIds, isEmployeeRole } from '../services/rbac.service';

export const autoDialerRouter = Router();
autoDialerRouter.use(requireAuth);

function hasBroadCampaignAccess(req: Request): boolean {
  const user = req.user!;
  if (isEmployeeRole(user.role)) return false;
  return user.role === UserRole.ADMIN || user.role === UserRole.CEO || Boolean(user.canViewAllLeads);
}

async function authorizeCampaignAccess(
  req: Request,
  campaignId: string,
  mode: 'read' | 'control' | 'manage'
) {
  const campaign = await prisma.autoDialerCampaign.findUnique({
    where: { id: campaignId },
    select: {
      id: true,
      salespersonId: true,
      createdById: true,
      status: true,
      allowDuplicateLeads: true,
    },
  });

  if (!campaign) {
    throw new AppError('Auto dialer campaign not found', 404, 'CAMPAIGN_NOT_FOUND');
  }

  const user = req.user!;
  const isAdmin = user.role === UserRole.ADMIN || user.isSuperAdmin;
  const isManagerTeamOwner =
    user.role === UserRole.MANAGER &&
    (user.canViewAllLeads || (await getManagedTeamUserIds(user.id)).includes(campaign.salespersonId));
  const isOwner = campaign.salespersonId === user.id;

  if (mode === 'read') {
    if (!isOwner && !hasBroadCampaignAccess(req) && !isManagerTeamOwner) {
      throw new AppError('You can only access your own auto dialer campaigns', 403, 'FORBIDDEN');
    }
    return campaign;
  }

  if (mode === 'control') {
    if (!isOwner && !isAdmin && !isManagerTeamOwner) {
      throw new AppError('You do not have permission to control this campaign', 403, 'FORBIDDEN');
    }
    return campaign;
  }

  // manage (add leads / delete)
  if (!isAdmin && !isManagerTeamOwner && !isOwner) {
    throw new AppError('You do not have permission to modify this campaign', 403, 'FORBIDDEN');
  }

  return campaign;
}

const filtersSchema = z
  .object({
    status: z.union([z.nativeEnum(LeadStatus), z.literal('ALL')]).optional(),
    courseId: z.string().optional(),
    unassignedOnly: z.boolean().optional(),
    search: z.string().max(120).optional(),
    excludeInActiveCampaign: z.boolean().default(true),
  })
  .optional();

const createCampaignSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  salespersonId: z.string().min(1).optional(),
  gapSeconds: z.coerce.number().int().min(3).max(600).default(30),
  simSlot: z.coerce.number().int().min(0).max(1).nullable().optional(),
  allowDuplicateLeads: z.boolean().default(false),
  assignLeadsToSalesperson: z.boolean().default(true),
  leadIds: z.array(z.string().min(1)).max(500).optional(),
  count: z.coerce.number().int().min(1).max(500).default(50),
  filters: filtersSchema,
});

const addLeadsSchema = z.object({
  leadIds: z.array(z.string().min(1)).max(500).optional(),
  count: z.coerce.number().int().min(1).max(500).default(50),
  assignLeadsToSalesperson: z.boolean().default(true),
  filters: filtersSchema,
});

const settingsSchema = z.object({
  gapSeconds: z.coerce.number().int().min(3).max(600).optional(),
  simSlot: z.coerce.number().int().min(0).max(1).nullable().optional(),
  allowDuplicateLeads: z.boolean().optional(),
});

const skipSchema = z.object({
  itemId: z.string().min(1).optional(),
});

async function resolveCandidateLeadIds(params: {
  req: Request;
  targetSalespersonId: string;
  leadIds?: string[];
  count: number;
  allowDuplicateLeads: boolean;
  filters?: z.infer<typeof filtersSchema>;
}): Promise<string[]> {
  const user = params.req.user!;
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  const hasBroadLeadScope = accessibleIds === null;

  if (params.leadIds && params.leadIds.length > 0) {
    const requestedIds = params.allowDuplicateLeads
      ? params.leadIds
      : Array.from(new Set(params.leadIds));

    const found = await prisma.lead.findMany({
      where: {
        id: { in: requestedIds },
        ...(accessibleIds !== null ? { assignedToId: { in: accessibleIds } } : {}),
      },
      select: { id: true },
    });

    const validSet = new Set(found.map((l) => l.id));
    return requestedIds.filter((id) => validSet.has(id));
  }

  const where: Prisma.LeadWhereInput = {};
  const filters = params.filters;

  if (filters?.status && filters.status !== 'ALL') {
    where.status = filters.status;
  }
  if (filters?.courseId && filters.courseId !== 'ALL') {
    where.courseId = filters.courseId;
  }
  if (filters?.unassignedOnly && hasBroadLeadScope) {
    where.assignedToId = null;
  } else if (accessibleIds !== null) {
    where.assignedToId = { in: accessibleIds };
  }
  if (filters?.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { name: { contains: q, mode: 'insensitive' } },
      { rawPhone: { contains: q } },
      { normalizedPhone: { contains: q } },
    ];
  }
  if (filters?.excludeInActiveCampaign !== false) {
    where.autoDialerItems = {
      none: {
        status: { in: [AutoDialerItemStatus.PENDING, AutoDialerItemStatus.DIALING] },
        campaign: {
          status: {
            in: [
              AutoDialerCampaignStatus.IDLE,
              AutoDialerCampaignStatus.RUNNING,
              AutoDialerCampaignStatus.COOLDOWN,
              AutoDialerCampaignStatus.PAUSED,
            ],
          },
        },
      },
    };
  }

  const matched = await prisma.lead.findMany({
    where,
    take: params.count,
    orderBy: [{ lastCallAt: 'asc' }, { createdAt: 'desc' }],
    select: { id: true },
  });

  return matched.map((l) => l.id);
}

autoDialerRouter.get('/campaigns', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const querySalespersonId =
      typeof req.query.salespersonId === 'string' ? req.query.salespersonId.trim() : undefined;

    const where: Prisma.AutoDialerCampaignWhereInput = hasBroadCampaignAccess(req)
      ? querySalespersonId && querySalespersonId !== 'ALL'
        ? { salespersonId: querySalespersonId }
        : {}
      : { salespersonId: req.user!.id };

    const campaigns = await prisma.autoDialerCampaign.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      include: {
        salesperson: { select: { id: true, name: true, email: true, role: true } },
        createdBy: { select: { id: true, name: true, email: true } },
        items: { select: { status: true } },
      },
    });

    const summaries = campaigns.map((c) => {
      let pending = 0;
      let dialing = 0;
      let connected = 0;
      let completed = 0;
      let skipped = 0;
      let failed = 0;

      for (const item of c.items) {
        if (item.status === AutoDialerItemStatus.PENDING) pending++;
        else if (item.status === AutoDialerItemStatus.DIALING) dialing++;
        else if (item.status === AutoDialerItemStatus.CONNECTED) connected++;
        else if (item.status === AutoDialerItemStatus.COMPLETED) completed++;
        else if (item.status === AutoDialerItemStatus.SKIPPED) skipped++;
        else if (item.status === AutoDialerItemStatus.FAILED) failed++;
      }

      const total = c.items.length;
      const remaining = pending + dialing;
      const processed = connected + completed + skipped + failed;
      const cooldownSecondsLeft =
        c.status === AutoDialerCampaignStatus.COOLDOWN && c.nextCallScheduledAt
          ? Math.max(0, Math.ceil((c.nextCallScheduledAt.getTime() - Date.now()) / 1000))
          : c.status === AutoDialerCampaignStatus.PAUSED
            ? c.cooldownRemainingSec
            : 0;

      const { items: _omitItems, ...rest } = c;
      return {
        ...rest,
        cooldownSecondsLeft,
        counts: {
          total,
          pending,
          dialing,
          connected,
          completed,
          skipped,
          failed,
          remaining,
          processed,
        },
      };
    });

    res.json({ success: true, data: { campaigns: summaries } });
  } catch (err) {
    next(err);
  }
});

autoDialerRouter.get('/campaigns/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    await authorizeCampaignAccess(req, campaignId, 'read');
    const snapshot = await getCampaignSnapshot(campaignId);
    if (!snapshot) {
      throw new AppError('Auto dialer campaign not found', 404, 'CAMPAIGN_NOT_FOUND');
    }
    res.json({ success: true, data: snapshot });
  } catch (err) {
    next(err);
  }
});

autoDialerRouter.post('/campaigns', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = createCampaignSchema.parse(req.body);
    const user = req.user!;
    const isAdminOrManager = user.role === UserRole.ADMIN || user.role === UserRole.MANAGER;
    const targetSalespersonId = body.salespersonId || user.id;

    if (!isAdminOrManager && targetSalespersonId !== user.id) {
      throw new AppError(
        'Only Admin or Manager can assign auto dialer campaigns to another salesperson',
        403,
        'FORBIDDEN'
      );
    }

    const salesperson = await prisma.user.findUnique({
      where: { id: targetSalespersonId },
      select: { id: true, name: true, isActive: true },
    });
    if (!salesperson || !salesperson.isActive) {
      throw new AppError('Selected salesperson not found or inactive', 404, 'SALESPERSON_NOT_FOUND');
    }

    const resolvedLeadIds = await resolveCandidateLeadIds({
      req,
      targetSalespersonId,
      leadIds: body.leadIds,
      count: body.count,
      allowDuplicateLeads: body.allowDuplicateLeads,
      filters: body.filters,
    });

    if (resolvedLeadIds.length === 0) {
      throw new AppError(
        'No eligible leads matched the selection criteria',
        400,
        'NO_MATCHING_LEADS'
      );
    }

    const defaultName = `${salesperson.name} Batch (${resolvedLeadIds.length} Leads) · ${new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
    })}`;

    const campaign = await prisma.$transaction(async (tx) => {
      if (body.assignLeadsToSalesperson && isAdminOrManager) {
        await tx.lead.updateMany({
          where: { id: { in: Array.from(new Set(resolvedLeadIds)) } },
          data: { assignedToId: targetSalespersonId },
        });
      }

      const created = await tx.autoDialerCampaign.create({
        data: {
          name: body.name || defaultName,
          salespersonId: targetSalespersonId,
          createdById: user.id,
          gapSeconds: body.gapSeconds,
          simSlot: body.simSlot ?? null,
          allowDuplicateLeads: body.allowDuplicateLeads,
          status: AutoDialerCampaignStatus.IDLE,
          items: {
            create: resolvedLeadIds.map((leadId, index) => ({
              leadId,
              sortOrder: index,
              status: AutoDialerItemStatus.PENDING,
            })),
          },
        },
        select: { id: true },
      });

      return created;
    });

    const snapshot = await getCampaignSnapshot(campaign.id);
    res.status(201).json({ success: true, data: snapshot });
  } catch (err) {
    next(err);
  }
});

autoDialerRouter.post(
  '/campaigns/:id/add-leads',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      const campaign = await authorizeCampaignAccess(req, campaignId, 'manage');
      const body = addLeadsSchema.parse(req.body);

      const dbCampaign = await prisma.autoDialerCampaign.findUnique({
        where: { id: campaignId },
        select: { salespersonId: true, allowDuplicateLeads: true },
      });
      if (!dbCampaign) {
        throw new AppError('Auto dialer campaign not found', 404, 'CAMPAIGN_NOT_FOUND');
      }

      const candidateIds = await resolveCandidateLeadIds({
        req,
        targetSalespersonId: dbCampaign.salespersonId,
        leadIds: body.leadIds,
        count: body.count,
        allowDuplicateLeads: dbCampaign.allowDuplicateLeads,
        filters: body.filters,
      });

      if (candidateIds.length === 0) {
        throw new AppError('No eligible leads found to add', 400, 'NO_MATCHING_LEADS');
      }

      const existingItems = await prisma.autoDialerItem.findMany({
        where: { campaignId },
        select: { leadId: true, sortOrder: true },
        orderBy: { sortOrder: 'desc' },
      });

      const existingLeadSet = new Set(existingItems.map((i) => i.leadId));
      const nextStartOrder = existingItems.length > 0 ? existingItems[0].sortOrder + 1 : 0;

      const filteredIds = dbCampaign.allowDuplicateLeads
        ? candidateIds
        : candidateIds.filter((id) => !existingLeadSet.has(id));

      const skippedDuplicatesCount = candidateIds.length - filteredIds.length;
      if (filteredIds.length === 0) {
        throw new AppError(
          'All selected leads are already present in this campaign (duplicate calling is disabled)',
          409,
          'DUPLICATE_LEADS_ONLY'
        );
      }

      const isAdminOrManager =
        req.user!.role === UserRole.ADMIN || req.user!.role === UserRole.MANAGER;

      await prisma.$transaction(async (tx) => {
        if (body.assignLeadsToSalesperson && isAdminOrManager) {
          await tx.lead.updateMany({
            where: { id: { in: Array.from(new Set(filteredIds)) } },
            data: { assignedToId: dbCampaign.salespersonId },
          });
        }

        await tx.autoDialerItem.createMany({
          data: filteredIds.map((leadId, idx) => ({
            campaignId,
            leadId,
            sortOrder: nextStartOrder + idx,
            status: AutoDialerItemStatus.PENDING,
          })),
        });

        if (
          campaign.status === AutoDialerCampaignStatus.COMPLETED ||
          campaign.status === AutoDialerCampaignStatus.STOPPED
        ) {
          await tx.autoDialerCampaign.update({
            where: { id: campaignId },
            data: { status: AutoDialerCampaignStatus.IDLE, completedAt: null },
          });
        }
      });

      const snapshot = await getCampaignSnapshot(campaignId);
      res.json({
        success: true,
        data: {
          snapshot,
          addedCount: filteredIds.length,
          skippedDuplicatesCount,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.patch(
  '/campaigns/:id/settings',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const body = settingsSchema.parse(req.body);
      const snapshot = await updateCampaignSettings(campaignId, body);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/start',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const snapshot = await startCampaign(campaignId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/pause',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const snapshot = await pauseCampaign(campaignId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/resume',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const snapshot = await resumeCampaign(campaignId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/cancel-countdown',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const snapshot = await cancelCampaignCooldown(campaignId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/stop',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const snapshot = await stopCampaign(campaignId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/skip',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const body = skipSchema.parse(req.body ?? {});
      const snapshot = await skipLeadInCampaign(campaignId, body.itemId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.post(
  '/campaigns/:id/next',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      await authorizeCampaignAccess(req, campaignId, 'control');
      const snapshot = await safeNextLead(campaignId);
      res.json({ success: true, data: snapshot });
    } catch (err) {
      next(err);
    }
  }
);

autoDialerRouter.delete(
  '/campaigns/:id',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = String(req.params.id);
      const campaign = await authorizeCampaignAccess(req, campaignId, 'manage');
      if (
        campaign.status === AutoDialerCampaignStatus.RUNNING ||
        campaign.status === AutoDialerCampaignStatus.COOLDOWN
      ) {
        await stopCampaign(campaignId);
      }
      await prisma.autoDialerCampaign.delete({ where: { id: campaignId } });
      res.json({ success: true, message: 'Auto dialer campaign deleted' });
    } catch (err) {
      next(err);
    }
  }
);

import { Router, Request, Response, NextFunction } from 'express';
import { LeadStatus, Prisma, UserRole } from '@prisma/client';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { broadcastToUserClients } from '../services/wsHub';
import {
  getRecordingPolicy,
  purgeExpiredRecordings,
  saveRecordingPolicy,
} from '../services/recordingPolicy.service';
import { extractRequestMeta, recordAuditLog } from '../services/audit.service';
import { hasPermission, PERMISSION_KEYS, requireSuperAdmin } from '../services/rbac.service';

export const settingsRouter = Router();
settingsRouter.use(requireAuth);

// Pipeline Stages
settingsRouter.get('/pipeline-stages', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const stages = await prisma.pipelineStage.findMany({ orderBy: { sortOrder: 'asc' } });
    res.json({ success: true, data: stages });
  } catch (err) {
    next(err);
  }
});

const createStageSchema = z.object({
  name: z.string().min(2).max(50),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6366f1'),
  isTerminal: z.boolean().default(false),
});

settingsRouter.post(
  '/pipeline-stages',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = createStageSchema.parse(req.body);
      const key = body.name
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

      const existing = await prisma.pipelineStage.findUnique({ where: { key } });
      if (existing) {
        throw new AppError('A pipeline stage with this key already exists', 409, 'STAGE_EXISTS');
      }

      const maxOrder = await prisma.pipelineStage.aggregate({ _max: { sortOrder: true } });
      const stage = await prisma.pipelineStage.create({
        data: {
          key,
          name: body.name.trim(),
          color: body.color,
          sortOrder: (maxOrder._max.sortOrder ?? 0) + 1,
          isSystem: false,
          isTerminal: body.isTerminal,
        },
      });

      res.status(201).json({ success: true, data: stage });
    } catch (err) {
      next(err);
    }
  }
);

const updateStageSchema = z.object({
  name: z.string().min(2).max(50).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  sortOrder: z.number().int().min(0).optional(),
  isTerminal: z.boolean().optional(),
});

settingsRouter.patch(
  '/pipeline-stages/:id',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = updateStageSchema.parse(req.body);
      const stage = await prisma.pipelineStage.update({
        where: { id: String(req.params.id) },
        data: body,
      });
      res.json({ success: true, data: stage });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.delete(
  '/pipeline-stages/:id',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const stage = await prisma.pipelineStage.findUnique({ where: { id: String(req.params.id) } });
      if (!stage) {
        throw new AppError('Stage not found', 404, 'NOT_FOUND');
      }
      if (stage.isSystem) {
        throw new AppError('System pipeline stages cannot be deleted (you can rename them)', 400, 'SYSTEM_STAGE');
      }
      await prisma.pipelineStage.delete({ where: { id: stage.id } });
      res.json({ success: true, message: 'Pipeline stage removed' });
    } catch (err) {
      next(err);
    }
  }
);

// App Preferences
const DEFAULT_APP_PREFS = {
  companyName: 'CallFlow CRM',
  defaultCountryCode: '+91',
  autoAdvanceQueue: true,
  followUpReminderMinutes: 15,
  requireDispositionNotes: false,
  autoDialerDispositionMinGapSec: 30,
};

settingsRouter.get('/app', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: 'general_preferences' } });
    res.json({
      success: true,
      data: {
        ...DEFAULT_APP_PREFS,
        ...((row?.valueJson as Record<string, unknown>) ?? {}),
      },
    });
  } catch (err) {
    next(err);
  }
});

const appPrefsSchema = z.object({
  companyName: z.string().min(1).max(80).optional(),
  defaultCountryCode: z.string().min(2).max(6).optional(),
  autoAdvanceQueue: z.boolean().optional(),
  followUpReminderMinutes: z.number().int().min(1).max(120).optional(),
  requireDispositionNotes: z.boolean().optional(),
  autoDialerDispositionMinGapSec: z.number().int().min(0).max(600).optional(),
});

settingsRouter.put(
  '/app',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = appPrefsSchema.parse(req.body);
      const currentRow = await prisma.appSetting.findUnique({ where: { key: 'general_preferences' } });
      const merged = {
        ...DEFAULT_APP_PREFS,
        ...((currentRow?.valueJson as Record<string, unknown>) ?? {}),
        ...body,
      };
      await prisma.appSetting.upsert({
        where: { key: 'general_preferences' },
        update: { valueJson: merged as Prisma.InputJsonValue, updatedById: req.user!.id },
        create: { key: 'general_preferences', valueJson: merged as Prisma.InputJsonValue, updatedById: req.user!.id },
      });
      res.json({ success: true, data: merged });
    } catch (err) {
      next(err);
    }
  }
);

// Database Backup & Restore (Super Admin only)
settingsRouter.get(
  '/backup',
  requireRole(UserRole.ADMIN),
  requireSuperAdmin,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [
        pipelineStages,
        leadSources,
        courses,
        tags,
        leads,
        leadTags,
        callLogs,
        callDispositions,
        followUps,
        leadAssignments,
        importHistory,
        appSettings,
      ] = await Promise.all([
        prisma.pipelineStage.findMany(),
        prisma.leadSource.findMany(),
        prisma.course.findMany(),
        prisma.tag.findMany(),
        prisma.lead.findMany(),
        prisma.leadTag.findMany(),
        prisma.callLog.findMany(),
        prisma.callDisposition.findMany(),
        prisma.followUp.findMany(),
        prisma.leadAssignment.findMany(),
        prisma.importHistory.findMany(),
        prisma.appSetting.findMany(),
      ]);

      const snapshot = {
        app: 'CallFlowCRM',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        tables: {
          pipelineStages,
          leadSources,
          courses,
          tags,
          leads,
          leadTags,
          callLogs,
          callDispositions,
          followUps,
          leadAssignments,
          importHistory,
          appSettings,
        },
      };

      const filename = `callflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(JSON.stringify(snapshot, null, 2));
    } catch (err) {
      next(err);
    }
  }
);

const backupPayloadSchema = z.object({
  app: z.literal('CallFlowCRM'),
  schemaVersion: z.number().int(),
  tables: z.object({
    pipelineStages: z.array(z.record(z.any())).optional().default([]),
    leadSources: z.array(z.record(z.any())).optional().default([]),
    courses: z.array(z.record(z.any())).optional().default([]),
    tags: z.array(z.record(z.any())).optional().default([]),
    leads: z.array(z.record(z.any())).optional().default([]),
    leadTags: z.array(z.record(z.any())).optional().default([]),
    callLogs: z.array(z.record(z.any())).optional().default([]),
    callDispositions: z.array(z.record(z.any())).optional().default([]),
    followUps: z.array(z.record(z.any())).optional().default([]),
    leadAssignments: z.array(z.record(z.any())).optional().default([]),
    importHistory: z.array(z.record(z.any())).optional().default([]),
    appSettings: z.array(z.record(z.any())).optional().default([]),
  }),
});

settingsRouter.post(
  '/restore',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = backupPayloadSchema.parse(req.body);
      const t = parsed.tables;

      const summary = await prisma.$transaction(
        async (tx) => {
          const counts: Record<string, number> = {};

          if (t.pipelineStages.length) {
            counts.pipelineStages = (
              await tx.pipelineStage.createMany({
                data: t.pipelineStages as Prisma.PipelineStageCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.leadSources.length) {
            counts.leadSources = (
              await tx.leadSource.createMany({
                data: t.leadSources as Prisma.LeadSourceCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.courses.length) {
            counts.courses = (
              await tx.course.createMany({
                data: t.courses as Prisma.CourseCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.tags.length) {
            counts.tags = (
              await tx.tag.createMany({
                data: t.tags as Prisma.TagCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.importHistory.length) {
            counts.importHistory = (
              await tx.importHistory.createMany({
                data: t.importHistory as Prisma.ImportHistoryCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.leads.length) {
            let leadCount = 0;
            for (let i = 0; i < t.leads.length; i += 500) {
              leadCount += (
                await tx.lead.createMany({
                  data: t.leads.slice(i, i + 500) as Prisma.LeadCreateManyInput[],
                  skipDuplicates: true,
                })
              ).count;
            }
            counts.leads = leadCount;
          }
          if (t.leadTags.length) {
            counts.leadTags = (
              await tx.leadTag.createMany({
                data: t.leadTags as Prisma.LeadTagCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.callLogs.length) {
            counts.callLogs = (
              await tx.callLog.createMany({
                data: t.callLogs as Prisma.CallLogCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.callDispositions.length) {
            counts.callDispositions = (
              await tx.callDisposition.createMany({
                data: t.callDispositions as Prisma.CallDispositionCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.followUps.length) {
            counts.followUps = (
              await tx.followUp.createMany({
                data: t.followUps as Prisma.FollowUpCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.leadAssignments.length) {
            counts.leadAssignments = (
              await tx.leadAssignment.createMany({
                data: t.leadAssignments as Prisma.LeadAssignmentCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }
          if (t.appSettings.length) {
            counts.appSettings = (
              await tx.appSetting.createMany({
                data: t.appSettings as Prisma.AppSettingCreateManyInput[],
                skipDuplicates: true,
              })
            ).count;
          }

          await tx.activityLog.create({
            data: {
              userId: req.user!.id,
              actionType: 'DATABASE_RESTORED',
              title: 'Restored CRM backup snapshot',
              metadata: counts,
            },
          });

          return counts;
        },
        { timeout: 120000, maxWait: 15000 }
      );

      res.json({ success: true, data: { restored: summary } });
    } catch (err) {
      next(err);
    }
  }
);

const resetDashboardSchema = z.object({
  mode: z.enum(['CALL_STATS', 'FULL_CRM']).default('CALL_STATS'),
});

settingsRouter.post(
  '/reset-dashboard',
  requireRole(UserRole.ADMIN, UserRole.MANAGER),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = resetDashboardSchema.parse(req.body ?? {});

      if (body.mode === 'FULL_CRM') {
        if (
          req.user!.role !== UserRole.ADMIN ||
          (!req.user!.isSuperAdmin && !hasPermission(req.user, PERMISSION_KEYS.SUPER_ADMIN))
        ) {
          throw new AppError(
            'Super Admin permission is required to wipe all leads and CRM imports',
            403,
            'SUPER_ADMIN_REQUIRED'
          );
        }
      }

      const result = await prisma.$transaction(
        async (tx) => {
          const deletedDispositions = await tx.callDisposition.deleteMany({});
          const deletedCalls = await tx.callLog.deleteMany({});
          const deletedFollowUps = await tx.followUp.deleteMany({});

          if (body.mode === 'FULL_CRM') {
            const deletedTags = await tx.leadTag.deleteMany({});
            const deletedAssignments = await tx.leadAssignment.deleteMany({});
            const deletedActivities = await tx.activityLog.deleteMany({});
            const deletedLeads = await tx.lead.deleteMany({});
            const deletedImports = await tx.importHistory.deleteMany({});

            return {
              mode: body.mode,
              deletedCalls: deletedCalls.count,
              deletedDispositions: deletedDispositions.count,
              deletedFollowUps: deletedFollowUps.count,
              deletedLeads: deletedLeads.count,
              deletedImports: deletedImports.count,
              deletedTags: deletedTags.count,
              deletedAssignments: deletedAssignments.count,
              deletedActivities: deletedActivities.count,
            };
          }

          // CALL_STATS mode: keep leads & imports, reset all call & pipeline counters to NEW
          const defaultStage = await tx.pipelineStage.findFirst({ where: { key: 'NEW_LEAD' } });
          const resetLeads = await tx.lead.updateMany({
            data: {
              status: LeadStatus.NEW,
              pipelineStageId: defaultStage?.id ?? null,
              lastCallAt: null,
              lastCallOutcome: null,
              nextFollowUpAt: null,
              callCount: 0,
            },
          });

          await tx.activityLog.deleteMany({
            where: {
              actionType: {
                in: ['CALL_DISPATCHED', 'MANUAL_CALL_STARTED', 'CALL_DISPOSITION', 'FOLLOWUP_SCHEDULED', 'FOLLOWUP_UPDATED'],
              },
            },
          });

          return {
            mode: body.mode,
            deletedCalls: deletedCalls.count,
            deletedDispositions: deletedDispositions.count,
            deletedFollowUps: deletedFollowUps.count,
            resetLeads: resetLeads.count,
          };
        },
        { timeout: 120000, maxWait: 15000 }
      );

      broadcastToUserClients(req.user!.id, {
        type: 'DASHBOARD_RESET',
        payload: result,
      });

      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get('/recording-policy', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const policy = await getRecordingPolicy();
    res.json({ success: true, data: policy });
  } catch (err) {
    next(err);
  }
});

const recordingPolicySchema = z.object({
  autoRecordEnabled: z.boolean().optional(),
  requireParticipantConsent: z.boolean().optional(),
  retentionDays: z.coerce.number().int().min(1).max(3650).optional(),
  allowManagerDownload: z.boolean().optional(),
  allowSalespersonDownload: z.boolean().optional(),
});

settingsRouter.put(
  '/recording-policy',
  requireRole(UserRole.ADMIN),
  requireSuperAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = recordingPolicySchema.parse(req.body);
      const updated = await saveRecordingPolicy(body, req.user!.id);
      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'RECORDING_POLICY_UPDATED',
        resourceType: 'SYSTEM_SETTING',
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

settingsRouter.post(
  '/recording-retention/purge',
  requireRole(UserRole.ADMIN),
  requireSuperAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const purgedCount = await purgeExpiredRecordings(req.user!.id);
      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'RECORDING_RETENTION_PURGE',
        resourceType: 'CALL_RECORDING',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: { purgedCount },
      });
      res.json({ success: true, data: { purgedCount } });
    } catch (err) {
      next(err);
    }
  }
);

import { Router, Request, Response, NextFunction } from 'express';
import {
  CallDataSource,
  CallDirection,
  CallState,
  DeviceStatus,
  DispositionOutcome,
  FollowUpPriority,
  FollowUpStatus,
  LeadStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { normalizeIndianPhone } from '../services/phone.service';
import {
  broadcastToUserClients,
  dispatchCallToConnectedDevice,
  hashDeviceToken,
  resolveConnectedDeviceForUser,
} from '../services/wsHub';
import { onAutoDialerCallEnded } from '../services/autoDialer.service';
import { getAccessibleUserIdsForUser } from '../services/rbac.service';

export const callsRouter = Router();

const OUTCOME_TRANSITIONS: Record<
  DispositionOutcome,
  { leadStatus: LeadStatus; stageKey: string }
> = {
  INTERESTED: { leadStatus: LeadStatus.INTERESTED, stageKey: 'INTERESTED' },
  NOT_INTERESTED: { leadStatus: LeadStatus.LOST, stageKey: 'LOST' },
  FOLLOW_UP_REQUIRED: { leadStatus: LeadStatus.FOLLOW_UP, stageKey: 'FOLLOW_UP' },
  CALLBACK_REQUESTED: { leadStatus: LeadStatus.FOLLOW_UP, stageKey: 'FOLLOW_UP' },
  NO_ANSWER: { leadStatus: LeadStatus.CONTACTED, stageKey: 'CONTACTED' },
  BUSY: { leadStatus: LeadStatus.CONTACTED, stageKey: 'CONTACTED' },
  SWITCHED_OFF: { leadStatus: LeadStatus.UNREACHABLE, stageKey: 'CONTACTED' },
  WRONG_NUMBER: { leadStatus: LeadStatus.LOST, stageKey: 'LOST' },
  CONVERTED: { leadStatus: LeadStatus.CONVERTED, stageKey: 'CONVERTED' },
  OTHER: { leadStatus: LeadStatus.CONTACTED, stageKey: 'CONTACTED' },
};

// Allow Android device token OR regular user JWT for /sync
const syncCallSchema = z.object({
  callRequestId: z.string().uuid().optional(),
  phoneNumber: z.string().min(5),
  direction: z.nativeEnum(CallDirection).default(CallDirection.OUTGOING),
  state: z.nativeEnum(CallState).default(CallState.COMPLETED),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  durationSeconds: z.coerce.number().int().min(0).default(0),
  simSlot: z.coerce.number().int().min(0).max(4).nullable().optional(),
  externalCallId: z.string().max(120).optional(),
});

callsRouter.post('/sync', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
    }
    const token = authHeader.slice(7).trim();

    let resolvedUserId: string | null = null;
    let resolvedDeviceId: string | null = null;

    // First check if token belongs to a paired Android device
    const device = await prisma.device.findFirst({
      where: {
        deviceTokenHash: hashDeviceToken(token),
        isActive: true,
        status: { not: DeviceStatus.REVOKED },
      },
      select: { id: true, userId: true },
    });

    if (device) {
      resolvedDeviceId = device.id;
      resolvedUserId = device.userId;
    } else {
      // Fallback to regular JWT auth
      await new Promise<void>((resolve, reject) => {
        requireAuth(req, res, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      resolvedUserId = req.user!.id;
    }

    const entries = Array.isArray(req.body?.calls)
      ? z.array(syncCallSchema).parse(req.body.calls)
      : [syncCallSchema.parse(req.body)];

    const syncedResults = [];
    for (const item of entries) {
      const norm = normalizeIndianPhone(item.phoneNumber);
      const normalizedPhone = norm.normalized ?? item.phoneNumber.replace(/\s+/g, '');
      const startedAt = item.startedAt ? new Date(item.startedAt) : new Date();
      const endedAt = item.endedAt
        ? new Date(item.endedAt)
        : new Date(startedAt.getTime() + item.durationSeconds * 1000);

      let saved = null;
      if (item.callRequestId) {
        const existing = await prisma.callLog.findUnique({ where: { id: item.callRequestId } });
        if (existing) {
          saved = await prisma.callLog.update({
            where: { id: existing.id },
            data: {
              state: item.state,
              direction: item.direction,
              dataSource: CallDataSource.ANDROID_CALL_LOG,
              startedAt,
              endedAt,
              durationSeconds: item.durationSeconds,
              simSlot: item.simSlot ?? null,
              externalCallId: item.externalCallId ?? null,
            },
          });
        }
      }

      if (!saved) {
        if (item.externalCallId && resolvedDeviceId) {
          const dup = await prisma.callLog.findFirst({
            where: { deviceId: resolvedDeviceId, externalCallId: item.externalCallId },
          });
          if (dup) {
            syncedResults.push(dup);
            continue;
          }
        }

        const matchedLead = await prisma.lead.findFirst({
          where: {
            normalizedPhone,
            ...(resolvedUserId ? { assignedToId: resolvedUserId } : {}),
          },
          select: { id: true },
        });

        saved = await prisma.callLog.create({
          data: {
            leadId: matchedLead?.id ?? null,
            userId: resolvedUserId,
            deviceId: resolvedDeviceId,
            phoneNumber: item.phoneNumber,
            normalizedPhone,
            direction: item.direction,
            state: item.state,
            dataSource: CallDataSource.ANDROID_CALL_LOG,
            startedAt,
            endedAt,
            durationSeconds: item.durationSeconds,
            simSlot: item.simSlot ?? null,
            externalCallId: item.externalCallId ?? null,
          },
        });
      }

      syncedResults.push(saved);
      if (resolvedUserId) {
        broadcastToUserClients(resolvedUserId, {
          type: 'CALL_LOG_SYNCED',
          payload: {
            callRequestId: saved.id,
            leadId: saved.leadId,
            state: saved.state,
            durationSeconds: saved.durationSeconds,
            dataSource: saved.dataSource,
          },
        });
      }
    }

    res.status(201).json({
      success: true,
      data: {
        syncedCount: syncedResults.length,
        calls: syncedResults,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Authenticated user routes
callsRouter.use(requireAuth);

callsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 25)));
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const direction = typeof req.query.direction === 'string' ? req.query.direction.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const outcome = typeof req.query.outcome === 'string' ? req.query.outcome.trim() : '';
    const dataSource = typeof req.query.dataSource === 'string' ? req.query.dataSource.trim() : '';
    const leadId = typeof req.query.leadId === 'string' ? req.query.leadId.trim() : '';
    const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';

    const andFilters: Prisma.CallLogWhereInput[] = [];

    const scopeMine = req.query.scope === 'mine';
    const accessibleIds = scopeMine ? [req.user!.id] : await getAccessibleUserIdsForUser(req.user!);
    if (accessibleIds !== null) {
      if (userId && accessibleIds.includes(userId)) {
        andFilters.push({ userId });
      } else {
        andFilters.push({ userId: { in: accessibleIds } });
      }
    } else if (userId) {
      andFilters.push({ userId });
    }

    if (leadId) andFilters.push({ leadId });
    if (direction && Object.values(CallDirection).includes(direction as CallDirection)) {
      andFilters.push({ direction: direction as CallDirection });
    }
    if (state && Object.values(CallState).includes(state as CallState)) {
      andFilters.push({ state: state as CallState });
    }
    if (dataSource && Object.values(CallDataSource).includes(dataSource as CallDataSource)) {
      andFilters.push({ dataSource: dataSource as CallDataSource });
    }
    if (outcome) {
      andFilters.push({ outcome });
    }

    if (dateFrom || dateTo) {
      const startedAt: Prisma.DateTimeFilter = {};
      if (dateFrom) {
        const d = new Date(dateFrom);
        if (!Number.isNaN(d.getTime())) {
          d.setHours(0, 0, 0, 0);
          startedAt.gte = d;
        }
      }
      if (dateTo) {
        const d = new Date(dateTo);
        if (!Number.isNaN(d.getTime())) {
          d.setHours(23, 59, 59, 999);
          startedAt.lte = d;
        }
      }
      if (startedAt.gte || startedAt.lte) {
        andFilters.push({ startedAt });
      }
    }

    if (search) {
      andFilters.push({
        OR: [
          { phoneNumber: { contains: search, mode: 'insensitive' } },
          { normalizedPhone: { contains: search, mode: 'insensitive' } },
          { notes: { contains: search, mode: 'insensitive' } },
          { lead: { name: { contains: search, mode: 'insensitive' } } },
        ],
      });
    }

    const where: Prisma.CallLogWhereInput = andFilters.length ? { AND: andFilters } : {};

    const [items, total] = await Promise.all([
      prisma.callLog.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          lead: {
            select: {
              id: true,
              name: true,
              normalizedPhone: true,
              status: true,
              course: { select: { id: true, name: true } },
              source: { select: { id: true, name: true } },
            },
          },
          user: { select: { id: true, name: true, email: true } },
          device: { select: { id: true, deviceName: true } },
          disposition: true,
          recording: {
            select: {
              id: true,
              recordingStatus: true,
              duration: true,
              fileSize: true,
              deletedAt: true,
            },
          },
        },
      }),
      prisma.callLog.count({ where }),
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

const dispatchSchema = z.object({
  leadId: z.string().uuid().optional(),
  phoneNumber: z.string().optional(),
  deviceId: z.string().uuid().optional(),
  mode: z.enum(['ANDROID', 'MANUAL']).default('ANDROID'),
});

callsRouter.post('/dispatch', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = dispatchSchema.parse(req.body);

    let lead: {
      id: string;
      name: string;
      rawPhone: string;
      normalizedPhone: string;
      status: LeadStatus;
      assignedToId: string | null;
      course: { name: string } | null;
    } | null = null;

    if (body.leadId) {
      lead = await prisma.lead.findUnique({
        where: { id: body.leadId },
        select: {
          id: true,
          name: true,
          rawPhone: true,
          normalizedPhone: true,
          status: true,
          assignedToId: true,
          course: { select: { name: true } },
        },
      });
      if (!lead) {
        throw new AppError('Lead not found', 404, 'LEAD_NOT_FOUND');
      }
      const accessibleIds = await getAccessibleUserIdsForUser(req.user!);
      if (accessibleIds !== null && (!lead.assignedToId || !accessibleIds.includes(lead.assignedToId))) {
        throw new AppError('You can only call leads assigned to you or your team', 403, 'FORBIDDEN');
      }
    }

    const rawPhone = lead ? lead.normalizedPhone : body.phoneNumber?.trim() || '';
    if (!rawPhone) {
      throw new AppError('Lead or phone number is required to place a call', 400, 'PHONE_REQUIRED');
    }

    const norm = normalizeIndianPhone(rawPhone);
    const normalizedPhone = norm.normalized ?? rawPhone.replace(/\s+/g, '');
    const displayPhone = norm.display ?? rawPhone;

    const connectedDevice =
      body.mode === 'ANDROID'
        ? await resolveConnectedDeviceForUser(req.user!.id, body.deviceId)
        : null;

    if (body.mode === 'ANDROID' && !connectedDevice) {
      throw new AppError(
        'Your Android phone is currently disconnected. Please pair or reconnect your phone before placing a call, or log a manual offline call instead.',
        409,
        'PHONE_DISCONNECTED'
      );
    }

    const callLog = await prisma.callLog.create({
      data: {
        leadId: lead?.id ?? null,
        userId: req.user!.id,
        deviceId: connectedDevice?.deviceId ?? null,
        phoneNumber: rawPhone,
        normalizedPhone,
        direction: CallDirection.OUTGOING,
        state: CallState.INITIATED,
        dataSource: body.mode === 'ANDROID' ? CallDataSource.TELEPHONY_CALLBACK : CallDataSource.MANUAL,
        startedAt: new Date(),
      },
      include: {
        lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
        device: { select: { id: true, deviceName: true } },
      },
    });

    if (body.mode === 'ANDROID') {
      const dispatchRes = dispatchCallToConnectedDevice({
        userId: req.user!.id,
        preferredDeviceId: connectedDevice!.deviceId,
        callRequestId: callLog.id,
        leadId: lead?.id ?? null,
        leadName: lead?.name ?? displayPhone,
        phoneNumber: normalizedPhone,
        displayPhone,
        courseInterest: lead?.course?.name ?? null,
        leadStatus: lead?.status ?? null,
      });

      if (!dispatchRes.dispatched) {
        await prisma.callLog.update({
          where: { id: callLog.id },
          data: { state: CallState.FAILED },
        });
        throw new AppError('Lost connection to Android phone while dispatching call', 409, 'PHONE_DISCONNECTED');
      }
    }

    if (lead) {
      await prisma.activityLog.create({
        data: {
          leadId: lead.id,
          userId: req.user!.id,
          actionType: body.mode === 'ANDROID' ? 'CALL_DISPATCHED' : 'MANUAL_CALL_STARTED',
          title:
            body.mode === 'ANDROID'
              ? `Sent number to Android phone (${connectedDevice?.deviceName})`
              : `Started manual call log for ${displayPhone}`,
          metadata: { callLogId: callLog.id, deviceId: connectedDevice?.deviceId ?? null },
        },
      });
    }

    broadcastToUserClients(req.user!.id, {
      type: 'CALL_STARTED',
      payload: {
        callRequestId: callLog.id,
        leadId: lead?.id ?? null,
        leadName: lead?.name ?? displayPhone,
        phoneNumber: normalizedPhone,
        state: callLog.state,
        dataSource: callLog.dataSource,
        startedAt: callLog.startedAt,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        callLog,
        dispatchedToDevice: connectedDevice?.deviceName ?? null,
        note:
          body.mode === 'ANDROID'
            ? 'Number sent to your Android phone to place the call automatically.'
            : 'Manual offline call record started.',
      },
    });
  } catch (err) {
    next(err);
  }
});

const updateStateSchema = z.object({
  state: z.nativeEnum(CallState),
  durationSeconds: z.coerce.number().int().min(0).optional(),
});

callsRouter.patch('/:id/state', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = updateStateSchema.parse(req.body);
    const existing = await prisma.callLog.findUnique({ where: { id: String(req.params.id) } });
    if (!existing) {
      throw new AppError('Call record not found', 404, 'CALL_NOT_FOUND');
    }

    const isTerminal =
      body.state === CallState.COMPLETED ||
      body.state === CallState.MISSED ||
      body.state === CallState.REJECTED ||
      body.state === CallState.FAILED;

    const updated = await prisma.callLog.update({
      where: { id: existing.id },
      data: {
        state: body.state,
        ...(isTerminal && !existing.endedAt ? { endedAt: new Date() } : {}),
        ...(body.durationSeconds !== undefined ? { durationSeconds: body.durationSeconds } : {}),
      },
    });

    if (isTerminal) {
      await onAutoDialerCallEnded({
        callLogId: updated.id,
        state: updated.state,
        durationSeconds: updated.durationSeconds,
      }).catch(() => {});
    }

    res.json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
});

const dispositionSchema = z.object({
  outcome: z.nativeEnum(DispositionOutcome),
  notes: z.string().max(4000).optional(),
  durationSeconds: z.coerce.number().int().min(0).optional(),
  callState: z.nativeEnum(CallState).optional(),
  followUpScheduledAt: z.string().nullable().optional(),
  followUpPriority: z.nativeEnum(FollowUpPriority).default(FollowUpPriority.MEDIUM),
});

callsRouter.post('/:id/disposition', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = dispositionSchema.parse(req.body);
    const callLog = await prisma.callLog.findUnique({
      where: { id: String(req.params.id) },
      include: { lead: true },
    });

    if (!callLog) {
      throw new AppError('Call record not found', 404, 'CALL_NOT_FOUND');
    }

    const followUpAt = body.followUpScheduledAt ? new Date(body.followUpScheduledAt) : null;
    if (followUpAt && Number.isNaN(followUpAt.getTime())) {
      throw new AppError('Invalid follow-up date/time', 400, 'INVALID_DATE');
    }

    const result = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const transition = OUTCOME_TRANSITIONS[body.outcome];
      const targetStage = await tx.pipelineStage.findFirst({ where: { key: transition.stageKey } });

      // Never overwrite authentic ANDROID_CALL_LOG duration unless explicitly still MANUAL / unrecorded
      const shouldUpdateManualDuration =
        body.durationSeconds !== undefined && callLog.dataSource !== CallDataSource.ANDROID_CALL_LOG;

      const derivedState =
        body.callState ??
        (callLog.state === CallState.INITIATED || callLog.state === CallState.DIALER_OPENED
          ? body.outcome === DispositionOutcome.NO_ANSWER ||
            body.outcome === DispositionOutcome.BUSY ||
            body.outcome === DispositionOutcome.SWITCHED_OFF
            ? CallState.MISSED
            : CallState.COMPLETED
          : callLog.state);

      const updatedCall = await tx.callLog.update({
        where: { id: callLog.id },
        data: {
          outcome: body.outcome,
          notes: body.notes?.trim() || callLog.notes,
          state: derivedState,
          endedAt: callLog.endedAt ?? now,
          ...(shouldUpdateManualDuration ? { durationSeconds: body.durationSeconds } : {}),
        },
      });

      let disposition = null;
      let updatedLead = null;
      let followUp = null;

      if (callLog.leadId && callLog.lead) {
        const previousLeadStatus = callLog.lead.status;
        const newLeadStatus = transition.leadStatus;

        disposition = await tx.callDisposition.upsert({
          where: { callLogId: callLog.id },
          update: {
            outcome: body.outcome,
            notes: body.notes?.trim() || null,
            followUpScheduledAt: followUpAt,
            previousLeadStatus,
            newLeadStatus,
          },
          create: {
            callLogId: callLog.id,
            leadId: callLog.leadId,
            userId: req.user!.id,
            outcome: body.outcome,
            notes: body.notes?.trim() || null,
            followUpScheduledAt: followUpAt,
            previousLeadStatus,
            newLeadStatus,
          },
        });

        updatedLead = await tx.lead.update({
          where: { id: callLog.leadId },
          data: {
            status: newLeadStatus,
            ...(targetStage ? { pipelineStageId: targetStage.id } : {}),
            lastCallAt: updatedCall.startedAt,
            lastCallOutcome: body.outcome,
            callCount: { increment: 1 },
            ...(followUpAt ? { nextFollowUpAt: followUpAt } : {}),
          },
          include: {
            course: { select: { id: true, name: true } },
            source: { select: { id: true, name: true } },
            pipelineStage: { select: { id: true, key: true, name: true, color: true } },
          },
        });

        if (followUpAt) {
          followUp = await tx.followUp.create({
            data: {
              leadId: callLog.leadId,
              assignedToId: callLog.lead.assignedToId ?? req.user!.id,
              createdById: req.user!.id,
              scheduledAt: followUpAt,
              status: FollowUpStatus.PENDING,
              priority: body.followUpPriority,
              notes: body.notes?.trim() || `Follow-up after ${body.outcome.replace(/_/g, ' ')}`,
            },
          });
        }

        await tx.activityLog.create({
          data: {
            leadId: callLog.leadId,
            userId: req.user!.id,
            actionType: 'CALL_DISPOSITION',
            title: `Call outcome: ${body.outcome.replace(/_/g, ' ')}`,
            description: body.notes?.trim() || undefined,
            metadata: {
              callLogId: callLog.id,
              outcome: body.outcome,
              previousLeadStatus,
              newLeadStatus,
              followUpId: followUp?.id ?? null,
              dataSource: updatedCall.dataSource,
            },
          },
        });
      }

      return { callLog: updatedCall, disposition, lead: updatedLead, followUp };
    });

    await onAutoDialerCallEnded({
      callLogId: result.callLog.id,
      state: result.callLog.state,
      durationSeconds: result.callLog.durationSeconds,
      outcome: result.callLog.outcome,
    }).catch(() => {});

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

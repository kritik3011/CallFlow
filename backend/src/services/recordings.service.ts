import jwt from 'jsonwebtoken';
import {
  CallDirection,
  LeadStatus,
  Prisma,
  RecordingStatus,
  UserRole,
} from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { AuthUser } from '../middleware/auth';
import { RecordingPolicyConfig } from './recordingPolicy.service';
import { getAccessibleUserIdsForUser, isEmployeeRole } from './rbac.service';

export interface StreamTokenPayload {
  sub: string;
  recordingId: string;
  type: 'recording_stream';
}

export function createRecordingStreamToken(userId: string, recordingId: string): string {
  const payload: StreamTokenPayload = {
    sub: userId,
    recordingId,
    type: 'recording_stream',
  };
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, { expiresIn: '2h' });
}

export function verifyRecordingStreamToken(token: string): StreamTokenPayload {
  const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as StreamTokenPayload;
  if (!payload?.sub || !payload?.recordingId || payload.type !== 'recording_stream') {
    throw new AppError('Invalid recording stream token', 401, 'INVALID_TOKEN');
  }
  return payload;
}

export function canViewAllRecordings(user: AuthUser): boolean {
  if (isEmployeeRole(user.role)) return false;
  return user.role === UserRole.ADMIN || user.role === UserRole.CEO || Boolean(user.canViewAllLeads);
}

export async function buildRecordingScopeWhere(user: AuthUser): Promise<Prisma.CallRecordingWhereInput> {
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  if (accessibleIds === null) return {};
  return {
    OR: [
      { salespersonId: { in: accessibleIds } },
      { lead: { assignedToId: { in: accessibleIds } } },
    ],
  };
}

export async function assertCanAccessRecording(
  user: AuthUser,
  rec: { salespersonId: string | null; lead?: { assignedToId: string | null } | null }
): Promise<void> {
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  if (accessibleIds === null) return;
  if (
    (rec.salespersonId && accessibleIds.includes(rec.salespersonId)) ||
    (rec.lead?.assignedToId && accessibleIds.includes(rec.lead.assignedToId))
  ) {
    return;
  }
  throw new AppError('You do not have permission to access this recording', 403, 'FORBIDDEN');
}

export function canDownloadRecording(user: AuthUser, policy: RecordingPolicyConfig): boolean {
  if (user.role === UserRole.ADMIN || user.role === UserRole.CEO || user.isSuperAdmin) return true;
  if (user.role === UserRole.MANAGER) return policy.allowManagerDownload;
  return policy.allowSalespersonDownload;
}

export function parseRecordingDateRange(dateFromRaw?: unknown, dateToRaw?: unknown) {
  const createdAt: Prisma.DateTimeFilter = {};
  if (typeof dateFromRaw === 'string' && dateFromRaw.trim()) {
    const d = new Date(dateFromRaw.trim());
    if (!Number.isNaN(d.getTime())) {
      d.setHours(0, 0, 0, 0);
      createdAt.gte = d;
    }
  }
  if (typeof dateToRaw === 'string' && dateToRaw.trim()) {
    const d = new Date(dateToRaw.trim());
    if (!Number.isNaN(d.getTime())) {
      d.setHours(23, 59, 59, 999);
      createdAt.lte = d;
    }
  }
  return createdAt.gte || createdAt.lte ? createdAt : undefined;
}

export async function buildRecordingWhere(
  user: AuthUser,
  query: Record<string, unknown>
): Promise<Prisma.CallRecordingWhereInput> {
  const scopeWhere = await buildRecordingScopeWhere(user);
  const andFilters: Prisma.CallRecordingWhereInput[] = [
    { deletedAt: null },
    scopeWhere,
  ];

  const leadId = typeof query.leadId === 'string' ? query.leadId.trim() : '';
  if (leadId) andFilters.push({ leadId });

  const salespersonIdRaw =
    typeof query.salespersonId === 'string'
      ? query.salespersonId.trim()
      : typeof query.userId === 'string'
        ? query.userId.trim()
        : '';
  const accessibleIds = await getAccessibleUserIdsForUser(user);
  if (salespersonIdRaw && (accessibleIds === null || accessibleIds.includes(salespersonIdRaw))) {
    andFilters.push({ salespersonId: salespersonIdRaw });
  }

  const courseId = typeof query.courseId === 'string' ? query.courseId.trim() : '';
  if (courseId) {
    andFilters.push({ lead: { courseId } });
  }

  const leadStatus = typeof query.leadStatus === 'string' ? query.leadStatus.trim() : '';
  if (leadStatus && Object.values(LeadStatus).includes(leadStatus as LeadStatus)) {
    andFilters.push({ lead: { status: leadStatus as LeadStatus } });
  }

  const direction = typeof query.direction === 'string' ? query.direction.trim().toUpperCase() : '';
  if (direction && Object.values(CallDirection).includes(direction as CallDirection)) {
    andFilters.push({ callLog: { direction: direction as CallDirection } });
  }

  const recordingStatus = typeof query.recordingStatus === 'string' ? query.recordingStatus.trim().toUpperCase() : '';
  if (recordingStatus && Object.values(RecordingStatus).includes(recordingStatus as RecordingStatus)) {
    andFilters.push({ recordingStatus: recordingStatus as RecordingStatus });
  }

  const dateRange = parseRecordingDateRange(query.dateFrom, query.dateTo);
  if (dateRange) {
    andFilters.push({ createdAt: dateRange });
  }

  const search = typeof query.search === 'string' ? query.search.trim() : '';
  if (search) {
    andFilters.push({
      OR: [
        { lead: { name: { contains: search, mode: 'insensitive' } } },
        { lead: { normalizedPhone: { contains: search, mode: 'insensitive' } } },
        { callLog: { normalizedPhone: { contains: search, mode: 'insensitive' } } },
        { salesperson: { name: { contains: search, mode: 'insensitive' } } },
        { fileName: { contains: search, mode: 'insensitive' } },
      ],
    });
  }

  return { AND: andFilters };
}

export const recordingInclude = {
  callLog: {
    select: {
      id: true,
      phoneNumber: true,
      normalizedPhone: true,
      direction: true,
      state: true,
      dataSource: true,
      startedAt: true,
      endedAt: true,
      durationSeconds: true,
      outcome: true,
      notes: true,
      disposition: {
        select: {
          id: true,
          outcome: true,
          notes: true,
          followUpScheduledAt: true,
          previousLeadStatus: true,
          newLeadStatus: true,
          createdAt: true,
        },
      },
    },
  },
  lead: {
    select: {
      id: true,
      name: true,
      normalizedPhone: true,
      status: true,
      assignedToId: true,
      nextFollowUpAt: true,
      course: { select: { id: true, name: true } },
      followUps: {
        orderBy: { scheduledAt: 'desc' as const },
        take: 2,
        select: {
          id: true,
          scheduledAt: true,
          status: true,
          priority: true,
          notes: true,
        },
      },
    },
  },
  salesperson: {
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
    },
  },
  device: {
    select: {
      id: true,
      deviceName: true,
      androidVersion: true,
    },
  },
} satisfies Prisma.CallRecordingInclude;

export type PopulatedRecording = Prisma.CallRecordingGetPayload<{
  include: typeof recordingInclude;
}>;

export function serializeRecording(
  rec: PopulatedRecording,
  user: AuthUser,
  policy: RecordingPolicyConfig,
  includeStreamToken = true
) {
  const isPlayable = rec.recordingStatus === RecordingStatus.COMPLETED && Boolean(rec.storageKey) && !rec.deletedAt;
  return {
    id: rec.id,
    callLogId: rec.callLogId,
    leadId: rec.leadId,
    salespersonId: rec.salespersonId,
    deviceId: rec.deviceId,
    fileName: rec.fileName,
    fileSize: rec.fileSize,
    duration: rec.duration,
    mimeType: rec.mimeType,
    sha256: rec.sha256,
    sampleRate: rec.sampleRate,
    codec: rec.codec,
    channelInfo: rec.channelInfo,
    capabilityNote: rec.capabilityNote,
    recordingStatus: rec.recordingStatus,
    consentObtained: rec.consentObtained,
    consentMethod: rec.consentMethod,
    consentRecordedAt: rec.consentRecordedAt,
    recordingStartedAt: rec.recordingStartedAt,
    recordingEndedAt: rec.recordingEndedAt,
    retentionExpiresAt: rec.retentionExpiresAt,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    isPlayable,
    streamToken: isPlayable && includeStreamToken ? createRecordingStreamToken(user.id, rec.id) : null,
    canDownload: isPlayable && canDownloadRecording(user, policy),
    canDelete: user.role === UserRole.ADMIN && !rec.deletedAt,
    callLog: rec.callLog,
    lead: rec.lead,
    salesperson: rec.salesperson,
    device: rec.device,
  };
}

function getIsoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export async function computeRecordingAnalytics(where: Prisma.CallRecordingWhereInput) {
  const recordings = await prisma.callRecording.findMany({
    where: { AND: [{ deletedAt: null }, where] },
    select: {
      id: true,
      recordingStatus: true,
      duration: true,
      fileSize: true,
      createdAt: true,
      salespersonId: true,
      salesperson: { select: { id: true, name: true, email: true } },
      lead: { select: { course: { select: { name: true } } } },
    },
    orderBy: { createdAt: 'asc' },
  });

  let completedCount = 0;
  let failedCount = 0;
  let notSupportedCount = 0;
  let consentRequiredCount = 0;
  let unavailableCount = 0;
  let activeCount = 0;
  let totalRecordingDurationSeconds = 0;
  let totalFileSizeBytes = 0;

  const spMap = new Map<
    string,
    { userId: string; name: string; email: string; total: number; completed: number; failed: number; durationSeconds: number }
  >();
  const courseMap = new Map<
    string,
    { courseName: string; total: number; completed: number; failed: number; durationSeconds: number }
  >();
  const dailyMap = new Map<
    string,
    { date: string; total: number; completed: number; failed: number; durationSeconds: number }
  >();
  const weeklyMap = new Map<
    string,
    { week: string; total: number; completed: number; failed: number; durationSeconds: number }
  >();

  for (const r of recordings) {
    const isCompleted = r.recordingStatus === RecordingStatus.COMPLETED;
    const isFailed = r.recordingStatus === RecordingStatus.FAILED;
    if (isCompleted) {
      completedCount++;
      totalRecordingDurationSeconds += r.duration;
      totalFileSizeBytes += r.fileSize;
    } else if (isFailed) {
      failedCount++;
    } else if (r.recordingStatus === RecordingStatus.NOT_SUPPORTED) {
      notSupportedCount++;
    } else if (r.recordingStatus === RecordingStatus.CONSENT_REQUIRED) {
      consentRequiredCount++;
    } else if (r.recordingStatus === RecordingStatus.UNAVAILABLE) {
      unavailableCount++;
    } else {
      activeCount++;
    }

    const spKey = r.salespersonId ?? 'unassigned';
    const spEntry = spMap.get(spKey) ?? {
      userId: spKey,
      name: r.salesperson?.name ?? 'Unassigned',
      email: r.salesperson?.email ?? '',
      total: 0,
      completed: 0,
      failed: 0,
      durationSeconds: 0,
    };
    spEntry.total++;
    if (isCompleted) {
      spEntry.completed++;
      spEntry.durationSeconds += r.duration;
    } else if (isFailed) {
      spEntry.failed++;
    }
    spMap.set(spKey, spEntry);

    const courseName = r.lead?.course?.name ?? 'Unspecified';
    const cEntry = courseMap.get(courseName) ?? {
      courseName,
      total: 0,
      completed: 0,
      failed: 0,
      durationSeconds: 0,
    };
    cEntry.total++;
    if (isCompleted) {
      cEntry.completed++;
      cEntry.durationSeconds += r.duration;
    } else if (isFailed) {
      cEntry.failed++;
    }
    courseMap.set(courseName, cEntry);

    const dayKey = r.createdAt.toISOString().slice(0, 10);
    const dEntry = dailyMap.get(dayKey) ?? {
      date: dayKey,
      total: 0,
      completed: 0,
      failed: 0,
      durationSeconds: 0,
    };
    dEntry.total++;
    if (isCompleted) {
      dEntry.completed++;
      dEntry.durationSeconds += r.duration;
    } else if (isFailed) {
      dEntry.failed++;
    }
    dailyMap.set(dayKey, dEntry);

    const weekKey = getIsoWeekKey(r.createdAt);
    const wEntry = weeklyMap.get(weekKey) ?? {
      week: weekKey,
      total: 0,
      completed: 0,
      failed: 0,
      durationSeconds: 0,
    };
    wEntry.total++;
    if (isCompleted) {
      wEntry.completed++;
      wEntry.durationSeconds += r.duration;
    } else if (isFailed) {
      wEntry.failed++;
    }
    weeklyMap.set(weekKey, wEntry);
  }

  const totalRecordedCalls = completedCount;
  const totalAttempts = recordings.length;
  const recordingSuccessRate =
    totalAttempts > 0 ? Number(((completedCount / totalAttempts) * 100).toFixed(1)) : 0;
  const recordingFailureRate =
    totalAttempts > 0 ? Number(((failedCount / totalAttempts) * 100).toFixed(1)) : 0;

  return {
    summary: {
      totalAttempts,
      totalRecordedCalls,
      completedCount,
      failedCount,
      notSupportedCount,
      consentRequiredCount,
      unavailableCount,
      activeCount,
      recordingSuccessRate,
      recordingFailureRate,
      totalRecordingDurationSeconds,
      totalFileSizeBytes,
    },
    bySalesperson: Array.from(spMap.values())
      .map((s) => ({
        ...s,
        successRatePercent: s.total > 0 ? Number(((s.completed / s.total) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.total - a.total),
    byCourse: Array.from(courseMap.values()).sort((a, b) => b.total - a.total),
    dailyTrends: Array.from(dailyMap.values()),
    weeklyTrends: Array.from(weeklyMap.values()),
  };
}

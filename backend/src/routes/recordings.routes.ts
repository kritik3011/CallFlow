import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { RecordingStatus, UserRole } from '@prisma/client';
import { z } from 'zod';
import { AuthUser, requireAuth, requireRole } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { prisma } from '../db/prisma';
import { broadcastToUserClients, hashDeviceToken } from '../services/wsHub';
import { csvEscape } from '../services/leadExport.service';
import {
  ALLOWED_AUDIO_EXTENSIONS,
  ALLOWED_AUDIO_MIME_TYPES,
  createDecryptedAudioStreamFromSource,
  deleteEncryptedAudioFile,
  getEncryptedAudioMetadataFromSource,
  getTempUploadDir,
  inferAudioMimeType,
  saveEncryptedAudioFile,
} from '../services/recordingStorage.service';
import { getRecordingPolicy } from '../services/recordingPolicy.service';
import { extractRequestMeta, recordAuditLog } from '../services/audit.service';
import { resolveUserPermissions } from '../services/rbac.service';
import {
  assertCanAccessRecording,
  buildRecordingWhere,
  canDownloadRecording,
  computeRecordingAnalytics,
  recordingInclude,
  serializeRecording,
  verifyRecordingStreamToken,
} from '../services/recordings.service';

export const recordingsRouter = Router();

const MAX_RECORDING_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB

const recordingUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, getTempUploadDir());
    },
    filename: (_req, file, cb) => {
      const safeExt = path.extname(file.originalname || '').toLowerCase();
      const ext = ALLOWED_AUDIO_EXTENSIONS.has(safeExt) ? safeExt : '.m4a';
      cb(null, `rec-${Date.now()}-${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: MAX_RECORDING_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (ALLOWED_AUDIO_EXTENSIONS.has(ext) || ALLOWED_AUDIO_MIME_TYPES.has(mime)) {
      cb(null, true);
      return;
    }
    cb(new AppError('Unsupported recording file format. Upload AAC, M4A, MP3, WAV, OGG, WebM, 3GP, or AMR.', 400, 'INVALID_AUDIO_FORMAT'));
  },
});

async function resolveDeviceOrUserCaller(
  req: Request,
  res: Response
): Promise<{ userId: string; deviceId: string | null; isDevice: boolean }> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  }
  const token = authHeader.slice(7).trim();

  const device = await prisma.device.findFirst({
    where: {
      deviceTokenHash: hashDeviceToken(token),
      isActive: true,
      status: { not: 'REVOKED' },
    },
    select: { id: true, userId: true },
  });

  if (device) {
    return { userId: device.userId, deviceId: device.id, isDevice: true };
  }

  await new Promise<void>((resolve, reject) => {
    requireAuth(req, res, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  return { userId: req.user!.id, deviceId: null, isDevice: false };
}

async function authenticateStreamRequest(req: Request, res: Response): Promise<AuthUser> {
  if (req.headers.authorization?.startsWith('Bearer ')) {
    await new Promise<void>((resolve, reject) => {
      requireAuth(req, res, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    return req.user!;
  }

  const streamToken = typeof req.query.streamToken === 'string' ? req.query.streamToken.trim() : '';
  if (!streamToken) {
    throw new AppError('Authentication required for recording playback', 401, 'UNAUTHORIZED');
  }

  const payload = verifyRecordingStreamToken(streamToken);
  if (payload.recordingId !== String(req.params.id)) {
    throw new AppError('Stream token does not match requested recording', 403, 'FORBIDDEN');
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      canViewAllLeads: true,
      isSuperAdmin: true,
      managerId: true,
      darkMode: true,
    },
  });
  if (!user || !user.isActive) {
    throw new AppError('User account is inactive or missing', 401, 'ACCOUNT_INACTIVE');
  }

  const permissions = await resolveUserPermissions(
    user.id,
    user.role,
    user.isSuperAdmin,
    user.canViewAllLeads,
  );

  req.user = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    canViewAllLeads: user.canViewAllLeads,
    isSuperAdmin: user.isSuperAdmin,
    managerId: user.managerId,
    darkMode: user.darkMode,
    permissions,
  };
  return req.user;
}

const recordingStatusSchema = z.object({
  callLogId: z.string().uuid().optional(),
  callRequestId: z.string().uuid().optional(),
  status: z.enum([
    'RECORDING',
    'PROCESSING',
    'FAILED',
    'NOT_SUPPORTED',
    'CONSENT_REQUIRED',
    'UNAVAILABLE',
  ]),
  capabilityNote: z.string().max(500).optional(),
  consentObtained: z.boolean().optional(),
  consentMethod: z.string().max(80).optional(),
  recordingStartedAt: z.string().optional(),
  recordingEndedAt: z.string().optional(),
  codec: z.string().max(40).optional(),
  sampleRate: z.coerce.number().int().positive().optional(),
  channelInfo: z.string().max(60).optional(),
});

// Device or CRM endpoint to track pre-upload recording state (never marks COMPLETED without saved file)
recordingsRouter.post('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const caller = await resolveDeviceOrUserCaller(req, res);
    const body = recordingStatusSchema.parse(req.body);
    const callLogId = body.callLogId || body.callRequestId;
    if (!callLogId) {
      throw new AppError('callLogId or callRequestId is required', 400, 'CALL_ID_REQUIRED');
    }

    const callLog = await prisma.callLog.findUnique({
      where: { id: callLogId },
      select: { id: true, leadId: true, userId: true, deviceId: true },
    });
    if (!callLog) {
      throw new AppError('Associated call log not found', 404, 'CALL_NOT_FOUND');
    }

    const existing = await prisma.callRecording.findUnique({
      where: { callLogId: callLog.id },
      select: { id: true, recordingStatus: true, storageKey: true, deletedAt: true },
    });

    if (existing?.recordingStatus === RecordingStatus.COMPLETED && existing.storageKey && !existing.deletedAt) {
      res.status(409).json({
        success: false,
        error: { code: 'RECORDING_ALREADY_COMPLETED', message: 'A completed recording already exists for this call' },
      });
      return;
    }

    const startedAt = body.recordingStartedAt ? new Date(body.recordingStartedAt) : undefined;
    const endedAt = body.recordingEndedAt ? new Date(body.recordingEndedAt) : undefined;
    const statusEnum = body.status as RecordingStatus;

    const record = await prisma.callRecording.upsert({
      where: { callLogId: callLog.id },
      update: {
        deviceId: caller.deviceId ?? callLog.deviceId ?? undefined,
        recordingStatus: statusEnum,
        ...(body.capabilityNote !== undefined ? { capabilityNote: body.capabilityNote } : {}),
        ...(body.consentObtained !== undefined ? { consentObtained: body.consentObtained } : {}),
        ...(body.consentMethod ? { consentMethod: body.consentMethod, consentRecordedAt: new Date() } : {}),
        ...(startedAt && !Number.isNaN(startedAt.getTime()) ? { recordingStartedAt: startedAt } : {}),
        ...(endedAt && !Number.isNaN(endedAt.getTime()) ? { recordingEndedAt: endedAt } : {}),
        ...(body.codec ? { codec: body.codec } : {}),
        ...(body.sampleRate ? { sampleRate: body.sampleRate } : {}),
        ...(body.channelInfo ? { channelInfo: body.channelInfo } : {}),
      },
      create: {
        callLogId: callLog.id,
        leadId: callLog.leadId,
        salespersonId: callLog.userId ?? caller.userId,
        deviceId: caller.deviceId ?? callLog.deviceId,
        recordingStatus: statusEnum,
        capabilityNote: body.capabilityNote ?? null,
        consentObtained: body.consentObtained ?? false,
        consentMethod: body.consentMethod ?? null,
        consentRecordedAt: body.consentObtained ? new Date() : null,
        recordingStartedAt: startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt : null,
        recordingEndedAt: endedAt && !Number.isNaN(endedAt.getTime()) ? endedAt : null,
        codec: body.codec ?? null,
        sampleRate: body.sampleRate ?? null,
        channelInfo: body.channelInfo ?? null,
      },
    });

    broadcastToUserClients(callLog.userId ?? caller.userId, {
      type: 'RECORDING_STATUS_UPDATE',
      payload: {
        recordingId: record.id,
        callLogId: record.callLogId,
        leadId: record.leadId,
        recordingStatus: record.recordingStatus,
        capabilityNote: record.capabilityNote,
      },
    });

    res.json({ success: true, data: record });
  } catch (err) {
    next(err);
  }
});

const uploadMetaSchema = z.object({
  callLogId: z.string().uuid().optional(),
  callRequestId: z.string().uuid().optional(),
  duration: z.coerce.number().int().min(0).default(0),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  consentObtained: z
    .union([z.boolean(), z.string().transform((v) => v === 'true' || v === '1')])
    .optional(),
  consentMethod: z.string().max(80).optional(),
  sampleRate: z.coerce.number().int().positive().optional(),
  codec: z.string().max(40).optional(),
  channelInfo: z.string().max(60).optional(),
  capabilityNote: z.string().max(500).optional(),
  recordingStartedAt: z.string().optional(),
  recordingEndedAt: z.string().optional(),
});

// Upload encrypted audio recording from Android companion device or authenticated CRM user
recordingsRouter.post(
  '/upload',
  recordingUpload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    const tempPath = req.file?.path;
    try {
      const caller = await resolveDeviceOrUserCaller(req, res);
      if (!req.file || !tempPath) {
        throw new AppError('Audio file is required under field "file"', 400, 'FILE_REQUIRED');
      }

      const body = uploadMetaSchema.parse(req.body);
      const callLogId = body.callLogId || body.callRequestId;
      if (!callLogId) {
        throw new AppError('callLogId or callRequestId is required', 400, 'CALL_ID_REQUIRED');
      }

      const callLog = await prisma.callLog.findUnique({
        where: { id: callLogId },
        select: {
          id: true,
          leadId: true,
          userId: true,
          deviceId: true,
          durationSeconds: true,
          startedAt: true,
          endedAt: true,
        },
      });
      if (!callLog) {
        throw new AppError('Associated call log not found', 404, 'CALL_NOT_FOUND');
      }

      if (!caller.isDevice && req.user) {
        const canUpload =
          req.user.role === UserRole.ADMIN ||
          req.user.role === UserRole.MANAGER ||
          callLog.userId === req.user.id;
        if (!canUpload) {
          throw new AppError('You cannot upload recordings for another user call', 403, 'FORBIDDEN');
        }
      }

      const policy = await getRecordingPolicy();
      const consentObtained = Boolean(body.consentObtained);
      if (policy.requireParticipantConsent && !consentObtained) {
        throw new AppError(
          'Participant consent is required by company policy before storing call recordings',
          400,
          'CONSENT_REQUIRED'
        );
      }

      const existing = await prisma.callRecording.findUnique({
        where: { callLogId: callLog.id },
        select: { id: true, recordingStatus: true, storageKey: true, deletedAt: true },
      });

      if (existing?.recordingStatus === RecordingStatus.COMPLETED && existing.storageKey && !existing.deletedAt) {
        throw new AppError('A recording already exists for this call', 409, 'DUPLICATE_RECORDING');
      }

      const recordingId = existing?.id ?? crypto.randomUUID();
      const { storageKey, fileSize, sha256, encryptedBlob } = await saveEncryptedAudioFile(tempPath, recordingId);

      if (body.sha256 && body.sha256.toLowerCase() !== sha256.toLowerCase()) {
        await deleteEncryptedAudioFile(storageKey);
        throw new AppError('Uploaded recording failed SHA-256 integrity verification', 400, 'INTEGRITY_MISMATCH');
      }

      const safeDuration = body.duration > 0 ? body.duration : callLog.durationSeconds;
      const mimeType = inferAudioMimeType(req.file.originalname || 'recording.m4a', req.file.mimetype);
      const retentionExpiresAt = new Date(Date.now() + policy.retentionDays * 24 * 60 * 60 * 1000);
      const startedAt = body.recordingStartedAt ? new Date(body.recordingStartedAt) : callLog.startedAt;
      const endedAt = body.recordingEndedAt ? new Date(body.recordingEndedAt) : callLog.endedAt ?? new Date();

      const saved = await prisma.$transaction(async (tx) => {
        const upserted = await tx.callRecording.upsert({
          where: { callLogId: callLog.id },
          update: {
            leadId: callLog.leadId,
            salespersonId: callLog.userId ?? caller.userId,
            deviceId: caller.deviceId ?? callLog.deviceId,
            fileName: path.basename(req.file!.originalname || `call-${callLog.id}.m4a`),
            storageKey,
            encryptedBlob: encryptedBlob ? Uint8Array.from(encryptedBlob) : null,
            fileSize,
            duration: safeDuration,
            mimeType,
            sha256,
            sampleRate: body.sampleRate ?? 16000,
            codec: body.codec ?? 'AAC',
            channelInfo: body.channelInfo ?? 'OEM_CALL_RECORDER',
            capabilityNote: body.capabilityNote ?? null,
            recordingStatus: RecordingStatus.COMPLETED,
            consentObtained,
            consentMethod: body.consentMethod ?? (consentObtained ? 'CONFIRMED' : null),
            consentRecordedAt: consentObtained ? new Date() : null,
            recordingStartedAt: !Number.isNaN(startedAt.getTime()) ? startedAt : callLog.startedAt,
            recordingEndedAt: !Number.isNaN(endedAt.getTime()) ? endedAt : new Date(),
            retentionExpiresAt,
            deletedAt: null,
            deletedById: null,
            deletionReason: null,
          },
          create: {
            id: recordingId,
            callLogId: callLog.id,
            leadId: callLog.leadId,
            salespersonId: callLog.userId ?? caller.userId,
            deviceId: caller.deviceId ?? callLog.deviceId,
            fileName: path.basename(req.file!.originalname || `call-${callLog.id}.m4a`),
            storageKey,
            encryptedBlob: encryptedBlob ? Uint8Array.from(encryptedBlob) : null,
            fileSize,
            duration: safeDuration,
            mimeType,
            sha256,
            sampleRate: body.sampleRate ?? 16000,
            codec: body.codec ?? 'AAC',
            channelInfo: body.channelInfo ?? 'OEM_CALL_RECORDER',
            capabilityNote: body.capabilityNote ?? null,
            recordingStatus: RecordingStatus.COMPLETED,
            consentObtained,
            consentMethod: body.consentMethod ?? (consentObtained ? 'CONFIRMED' : null),
            consentRecordedAt: consentObtained ? new Date() : null,
            recordingStartedAt: !Number.isNaN(startedAt.getTime()) ? startedAt : callLog.startedAt,
            recordingEndedAt: !Number.isNaN(endedAt.getTime()) ? endedAt : new Date(),
            retentionExpiresAt,
          },
          include: recordingInclude,
        });

        await tx.activityLog.create({
          data: {
            leadId: callLog.leadId,
            userId: callLog.userId ?? caller.userId,
            actionType: 'RECORDING_SAVED',
            title: `Saved call recording (${safeDuration}s)`,
            metadata: {
              recordingId: upserted.id,
              callLogId: callLog.id,
              fileSize,
              sha256,
            },
          },
        });

        return upserted;
      });

      broadcastToUserClients(callLog.userId ?? caller.userId, {
        type: 'RECORDING_READY',
        payload: {
          recordingId: saved.id,
          callLogId: saved.callLogId,
          leadId: saved.leadId,
          duration: saved.duration,
          fileSize: saved.fileSize,
          recordingStatus: saved.recordingStatus,
        },
      });

      res.status(201).json({
        success: true,
        data: {
          id: saved.id,
          callLogId: saved.callLogId,
          leadId: saved.leadId,
          salespersonId: saved.salespersonId,
          fileName: saved.fileName,
          fileSize: saved.fileSize,
          duration: saved.duration,
          mimeType: saved.mimeType,
          sha256: saved.sha256,
          recordingStatus: saved.recordingStatus,
          createdAt: saved.createdAt,
        },
      });
    } catch (err) {
      next(err);
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        fs.promises.unlink(tempPath).catch(() => {});
      }
    }
  }
);

// Authenticated HTTP Range streaming for audio player
recordingsRouter.get('/:id/play', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authUser = await authenticateStreamRequest(req, res);
    const rec = await prisma.callRecording.findUnique({
      where: { id: String(req.params.id) },
      include: { lead: { select: { assignedToId: true } } },
    });

    if (!rec || rec.deletedAt) {
      throw new AppError('Recording not found', 404, 'RECORDING_NOT_FOUND');
    }
    await assertCanAccessRecording(authUser, rec);

    if (rec.recordingStatus !== RecordingStatus.COMPLETED || (!rec.storageKey && !rec.encryptedBlob)) {
      throw new AppError('Recording audio is not available for playback', 400, 'RECORDING_UNAVAILABLE');
    }

    const { plaintextSize } = await getEncryptedAudioMetadataFromSource(rec.storageKey, rec.encryptedBlob);
    const mimeType = rec.mimeType || 'audio/mp4';
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', 'private, no-store');

    const isInitialRange = !rangeHeader || rangeHeader.startsWith('bytes=0-');
    if (isInitialRange) {
      void prisma.activityLog
        .create({
          data: {
            leadId: rec.leadId,
            userId: authUser.id,
            actionType: 'RECORDING_ACCESSED',
            title: `Played call recording`,
            metadata: { recordingId: rec.id, callLogId: rec.callLogId },
          },
        })
        .catch(() => {});
    }

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${plaintextSize}`).end();
        return;
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), plaintextSize - 1) : plaintextSize - 1;

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= plaintextSize) {
        res.status(416).setHeader('Content-Range', `bytes */${plaintextSize}`).end();
        return;
      }

      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${plaintextSize}`);
      res.setHeader('Content-Length', String(chunkSize));

      const stream = await createDecryptedAudioStreamFromSource(rec.storageKey, rec.encryptedBlob, start, end);
      stream.on('error', next);
      stream.pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(plaintextSize));
    const stream = await createDecryptedAudioStreamFromSource(rec.storageKey, rec.encryptedBlob, 0, plaintextSize - 1);
    stream.on('error', next);
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

// Protect all remaining CRM endpoints with JWT authentication
recordingsRouter.use(requireAuth);

recordingsRouter.get('/analytics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const where = await buildRecordingWhere(req.user!, req.query as Record<string, unknown>);
    const analytics = await computeRecordingAnalytics(where);
    res.json({ success: true, data: analytics });
  } catch (err) {
    next(err);
  }
});

recordingsRouter.get('/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const where = await buildRecordingWhere(req.user!, req.query as Record<string, unknown>);

    const [recordings, analytics] = await Promise.all([
      prisma.callRecording.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 10000,
        include: recordingInclude,
      }),
      computeRecordingAnalytics(where),
    ]);

    const headers = [
      'Lead Name',
      'Phone Number',
      'Salesperson',
      'Salesperson Email',
      'Course Interest',
      'Lead Status',
      'Direction',
      'Call Date',
      'Call Duration (s)',
      'Recording Duration (s)',
      'Recording Status',
      'Consent Obtained',
      'File Size (bytes)',
      'Codec',
      'Capability / Note',
    ];

    const rows = recordings.map((r) => [
      r.lead?.name ?? 'Unlinked',
      r.lead?.normalizedPhone ?? r.callLog.normalizedPhone,
      r.salesperson?.name ?? 'Unassigned',
      r.salesperson?.email ?? '',
      r.lead?.course?.name ?? '',
      r.lead?.status ?? '',
      r.callLog.direction,
      r.callLog.startedAt.toISOString(),
      r.callLog.durationSeconds,
      r.duration,
      r.recordingStatus,
      r.consentObtained ? 'Yes' : 'No',
      r.fileSize,
      r.codec ?? '',
      r.capabilityNote ?? '',
    ]);

    const dateStamp = new Date().toISOString().slice(0, 10);
    if (format === 'csv') {
      const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="callflow-recordings-${dateStamp}.csv"`);
      res.send(csv);
      return;
    }

    const wb = new ExcelJS.Workbook();
    const listSheet = wb.addWorksheet('Call Recordings');
    listSheet.addRow(headers);
    listSheet.getRow(1).font = { bold: true };
    for (const r of rows) listSheet.addRow(r);

    const summarySheet = wb.addWorksheet('Recording Analytics');
    summarySheet.addRow(['Metric', 'Value']);
    summarySheet.getRow(1).font = { bold: true };
    summarySheet.addRow(['Total Attempts', analytics.summary.totalAttempts]);
    summarySheet.addRow(['Total Recorded Calls', analytics.summary.totalRecordedCalls]);
    summarySheet.addRow(['Success Rate (%)', analytics.summary.recordingSuccessRate]);
    summarySheet.addRow(['Failure Rate (%)', analytics.summary.recordingFailureRate]);
    summarySheet.addRow(['Total Recording Duration (s)', analytics.summary.totalRecordingDurationSeconds]);
    summarySheet.addRow(['Not Supported', analytics.summary.notSupportedCount]);
    summarySheet.addRow(['Consent Required', analytics.summary.consentRequiredCount]);
    summarySheet.addRow(['Unavailable', analytics.summary.unavailableCount]);

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="callflow-recordings-${dateStamp}.xlsx"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

recordingsRouter.get(
  '/deletion-history',
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [deletedRecordings, deletionAuditLogs] = await Promise.all([
        prisma.callRecording.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: 'desc' },
          take: 200,
          include: {
            lead: { select: { id: true, name: true, normalizedPhone: true } },
            salesperson: { select: { id: true, name: true, email: true } },
            deletedBy: { select: { id: true, name: true, email: true } },
          },
        }),
        prisma.activityLog.findMany({
          where: { actionType: 'RECORDING_DELETED' },
          orderBy: { createdAt: 'desc' },
          take: 200,
          include: {
            user: { select: { id: true, name: true, email: true } },
            lead: { select: { id: true, name: true, normalizedPhone: true } },
          },
        }),
      ]);

      res.json({
        success: true,
        data: {
          deletedRecordings: deletedRecordings.map((d) => ({
            id: d.id,
            callLogId: d.callLogId,
            leadId: d.leadId,
            lead: d.lead,
            salesperson: d.salesperson,
            deletedBy: d.deletedBy,
            deletedAt: d.deletedAt,
            deletionReason: d.deletionReason,
            duration: d.duration,
            fileSize: d.fileSize,
          })),
          auditLogs: deletionAuditLogs,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

recordingsRouter.get(
  '/access-logs',
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const logs = await prisma.activityLog.findMany({
        where: {
          actionType: { in: ['RECORDING_ACCESSED', 'RECORDING_DOWNLOADED', 'RECORDING_SAVED', 'RECORDING_DELETED'] },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: {
          user: { select: { id: true, name: true, email: true, role: true } },
          lead: { select: { id: true, name: true, normalizedPhone: true } },
        },
      });
      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

recordingsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 20)));
    const where = await buildRecordingWhere(req.user!, req.query as Record<string, unknown>);

    const [items, total, policy, analytics] = await Promise.all([
      prisma.callRecording.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: recordingInclude,
      }),
      prisma.callRecording.count({ where }),
      getRecordingPolicy(),
      computeRecordingAnalytics(where),
    ]);

    res.json({
      success: true,
      data: {
        items: items.map((r) => serializeRecording(r, req.user!, policy)),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
        summary: analytics.summary,
        policy,
      },
    });
  } catch (err) {
    next(err);
  }
});

recordingsRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const [rec, policy] = await Promise.all([
      prisma.callRecording.findUnique({
        where: { id: String(req.params.id) },
        include: recordingInclude,
      }),
      getRecordingPolicy(),
    ]);

    if (!rec || rec.deletedAt) {
      throw new AppError('Recording not found', 404, 'RECORDING_NOT_FOUND');
    }
    await assertCanAccessRecording(req.user!, rec);

    res.json({
      success: true,
      data: serializeRecording(rec, req.user!, policy),
    });
  } catch (err) {
    next(err);
  }
});

recordingsRouter.get('/:id/download', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const [rec, policy] = await Promise.all([
      prisma.callRecording.findUnique({
        where: { id: String(req.params.id) },
        include: { lead: { select: { assignedToId: true } } },
      }),
      getRecordingPolicy(),
    ]);

    if (!rec || rec.deletedAt) {
      throw new AppError('Recording not found', 404, 'RECORDING_NOT_FOUND');
    }
    await assertCanAccessRecording(req.user!, rec);

    if (!canDownloadRecording(req.user!, policy)) {
      throw new AppError('Downloading call recordings is disabled for your role by policy', 403, 'DOWNLOAD_FORBIDDEN');
    }

    if (rec.recordingStatus !== RecordingStatus.COMPLETED || (!rec.storageKey && !rec.encryptedBlob)) {
      throw new AppError('Recording file is unavailable', 400, 'RECORDING_UNAVAILABLE');
    }

    const { plaintextSize } = await getEncryptedAudioMetadataFromSource(rec.storageKey, rec.encryptedBlob);
    const downloadName = (rec.fileName || `callflow-recording-${rec.id}.m4a`).replace(/["\r\n]/g, '_');

    await prisma.activityLog.create({
      data: {
        leadId: rec.leadId,
        userId: req.user!.id,
        actionType: 'RECORDING_DOWNLOADED',
        title: `Downloaded call recording`,
        metadata: { recordingId: rec.id, callLogId: rec.callLogId },
      },
    });

    res.setHeader('Content-Type', rec.mimeType || 'audio/mp4');
    res.setHeader('Content-Length', String(plaintextSize));
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('Cache-Control', 'private, no-store');

    const stream = await createDecryptedAudioStreamFromSource(rec.storageKey, rec.encryptedBlob, 0, plaintextSize - 1);
    stream.on('error', next);
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

const deleteRecordingSchema = z.object({
  reason: z.string().trim().min(3, 'Deletion reason must be at least 3 characters').max(500),
});

// Strictly ADMIN-ONLY permanent deletion
recordingsRouter.delete(
  '/:id',
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = deleteRecordingSchema.parse(req.body ?? {});
      const rec = await prisma.callRecording.findUnique({
        where: { id: String(req.params.id) },
      });

      if (!rec || rec.deletedAt) {
        throw new AppError('Recording not found', 404, 'RECORDING_NOT_FOUND');
      }

      await deleteEncryptedAudioFile(rec.storageKey);

      const deletedAt = new Date();
      await prisma.$transaction(async (tx) => {
        await tx.callRecording.update({
          where: { id: rec.id },
          data: {
            storageKey: null,
            encryptedBlob: null,
            fileName: null,
            sha256: null,
            deletedAt,
            deletedById: req.user!.id,
            deletionReason: body.reason,
          },
        });

        await tx.activityLog.create({
          data: {
            leadId: rec.leadId,
            userId: req.user!.id,
            actionType: 'RECORDING_DELETED',
            title: `Permanently deleted call recording`,
            description: body.reason,
            metadata: {
              adminUserId: req.user!.id,
              recordingId: rec.id,
              leadId: rec.leadId,
              deletedAt: deletedAt.toISOString(),
              deletionReason: body.reason,
            },
          },
        });
      });

      const meta = extractRequestMeta(req);
      await recordAuditLog({
        actorId: req.user!.id,
        action: 'RECORDING_DELETED',
        resourceType: 'CALL_RECORDING',
        resourceId: rec.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        details: {
          leadId: rec.leadId,
          deletionReason: body.reason,
          deletedAt: deletedAt.toISOString(),
        },
      });

      res.json({
        success: true,
        data: {
          deletedRecordingId: rec.id,
          deletedById: req.user!.id,
          leadId: rec.leadId,
          deletedAt: deletedAt.toISOString(),
          reason: body.reason,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

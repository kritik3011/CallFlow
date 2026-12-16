import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { deleteEncryptedAudioFile } from './recordingStorage.service';

export interface RecordingPolicyConfig {
  autoRecordEnabled: boolean;
  requireParticipantConsent: boolean;
  retentionDays: number;
  allowManagerDownload: boolean;
  allowSalespersonDownload: boolean;
}

export const RECORDING_POLICY_KEY = 'recording_policy';

export const DEFAULT_RECORDING_POLICY: RecordingPolicyConfig = {
  autoRecordEnabled: true,
  requireParticipantConsent: true,
  retentionDays: 90,
  allowManagerDownload: true,
  allowSalespersonDownload: false,
};

export async function getRecordingPolicy(): Promise<RecordingPolicyConfig> {
  const row = await prisma.appSetting.findUnique({ where: { key: RECORDING_POLICY_KEY } });
  const raw = (row?.valueJson as Partial<RecordingPolicyConfig> | null) ?? {};
  return {
    autoRecordEnabled:
      typeof raw.autoRecordEnabled === 'boolean' ? raw.autoRecordEnabled : DEFAULT_RECORDING_POLICY.autoRecordEnabled,
    requireParticipantConsent:
      typeof raw.requireParticipantConsent === 'boolean'
        ? raw.requireParticipantConsent
        : DEFAULT_RECORDING_POLICY.requireParticipantConsent,
    retentionDays:
      typeof raw.retentionDays === 'number' && raw.retentionDays >= 1
        ? raw.retentionDays
        : DEFAULT_RECORDING_POLICY.retentionDays,
    allowManagerDownload:
      typeof raw.allowManagerDownload === 'boolean'
        ? raw.allowManagerDownload
        : DEFAULT_RECORDING_POLICY.allowManagerDownload,
    allowSalespersonDownload:
      typeof raw.allowSalespersonDownload === 'boolean'
        ? raw.allowSalespersonDownload
        : DEFAULT_RECORDING_POLICY.allowSalespersonDownload,
  };
}

export async function saveRecordingPolicy(
  patch: Partial<RecordingPolicyConfig>,
  updatedById: string
): Promise<RecordingPolicyConfig> {
  const current = await getRecordingPolicy();
  const merged: RecordingPolicyConfig = {
    ...current,
    ...patch,
  };
  await prisma.appSetting.upsert({
    where: { key: RECORDING_POLICY_KEY },
    update: { valueJson: merged as unknown as Prisma.InputJsonValue, updatedById },
    create: { key: RECORDING_POLICY_KEY, valueJson: merged as unknown as Prisma.InputJsonValue, updatedById },
  });
  return merged;
}

export async function purgeExpiredRecordings(triggeredByUserId?: string): Promise<number> {
  const now = new Date();
  const expired = await prisma.callRecording.findMany({
    where: {
      deletedAt: null,
      retentionExpiresAt: { lt: now },
    },
    select: {
      id: true,
      leadId: true,
      storageKey: true,
      fileName: true,
    },
  });

  if (expired.length === 0) return 0;

  for (const item of expired) {
    await deleteEncryptedAudioFile(item.storageKey);
  }

  await prisma.$transaction(async (tx) => {
    for (const item of expired) {
      await tx.callRecording.update({
        where: { id: item.id },
        data: {
          storageKey: null,
          encryptedBlob: null,
          fileName: null,
          sha256: null,
          deletedAt: now,
          deletedById: triggeredByUserId ?? null,
          deletionReason: 'Automated retention policy expiration',
        },
      });
      await tx.activityLog.create({
        data: {
          leadId: item.leadId,
          userId: triggeredByUserId ?? null,
          actionType: 'RECORDING_DELETED',
          title: 'Recording purged by retention policy',
          metadata: {
            recordingId: item.id,
            leadId: item.leadId,
            deletedAt: now.toISOString(),
            reason: 'Automated retention policy expiration',
          },
        },
      });
    }
  });

  return expired.length;
}

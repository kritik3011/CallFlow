import {
  AutoDialerCampaignStatus,
  AutoDialerItemStatus,
  CallDataSource,
  CallDirection,
  CallState,
  Prisma,
} from '@prisma/client';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { normalizeIndianPhone } from './phone.service';
import {
  broadcastToUserClients,
  dispatchCallToConnectedDevice,
  resolveConnectedDeviceForUser,
} from './wsHub';

const cooldownTimers = new Map<string, NodeJS.Timeout>();
const campaignLocks = new Map<string, Promise<unknown>>();

function withCampaignLock<T>(campaignId: string, fn: () => Promise<T>): Promise<T> {
  const prev = campaignLocks.get(campaignId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next
    .catch(() => {
      // Errors propagate through the returned `next` promise; keep the queue tail settled cleanly.
    })
    .finally(() => {
      if (campaignLocks.get(campaignId) === tracked) {
        campaignLocks.delete(campaignId);
      }
    });
  campaignLocks.set(campaignId, tracked);
  return next;
}

function clearCooldownTimer(campaignId: string) {
  const timer = cooldownTimers.get(campaignId);
  if (timer) {
    clearTimeout(timer);
    cooldownTimers.delete(campaignId);
  }
}

export function stopAllAutoDialerTimers() {
  for (const timer of cooldownTimers.values()) {
    clearTimeout(timer);
  }
  cooldownTimers.clear();
}

export const campaignSnapshotInclude = {
  salesperson: { select: { id: true, name: true, email: true, role: true } },
  createdBy: { select: { id: true, name: true, email: true } },
  items: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      lead: {
        select: {
          id: true,
          name: true,
          rawPhone: true,
          normalizedPhone: true,
          email: true,
          city: true,
          status: true,
          notes: true,
          callCount: true,
          lastCallAt: true,
          lastCallOutcome: true,
          nextFollowUpAt: true,
          course: { select: { id: true, name: true } },
          source: { select: { id: true, name: true } },
          callLogs: {
            orderBy: { startedAt: 'desc' as const },
            take: 5,
            select: {
              id: true,
              direction: true,
              state: true,
              startedAt: true,
              durationSeconds: true,
              outcome: true,
              notes: true,
              disposition: {
                select: {
                  outcome: true,
                  notes: true,
                  followUpScheduledAt: true,
                  createdAt: true,
                },
              },
            },
          },
          followUps: {
            orderBy: { scheduledAt: 'desc' as const },
            take: 3,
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
      callLog: {
        select: {
          id: true,
          state: true,
          durationSeconds: true,
          startedAt: true,
          endedAt: true,
          outcome: true,
          simSlot: true,
        },
      },
    },
  },
} satisfies Prisma.AutoDialerCampaignInclude;

export async function getCampaignSnapshot(campaignId: string) {
  const campaign = await prisma.autoDialerCampaign.findUnique({
    where: { id: campaignId },
    include: campaignSnapshotInclude,
  });
  if (!campaign) return null;

  let pending = 0;
  let dialing = 0;
  let connected = 0;
  let completed = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of campaign.items) {
    switch (item.status) {
      case AutoDialerItemStatus.PENDING:
        pending++;
        break;
      case AutoDialerItemStatus.DIALING:
        dialing++;
        break;
      case AutoDialerItemStatus.CONNECTED:
        connected++;
        break;
      case AutoDialerItemStatus.COMPLETED:
        completed++;
        break;
      case AutoDialerItemStatus.SKIPPED:
        skipped++;
        break;
      case AutoDialerItemStatus.FAILED:
        failed++;
        break;
    }
  }

  const total = campaign.items.length;
  const remaining = pending + dialing;
  const processed = connected + completed + skipped + failed;
  const currentItem =
    campaign.items.find((i) => i.id === campaign.currentItemId) ??
    campaign.items.find((i) => i.status === AutoDialerItemStatus.DIALING) ??
    campaign.items.find((i) => i.status === AutoDialerItemStatus.PENDING) ??
    null;

  const nowMs = Date.now();
  const cooldownSecondsLeft =
    campaign.status === AutoDialerCampaignStatus.COOLDOWN && campaign.nextCallScheduledAt
      ? Math.max(0, Math.ceil((campaign.nextCallScheduledAt.getTime() - nowMs) / 1000))
      : campaign.status === AutoDialerCampaignStatus.PAUSED
        ? campaign.cooldownRemainingSec
        : 0;

  return {
    ...campaign,
    serverTimeMs: nowMs,
    cooldownSecondsLeft,
    currentItem,
    counts: {
      total,
      pending,
      dialing,
      connected,
      completed,
      skipped,
      failed,
      processed,
      remaining,
    },
  };
}

async function emitCampaignState(campaignId: string) {
  const snapshot = await getCampaignSnapshot(campaignId);
  if (!snapshot) return null;
  broadcastToUserClients(snapshot.salespersonId, {
    type: 'AUTO_DIALER_STATE',
    payload: snapshot,
  });
  if (snapshot.createdById && snapshot.createdById !== snapshot.salespersonId) {
    broadcastToUserClients(snapshot.createdById, {
      type: 'AUTO_DIALER_STATE',
      payload: snapshot,
    });
  }
  return snapshot;
}

async function isCallCurrentlyActiveInCampaign(campaignId: string, currentCallLogId: string | null): Promise<boolean> {
  const activeDialing = await prisma.autoDialerItem.count({
    where: { campaignId, status: AutoDialerItemStatus.DIALING },
  });
  if (activeDialing > 0) return true;

  if (currentCallLogId) {
    const call = await prisma.callLog.findUnique({
      where: { id: currentCallLogId },
      select: { state: true },
    });
    if (
      call &&
      (call.state === CallState.INITIATED ||
        call.state === CallState.DIALER_OPENED ||
        call.state === CallState.RINGING ||
        call.state === CallState.ANSWERED)
    ) {
      return true;
    }
  }
  return false;
}

function scheduleCooldownTimer(campaignId: string, delayMs: number) {
  clearCooldownTimer(campaignId);
  const safeDelay = Math.max(100, delayMs);
  const timer = setTimeout(() => {
    cooldownTimers.delete(campaignId);
    void withCampaignLock(campaignId, async () => {
      await dialNextLeadUnlocked(campaignId, false);
    }).catch((err) => {
      console.error('[AutoDialer] Cooldown trigger error:', err);
    });
  }, safeDelay);
  timer.unref();
  cooldownTimers.set(campaignId, timer);
}

async function dialNextLeadUnlocked(campaignId: string, throwOnNoDevice = true) {
  const campaign = await prisma.autoDialerCampaign.findUnique({
    where: { id: campaignId },
  });
  if (!campaign) {
    throw new AppError('Auto dialer campaign not found', 404, 'CAMPAIGN_NOT_FOUND');
  }

  if (
    campaign.status !== AutoDialerCampaignStatus.RUNNING &&
    campaign.status !== AutoDialerCampaignStatus.COOLDOWN
  ) {
    return getCampaignSnapshot(campaignId);
  }

  // Safety invariant: NEVER start the next call while the previous call is still active
  const busy = await isCallCurrentlyActiveInCampaign(campaign.id, campaign.currentCallLogId);
  if (busy) {
    throw new AppError(
      'Cannot start the next call while the current call is still active.',
      409,
      'CALL_IN_PROGRESS'
    );
  }

  const nextItem = await prisma.autoDialerItem.findFirst({
    where: { campaignId: campaign.id, status: AutoDialerItemStatus.PENDING },
    orderBy: { sortOrder: 'asc' },
    include: {
      lead: {
        select: {
          id: true,
          name: true,
          normalizedPhone: true,
          status: true,
          course: { select: { name: true } },
        },
      },
    },
  });

  if (!nextItem) {
    clearCooldownTimer(campaign.id);
    await prisma.autoDialerCampaign.update({
      where: { id: campaign.id },
      data: {
        status: AutoDialerCampaignStatus.COMPLETED,
        currentItemId: null,
        currentCallLogId: null,
        nextCallScheduledAt: null,
        cooldownRemainingSec: 0,
        completedAt: new Date(),
      },
    });
    return emitCampaignState(campaign.id);
  }

  const connectedDevice = await resolveConnectedDeviceForUser(campaign.salespersonId);
  if (!connectedDevice) {
    clearCooldownTimer(campaign.id);
    await prisma.autoDialerCampaign.update({
      where: { id: campaign.id },
      data: {
        status: AutoDialerCampaignStatus.PAUSED,
        pausedAt: new Date(),
        nextCallScheduledAt: null,
        lastError: 'Android phone disconnected. Reconnect CallFlow Companion and click Resume.',
      },
    });
    await emitCampaignState(campaign.id);
    if (throwOnNoDevice) {
      throw new AppError(
        'Your Android phone is currently disconnected. Connect CallFlow Companion before starting the SIM auto dialer.',
        409,
        'PHONE_DISCONNECTED'
      );
    }
    return getCampaignSnapshot(campaign.id);
  }

  if (connectedDevice.isInCall) {
    throw new AppError(
      'Your mobile SIM is currently in an active call. Wait until it ends before dialing the next lead.',
      409,
      'CALL_IN_PROGRESS'
    );
  }

  const norm = normalizeIndianPhone(nextItem.lead.normalizedPhone);
  const normalizedPhone = norm.normalized ?? nextItem.lead.normalizedPhone.replace(/\s+/g, '');
  const displayPhone = norm.display ?? nextItem.lead.normalizedPhone;

  const callLog = await prisma.callLog.create({
    data: {
      leadId: nextItem.lead.id,
      userId: campaign.salespersonId,
      deviceId: connectedDevice.deviceId,
      phoneNumber: nextItem.lead.normalizedPhone,
      normalizedPhone,
      direction: CallDirection.OUTGOING,
      state: CallState.INITIATED,
      dataSource: CallDataSource.TELEPHONY_CALLBACK,
      simSlot: campaign.simSlot ?? null,
      startedAt: new Date(),
    },
  });

  await prisma.$transaction([
    prisma.autoDialerItem.update({
      where: { id: nextItem.id },
      data: {
        status: AutoDialerItemStatus.DIALING,
        callLogId: callLog.id,
        attemptCount: { increment: 1 },
        lastError: null,
        dialedAt: new Date(),
      },
    }),
    prisma.autoDialerCampaign.update({
      where: { id: campaign.id },
      data: {
        status: AutoDialerCampaignStatus.RUNNING,
        currentItemId: nextItem.id,
        currentCallLogId: callLog.id,
        nextCallScheduledAt: null,
        cooldownRemainingSec: 0,
        lastError: null,
      },
    }),
  ]);

  const dispatchRes = dispatchCallToConnectedDevice({
    userId: campaign.salespersonId,
    preferredDeviceId: connectedDevice.deviceId,
    callRequestId: callLog.id,
    leadId: nextItem.lead.id,
    leadName: nextItem.lead.name,
    phoneNumber: normalizedPhone,
    displayPhone,
    courseInterest: nextItem.lead.course?.name ?? null,
    leadStatus: nextItem.lead.status,
    simSlot: campaign.simSlot ?? null,
    autoDialerCampaignId: campaign.id,
  });

  if (!dispatchRes.dispatched) {
    await prisma.$transaction([
      prisma.callLog.update({
        where: { id: callLog.id },
        data: { state: CallState.FAILED, endedAt: new Date() },
      }),
      prisma.autoDialerItem.update({
        where: { id: nextItem.id },
        data: {
          status: AutoDialerItemStatus.FAILED,
          endedAt: new Date(),
          lastError: 'Lost WebSocket connection while dispatching call',
        },
      }),
      prisma.autoDialerCampaign.update({
        where: { id: campaign.id },
        data: {
          status: AutoDialerCampaignStatus.PAUSED,
          currentCallLogId: null,
          pausedAt: new Date(),
          lastError: 'Lost connection to Android phone while dispatching call',
        },
      }),
    ]);
    await emitCampaignState(campaign.id);
    if (throwOnNoDevice) {
      throw new AppError('Lost connection to Android phone while dispatching call', 409, 'PHONE_DISCONNECTED');
    }
    return getCampaignSnapshot(campaign.id);
  }

  await prisma.activityLog
    .create({
      data: {
        leadId: nextItem.lead.id,
        userId: campaign.salespersonId,
        actionType: 'CALL_DISPATCHED',
        title: `Auto Dialer dispatched SIM call (${connectedDevice.deviceName})`,
        metadata: {
          campaignId: campaign.id,
          callLogId: callLog.id,
          deviceId: connectedDevice.deviceId,
          simSlot: campaign.simSlot ?? null,
        },
      },
    })
    .catch(() => {});

  broadcastToUserClients(campaign.salespersonId, {
    type: 'CALL_STARTED',
    payload: {
      callRequestId: callLog.id,
      leadId: nextItem.lead.id,
      leadName: nextItem.lead.name,
      phoneNumber: normalizedPhone,
      state: callLog.state,
      dataSource: callLog.dataSource,
      startedAt: callLog.startedAt,
      deviceName: connectedDevice.deviceName,
      autoDialerCampaignId: campaign.id,
      gapSeconds: campaign.gapSeconds,
    },
  });

  return emitCampaignState(campaign.id);
}

export async function startCampaign(campaignId: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    clearCooldownTimer(campaignId);
    await prisma.autoDialerCampaign.update({
      where: { id: campaignId },
      data: {
        status: AutoDialerCampaignStatus.RUNNING,
        startedAt: campaign.startedAt ?? new Date(),
        pausedAt: null,
        completedAt: null,
        nextCallScheduledAt: null,
        cooldownRemainingSec: 0,
        lastError: null,
      },
    });
    return dialNextLeadUnlocked(campaignId, true);
  });
}

export async function pauseCampaign(campaignId: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    clearCooldownTimer(campaignId);
    let remainingSec = 0;
    if (campaign.status === AutoDialerCampaignStatus.COOLDOWN && campaign.nextCallScheduledAt) {
      remainingSec = Math.max(0, Math.ceil((campaign.nextCallScheduledAt.getTime() - Date.now()) / 1000));
    }

    await prisma.autoDialerCampaign.update({
      where: { id: campaignId },
      data: {
        status: AutoDialerCampaignStatus.PAUSED,
        pausedAt: new Date(),
        nextCallScheduledAt: null,
        cooldownRemainingSec: remainingSec,
      },
    });
    return emitCampaignState(campaignId);
  });
}

export async function cancelCampaignCooldown(campaignId: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    clearCooldownTimer(campaignId);
    await prisma.autoDialerCampaign.update({
      where: { id: campaignId },
      data: {
        status: AutoDialerCampaignStatus.PAUSED,
        pausedAt: new Date(),
        nextCallScheduledAt: null,
        cooldownRemainingSec: 0,
      },
    });
    return emitCampaignState(campaignId);
  });
}

export async function resumeCampaign(campaignId: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    const busy = await isCallCurrentlyActiveInCampaign(campaignId, campaign.currentCallLogId);
    if (busy) {
      await prisma.autoDialerCampaign.update({
        where: { id: campaignId },
        data: { status: AutoDialerCampaignStatus.RUNNING, pausedAt: null, lastError: null },
      });
      return emitCampaignState(campaignId);
    }

    if (campaign.cooldownRemainingSec > 0) {
      const nextAt = new Date(Date.now() + campaign.cooldownRemainingSec * 1000);
      await prisma.autoDialerCampaign.update({
        where: { id: campaignId },
        data: {
          status: AutoDialerCampaignStatus.COOLDOWN,
          pausedAt: null,
          nextCallScheduledAt: nextAt,
          lastError: null,
        },
      });
      scheduleCooldownTimer(campaignId, campaign.cooldownRemainingSec * 1000);
      return emitCampaignState(campaignId);
    }

    await prisma.autoDialerCampaign.update({
      where: { id: campaignId },
      data: {
        status: AutoDialerCampaignStatus.RUNNING,
        pausedAt: null,
        completedAt: null,
        nextCallScheduledAt: null,
        cooldownRemainingSec: 0,
        lastError: null,
      },
    });
    return dialNextLeadUnlocked(campaignId, true);
  });
}

export async function stopCampaign(campaignId: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    clearCooldownTimer(campaignId);
    await prisma.$transaction([
      prisma.autoDialerItem.updateMany({
        where: { campaignId, status: AutoDialerItemStatus.DIALING },
        data: { status: AutoDialerItemStatus.SKIPPED, endedAt: new Date(), lastError: 'Campaign stopped' },
      }),
      prisma.autoDialerCampaign.update({
        where: { id: campaignId },
        data: {
          status: AutoDialerCampaignStatus.STOPPED,
          currentCallLogId: null,
          nextCallScheduledAt: null,
          cooldownRemainingSec: 0,
          completedAt: new Date(),
        },
      }),
    ]);
    return emitCampaignState(campaignId);
  });
}

export async function skipLeadInCampaign(campaignId: string, itemId?: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    const busy = await isCallCurrentlyActiveInCampaign(campaignId, campaign.currentCallLogId);
    if (busy) {
      throw new AppError(
        'Cannot skip while the active phone call is still in progress. Finish the call first.',
        409,
        'CALL_IN_PROGRESS'
      );
    }

    const target = itemId
      ? await prisma.autoDialerItem.findFirst({ where: { id: itemId, campaignId } })
      : await prisma.autoDialerItem.findFirst({
          where: { campaignId, status: AutoDialerItemStatus.PENDING },
          orderBy: { sortOrder: 'asc' },
        });

    if (!target) {
      throw new AppError('No pending lead available to skip', 400, 'NO_PENDING_LEAD');
    }

    await prisma.autoDialerItem.update({
      where: { id: target.id },
      data: { status: AutoDialerItemStatus.SKIPPED, endedAt: new Date() },
    });

    const remainingPending = await prisma.autoDialerItem.count({
      where: { campaignId, status: AutoDialerItemStatus.PENDING },
    });
    if (remainingPending === 0) {
      clearCooldownTimer(campaignId);
      await prisma.autoDialerCampaign.update({
        where: { id: campaignId },
        data: {
          status: AutoDialerCampaignStatus.COMPLETED,
          currentItemId: null,
          currentCallLogId: null,
          nextCallScheduledAt: null,
          cooldownRemainingSec: 0,
          completedAt: new Date(),
        },
      });
      return emitCampaignState(campaignId);
    }

    if (
      campaign.status === AutoDialerCampaignStatus.RUNNING ||
      campaign.status === AutoDialerCampaignStatus.COOLDOWN
    ) {
      clearCooldownTimer(campaignId);
      await prisma.autoDialerCampaign.update({
        where: { id: campaignId },
        data: {
          status: AutoDialerCampaignStatus.RUNNING,
          nextCallScheduledAt: null,
          cooldownRemainingSec: 0,
        },
      });
      return dialNextLeadUnlocked(campaignId, true);
    }

    return emitCampaignState(campaignId);
  });
}

export async function safeNextLead(campaignId: string) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    const busy = await isCallCurrentlyActiveInCampaign(campaignId, campaign.currentCallLogId);
    if (busy) {
      throw new AppError(
        'Current SIM call is still active. The next lead can only start after the current call ends.',
        409,
        'CALL_IN_PROGRESS'
      );
    }

    if (campaign.status === AutoDialerCampaignStatus.COMPLETED) {
      throw new AppError('Campaign has already completed', 400, 'CAMPAIGN_ENDED');
    }

    clearCooldownTimer(campaignId);
    await prisma.autoDialerCampaign.update({
      where: { id: campaignId },
      data: {
        status: AutoDialerCampaignStatus.RUNNING,
        startedAt: campaign.startedAt ?? new Date(),
        pausedAt: null,
        completedAt: null,
        nextCallScheduledAt: null,
        cooldownRemainingSec: 0,
        lastError: null,
      },
    });
    return dialNextLeadUnlocked(campaignId, true);
  });
}

export async function updateCampaignSettings(
  campaignId: string,
  patch: { gapSeconds?: number; simSlot?: number | null; allowDuplicateLeads?: boolean }
) {
  return withCampaignLock(campaignId, async () => {
    const campaign = await prisma.autoDialerCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');

    let nextScheduledAt = campaign.nextCallScheduledAt;
    let cooldownRem = campaign.cooldownRemainingSec;

    if (patch.gapSeconds !== undefined && campaign.status === AutoDialerCampaignStatus.COOLDOWN) {
      const elapsedMs = campaign.nextCallScheduledAt
        ? Math.max(0, campaign.gapSeconds * 1000 - (campaign.nextCallScheduledAt.getTime() - Date.now()))
        : 0;
      const newDelayMs = Math.max(1000, patch.gapSeconds * 1000 - elapsedMs);
      nextScheduledAt = new Date(Date.now() + newDelayMs);
      cooldownRem = Math.ceil(newDelayMs / 1000);
      scheduleCooldownTimer(campaignId, newDelayMs);
    } else if (patch.gapSeconds !== undefined && campaign.status === AutoDialerCampaignStatus.PAUSED && cooldownRem > 0) {
      cooldownRem = Math.min(cooldownRem, patch.gapSeconds);
    }

    await prisma.autoDialerCampaign.update({
      where: { id: campaignId },
      data: {
        ...(patch.gapSeconds !== undefined ? { gapSeconds: patch.gapSeconds } : {}),
        ...(patch.simSlot !== undefined ? { simSlot: patch.simSlot } : {}),
        ...(patch.allowDuplicateLeads !== undefined ? { allowDuplicateLeads: patch.allowDuplicateLeads } : {}),
        nextCallScheduledAt: nextScheduledAt,
        cooldownRemainingSec: cooldownRem,
      },
    });

    return emitCampaignState(campaignId);
  });
}

/**
 * Called by wsHub or calls.routes whenever a dispatched call reaches a terminal state
 * (COMPLETED, MISSED, REJECTED, FAILED) or has its disposition saved.
 */
export async function onAutoDialerCallEnded(params: {
  callLogId: string;
  state: CallState;
  durationSeconds?: number;
  outcome?: string | null;
}) {
  const item = await prisma.autoDialerItem.findFirst({
    where: { callLogId: params.callLogId, status: AutoDialerItemStatus.DIALING },
    select: { id: true, campaignId: true },
  });
  if (!item) return;

  await withCampaignLock(item.campaignId, async () => {
    const freshItem = await prisma.autoDialerItem.findUnique({
      where: { id: item.id },
      select: { id: true, status: true, campaignId: true },
    });
    if (!freshItem || freshItem.status !== AutoDialerItemStatus.DIALING) return;

    const callLog = await prisma.callLog.findUnique({
      where: { id: params.callLogId },
      select: { durationSeconds: true, outcome: true, state: true },
    });
    const dur = params.durationSeconds ?? callLog?.durationSeconds ?? 0;

    const nextStatus =
      params.state === CallState.FAILED
        ? AutoDialerItemStatus.FAILED
        : dur > 0
          ? AutoDialerItemStatus.CONNECTED
          : AutoDialerItemStatus.COMPLETED;

    await prisma.autoDialerItem.update({
      where: { id: freshItem.id },
      data: {
        status: nextStatus,
        endedAt: new Date(),
        outcome: params.outcome ?? callLog?.outcome ?? params.state,
        ...(nextStatus === AutoDialerItemStatus.FAILED
          ? { lastError: 'SIM call failed or device unreachable' }
          : {}),
      },
    });

    const campaign = await prisma.autoDialerCampaign.findUnique({
      where: { id: freshItem.campaignId },
    });
    if (!campaign) return;

    const remainingPending = await prisma.autoDialerItem.count({
      where: { campaignId: campaign.id, status: AutoDialerItemStatus.PENDING },
    });

    if (remainingPending === 0) {
      clearCooldownTimer(campaign.id);
      await prisma.autoDialerCampaign.update({
        where: { id: campaign.id },
        data: {
          status: AutoDialerCampaignStatus.COMPLETED,
          currentCallLogId: null,
          nextCallScheduledAt: null,
          cooldownRemainingSec: 0,
          completedAt: new Date(),
        },
      });
      await emitCampaignState(campaign.id);
      return;
    }

    if (campaign.status === AutoDialerCampaignStatus.RUNNING) {
      const delayMs = Math.max(1, campaign.gapSeconds) * 1000;
      const nextAt = new Date(Date.now() + delayMs);
      await prisma.autoDialerCampaign.update({
        where: { id: campaign.id },
        data: {
          status: AutoDialerCampaignStatus.COOLDOWN,
          currentCallLogId: null,
          nextCallScheduledAt: nextAt,
          cooldownRemainingSec: campaign.gapSeconds,
        },
      });
      scheduleCooldownTimer(campaign.id, delayMs);
      await emitCampaignState(campaign.id);
      return;
    }

    await prisma.autoDialerCampaign.update({
      where: { id: campaign.id },
      data: { currentCallLogId: null },
    });
    await emitCampaignState(campaign.id);
  });
}

export async function onAutoDialerDeviceDisconnected(userId: string) {
  const activeCampaigns = await prisma.autoDialerCampaign.findMany({
    where: {
      salespersonId: userId,
      status: { in: [AutoDialerCampaignStatus.RUNNING, AutoDialerCampaignStatus.COOLDOWN] },
    },
    select: { id: true },
  });

  for (const c of activeCampaigns) {
    await withCampaignLock(c.id, async () => {
      clearCooldownTimer(c.id);
      const curr = await prisma.autoDialerCampaign.findUnique({ where: { id: c.id } });
      if (!curr) return;
      const remainingSec =
        curr.status === AutoDialerCampaignStatus.COOLDOWN && curr.nextCallScheduledAt
          ? Math.max(0, Math.ceil((curr.nextCallScheduledAt.getTime() - Date.now()) / 1000))
          : 0;

      await prisma.autoDialerCampaign.update({
        where: { id: c.id },
        data: {
          status: AutoDialerCampaignStatus.PAUSED,
          pausedAt: new Date(),
          nextCallScheduledAt: null,
          cooldownRemainingSec: remainingSec,
          lastError: 'Android phone disconnected. Auto dialer paused safely.',
        },
      });
      await emitCampaignState(c.id);
    });
  }
}

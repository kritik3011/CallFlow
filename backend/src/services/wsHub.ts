import { Server as HttpServer, IncomingMessage } from 'http';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { CallDataSource, CallDirection, CallState, DeviceStatus, RecordingStatus } from '@prisma/client';
import { RawData, WebSocket, WebSocketServer } from 'ws';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { normalizeIndianPhone } from './phone.service';

interface SimAccountInfo {
  slot: number;
  label: string;
  carrier?: string;
}

interface ConnectedDeviceSocket {
  socket: WebSocket;
  deviceId: string;
  userId: string;
  deviceName: string;
  batteryLevel?: number | null;
  networkType?: string | null;
  isInCall?: boolean;
  simAccounts?: SimAccountInfo[];
  capabilityKey?: string;
  lastSeenAt: Date;
}

function notifyAutoDialerCallEnded(params: {
  callLogId: string;
  state: CallState;
  durationSeconds?: number;
}) {
  void import('./autoDialer.service')
    .then(({ onAutoDialerCallEnded }) => onAutoDialerCallEnded(params))
    .catch((err) => {
      console.error('[wsHub] AutoDialer call-ended hook failed:', err);
    });
}

function notifyAutoDialerDeviceDisconnected(userId: string) {
  void import('./autoDialer.service')
    .then(({ onAutoDialerDeviceDisconnected }) => onAutoDialerDeviceDisconnected(userId))
    .catch((err) => {
      console.error('[wsHub] AutoDialer disconnect hook failed:', err);
    });
}

interface DisconnectGraceEntry {
  timer: NodeJS.Timeout;
  userId: string;
  deviceId: string;
}

interface PendingAckDispatch {
  userId: string;
  deviceId: string;
  payload: Record<string, unknown>;
  expiresAt: number;
}

const DISCONNECT_GRACE_MS = 12_000;
const WS_KEEPALIVE_INTERVAL_MS = 20_000;
const MAX_MISSED_PINGS = 3;
const STALE_PROBE_AGE_MS = 25_000;
const PING_PROBE_TIMEOUT_MS = 2_500;
const RECONNECT_WAIT_MS = 4_000;
const PENDING_ACK_TTL_MS = 15_000;

const clientSocketsByUser = new Map<string, Set<WebSocket>>();
const deviceSocketsById = new Map<string, ConnectedDeviceSocket>();
const disconnectTimersByDeviceId = new Map<string, DisconnectGraceEntry>();
const deviceConnectWaitersByUser = new Map<string, Set<(conn: ConnectedDeviceSocket) => void>>();
const pendingAckByRequestId = new Map<string, PendingAckDispatch>();
const missedPingCount = new WeakMap<WebSocket, number>();

function clearDisconnectGrace(deviceId: string) {
  const entry = disconnectTimersByDeviceId.get(deviceId);
  if (entry) {
    clearTimeout(entry.timer);
    disconnectTimersByDeviceId.delete(deviceId);
  }
}

function hasReconnectingDeviceForUser(userId: string, preferredDeviceId?: string | null): boolean {
  if (preferredDeviceId) {
    return disconnectTimersByDeviceId.has(preferredDeviceId);
  }
  for (const entry of disconnectTimersByDeviceId.values()) {
    if (entry.userId === userId) return true;
  }
  return false;
}

function waitForUserDeviceReconnect(
  userId: string,
  preferredDeviceId?: string | null,
  timeoutMs = RECONNECT_WAIT_MS
): Promise<ConnectedDeviceSocket | null> {
  const immediate = getConnectedDeviceForUser(userId, preferredDeviceId);
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let settled = false;
    let waiters = deviceConnectWaitersByUser.get(userId);
    if (!waiters) {
      waiters = new Set();
      deviceConnectWaitersByUser.set(userId, waiters);
    }

    const cleanup = () => {
      waiters?.delete(onConnected);
      if (waiters && waiters.size === 0) {
        deviceConnectWaitersByUser.delete(userId);
      }
      clearTimeout(timer);
    };

    const onConnected = (conn: ConnectedDeviceSocket) => {
      if (settled) return;
      if (preferredDeviceId && conn.deviceId !== preferredDeviceId) return;
      settled = true;
      cleanup();
      resolve(conn);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(getConnectedDeviceForUser(userId, preferredDeviceId));
    }, timeoutMs);
    timer.unref();

    waiters.add(onConnected);
  });
}

function pingSocket(ws: WebSocket, timeoutMs = PING_PROBE_TIMEOUT_MS): Promise<boolean> {
  if (ws.readyState !== WebSocket.OPEN) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      ws.off('pong', onPong);
      ws.off('close', onClose);
      clearTimeout(timer);
      resolve(ok);
    };
    const onPong = () => finish(true);
    const onClose = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref();

    ws.once('pong', onPong);
    ws.once('close', onClose);
    try {
      ws.ping();
    } catch {
      finish(false);
    }
  });
}

export function hashDeviceToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function sendJson(ws: WebSocket, event: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(event));
  }
}

export function broadcastToUserClients(userId: string, event: Record<string, unknown>) {
  const sockets = clientSocketsByUser.get(userId);
  if (!sockets) return;
  for (const ws of sockets) {
    sendJson(ws, event);
  }
}

export function getConnectedDeviceForUser(userId: string, preferredDeviceId?: string | null): ConnectedDeviceSocket | null {
  if (preferredDeviceId) {
    const preferred = deviceSocketsById.get(preferredDeviceId);
    if (preferred && preferred.userId === userId && preferred.socket.readyState === WebSocket.OPEN) {
      return preferred;
    }
  }
  let latest: ConnectedDeviceSocket | null = null;
  for (const conn of deviceSocketsById.values()) {
    if (conn.userId === userId && conn.socket.readyState === WebSocket.OPEN) {
      if (!latest || conn.lastSeenAt > latest.lastSeenAt) {
        latest = conn;
      }
    }
  }
  return latest;
}

export function getDeviceLiveMetadata(deviceId: string): {
  isInCall: boolean;
  simAccounts: SimAccountInfo[];
} {
  const conn = deviceSocketsById.get(deviceId);
  if (!conn || conn.socket.readyState !== WebSocket.OPEN) {
    return { isInCall: false, simAccounts: [] };
  }
  return {
    isInCall: Boolean(conn.isInCall),
    simAccounts: conn.simAccounts ?? [],
  };
}

export function isDeviceLive(deviceId: string): boolean {
  const conn = deviceSocketsById.get(deviceId);
  return Boolean(conn && conn.socket.readyState === WebSocket.OPEN) || disconnectTimersByDeviceId.has(deviceId);
}

export function disconnectDeviceSocket(deviceId: string, reason = 'Device unpaired') {
  clearDisconnectGrace(deviceId);
  const conn = deviceSocketsById.get(deviceId);
  if (conn) {
    try {
      conn.socket.close(4001, reason);
    } catch {
      // ignore close errors
    }
    deviceSocketsById.delete(deviceId);
  }
}

export async function resolveConnectedDeviceForUser(
  userId: string,
  preferredDeviceId?: string | null
): Promise<ConnectedDeviceSocket | null> {
  let conn = getConnectedDeviceForUser(userId, preferredDeviceId);

  if (conn) {
    const ageMs = Date.now() - conn.lastSeenAt.getTime();
    if (ageMs <= STALE_PROBE_AGE_MS) {
      return conn;
    }
    const ok = await pingSocket(conn.socket, PING_PROBE_TIMEOUT_MS);
    if (ok && conn.socket.readyState === WebSocket.OPEN) {
      conn.lastSeenAt = new Date();
      missedPingCount.set(conn.socket, 0);
      return conn;
    }
    // Terminate half-dead socket so phone reconnects cleanly, then wait briefly
    try {
      conn.socket.terminate();
    } catch {
      // ignore
    }
    conn = await waitForUserDeviceReconnect(userId, preferredDeviceId, RECONNECT_WAIT_MS);
    return conn;
  }

  if (hasReconnectingDeviceForUser(userId, preferredDeviceId)) {
    return waitForUserDeviceReconnect(userId, preferredDeviceId, RECONNECT_WAIT_MS);
  }

  return null;
}

export function dispatchCallToConnectedDevice(params: {
  userId: string;
  preferredDeviceId?: string | null;
  callRequestId: string;
  leadId?: string | null;
  leadName: string;
  phoneNumber: string;
  displayPhone: string;
  courseInterest?: string | null;
  leadStatus?: string | null;
  simSlot?: number | null;
  autoDialerCampaignId?: string | null;
}): { dispatched: boolean; deviceId?: string; deviceName?: string } {
  const conn = getConnectedDeviceForUser(params.userId, params.preferredDeviceId);
  if (!conn) {
    return { dispatched: false };
  }

  const eventPayload = {
    callRequestId: params.callRequestId,
    leadId: params.leadId ?? null,
    leadName: params.leadName,
    phoneNumber: params.phoneNumber,
    displayPhone: params.displayPhone,
    courseInterest: params.courseInterest ?? null,
    leadStatus: params.leadStatus ?? null,
    simSlot: params.simSlot ?? null,
    autoDialerCampaignId: params.autoDialerCampaignId ?? null,
    timestamp: new Date().toISOString(),
  };

  pendingAckByRequestId.set(params.callRequestId, {
    userId: params.userId,
    deviceId: conn.deviceId,
    payload: eventPayload,
    expiresAt: Date.now() + PENDING_ACK_TTL_MS,
  });

  sendJson(conn.socket, {
    type: 'CALL_DISPATCH',
    payload: eventPayload,
  });

  return {
    dispatched: true,
    deviceId: conn.deviceId,
    deviceName: conn.deviceName,
  };
}

function mapIncomingCallState(rawState?: string): CallState | null {
  if (!rawState) return null;
  const upper = rawState.toUpperCase();
  if (upper === 'OFFHOOK_ACTIVE' || upper === 'OFFHOOK' || upper === 'ANSWERED') return CallState.ANSWERED;
  if (upper === 'ENDED' || upper === 'COMPLETED') return CallState.COMPLETED;
  if (upper === 'DIALER_OPENED' || upper === 'RECEIVED_BY_PHONE') return CallState.DIALER_OPENED;
  if (upper === 'RINGING') return CallState.RINGING;
  if (upper === 'INITIATED') return CallState.INITIATED;
  if (upper === 'MISSED') return CallState.MISSED;
  if (upper === 'REJECTED') return CallState.REJECTED;
  if (upper === 'FAILED') return CallState.FAILED;
  return null;
}

function extractToken(req: IncomingMessage, urlObj: URL): string | null {
  const queryToken = urlObj.searchParams.get('token')?.trim();
  if (queryToken) return queryToken;
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

async function handleDeviceMessage(conn: ConnectedDeviceSocket, raw: string) {
  let parsed: { type?: string; payload?: Record<string, unknown> };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }

  const type = String(parsed.type || '').toUpperCase();
  const payload = parsed.payload ?? {};

  if (type === 'HEARTBEAT' || type === 'PING') {
    const prevBattery = conn.batteryLevel;
    const prevNetwork = conn.networkType;
    const prevInCall = conn.isInCall;
    const prevSimKey = JSON.stringify(conn.simAccounts ?? []);
    conn.lastSeenAt = new Date();
    const battery = typeof payload.batteryLevel === 'number' ? payload.batteryLevel : conn.batteryLevel;
    const networkType = typeof payload.networkType === 'string' ? payload.networkType : conn.networkType;
    conn.batteryLevel = battery ?? null;
    conn.networkType = networkType ?? null;
    if (typeof payload.telecomInCall === 'boolean') {
      conn.isInCall = payload.telecomInCall;
    }
    if (Array.isArray(payload.simAccounts)) {
      conn.simAccounts = (payload.simAccounts as Array<Record<string, unknown>>)
        .filter((s) => typeof s?.slot === 'number')
        .map((s) => ({
          slot: Number(s.slot),
          label: typeof s.label === 'string' ? s.label : `SIM ${Number(s.slot) + 1}`,
          ...(typeof s.carrier === 'string' ? { carrier: s.carrier } : {}),
        }));
    }

    await prisma.device
      .update({
        where: { id: conn.deviceId },
        data: {
          status: DeviceStatus.CONNECTED,
          lastSeenAt: conn.lastSeenAt,
          ...(battery !== undefined ? { batteryLevel: battery } : {}),
          ...(networkType !== undefined ? { networkType } : {}),
          ...(payload.permissions ? { permissionsJson: payload.permissions as object } : {}),
          ...(payload.recordingCapability ? { recordingCapabilityJson: payload.recordingCapability as object } : {}),
        },
      })
      .catch(() => {});

    sendJson(conn.socket, { type: 'HEARTBEAT_ACK', timestamp: conn.lastSeenAt.toISOString() });
    const simChanged = prevSimKey !== JSON.stringify(conn.simAccounts ?? []);
    const nextCapKey = JSON.stringify({
      p: payload.permissions ?? null,
      c: payload.recordingCapability ?? null,
    });
    const capChanged = conn.capabilityKey !== nextCapKey;
    conn.capabilityKey = nextCapKey;

    if (prevBattery !== conn.batteryLevel || prevNetwork !== conn.networkType || prevInCall !== conn.isInCall || simChanged || capChanged) {
      broadcastToUserClients(conn.userId, {
        type: 'DEVICE_STATUS',
        payload: {
          deviceId: conn.deviceId,
          deviceName: conn.deviceName,
          status: DeviceStatus.CONNECTED,
          batteryLevel: conn.batteryLevel,
          networkType: conn.networkType,
          isInCall: conn.isInCall ?? false,
          simAccounts: conn.simAccounts ?? [],
          ...(payload.permissions ? { permissionsJson: payload.permissions } : {}),
          ...(payload.recordingCapability ? { recordingCapabilityJson: payload.recordingCapability } : {}),
          lastSeenAt: conn.lastSeenAt.toISOString(),
        },
      });
    }
    return;
  }

  if (type === 'RECORDING_STATUS') {
    const callRequestId = typeof payload.callRequestId === 'string' ? payload.callRequestId : '';
    const rawStatus = typeof payload.status === 'string' ? payload.status.toUpperCase() : '';
    const allowedPreUpload = new Set<RecordingStatus>([
      RecordingStatus.RECORDING,
      RecordingStatus.PROCESSING,
      RecordingStatus.FAILED,
      RecordingStatus.NOT_SUPPORTED,
      RecordingStatus.CONSENT_REQUIRED,
      RecordingStatus.UNAVAILABLE,
    ]);
    if (!callRequestId || !allowedPreUpload.has(rawStatus as RecordingStatus)) return;

    const callLog = await prisma.callLog.findUnique({
      where: { id: callRequestId },
      select: { id: true, leadId: true, userId: true, deviceId: true },
    });
    if (!callLog) return;

    const existing = await prisma.callRecording.findUnique({
      where: { callLogId: callLog.id },
      select: { id: true, recordingStatus: true, storageKey: true, deletedAt: true },
    });
    if (existing?.recordingStatus === RecordingStatus.COMPLETED && existing.storageKey && !existing.deletedAt) {
      return;
    }

    const consentObtained = typeof payload.consentObtained === 'boolean' ? payload.consentObtained : undefined;
    const consentMethod = typeof payload.consentMethod === 'string' ? payload.consentMethod : undefined;
    const capabilityNote = typeof payload.capabilityNote === 'string' ? payload.capabilityNote : undefined;

    const rec = await prisma.callRecording.upsert({
      where: { callLogId: callLog.id },
      update: {
        deviceId: conn.deviceId,
        recordingStatus: rawStatus as RecordingStatus,
        ...(capabilityNote !== undefined ? { capabilityNote } : {}),
        ...(consentObtained !== undefined ? { consentObtained } : {}),
        ...(consentMethod ? { consentMethod, consentRecordedAt: new Date() } : {}),
      },
      create: {
        callLogId: callLog.id,
        leadId: callLog.leadId,
        salespersonId: callLog.userId ?? conn.userId,
        deviceId: conn.deviceId,
        recordingStatus: rawStatus as RecordingStatus,
        capabilityNote: capabilityNote ?? null,
        consentObtained: consentObtained ?? false,
        consentMethod: consentMethod ?? null,
        consentRecordedAt: consentObtained ? new Date() : null,
      },
    });

    broadcastToUserClients(conn.userId, {
      type: 'RECORDING_STATUS_UPDATE',
      payload: {
        recordingId: rec.id,
        callLogId: rec.callLogId,
        leadId: rec.leadId,
        recordingStatus: rec.recordingStatus,
        capabilityNote: rec.capabilityNote,
      },
    });
    return;
  }

  if (type === 'CALL_ACK') {
    const callRequestId = typeof payload.callRequestId === 'string' ? payload.callRequestId : '';
    const ackStatus = typeof payload.status === 'string' ? payload.status : 'DIALER_OPENED';
    if (!callRequestId) return;
    pendingAckByRequestId.delete(callRequestId);

    const mapped = mapIncomingCallState(ackStatus) ?? CallState.DIALER_OPENED;
    await prisma.callLog.updateMany({
      where: { id: callRequestId, dataSource: { not: CallDataSource.ANDROID_CALL_LOG } },
      data: {
        state: mapped,
        dataSource: CallDataSource.TELEPHONY_CALLBACK,
        ...(mapped === CallState.FAILED ? { endedAt: new Date() } : {}),
      },
    });

    broadcastToUserClients(conn.userId, {
      type: 'CALL_STATE_UPDATE',
      payload: {
        callRequestId,
        deviceId: conn.deviceId,
        state: mapped,
        ackStatus,
        reason: payload.reason ?? null,
        source: 'DIAL_INTENT',
        timestamp: new Date().toISOString(),
      },
    });

    if (mapped === CallState.FAILED) {
      conn.isInCall = false;
      notifyAutoDialerCallEnded({
        callLogId: callRequestId,
        state: CallState.FAILED,
      });
    }
    return;
  }

  if (type === 'CALL_STATE_UPDATE') {
    const callRequestId = typeof payload.callRequestId === 'string' ? payload.callRequestId : '';
    const mapped = mapIncomingCallState(typeof payload.state === 'string' ? payload.state : '');
    if (!callRequestId || !mapped) return;

    const isTerminal =
      mapped === CallState.COMPLETED ||
      mapped === CallState.MISSED ||
      mapped === CallState.FAILED ||
      mapped === CallState.REJECTED;
    const endedAt = isTerminal ? new Date() : undefined;
    const durationSeconds =
      typeof payload.durationSeconds === 'number' && payload.durationSeconds >= 0
        ? Math.round(payload.durationSeconds)
        : undefined;

    if (mapped === CallState.RINGING || mapped === CallState.ANSWERED) {
      conn.isInCall = true;
    } else if (isTerminal) {
      conn.isInCall = false;
    }

    await prisma.callLog.updateMany({
      where: { id: callRequestId, dataSource: { not: CallDataSource.ANDROID_CALL_LOG } },
      data: {
        state: mapped,
        dataSource: CallDataSource.TELEPHONY_CALLBACK,
        ...(endedAt ? { endedAt } : {}),
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      },
    });

    broadcastToUserClients(conn.userId, {
      type: 'CALL_STATE_UPDATE',
      payload: {
        callRequestId,
        deviceId: conn.deviceId,
        state: mapped,
        durationSeconds: payload.durationSeconds ?? null,
        source: payload.source ?? 'TELEPHONY_CALLBACK',
        timestamp: payload.timestamp ?? new Date().toISOString(),
      },
    });

    if (isTerminal) {
      notifyAutoDialerCallEnded({
        callLogId: callRequestId,
        state: mapped,
        durationSeconds,
      });
    }
    return;
  }

  if (type === 'CALL_LOG_SYNC') {
    const callRequestId = typeof payload.callRequestId === 'string' ? payload.callRequestId : undefined;
    const rawPhone = typeof payload.phoneNumber === 'string' ? payload.phoneNumber : '';
    const normRes = normalizeIndianPhone(rawPhone);
    const normalizedPhone = normRes.normalized ?? rawPhone.replace(/\s+/g, '');
    const durationSeconds =
      typeof payload.durationSeconds === 'number' ? Math.max(0, Math.round(payload.durationSeconds)) : 0;
    const startedAt = payload.startedAt ? new Date(String(payload.startedAt)) : new Date();
    const endedAt = payload.endedAt
      ? new Date(String(payload.endedAt))
      : new Date(startedAt.getTime() + durationSeconds * 1000);
    const direction =
      String(payload.direction || '').toUpperCase() === 'INCOMING'
        ? CallDirection.INCOMING
        : CallDirection.OUTGOING;
    const state =
      mapIncomingCallState(typeof payload.status === 'string' ? payload.status : undefined) ??
      (durationSeconds > 0 ? CallState.COMPLETED : CallState.MISSED);
    const simSlot = typeof payload.simSlot === 'number' ? payload.simSlot : null;
    const externalCallId = typeof payload.externalCallId === 'string' ? payload.externalCallId : null;

    let syncedCallLog = null;
    if (callRequestId) {
      const existing = await prisma.callLog.findUnique({ where: { id: callRequestId } });
      if (existing) {
        syncedCallLog = await prisma.callLog.update({
          where: { id: callRequestId },
          data: {
            state,
            direction,
            dataSource: CallDataSource.ANDROID_CALL_LOG,
            startedAt,
            endedAt,
            durationSeconds,
            simSlot,
            externalCallId,
          },
        });
      }
    }

    if (!syncedCallLog && normalizedPhone) {
      const matchedLead = await prisma.lead.findFirst({
        where: { normalizedPhone, assignedToId: conn.userId },
        select: { id: true },
      });

      syncedCallLog = await prisma.callLog.create({
        data: {
          leadId: matchedLead?.id ?? null,
          userId: conn.userId,
          deviceId: conn.deviceId,
          phoneNumber: rawPhone || normalizedPhone,
          normalizedPhone,
          direction,
          state,
          dataSource: CallDataSource.ANDROID_CALL_LOG,
          startedAt,
          endedAt,
          durationSeconds,
          simSlot,
          externalCallId,
        },
      });
    }

    if (syncedCallLog) {
      conn.isInCall = false;
      broadcastToUserClients(conn.userId, {
        type: 'CALL_LOG_SYNCED',
        payload: {
          callRequestId: syncedCallLog.id,
          leadId: syncedCallLog.leadId,
          deviceId: conn.deviceId,
          state: syncedCallLog.state,
          durationSeconds: syncedCallLog.durationSeconds,
          dataSource: syncedCallLog.dataSource,
          startedAt: syncedCallLog.startedAt,
          endedAt: syncedCallLog.endedAt,
        },
      });

      const terminalStates = new Set<CallState>([
        CallState.COMPLETED,
        CallState.MISSED,
        CallState.REJECTED,
        CallState.FAILED,
      ]);
      if (terminalStates.has(syncedCallLog.state)) {
        notifyAutoDialerCallEnded({
          callLogId: syncedCallLog.id,
          state: syncedCallLog.state,
          durationSeconds: syncedCallLog.durationSeconds,
        });
      }
    }
  }
}

export function attachWebSocketHub(server: HttpServer) {
  const clientWss = new WebSocketServer({ noServer: true });
  const deviceWss = new WebSocketServer({ noServer: true });

  const onClientConnected = (ws: WebSocket, userId: string) => {
    missedPingCount.set(ws, 0);
    ws.on('pong', () => {
      missedPingCount.set(ws, 0);
    });

    let set = clientSocketsByUser.get(userId);
    if (!set) {
      set = new Set<WebSocket>();
      clientSocketsByUser.set(userId, set);
    }
    set.add(ws);

    const activeDevice = getConnectedDeviceForUser(userId);
    sendJson(ws, {
      type: 'CLIENT_READY',
      payload: {
        connectedDevice: activeDevice
          ? {
              deviceId: activeDevice.deviceId,
              deviceName: activeDevice.deviceName,
              status: DeviceStatus.CONNECTED,
              batteryLevel: activeDevice.batteryLevel,
              networkType: activeDevice.networkType,
              isInCall: activeDevice.isInCall ?? false,
              simAccounts: activeDevice.simAccounts ?? [],
              lastSeenAt: activeDevice.lastSeenAt.toISOString(),
            }
          : null,
      },
    });

    ws.on('message', (data: RawData) => {
      missedPingCount.set(ws, 0);
      try {
        const msg = JSON.parse(data.toString());
        if (msg?.type === 'PING') {
          sendJson(ws, { type: 'PONG', timestamp: new Date().toISOString() });
        }
      } catch {
        // ignore invalid client frames
      }
    });

    ws.on('close', () => {
      const s = clientSocketsByUser.get(userId);
      if (s) {
        s.delete(ws);
        if (s.size === 0) clientSocketsByUser.delete(userId);
      }
    });
  };

  const onDeviceConnected = async (
    ws: WebSocket,
    deviceInfo: { id: string; userId: string; deviceName: string }
  ) => {
    missedPingCount.set(ws, 0);
    ws.on('pong', () => {
      missedPingCount.set(ws, 0);
      const current = deviceSocketsById.get(deviceInfo.id);
      if (current && current.socket === ws) {
        current.lastSeenAt = new Date();
      }
    });

    const now = new Date();
    const wasInGraceWindow = disconnectTimersByDeviceId.has(deviceInfo.id);
    clearDisconnectGrace(deviceInfo.id);

    const existing = deviceSocketsById.get(deviceInfo.id);
    const conn: ConnectedDeviceSocket = {
      socket: ws,
      deviceId: deviceInfo.id,
      userId: deviceInfo.userId,
      deviceName: deviceInfo.deviceName,
      lastSeenAt: now,
    };
    // Register the new socket before closing the superseded socket so onClose skips DISCONNECTED broadcast
    deviceSocketsById.set(deviceInfo.id, conn);

    if (existing && existing.socket !== ws) {
      try {
        existing.socket.close(4000, 'Superseded by newer phone connection');
      } catch {
        // ignore
      }
    }

    await prisma.device
      .update({
        where: { id: deviceInfo.id },
        data: { status: DeviceStatus.CONNECTED, lastSeenAt: now },
      })
      .catch(() => {});

    sendJson(ws, {
      type: 'DEVICE_CONNECTED',
      payload: { deviceId: deviceInfo.id, deviceName: deviceInfo.deviceName, timestamp: now.toISOString() },
    });

    // Notify any dispatch call waiting for this device to finish reconnecting
    const waiters = deviceConnectWaitersByUser.get(deviceInfo.userId);
    if (waiters && waiters.size > 0) {
      for (const cb of Array.from(waiters)) {
        cb(conn);
      }
    }

    // Replay any recent unacknowledged CALL_DISPATCH queued right before a reconnect
    const nowMs = Date.now();
    for (const [reqId, pending] of pendingAckByRequestId.entries()) {
      if (pending.expiresAt < nowMs) {
        pendingAckByRequestId.delete(reqId);
        continue;
      }
      if (pending.deviceId === deviceInfo.id || pending.userId === deviceInfo.userId) {
        sendJson(ws, { type: 'CALL_DISPATCH', payload: pending.payload });
      }
    }

    if (!wasInGraceWindow) {
      broadcastToUserClients(deviceInfo.userId, {
        type: 'DEVICE_STATUS',
        payload: {
          deviceId: deviceInfo.id,
          deviceName: deviceInfo.deviceName,
          status: DeviceStatus.CONNECTED,
          lastSeenAt: now.toISOString(),
        },
      });
    }

    ws.on('message', (buf: RawData) => {
      missedPingCount.set(ws, 0);
      conn.lastSeenAt = new Date();
      handleDeviceMessage(conn, buf.toString()).catch((err) => {
        console.error('[wsHub] Device message error:', err);
      });
    });

    ws.on('close', () => {
      const current = deviceSocketsById.get(deviceInfo.id);
      if (current && current.socket === ws) {
        deviceSocketsById.delete(deviceInfo.id);
        clearDisconnectGrace(deviceInfo.id);

        // Wait before marking/broadcasting DISCONNECTED so rapid mobile reconnects never flicker UI
        const timer = setTimeout(async () => {
          disconnectTimersByDeviceId.delete(deviceInfo.id);
          if (deviceSocketsById.has(deviceInfo.id)) return;
          const closedAt = new Date();
          await prisma.device
            .update({
              where: { id: deviceInfo.id },
              data: { status: DeviceStatus.DISCONNECTED, lastSeenAt: closedAt },
            })
            .catch(() => {});

          broadcastToUserClients(deviceInfo.userId, {
            type: 'DEVICE_STATUS',
            payload: {
              deviceId: deviceInfo.id,
              deviceName: deviceInfo.deviceName,
              status: DeviceStatus.DISCONNECTED,
              lastSeenAt: closedAt.toISOString(),
            },
          });

          notifyAutoDialerDeviceDisconnected(deviceInfo.userId);
        }, DISCONNECT_GRACE_MS);
        timer.unref();
        disconnectTimersByDeviceId.set(deviceInfo.id, {
          timer,
          userId: deviceInfo.userId,
          deviceId: deviceInfo.id,
        });
      }
    });
  };

  const keepaliveInterval = setInterval(() => {
    const sweepSet = (sockets: Set<WebSocket>) => {
      for (const ws of sockets) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        const missed = missedPingCount.get(ws) ?? 0;
        if (missed >= MAX_MISSED_PINGS) {
          ws.terminate();
          continue;
        }
        missedPingCount.set(ws, missed + 1);
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }
    };
    sweepSet(clientWss.clients);
    sweepSet(deviceWss.clients);
  }, WS_KEEPALIVE_INTERVAL_MS);
  keepaliveInterval.unref();

  server.on('close', () => {
    clearInterval(keepaliveInterval);
  });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/ws/client') {
        const token = extractToken(req, urlObj);
        if (!token) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as { sub?: string; type?: string };
        if (!payload?.sub || payload.type !== 'access') {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        clientWss.handleUpgrade(req, socket, head, (ws) => {
          onClientConnected(ws, payload.sub!);
        });
        return;
      }

      if (pathname === '/ws/device') {
        const token = extractToken(req, urlObj);
        if (!token) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const tokenHash = hashDeviceToken(token);
        const device = await prisma.device.findFirst({
          where: {
            deviceTokenHash: tokenHash,
            isActive: true,
            status: { not: DeviceStatus.REVOKED },
          },
          select: { id: true, userId: true, deviceName: true },
        });
        if (!device) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        deviceWss.handleUpgrade(req, socket, head, (ws) => {
          void onDeviceConnected(ws, device);
        });
        return;
      }

      socket.destroy();
    } catch {
      socket.destroy();
    }
  });

  return { clientWss, deviceWss };
}

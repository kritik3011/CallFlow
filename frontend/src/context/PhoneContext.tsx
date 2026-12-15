import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { API_BASE_URL, api, getApiErrorMessage, getStoredTokens } from '../api/client';
import { useAuth } from './AuthContext';

export interface SimAccountInfo {
  slot: number;
  label: string;
  carrier?: string;
}

export interface PairedDeviceInfo {
  id: string;
  deviceName: string;
  manufacturer?: string | null;
  androidVersion?: string | null;
  status: 'PAIRED' | 'CONNECTED' | 'DISCONNECTED' | 'REVOKED';
  isConnected: boolean;
  isInCall?: boolean;
  simAccounts?: SimAccountInfo[];
  permissionsJson?: Record<string, boolean> | null;
  recordingCapabilityJson?: {
    mode?: string;
    note?: string;
    hasMediaPermission?: boolean;
    consentConfirmed?: boolean;
  } | null;
  lastSeenAt?: string | null;
  batteryLevel?: number | null;
  networkType?: string | null;
}

export interface ActiveCallSession {
  callLogId: string;
  leadId?: string | null;
  leadName: string;
  phoneNumber: string;
  state: string;
  dataSource: 'ANDROID_CALL_LOG' | 'TELEPHONY_CALLBACK' | 'MANUAL';
  startedAt: string;
  durationSeconds: number;
  deviceName?: string | null;
  autoDialerCampaignId?: string | null;
  gapSeconds?: number | null;
  note?: string;
}

interface StartCallInput {
  leadId?: string | null;
  leadName: string;
  phoneNumber: string;
  mode?: 'ANDROID' | 'MANUAL';
  deviceId?: string;
}

interface PhoneContextValue {
  devices: PairedDeviceInfo[];
  connectedDevice: PairedDeviceInfo | null;
  lanIps: string[];
  backendPort: number;
  wsConnected: boolean;
  activeCall: ActiveCallSession | null;
  callError: string;
  pairModalOpen: boolean;
  autoDialerDispositionMinGapSec: number;
  setAutoDialerDispositionMinGapSec: (seconds: number) => void;
  openPairModal: () => void;
  closePairModal: () => void;
  refreshDevices: () => Promise<void>;
  startCall: (input: StartCallInput) => Promise<ActiveCallSession | null>;
  clearActiveCall: () => void;
  clearCallError: () => void;
}

const PhoneContext = createContext<PhoneContextValue | undefined>(undefined);

function getWsClientUrl(accessToken: string): string {
  const isElectronFile = typeof window !== 'undefined' && window.location.protocol === 'file:';
  if (isElectronFile && window.electronAPI?.backendUrl) {
    const base = window.electronAPI.backendUrl
      .replace(/\/api\/?$/, '')
      .replace(/^http/, 'ws');
    return `${base}/ws/client?token=${encodeURIComponent(accessToken)}`;
  }
  if (/^https?:\/\//i.test(API_BASE_URL)) {
    const base = API_BASE_URL.replace(/\/api\/?$/, '').replace(/^http/i, 'ws');
    return `${base}/ws/client?token=${encodeURIComponent(accessToken)}`;
  }
  if (isElectronFile) {
    return `ws://127.0.0.1:14850/ws/client?token=${encodeURIComponent(accessToken)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/client?token=${encodeURIComponent(accessToken)}`;
}

export function PhoneProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [devices, setDevices] = useState<PairedDeviceInfo[]>([]);
  const [lanIps, setLanIps] = useState<string[]>([]);
  const [backendPort, setBackendPort] = useState<number>(14850);
  const [wsConnected, setWsConnected] = useState(false);
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [callError, setCallError] = useState('');
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [autoDialerDispositionMinGapSec, setAutoDialerDispState] = useState<number>(30);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const disconnectTimersRef = useRef<Map<string, number>>(new Map());
  const dispositionMinGapRef = useRef<number>(30);

  useEffect(() => {
    dispositionMinGapRef.current = autoDialerDispositionMinGapSec;
  }, [autoDialerDispositionMinGapSec]);

  const setAutoDialerDispositionMinGapSec = useCallback(
    (seconds: number) => {
      const clamped = Math.max(0, Math.min(600, Math.round(Number(seconds) || 0)));
      dispositionMinGapRef.current = clamped;
      setAutoDialerDispState(clamped);
      if (user?.id) {
        try {
          localStorage.setItem(`callflow_autodialer_disp_min_gap_${user.id}`, String(clamped));
        } catch {
          // ignore storage quota errors
        }
      }
    },
    [user?.id]
  );

  useEffect(() => {
    if (!user?.id) return;
    const storageKey = `callflow_autodialer_disp_min_gap_${user.id}`;
    let savedRaw: string | null = null;
    try {
      savedRaw = localStorage.getItem(storageKey);
    } catch {
      savedRaw = null;
    }
    if (savedRaw !== null && Number.isFinite(Number(savedRaw))) {
      const parsed = Math.max(0, Math.min(600, Math.round(Number(savedRaw))));
      dispositionMinGapRef.current = parsed;
      setAutoDialerDispState(parsed);
      return;
    }
    api
      .get('/settings/app')
      .then((res) => {
        const defaultSec = res.data.data?.autoDialerDispositionMinGapSec;
        if (typeof defaultSec === 'number' && Number.isFinite(defaultSec)) {
          const parsed = Math.max(0, Math.min(600, Math.round(defaultSec)));
          dispositionMinGapRef.current = parsed;
          setAutoDialerDispState(parsed);
        }
      })
      .catch(() => {});
  }, [user?.id]);

  const refreshDevices = useCallback(async () => {
    if (!user) return;
    try {
      const res = await api.get('/devices');
      setDevices(res.data.data?.devices ?? []);
      setLanIps(res.data.data?.lanIps ?? []);
      if (res.data.data?.port) setBackendPort(res.data.data.port);
    } catch {
      // ignore background fetch errors
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setDevices([]);
      setWsConnected(false);
      setActiveCall(null);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return;
    }

    refreshDevices();

    let unmounted = false;

    const clearPingTimer = () => {
      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
    };

    const scheduleReconnect = (delayMs?: number) => {
      if (unmounted) return;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      const attempt = reconnectAttemptRef.current;
      const waitMs = delayMs ?? Math.min(10000, 1500 * Math.pow(2, attempt));
      reconnectAttemptRef.current = Math.min(attempt + 1, 3);

      reconnectTimerRef.current = window.setTimeout(async () => {
        reconnectTimerRef.current = null;
        if (unmounted) return;
        // Refresh expired access tokens cleanly via Axios interceptor before reconnecting WS
        try {
          await api.get('/auth/me');
        } catch {
          // ignore if offline
        }
        if (!unmounted) connect();
      }, waitMs);
    };

    const connect = () => {
      if (unmounted) return;
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const { accessToken } = getStoredTokens();
      if (!accessToken) return;

      const ws = new WebSocket(getWsClientUrl(accessToken));
      wsRef.current = ws;

      ws.onopen = () => {
        if (!unmounted && wsRef.current === ws) {
          reconnectAttemptRef.current = 0;
          setWsConnected(true);
          clearPingTimer();
          // Keep cloud proxy (Render/Cloudflare) WebSocket alive every 20s
          pingTimerRef.current = window.setInterval(() => {
            if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'PING' }));
            }
          }, 20000);
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'DEVICE_PAIRED' || msg.type === 'CLIENT_READY') {
            refreshDevices();
          } else if (msg.type === 'DEVICE_STATUS' && msg.payload?.deviceId) {
            const p = msg.payload as {
              deviceId: string;
              deviceName?: string;
              status: PairedDeviceInfo['status'];
              isInCall?: boolean;
              simAccounts?: SimAccountInfo[];
              permissionsJson?: PairedDeviceInfo['permissionsJson'];
              recordingCapabilityJson?: PairedDeviceInfo['recordingCapabilityJson'];
              batteryLevel?: number | null;
              networkType?: string | null;
              lastSeenAt?: string;
            };
            const isNowConnected = p.status === 'CONNECTED';
            const pendingTimer = disconnectTimersRef.current.get(p.deviceId);
            if (pendingTimer) {
              window.clearTimeout(pendingTimer);
              disconnectTimersRef.current.delete(p.deviceId);
            }

            if (p.status === 'DISCONNECTED') {
              // Debounce brief disconnect frames so transient reconnects never flicker the UI
              const timer = window.setTimeout(() => {
                disconnectTimersRef.current.delete(p.deviceId);
                setDevices((prev) =>
                  prev.map((d) =>
                    d.id === p.deviceId
                      ? {
                          ...d,
                          status: 'DISCONNECTED',
                          isConnected: false,
                          lastSeenAt: p.lastSeenAt ?? d.lastSeenAt,
                        }
                      : d
                  )
                );
              }, 4500);
              disconnectTimersRef.current.set(p.deviceId, timer);
              return;
            }

            setDevices((prev) => {
              const exists = prev.some((d) => d.id === p.deviceId);
              if (!exists) {
                void refreshDevices();
                return prev;
              }
              if (p.status === 'REVOKED') {
                return prev.filter((d) => d.id !== p.deviceId);
              }
              return prev.map((d) =>
                d.id === p.deviceId
                  ? {
                      ...d,
                      status: p.status,
                      isConnected: isNowConnected,
                      isInCall: p.isInCall !== undefined ? Boolean(p.isInCall) : d.isInCall,
                      simAccounts: Array.isArray(p.simAccounts) ? p.simAccounts : d.simAccounts,
                      permissionsJson: p.permissionsJson !== undefined ? p.permissionsJson : d.permissionsJson,
                      recordingCapabilityJson: p.recordingCapabilityJson !== undefined ? p.recordingCapabilityJson : d.recordingCapabilityJson,
                      batteryLevel: p.batteryLevel !== undefined ? p.batteryLevel : d.batteryLevel,
                      networkType: p.networkType !== undefined ? p.networkType : d.networkType,
                      lastSeenAt: p.lastSeenAt ?? d.lastSeenAt,
                    }
                  : d
              );
            });
          } else if (msg.type === 'AUTO_DIALER_STATE' && msg.payload) {
            window.dispatchEvent(new CustomEvent('callflow:autodialer-updated', { detail: msg.payload }));
          } else if (msg.type === 'CALL_STARTED') {
            const p = msg.payload;
            if (p?.callRequestId) {
              const isAutoDialer = Boolean(p.autoDialerCampaignId);
              const gapSec = Number(p.gapSeconds ?? 0);
              const threshold = dispositionMinGapRef.current;
              const shouldAutoOpenForAutoDialer = threshold === 0 ? true : gapSec > threshold;
              // Open Call Disposition popup for manual calls, or for Auto Dialer calls matching user's custom gap rule
              if (!isAutoDialer || shouldAutoOpenForAutoDialer) {
                setActiveCall({
                  callLogId: p.callRequestId,
                  leadId: p.leadId ?? null,
                  leadName: p.leadName || 'Lead',
                  phoneNumber: p.phoneNumber || '',
                  state: p.state || 'INITIATED',
                  dataSource: p.dataSource || 'TELEPHONY_CALLBACK',
                  startedAt: p.startedAt || new Date().toISOString(),
                  durationSeconds: 0,
                  deviceName: p.deviceName ?? null,
                  autoDialerCampaignId: p.autoDialerCampaignId ?? null,
                  gapSeconds: isAutoDialer ? gapSec : null,
                });
              }
            }
            window.dispatchEvent(new CustomEvent('callflow:call-updated'));
          } else if (msg.type === 'DASHBOARD_RESET') {
            window.dispatchEvent(new CustomEvent('callflow:call-updated'));
          } else if (msg.type === 'CALL_STATE_UPDATE' && msg.payload?.callRequestId) {
            setActiveCall((prev) => {
              if (!prev || prev.callLogId !== msg.payload.callRequestId) return prev;
              return {
                ...prev,
                state: msg.payload.state ?? prev.state,
                durationSeconds:
                  typeof msg.payload.durationSeconds === 'number'
                    ? msg.payload.durationSeconds
                    : prev.durationSeconds,
              };
            });
            window.dispatchEvent(new CustomEvent('callflow:call-updated'));
          } else if (msg.type === 'RECORDING_STATUS_UPDATE' || msg.type === 'RECORDING_READY') {
            window.dispatchEvent(new CustomEvent('callflow:recording-updated'));
            window.dispatchEvent(new CustomEvent('callflow:call-updated'));
          } else if (msg.type === 'CALL_LOG_SYNCED' && msg.payload?.callRequestId) {
            setActiveCall((prev) => {
              if (!prev || prev.callLogId !== msg.payload.callRequestId) return prev;
              return {
                ...prev,
                state: msg.payload.state ?? prev.state,
                dataSource: msg.payload.dataSource ?? 'ANDROID_CALL_LOG',
                durationSeconds:
                  typeof msg.payload.durationSeconds === 'number'
                    ? msg.payload.durationSeconds
                    : prev.durationSeconds,
              };
            });
            window.dispatchEvent(new CustomEvent('callflow:call-updated'));
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (unmounted || wsRef.current !== ws) return;
        wsRef.current = null;
        clearPingTimer();
        setWsConnected(false);
        scheduleReconnect();
      };
    };

    connect();

    const onNetworkOrFocus = () => {
      if (unmounted) return;
      if (document.visibilityState === 'hidden') return;
      const current = wsRef.current;
      if (!current || current.readyState === WebSocket.CLOSED || current.readyState === WebSocket.CLOSING) {
        reconnectAttemptRef.current = 0;
        scheduleReconnect(200);
      } else if (current.readyState === WebSocket.OPEN) {
        current.send(JSON.stringify({ type: 'PING' }));
        void refreshDevices();
      }
    };

    window.addEventListener('online', onNetworkOrFocus);
    document.addEventListener('visibilitychange', onNetworkOrFocus);

    return () => {
      unmounted = true;
      window.removeEventListener('online', onNetworkOrFocus);
      document.removeEventListener('visibilitychange', onNetworkOrFocus);
      clearPingTimer();
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      for (const t of disconnectTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      disconnectTimersRef.current.clear();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [user, refreshDevices]);

  const connectedDevice = devices.find((d) => d.isConnected) ?? null;

  const startCall = useCallback(
    async (input: StartCallInput): Promise<ActiveCallSession | null> => {
      setCallError('');
      try {
        const res = await api.post('/calls/dispatch', {
          leadId: input.leadId || undefined,
          phoneNumber: input.phoneNumber,
          deviceId: input.deviceId,
          mode: input.mode ?? 'ANDROID',
        });
        const log = res.data.data.callLog;
        const session: ActiveCallSession = {
          callLogId: log.id,
          leadId: log.leadId ?? input.leadId ?? null,
          leadName: log.lead?.name ?? input.leadName,
          phoneNumber: log.normalizedPhone || input.phoneNumber,
          state: log.state,
          dataSource: log.dataSource,
          startedAt: log.startedAt,
          durationSeconds: log.durationSeconds ?? 0,
          deviceName: res.data.data.dispatchedToDevice,
          note: res.data.data.note,
        };
        setActiveCall(session);
        window.dispatchEvent(new CustomEvent('callflow:call-updated'));
        return session;
      } catch (err) {
        void refreshDevices();
        setCallError(getApiErrorMessage(err, 'Unable to send call to Android phone'));
        return null;
      }
    },
    []
  );

  return (
    <PhoneContext.Provider
      value={{
        devices,
        connectedDevice,
        lanIps,
        backendPort,
        wsConnected,
        activeCall,
        callError,
        pairModalOpen,
        autoDialerDispositionMinGapSec,
        setAutoDialerDispositionMinGapSec,
        openPairModal: () => setPairModalOpen(true),
        closePairModal: () => setPairModalOpen(false),
        refreshDevices,
        startCall,
        clearActiveCall: () => setActiveCall(null),
        clearCallError: () => setCallError(''),
      }}
    >
      {children}
    </PhoneContext.Provider>
  );
}

export function usePhone() {
  const ctx = useContext(PhoneContext);
  if (!ctx) throw new Error('usePhone must be used within PhoneProvider');
  return ctx;
}

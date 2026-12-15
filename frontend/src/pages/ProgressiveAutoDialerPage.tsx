import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FastForward,
  Pause,
  Phone,
  PhoneForwarded,
  Play,
  Plus,
  RefreshCw,
  SkipForward,
  Smartphone,
  Square,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { usePhone } from '../context/PhoneContext';

type CampaignStatus = 'IDLE' | 'RUNNING' | 'COOLDOWN' | 'PAUSED' | 'COMPLETED' | 'STOPPED';
type DialerItemStatus = 'PENDING' | 'DIALING' | 'CONNECTED' | 'COMPLETED' | 'SKIPPED' | 'FAILED';

interface PreviousCallEntry {
  id: string;
  direction: string;
  state: string;
  startedAt: string;
  durationSeconds: number;
  outcome?: string | null;
  notes?: string | null;
  disposition?: {
    outcome: string;
    notes?: string | null;
    followUpScheduledAt?: string | null;
    createdAt: string;
  } | null;
}

interface FollowUpEntry {
  id: string;
  scheduledAt: string;
  status: string;
  priority: string;
  notes?: string | null;
}

interface CampaignItem {
  id: string;
  sortOrder: number;
  status: DialerItemStatus;
  attemptCount: number;
  outcome?: string | null;
  lastError?: string | null;
  dialedAt?: string | null;
  endedAt?: string | null;
  lead: {
    id: string;
    name: string;
    rawPhone: string;
    normalizedPhone: string;
    email?: string | null;
    city?: string | null;
    status: string;
    notes?: string | null;
    callCount: number;
    lastCallAt?: string | null;
    lastCallOutcome?: string | null;
    nextFollowUpAt?: string | null;
    course?: { id: string; name: string } | null;
    source?: { id: string; name: string } | null;
    callLogs: PreviousCallEntry[];
    followUps: FollowUpEntry[];
  };
  callLog?: {
    id: string;
    state: string;
    durationSeconds: number;
    startedAt: string;
    endedAt?: string | null;
    outcome?: string | null;
    simSlot?: number | null;
  } | null;
}

interface CampaignCounts {
  total: number;
  pending: number;
  dialing: number;
  connected: number;
  completed: number;
  skipped: number;
  failed: number;
  processed: number;
  remaining: number;
}

interface CampaignSummary {
  id: string;
  name: string;
  status: CampaignStatus;
  gapSeconds: number;
  simSlot?: number | null;
  allowDuplicateLeads: boolean;
  nextCallScheduledAt?: string | null;
  cooldownRemainingSec: number;
  cooldownSecondsLeft: number;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
  salesperson: { id: string; name: string; email: string; role: string };
  createdBy: { id: string; name: string; email: string };
  counts: CampaignCounts;
}

interface CampaignSnapshot extends CampaignSummary {
  serverTimeMs: number;
  currentCallLogId?: string | null;
  currentItem: CampaignItem | null;
  items: CampaignItem[];
}

interface SalespersonOption {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
}

interface CourseOption {
  id: string;
  name: string;
}

const GAP_PRESETS = [10, 15, 20, 30, 45, 60];
const LEAD_STATUS_OPTIONS = ['ALL', 'NEW', 'CONTACTED', 'INTERESTED', 'FOLLOW_UP', 'UNREACHABLE'];

const CAMPAIGN_STATUS_STYLE: Record<CampaignStatus, string> = {
  IDLE: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  RUNNING: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  COOLDOWN: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  PAUSED: 'bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300',
  COMPLETED: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300',
  STOPPED: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
};

const ITEM_STATUS_STYLE: Record<DialerItemStatus, string> = {
  PENDING: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  DIALING: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 animate-pulse',
  CONNECTED: 'bg-teal-100 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300',
  COMPLETED: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300',
  SKIPPED: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  FAILED: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
};

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function ProgressiveAutoDialerPage() {
  const { user } = useAuth();
  const {
    connectedDevice,
    activeCall,
    openPairModal,
    autoDialerDispositionMinGapSec,
    setAutoDialerDispositionMinGapSec,
  } = usePhone();
  const isManagerOrAdmin = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('');
  const [snapshot, setSnapshot] = useState<CampaignSnapshot | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [bannerMessage, setBannerMessage] = useState('');

  const [customGap, setCustomGap] = useState('');
  const [customDispThreshold, setCustomDispThreshold] = useState('');
  const [liveCountdown, setLiveCountdown] = useState(0);

  // Assign / Create modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [salespeople, setSalespeople] = useState<SalespersonOption[]>([]);
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [createForm, setCreateForm] = useState({
    name: '',
    salespersonId: user?.id ?? '',
    count: 50,
    gapSeconds: 30,
    simSlot: '' as '' | '0' | '1',
    statusFilter: 'NEW',
    courseId: 'ALL',
    unassignedOnly: false,
    preventDuplicates: true,
    assignLeadsToSalesperson: true,
  });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const loadCampaignList = useCallback(async (preferredId?: string) => {
    setLoadingList(true);
    try {
      const res = await api.get('/autodialer/campaigns');
      const list: CampaignSummary[] = res.data.data?.campaigns ?? [];
      setCampaigns(list);
      setSelectedCampaignId((prev) => {
        if (preferredId && list.some((c) => c.id === preferredId)) return preferredId;
        if (prev && list.some((c) => c.id === prev)) return prev;
        return list[0]?.id ?? '';
      });
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to load auto dialer campaigns'));
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadSnapshot = useCallback(async (campaignId: string, silent = false) => {
    if (!campaignId) {
      setSnapshot(null);
      return;
    }
    if (!silent) setLoadingSnapshot(true);
    try {
      const res = await api.get(`/autodialer/campaigns/${campaignId}`);
      setSnapshot(res.data.data);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to load campaign details'));
    } finally {
      if (!silent) setLoadingSnapshot(false);
    }
  }, []);

  useEffect(() => {
    void loadCampaignList();
  }, [loadCampaignList]);

  useEffect(() => {
    if (selectedCampaignId) {
      void loadSnapshot(selectedCampaignId);
    } else {
      setSnapshot(null);
    }
  }, [selectedCampaignId, loadSnapshot]);

  // Listen for authoritative WebSocket updates from backend controller
  useEffect(() => {
    const onAutoDialerUpdated = (evt: Event) => {
      const payload = (evt as CustomEvent<CampaignSnapshot>).detail;
      if (!payload?.id) return;
      setCampaigns((prev) => {
        const exists = prev.some((c) => c.id === payload.id);
        if (!exists) {
          return [payload, ...prev];
        }
        return prev.map((c) => (c.id === payload.id ? { ...c, ...payload } : c));
      });
      if (payload.id === selectedCampaignId) {
        setSnapshot(payload);
      }
    };

    const onCallUpdated = () => {
      if (selectedCampaignId) {
        void loadSnapshot(selectedCampaignId, true);
      }
    };

    window.addEventListener('callflow:autodialer-updated', onAutoDialerUpdated);
    window.addEventListener('callflow:call-updated', onCallUpdated);
    return () => {
      window.removeEventListener('callflow:autodialer-updated', onAutoDialerUpdated);
      window.removeEventListener('callflow:call-updated', onCallUpdated);
    };
  }, [selectedCampaignId, loadSnapshot]);

  // Visual countdown synced cleanly to backend nextCallScheduledAt
  useEffect(() => {
    if (!snapshot) {
      setLiveCountdown(0);
      return;
    }
    if (snapshot.status === 'COOLDOWN' && snapshot.nextCallScheduledAt) {
      const targetMs = new Date(snapshot.nextCallScheduledAt).getTime();
      const clockSkewMs = snapshot.serverTimeMs ? Date.now() - snapshot.serverTimeMs : 0;
      const updateTimer = () => {
        const remaining = Math.max(0, Math.ceil((targetMs - (Date.now() - clockSkewMs)) / 1000));
        setLiveCountdown(remaining);
      };
      updateTimer();
      const id = window.setInterval(updateTimer, 250);
      return () => window.clearInterval(id);
    }
    setLiveCountdown(snapshot.cooldownSecondsLeft ?? snapshot.cooldownRemainingSec ?? 0);
  }, [snapshot]);

  // Load salespeople + courses for modal when needed
  useEffect(() => {
    if (!showCreateModal) return;
    if (isManagerOrAdmin) {
      api
        .get('/team/users')
        .then((res) => {
          const usersList: SalespersonOption[] = (res.data.data?.users ?? res.data.data ?? []).filter(
            (u: SalespersonOption) => u.isActive
          );
          setSalespeople(usersList);
        })
        .catch(() => {});
    }
    api
      .get('/leads/catalogs')
      .then((res) => {
        setCourses(res.data.data?.courses ?? []);
      })
      .catch(() => {});
  }, [showCreateModal, isManagerOrAdmin]);

  const callIsActive = useMemo(() => {
    if (!snapshot) return false;
    const itemDialing = snapshot.items.some((i) => i.status === 'DIALING');
    return itemDialing || Boolean(connectedDevice?.isInCall);
  }, [snapshot, connectedDevice?.isInCall]);

  const runControlAction = async (
    actionKey: string,
    endpoint: string,
    body?: Record<string, unknown>,
    method: 'post' | 'patch' = 'post'
  ) => {
    if (!snapshot) return;
    setActionError('');
    setBusyAction(actionKey);
    try {
      const res =
        method === 'patch'
          ? await api.patch(`/autodialer/campaigns/${snapshot.id}/${endpoint}`, body)
          : await api.post(`/autodialer/campaigns/${snapshot.id}/${endpoint}`, body);
      setSnapshot(res.data.data);
      void loadCampaignList(snapshot.id);
    } catch (err) {
      setActionError(getApiErrorMessage(err, `Failed to ${actionKey} auto dialer`));
    } finally {
      setBusyAction(null);
    }
  };

  const handleGapChange = async (seconds: number) => {
    if (!snapshot || !Number.isFinite(seconds) || seconds < 3 || seconds > 600) {
      setActionError('Gap duration must be between 3 and 600 seconds.');
      return;
    }
    await runControlAction('gap', 'settings', { gapSeconds: Math.round(seconds) }, 'patch');
    setCustomGap('');
  };

  const handleSimSlotChange = async (value: string) => {
    if (!snapshot) return;
    const simSlot = value === '' ? null : Number(value);
    await runControlAction('simSlot', 'settings', { simSlot }, 'patch');
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    setCreating(true);
    try {
      const res = await api.post('/autodialer/campaigns', {
        name: createForm.name.trim() || undefined,
        salespersonId: isManagerOrAdmin ? createForm.salespersonId || user?.id : user?.id,
        count: Number(createForm.count) || 50,
        gapSeconds: Number(createForm.gapSeconds) || 30,
        simSlot: createForm.simSlot === '' ? null : Number(createForm.simSlot),
        allowDuplicateLeads: !createForm.preventDuplicates,
        assignLeadsToSalesperson: createForm.assignLeadsToSalesperson,
        filters: {
          status: createForm.statusFilter,
          courseId: createForm.courseId !== 'ALL' ? createForm.courseId : undefined,
          unassignedOnly: isManagerOrAdmin ? createForm.unassignedOnly : false,
          excludeInActiveCampaign: true,
        },
      });
      const created: CampaignSnapshot = res.data.data;
      setShowCreateModal(false);
      setBannerMessage(`Assigned ${created.counts.total} leads to ${created.salesperson.name}. Ready to start SIM auto dialing.`);
      await loadCampaignList(created.id);
      setSelectedCampaignId(created.id);
      setSnapshot(created);
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Unable to create auto dialer campaign'));
    } finally {
      setCreating(false);
    }
  };

  const currentItem = snapshot?.currentItem ?? null;
  const currentLead = currentItem?.lead ?? null;
  const progressPct =
    snapshot && snapshot.counts.total > 0
      ? Math.min(100, Math.round((snapshot.counts.processed / snapshot.counts.total) * 100))
      : 0;

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <PhoneForwarded className="w-5 h-5 text-brand-600" />
            <span>Progressive Auto Dialer</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Sequential SIM-based calling through your paired Android phone — never dials while a SIM call is active.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedCampaignId}
            onChange={(e) => setSelectedCampaignId(e.target.value)}
            disabled={loadingList || campaigns.length === 0}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium min-w-[240px]"
          >
            {campaigns.length === 0 ? (
              <option value="">No assigned campaigns yet</option>
            ) : (
              campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.counts.remaining}/{c.counts.total} left · {c.status})
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            onClick={() => {
              void loadCampaignList(selectedCampaignId);
              if (selectedCampaignId) void loadSnapshot(selectedCampaignId);
            }}
            className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Refresh campaign"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setCreateError('');
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
          >
            <Plus className="w-4 h-4" />
            <span>{isManagerOrAdmin ? 'Assign Leads Batch' : 'New Self Batch'}</span>
          </button>
        </div>
      </div>

      {/* Android SIM Connection Banner */}
      {!connectedDevice ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <Smartphone className="w-4 h-4 shrink-0" />
            <span>
              <strong>Android phone disconnected.</strong> Pair your mobile device with CallFlow Companion to place calls via your physical SIM card.
            </span>
          </div>
          <button
            onClick={openPairModal}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
          >
            Connect Phone
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-800 dark:text-emerald-300">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 shrink-0" />
            <span>
              SIM Ready on <strong>{connectedDevice.deviceName}</strong>
              {connectedDevice.simAccounts && connectedDevice.simAccounts.length > 0
                ? ` · ${connectedDevice.simAccounts.map((s) => s.label).join(' / ')}`
                : ''}
            </span>
          </div>
          {connectedDevice.isInCall && (
            <span className="px-2.5 py-0.5 rounded-full bg-rose-600 text-white font-semibold animate-pulse">
              Mobile SIM In Call
            </span>
          )}
        </div>
      )}

      {bannerMessage && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/30 text-xs text-indigo-800 dark:text-indigo-200">
          <span>{bannerMessage}</span>
          <button onClick={() => setBannerMessage('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionError && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button onClick={() => setActionError('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!snapshot ? (
        <div className="p-10 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-center space-y-3">
          <PhoneForwarded className="w-10 h-10 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            {loadingList || loadingSnapshot ? 'Loading campaign...' : 'No Auto Dialer campaign selected'}
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Assign 50 or more leads to a salesperson from the button above or select leads on the Leads page to launch progressive SIM calling.
          </p>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
          >
            <Plus className="w-4 h-4" />
            <span>Create First Auto Dialer Batch</span>
          </button>
        </div>
      ) : (
        <>
          {/* Counts & Progress Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {[
              { label: 'Total Assigned', value: snapshot.counts.total, color: 'text-slate-900 dark:text-slate-100' },
              { label: 'Remaining', value: snapshot.counts.remaining, color: 'text-brand-600' },
              { label: 'Pending', value: snapshot.counts.pending, color: 'text-slate-600 dark:text-slate-300' },
              { label: 'Connected', value: snapshot.counts.connected, color: 'text-emerald-600' },
              { label: 'Completed', value: snapshot.counts.completed, color: 'text-indigo-600' },
              { label: 'Skipped', value: snapshot.counts.skipped, color: 'text-amber-600' },
              { label: 'Failed', value: snapshot.counts.failed, color: 'text-rose-600' },
            ].map((stat) => (
              <div
                key={stat.label}
                className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
              >
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{stat.label}</div>
                <div className={`text-xl font-bold mt-0.5 ${stat.color}`}>{stat.value}</div>
              </div>
            ))}
          </div>

          {/* Authoritative Controller Bar */}
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">{snapshot.name}</h2>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      CAMPAIGN_STATUS_STYLE[snapshot.status]
                    }`}
                  >
                    {snapshot.status}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <UserCheck className="w-3.5 h-3.5" />
                    Salesperson: <strong className="text-slate-700 dark:text-slate-200">{snapshot.salesperson.name}</strong>
                  </span>
                  <span>
                    Progress: {snapshot.counts.processed} / {snapshot.counts.total} ({progressPct}%)
                  </span>
                  <span>Gap: {snapshot.gapSeconds}s</span>
                </div>
              </div>

              {/* Control Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                {(snapshot.status === 'IDLE' || snapshot.status === 'STOPPED') && (
                  <button
                    type="button"
                    disabled={!!busyAction || snapshot.counts.pending === 0}
                    onClick={() => runControlAction('start', 'start')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-40"
                  >
                    <Play className="w-4 h-4" />
                    <span>{busyAction === 'start' ? 'Starting...' : 'Start Auto Dialer'}</span>
                  </button>
                )}

                {snapshot.status === 'PAUSED' && (
                  <button
                    type="button"
                    disabled={!!busyAction}
                    onClick={() => runControlAction('resume', 'resume')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-40"
                  >
                    <Play className="w-4 h-4" />
                    <span>{busyAction === 'resume' ? 'Resuming...' : 'Resume'}</span>
                  </button>
                )}

                {(snapshot.status === 'RUNNING' || snapshot.status === 'COOLDOWN') && (
                  <button
                    type="button"
                    disabled={!!busyAction}
                    onClick={() => runControlAction('pause', 'pause')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold disabled:opacity-40"
                  >
                    <Pause className="w-4 h-4" />
                    <span>Pause</span>
                  </button>
                )}

                {snapshot.status !== 'COMPLETED' && (
                  <>
                    <button
                      type="button"
                      disabled={!!busyAction || callIsActive || snapshot.counts.pending === 0}
                      title={
                        callIsActive
                          ? 'Cannot skip while an active SIM call is in progress'
                          : 'Skip next pending lead'
                      }
                      onClick={() => runControlAction('skip', 'skip')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                    >
                      <SkipForward className="w-4 h-4" />
                      <span>Skip Lead</span>
                    </button>

                    <button
                      type="button"
                      disabled={!!busyAction || callIsActive || snapshot.counts.pending === 0}
                      title={
                        callIsActive
                          ? 'Next lead blocked until current SIM call finishes'
                          : 'Immediately dial next pending lead'
                      }
                      onClick={() => runControlAction('next', 'next')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-40"
                    >
                      <FastForward className="w-4 h-4" />
                      <span>Next Lead</span>
                    </button>

                    {snapshot.status !== 'STOPPED' && (
                      <button
                        type="button"
                        disabled={!!busyAction}
                        onClick={() => runControlAction('stop', 'stop')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-500/40 text-rose-700 dark:text-rose-300 text-xs font-semibold hover:bg-rose-50 dark:hover:bg-rose-500/10 disabled:opacity-40"
                      >
                        <Square className="w-4 h-4" />
                        <span>Stop</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Progress Bar */}
            <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-brand-600 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {/* Server Countdown Banner */}
            {(snapshot.status === 'COOLDOWN' ||
              (snapshot.status === 'PAUSED' && liveCountdown > 0)) && (
              <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center font-bold text-sm">
                    {liveCountdown}s
                  </div>
                  <div>
                    <p className="text-xs text-amber-800 dark:text-amber-200">
                      Previous call ended. Selected gap: <strong>{snapshot.gapSeconds} seconds</strong>.
                    </p>
                    <p className="text-sm font-bold text-amber-900 dark:text-amber-100">
                      {snapshot.status === 'COOLDOWN'
                        ? `Next call starting in ${liveCountdown} seconds.`
                        : `Countdown paused (${liveCountdown} seconds remaining).`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {snapshot.status === 'COOLDOWN' ? (
                    <button
                      type="button"
                      onClick={() => runControlAction('pause', 'pause')}
                      className="px-3 py-1.5 rounded-lg border border-amber-400 text-amber-900 dark:text-amber-200 text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-500/20"
                    >
                      Pause Countdown
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => runControlAction('resume', 'resume')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                    >
                      Resume Countdown
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => runControlAction('cancel-countdown', 'cancel-countdown')}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                  >
                    Cancel Countdown
                  </button>
                </div>
              </div>
            )}

            {snapshot.lastError && (
              <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
                {snapshot.lastError}
              </div>
            )}

            {/* Gap & SIM Configuration Row */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 mr-1">
                  <Clock className="w-3.5 h-3.5" />
                  Gap Between Calls:
                </span>
                {GAP_PRESETS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => void handleGapChange(sec)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition ${
                      snapshot.gapSeconds === sec
                        ? 'bg-brand-600 border-brand-600 text-white'
                        : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleGapChange(Number(customGap));
                  }}
                  className="inline-flex items-center gap-1 ml-1"
                >
                  <input
                    type="number"
                    min={3}
                    max={600}
                    placeholder="Custom (s)"
                    value={customGap}
                    onChange={(e) => setCustomGap(e.target.value)}
                    className="w-24 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={!customGap}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                  >
                    Set
                  </button>
                </form>
              </div>

              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">SIM Card:</label>
                <select
                  value={snapshot.simSlot === null || snapshot.simSlot === undefined ? '' : String(snapshot.simSlot)}
                  onChange={(e) => void handleSimSlotChange(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">Default / Auto SIM</option>
                  <option value="0">
                    SIM 1
                    {connectedDevice?.simAccounts?.find((s) => s.slot === 0)?.carrier
                      ? ` (${connectedDevice.simAccounts.find((s) => s.slot === 0)?.carrier})`
                      : ''}
                  </option>
                  <option value="1">
                    SIM 2
                    {connectedDevice?.simAccounts?.find((s) => s.slot === 1)?.carrier
                      ? ` (${connectedDevice.simAccounts.find((s) => s.slot === 1)?.carrier})`
                      : ''}
                  </option>
                </select>
              </div>

              <div className="w-full pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="font-semibold text-slate-600 dark:text-slate-300 mr-1">
                    Auto-open Lead &amp; Disposition Popup:
                  </span>
                  {[
                    { label: 'Always (0s)', value: 0 },
                    { label: '> 10s', value: 10 },
                    { label: '> 15s', value: 15 },
                    { label: '> 30s', value: 30 },
                    { label: '> 45s', value: 45 },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setAutoDialerDispositionMinGapSec(opt.value);
                        setCustomDispThreshold('');
                      }}
                      className={`px-2 py-1 rounded-lg text-[11px] font-semibold border transition ${
                        autoDialerDispositionMinGapSec === opt.value
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const val = Number(customDispThreshold);
                      if (!Number.isFinite(val) || val < 0 || val > 600) {
                        setActionError('Popup timing threshold must be between 0 and 600 seconds.');
                        return;
                      }
                      setAutoDialerDispositionMinGapSec(val);
                      setCustomDispThreshold('');
                    }}
                    className="inline-flex items-center gap-1 ml-1"
                  >
                    <input
                      type="number"
                      min={0}
                      max={600}
                      placeholder="Custom > (s)"
                      value={customDispThreshold}
                      onChange={(e) => setCustomDispThreshold(e.target.value)}
                      className="w-28 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                    />
                    <button
                      type="submit"
                      disabled={customDispThreshold === ''}
                      className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                    >
                      Set
                    </button>
                  </form>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {autoDialerDispositionMinGapSec === 0
                    ? 'Active: Always opens popup for every auto-dialed lead.'
                    : snapshot.gapSeconds > autoDialerDispositionMinGapSec
                      ? `Active rule (> ${autoDialerDispositionMinGapSec}s): WILL open popup (gap is ${snapshot.gapSeconds}s).`
                      : `Active rule (> ${autoDialerDispositionMinGapSec}s): Popup disabled (gap ${snapshot.gapSeconds}s <= ${autoDialerDispositionMinGapSec}s).`}
                </span>
              </div>
            </div>
          </div>

          {/* Current Lead & Queue Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Current Lead Panel */}
            <div className="lg:col-span-5 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">Current / Next Lead</h3>
                {currentItem && (
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${ITEM_STATUS_STYLE[currentItem.status]}`}>
                    {currentItem.status}
                  </span>
                )}
              </div>

              {!currentLead ? (
                <div className="py-10 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                  <p className="text-sm font-semibold">All leads processed</p>
                  <p className="text-xs text-slate-500">Assign more leads or create a new batch to continue calling.</p>
                </div>
              ) : (
                <>
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="text-lg font-bold text-slate-900 dark:text-slate-100">{currentLead.name}</h4>
                        <p className="text-sm font-mono text-brand-600 dark:text-indigo-400 font-semibold">
                          {currentLead.normalizedPhone}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold">
                        {currentLead.status}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 text-xs">
                      <div>
                        <span className="text-slate-400 block">Interested Course</span>
                        <span className="font-semibold">{currentLead.course?.name ?? '—'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Lead Source</span>
                        <span className="font-semibold">{currentLead.source?.name ?? '—'}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Previous Disposition</span>
                        <span className="font-semibold">
                          {currentLead.lastCallOutcome ? currentLead.lastCallOutcome.replace(/_/g, ' ') : 'None yet'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Total Past Calls</span>
                        <span className="font-semibold">{currentLead.callCount}</span>
                      </div>
                    </div>

                    {activeCall && activeCall.leadId === currentLead.id && (
                      <div className="pt-2 flex items-center justify-between border-t border-slate-200 dark:border-slate-700">
                        <span className="text-xs font-semibold text-emerald-600">
                          Active SIM Call State: {activeCall.state}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Follow-up Notes */}
                  <div className="space-y-1.5">
                    <h5 className="text-xs font-bold text-slate-600 dark:text-slate-300">Follow-up & Lead Notes</h5>
                    <p className="text-xs text-slate-600 dark:text-slate-400 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                      {currentLead.notes?.trim() || 'No general lead notes recorded.'}
                    </p>
                    {currentLead.followUps.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {currentLead.followUps.map((f) => (
                          <div
                            key={f.id}
                            className="p-2.5 rounded-lg border border-cyan-200/70 dark:border-cyan-500/30 bg-cyan-50/50 dark:bg-cyan-500/10 text-xs"
                          >
                            <div className="flex justify-between font-semibold text-cyan-800 dark:text-cyan-300">
                              <span>{f.status} Follow-up</span>
                              <span>{new Date(f.scheduledAt).toLocaleString()}</span>
                            </div>
                            {f.notes && <p className="text-slate-600 dark:text-slate-300 mt-0.5">{f.notes}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Previous Call History */}
                  <div className="space-y-2">
                    <h5 className="text-xs font-bold text-slate-600 dark:text-slate-300">Previous Call History</h5>
                    {currentLead.callLogs.length === 0 ? (
                      <p className="text-xs text-slate-400">No previous call attempts logged.</p>
                    ) : (
                      <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                        {currentLead.callLogs.map((log) => (
                          <div
                            key={log.id}
                            className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs flex items-start justify-between gap-2"
                          >
                            <div>
                              <div className="font-semibold text-slate-800 dark:text-slate-200">
                                {log.direction} · {log.state}
                                {(log.disposition?.outcome || log.outcome) &&
                                  ` · ${(log.disposition?.outcome || log.outcome || '').replace(/_/g, ' ')}`}
                              </div>
                              {(log.disposition?.notes || log.notes) && (
                                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                                  {log.disposition?.notes || log.notes}
                                </p>
                              )}
                            </div>
                            <div className="text-right text-[11px] text-slate-400 whitespace-nowrap">
                              <div>{formatDuration(log.durationSeconds)}</div>
                              <div>{new Date(log.startedAt).toLocaleDateString()}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Ordered Queue Table */}
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                  Campaign Call Queue ({snapshot.items.length})
                </h3>
                <span className="text-xs text-slate-500">
                  Duplicate prevention: {snapshot.allowDuplicateLeads ? 'Allowed' : 'Enabled'}
                </span>
              </div>
              <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-[11px] uppercase text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-3 py-2.5">#</th>
                      <th className="px-3 py-2.5">Lead</th>
                      <th className="px-3 py-2.5">Course / Source</th>
                      <th className="px-3 py-2.5">Dial Status</th>
                      <th className="px-3 py-2.5">Call Info</th>
                      <th className="px-3 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {snapshot.items.map((item, idx) => {
                      const isCurrent = currentItem?.id === item.id;
                      return (
                        <tr
                          key={item.id}
                          className={
                            isCurrent
                              ? 'bg-brand-50/60 dark:bg-brand-500/10'
                              : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="px-3 py-2.5 font-mono text-slate-400">{idx + 1}</td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">{item.lead.name}</div>
                            <div className="font-mono text-[11px] text-slate-500 flex items-center gap-1">
                              <Phone className="w-3 h-3" />
                              {item.lead.normalizedPhone}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div>{item.lead.course?.name ?? '—'}</div>
                            <div className="text-[11px] text-slate-400">{item.lead.source?.name ?? '—'}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                ITEM_STATUS_STYLE[item.status]
                              }`}
                            >
                              {item.status}
                            </span>
                            {item.lastError && (
                              <div className="text-[10px] text-rose-500 mt-0.5 max-w-[160px] truncate" title={item.lastError}>
                                {item.lastError}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">
                            {item.callLog ? (
                              <span>
                                {item.callLog.state} · {formatDuration(item.callLog.durationSeconds)}
                              </span>
                            ) : (
                              <span>Attempts: {item.attemptCount}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            {item.status === 'PENDING' && snapshot.status !== 'STOPPED' && snapshot.status !== 'COMPLETED' ? (
                              <button
                                type="button"
                                disabled={callIsActive || !!busyAction}
                                onClick={() => runControlAction(`skip-${item.id}`, 'skip', { itemId: item.id })}
                                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] disabled:opacity-40"
                              >
                                Skip
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Assign Leads / Create Auto Dialer Campaign Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-brand-600" />
                <h3 className="text-base font-bold">Assign Leads to Progressive Auto Dialer</h3>
              </div>
              <button onClick={() => setShowCreateModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>

            {createError && (
              <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
                {createError}
              </div>
            )}

            <form onSubmit={handleCreateCampaign} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold mb-1">Campaign Name (optional)</label>
                <input
                  type="text"
                  placeholder="e.g. Morning MBA Batch - 50 Leads"
                  value={createForm.name}
                  onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>

              {isManagerOrAdmin && (
                <div>
                  <label className="block font-semibold mb-1">Assign To Salesperson</label>
                  <select
                    value={createForm.salespersonId}
                    onChange={(e) => setCreateForm({ ...createForm, salespersonId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    {salespeople.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name} ({sp.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Number of Leads</label>
                  <div className="flex gap-1.5 mb-1.5">
                    {[25, 50, 100].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setCreateForm({ ...createForm, count: n })}
                        className={`px-2.5 py-1 rounded border text-xs font-semibold ${
                          createForm.count === n
                            ? 'bg-brand-600 border-brand-600 text-white'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={createForm.count}
                    onChange={(e) => setCreateForm({ ...createForm, count: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>

                <div>
                  <label className="block font-semibold mb-1">Gap Between Calls (seconds)</label>
                  <select
                    value={GAP_PRESETS.includes(createForm.gapSeconds) ? createForm.gapSeconds : 'custom'}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (!Number.isNaN(val)) setCreateForm({ ...createForm, gapSeconds: val });
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm mb-1.5"
                  >
                    {GAP_PRESETS.map((s) => (
                      <option key={s} value={s}>
                        {s} seconds
                      </option>
                    ))}
                    <option value="custom">Custom</option>
                  </select>
                  <input
                    type="number"
                    min={3}
                    max={600}
                    value={createForm.gapSeconds}
                    onChange={(e) => setCreateForm({ ...createForm, gapSeconds: Number(e.target.value) })}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Lead Status</label>
                  <select
                    value={createForm.statusFilter}
                    onChange={(e) => setCreateForm({ ...createForm, statusFilter: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    {LEAD_STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold mb-1">Course Filter</label>
                  <select
                    value={createForm.courseId}
                    onChange={(e) => setCreateForm({ ...createForm, courseId: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="ALL">All Courses</option>
                    {courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold mb-1">SIM Slot</label>
                  <select
                    value={createForm.simSlot}
                    onChange={(e) => setCreateForm({ ...createForm, simSlot: e.target.value as '' | '0' | '1' })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="">Auto SIM</option>
                    <option value="0">SIM 1</option>
                    <option value="1">SIM 2</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createForm.preventDuplicates}
                    onChange={(e) => setCreateForm({ ...createForm, preventDuplicates: e.target.checked })}
                  />
                  <span>Prevent duplicate calling of the same lead inside this campaign</span>
                </label>

                {isManagerOrAdmin && (
                  <>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createForm.unassignedOnly}
                        onChange={(e) => setCreateForm({ ...createForm, unassignedOnly: e.target.checked })}
                      />
                      <span>Pick only unassigned leads from CRM database</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createForm.assignLeadsToSalesperson}
                        onChange={(e) =>
                          setCreateForm({ ...createForm, assignLeadsToSalesperson: e.target.checked })
                        }
                      />
                      <span>Also assign selected leads to this salesperson across CRM</span>
                    </label>
                  </>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-40"
                >
                  {creating ? 'Creating Campaign...' : `Assign & Create (${createForm.count} Leads)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

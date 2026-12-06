import { useEffect, useState } from 'react';
import {
  ChevronRight,
  Clock,
  MapPin,
  Mail,
  PhoneCall,
  QrCode,
  Search,
  Smartphone,
  SkipForward,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api } from '../api/client';
import { usePhone } from '../context/PhoneContext';

interface QueueLead {
  id: string;
  name: string;
  normalizedPhone: string;
  email?: string | null;
  city?: string | null;
  notes?: string | null;
  status: string;
  callCount: number;
  lastCallAt?: string | null;
  lastCallOutcome?: string | null;
  nextFollowUpAt?: string | null;
  course?: { id: string; name: string } | null;
  source?: { id: string; name: string } | null;
}

export function CallingPage() {
  const { connectedDevice, openPairModal, startCall } = usePhone();

  const [queueFilter, setQueueFilter] = useState<'PENDING' | 'FOLLOWUP' | 'ALL'>('PENDING');
  const [search, setSearch] = useState('');
  const [leads, setLeads] = useState<QueueLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [manualDialNumber, setManualDialNumber] = useState('');

  const loadQueue = async () => {
    setLoading(true);
    try {
      const res = await api.get('/leads', {
        params: {
          page: 1,
          pageSize: 50,
          search: search || undefined,
          pendingOnly: queueFilter === 'PENDING' ? 'true' : undefined,
          followUpDate: queueFilter === 'FOLLOWUP' ? 'today' : undefined,
        },
      });
      const items: QueueLead[] = res.data.data?.items ?? [];
      setLeads(items);
      setSelectedIdx(0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadQueue();
  }, [queueFilter]);

  useEffect(() => {
    const handler = () => loadQueue();
    window.addEventListener('callflow:call-updated', handler);
    return () => window.removeEventListener('callflow:call-updated', handler);
  }, [queueFilter, search]);

  const activeLead = leads[selectedIdx] ?? null;

  const handleCallSelected = async (mode: 'ANDROID' | 'MANUAL' = 'ANDROID') => {
    if (!activeLead) return;
    if (mode === 'ANDROID' && !connectedDevice) {
      openPairModal();
      return;
    }
    await startCall({
      leadId: activeLead.id,
      leadName: activeLead.name,
      phoneNumber: activeLead.normalizedPhone,
      mode,
    });
  };

  const handleQuickDial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualDialNumber.trim()) return;
    if (!connectedDevice) {
      openPairModal();
      return;
    }
    await startCall({
      leadName: manualDialNumber.trim(),
      phoneNumber: manualDialNumber.trim(),
      mode: 'ANDROID',
    });
  };

  const nextLead = () => {
    if (leads.length === 0) return;
    setSelectedIdx((i) => (i + 1) % leads.length);
  };

  return (
    <div className="space-y-5">
      {/* Android Device Connection Header */}
      <div
        className={`rounded-2xl p-4 border flex flex-wrap items-center justify-between gap-4 ${
          connectedDevice
            ? 'bg-emerald-50/70 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30'
            : 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30'
        }`}
      >
        <div className="flex items-center gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center ${
              connectedDevice
                ? 'bg-emerald-600 text-white'
                : 'bg-amber-500 text-white'
            }`}
          >
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm">
                {connectedDevice ? `Connected: ${connectedDevice.deviceName}` : 'No Android Phone Connected'}
              </span>
              {connectedDevice ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                  <Wifi className="w-3 h-3" /> READY TO DIAL
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  <WifiOff className="w-3 h-3" /> DISCONNECTED
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {connectedDevice
                ? 'Clicking Call sends the phone number straight to your Android native dialer.'
                : 'Pair your Android phone over Wi-Fi via QR code or pairing code so numbers open automatically in your phone dialer.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <form onSubmit={handleQuickDial} className="flex items-center gap-1.5">
            <input
              type="text"
              value={manualDialNumber}
              onChange={(e) => setManualDialNumber(e.target.value)}
              placeholder="Quick dial number..."
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-44"
            />
            <button
              type="submit"
              className="px-3 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold"
            >
              Dial
            </button>
          </form>
          <button
            onClick={openPairModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold shadow-sm"
          >
            <QrCode className="w-4 h-4" />
            <span>{connectedDevice ? 'Manage Phone' : 'Pair Android Phone'}</span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Calling Queue */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden max-h-[70vh]">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">Calling Queue ({leads.length})</h3>
              <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg">
                {(['PENDING', 'FOLLOWUP', 'ALL'] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setQueueFilter(tab)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold ${
                      queueFilter === tab
                        ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    {tab === 'PENDING' ? 'Uncalled' : tab === 'FOLLOWUP' ? 'Due Today' : 'All'}
                  </button>
                ))}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                loadQueue();
              }}
              className="relative"
            >
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter queue by name or phone..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </form>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading calling queue...</div>
            ) : leads.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No leads match this queue filter. Switch to "All" or import leads from Excel.
              </div>
            ) : (
              leads.map((lead, idx) => (
                <button
                  key={lead.id}
                  onClick={() => setSelectedIdx(idx)}
                  className={`w-full text-left px-4 py-3 flex items-center justify-between gap-2 transition-colors ${
                    idx === selectedIdx
                      ? 'bg-brand-50/80 dark:bg-brand-500/15 border-l-4 border-brand-600'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{lead.name}</div>
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {lead.normalizedPhone}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      {lead.course?.name ?? 'General'} · {lead.status}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              ))
            )}
          </div>
        </div>

        {/* Right: Active Dialer Card */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 flex flex-col justify-between">
          {!activeLead ? (
            <div className="flex-1 flex flex-col items-center justify-center py-16 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400">
                <PhoneCall className="w-7 h-7" />
              </div>
              <div className="font-bold text-base">Select a Lead to Call</div>
              <p className="text-xs text-slate-500 max-w-sm">
                Pick any lead from the calling queue on the left to inspect their details and send their number to your Android phone.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                    {activeLead.status}
                  </span>
                  <h2 className="text-2xl font-bold tracking-tight mt-2">{activeLead.name}</h2>
                  <div className="text-xl font-mono font-bold text-brand-600 dark:text-indigo-400 mt-1">
                    {activeLead.normalizedPhone}
                  </div>
                </div>

                <button
                  onClick={nextLead}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <SkipForward className="w-4 h-4" />
                  <span>Next Lead</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-800/60 p-4 rounded-xl text-xs">
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <Mail className="w-4 h-4 text-slate-400" />
                  <span>{activeLead.email || 'No email'}</span>
                </div>
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <MapPin className="w-4 h-4 text-slate-400" />
                  <span>{activeLead.city || 'No city recorded'}</span>
                </div>
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <Clock className="w-4 h-4 text-slate-400" />
                  <span>
                    Previous calls: <strong>{activeLead.callCount}</strong>
                    {activeLead.lastCallOutcome ? ` (${activeLead.lastCallOutcome})` : ''}
                  </span>
                </div>
                <div className="text-slate-600 dark:text-slate-300">
                  Course / Source:{' '}
                  <strong>
                    {activeLead.course?.name ?? '—'} · {activeLead.source?.name ?? '—'}
                  </strong>
                </div>
              </div>

              {activeLead.notes && (
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] font-semibold uppercase text-slate-400 mb-1">Lead Notes</div>
                  <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line">
                    {activeLead.notes}
                  </p>
                </div>
              )}

              {/* Prominent One-Click Call Actions */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <button
                  onClick={() => handleCallSelected('ANDROID')}
                  className="w-full py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-base shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-3 transition-transform active:scale-[0.99]"
                >
                  <PhoneCall className="w-6 h-6" />
                  <span>
                    {connectedDevice
                      ? `Call Now via ${connectedDevice.deviceName}`
                      : 'Pair Android Phone to Call'}
                  </span>
                </button>

                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>Opens number directly in Android dialer — no manual typing.</span>
                  <button
                    onClick={() => handleCallSelected('MANUAL')}
                    className="text-brand-600 dark:text-indigo-400 font-semibold hover:underline"
                  >
                    Log Manual Offline Call Instead
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

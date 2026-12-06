import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Eye,
  PhoneCall,
  Search,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { usePhone } from '../context/PhoneContext';
import { LeadDetailDrawer } from '../components/LeadDetailDrawer';

interface FollowUpItem {
  id: string;
  scheduledAt: string;
  completedAt?: string | null;
  status: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  notes?: string | null;
  lead: {
    id: string;
    name: string;
    normalizedPhone: string;
    status: string;
    lastCallOutcome?: string | null;
    course?: { name: string } | null;
    source?: { name: string } | null;
  };
  assignedTo?: { id: string; name: string } | null;
}

const PRIORITY_BADGE: Record<string, string> = {
  HIGH: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  MEDIUM: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  LOW: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
};

export function FollowUpsPage() {
  const { startCall, connectedDevice, openPairModal } = usePhone();

  const [bucket, setBucket] = useState<'today' | 'overdue' | 'upcoming' | 'completed' | 'all'>('today');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [counts, setCounts] = useState({ today: 0, overdue: 0, upcoming: 0, completed: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [rescheduleTarget, setRescheduleTarget] = useState<FollowUpItem | null>(null);
  const [rescheduleAt, setRescheduleAt] = useState('');
  const [rescheduleNotes, setRescheduleNotes] = useState('');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);

  const loadFollowUps = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/followups', {
        params: { bucket, search: search || undefined },
      });
      setItems(res.data.data.items ?? []);
      setCounts(res.data.data.counts ?? { today: 0, overdue: 0, upcoming: 0, completed: 0 });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load follow-ups'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadFollowUps();
  }, [bucket]);

  useEffect(() => {
    const handler = () => loadFollowUps();
    window.addEventListener('callflow:call-updated', handler);
    return () => window.removeEventListener('callflow:call-updated', handler);
  }, [bucket, search]);

  const handleMarkComplete = async (id: string) => {
    try {
      await api.patch(`/followups/${id}`, { status: 'COMPLETED' });
      loadFollowUps();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to update follow-up'));
    }
  };

  const handleRescheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleTarget || !rescheduleAt) return;
    try {
      await api.patch(`/followups/${rescheduleTarget.id}`, {
        scheduledAt: new Date(rescheduleAt).toISOString(),
        notes: rescheduleNotes.trim() || rescheduleTarget.notes || null,
      });
      setRescheduleTarget(null);
      setRescheduleAt('');
      setRescheduleNotes('');
      loadFollowUps();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to reschedule follow-up'));
    }
  };

  const handleCall = async (fu: FollowUpItem) => {
    if (!connectedDevice) {
      openPairModal();
      return;
    }
    await startCall({
      leadId: fu.lead.id,
      leadName: fu.lead.name,
      phoneNumber: fu.lead.normalizedPhone,
      mode: 'ANDROID',
    });
  };

  const tabs = [
    { key: 'today', label: "Today's", count: counts.today },
    { key: 'overdue', label: 'Overdue', count: counts.overdue },
    { key: 'upcoming', label: 'Upcoming', count: counts.upcoming },
    { key: 'completed', label: 'Completed', count: counts.completed },
    { key: 'all', label: 'All', count: undefined },
  ] as const;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setBucket(t.key)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                bucket === t.key
                  ? 'bg-brand-600 text-white border-brand-600 shadow-sm'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <span>{t.label}</span>
              {t.count !== undefined && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                    bucket === t.key ? 'bg-white/20 text-white' : 'bg-slate-100 dark:bg-slate-800'
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadFollowUps();
          }}
          className="flex gap-2 w-full sm:w-auto"
        >
          <div className="relative flex-1 sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search lead, phone, or notes..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
          </div>
          <button
            type="submit"
            className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
          >
            Search
          </button>
        </form>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {counts.overdue > 0 && bucket !== 'overdue' && (
        <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-800 dark:text-rose-300">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              You have <strong>{counts.overdue} overdue follow-up{counts.overdue > 1 ? 's' : ''}</strong> requiring attention.
            </span>
          </div>
          <button onClick={() => setBucket('overdue')} className="font-semibold underline">
            View Overdue
          </button>
        </div>
      )}

      <div className="space-y-3">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
            Loading follow-ups...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
            No follow-ups in this view. Schedule follow-ups from any call disposition or lead detail drawer.
          </div>
        ) : (
          items.map((fu) => (
            <div
              key={fu.id}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4"
            >
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sm">{fu.lead.name}</span>
                  <span className="font-mono text-xs text-slate-500">{fu.lead.normalizedPhone}</span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${PRIORITY_BADGE[fu.priority]}`}>
                    {fu.priority}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 dark:bg-slate-800">
                    {fu.status}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <CalendarClock className="w-3.5 h-3.5 text-cyan-600" />
                    {new Date(fu.scheduledAt).toLocaleString()}
                  </span>
                  {fu.lead.course?.name && <span>Course: {fu.lead.course.name}</span>}
                  {fu.assignedTo?.name && <span>Owner: {fu.assignedTo.name}</span>}
                </div>
                {fu.notes && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{fu.notes}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleCall(fu)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>Call Now</span>
                </button>
                <button
                  onClick={() => setSelectedLeadId(fu.lead.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Lead</span>
                </button>
                {fu.status !== 'COMPLETED' && (
                  <>
                    <button
                      onClick={() => {
                        setRescheduleTarget(fu);
                        setRescheduleAt(new Date(fu.scheduledAt).toISOString().slice(0, 16));
                        setRescheduleNotes(fu.notes ?? '');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>Reschedule</span>
                    </button>
                    <button
                      onClick={() => handleMarkComplete(fu.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Complete</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Reschedule Modal */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">Reschedule Follow-up ({rescheduleTarget.lead.name})</h3>
              <button onClick={() => setRescheduleTarget(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRescheduleSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1">New Date & Time</label>
                <input
                  required
                  type="datetime-local"
                  value={rescheduleAt}
                  onChange={(e) => setRescheduleAt(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Notes</label>
                <textarea
                  rows={3}
                  value={rescheduleNotes}
                  onChange={(e) => setRescheduleNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRescheduleTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold"
                >
                  Save Schedule
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <LeadDetailDrawer
        leadId={selectedLeadId}
        onClose={() => setSelectedLeadId(null)}
        onUpdated={loadFollowUps}
      />
    </div>
  );
}

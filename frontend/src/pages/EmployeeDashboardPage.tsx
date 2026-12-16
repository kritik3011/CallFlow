import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  FileAudio,
  ListChecks,
  PhoneCall,
  RefreshCw,
  Target,
  TrendingUp,
  Upload,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, getApiErrorMessage } from '../api/client';
import { LeadDetailDrawer } from '../components/LeadDetailDrawer';

interface EmployeePanelData {
  profile: {
    id: string;
    name: string;
    email: string;
    role: string;
    manager?: { id: string; name: string; email: string } | null;
    teams: Array<{ id: string; name: string }>;
  };
  targets: {
    dailyCallTarget: number;
    callsToday: number;
    dailyTargetProgressPct: number;
    monthlyConversionTarget: number;
    conversionsThisMonth: number;
    monthlyTargetProgressPct: number;
  };
  kpis: {
    myTotalLeads: number;
    newLeads: number;
    interestedLeads: number;
    convertedLeads: number;
    conversionRate: number;
    callsToday: number;
    connectedCallsToday: number;
    talkTimeTodaySeconds: number;
    callsLast14Days: number;
    connectedCallsLast14Days: number;
    totalTalkTimeSeconds: number;
    avgCallDurationSeconds: number;
    pendingFollowUps: number;
    overdueFollowUps: number;
  };
  recentLeads: Array<{
    id: string;
    name: string;
    normalizedPhone: string;
    status: string;
    course?: { name: string } | null;
    source?: { name: string } | null;
  }>;
  upcomingFollowUps: Array<{
    id: string;
    scheduledAt: string;
    notes: string | null;
    lead: { id: string; name: string; normalizedPhone: string; status: string };
  }>;
  recentCalls: Array<{
    id: string;
    normalizedPhone: string;
    direction: string;
    state: string;
    durationSeconds: number;
    startedAt: string;
    lead?: { id: string; name: string } | null;
  }>;
  recentRecordings: Array<{
    id: string;
    duration: number;
    recordingStatus: string;
    createdAt: string;
    lead?: { id: string; name: string; normalizedPhone: string } | null;
  }>;
  dailyPerformance: Array<{ label: string; calls: number; connected: number }>;
}

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function EmployeeDashboardPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<EmployeePanelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ data: EmployeePanelData }>('/panels/employee');
      setData(res.data.data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load Employee dashboard'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300 mb-1.5">
            Employee Sales Panel
          </span>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Welcome back, {data?.profile.name ?? 'Sales Executive'}
          </h2>
          <p className="text-xs text-slate-500">
            Personal pipeline isolated to your assigned leads
            {data?.profile.manager ? ` · Reports to ${data.profile.manager.name}` : ''}
            {data?.profile.teams?.length ? ` · Team: ${data.profile.teams.map((t) => t.name).join(', ')}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/workspace')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>Open My Leads & Dialer Sheet</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/auto-dialer')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
          >
            <PhoneCall className="w-3.5 h-3.5" />
            <span>Auto Dialer</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/import')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import My Leads</span>
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
          {error}
        </div>
      )}

      {/* Targets Progress Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <Target className="w-4 h-4 text-indigo-600" /> Daily Call Target
            </span>
            <span className="text-xs font-bold">
              {data?.targets.callsToday ?? 0} / {data?.targets.dailyCallTarget ?? 50} ({data?.targets.dailyTargetProgressPct ?? 0}%)
            </span>
          </div>
          <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-indigo-600 rounded-full transition-all"
              style={{ width: `${data?.targets.dailyTargetProgressPct ?? 0}%` }}
            />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Monthly Conversion Target
            </span>
            <span className="text-xs font-bold">
              {data?.targets.conversionsThisMonth ?? 0} / {data?.targets.monthlyConversionTarget ?? 10} ({data?.targets.monthlyTargetProgressPct ?? 0}%)
            </span>
          </div>
          <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-emerald-600 rounded-full transition-all"
              style={{ width: `${data?.targets.monthlyTargetProgressPct ?? 0}%` }}
            />
          </div>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <StatBox
          title="My Leads"
          value={data?.kpis.myTotalLeads ?? 0}
          sub={`${data?.kpis.newLeads ?? 0} new · ${data?.kpis.interestedLeads ?? 0} interested`}
          icon={<ListChecks className="w-4 h-4 text-indigo-600" />}
        />
        <StatBox
          title="Calls Today"
          value={data?.kpis.callsToday ?? 0}
          sub={`${data?.kpis.connectedCallsToday ?? 0} connected today`}
          icon={<PhoneCall className="w-4 h-4 text-emerald-600" />}
        />
        <StatBox
          title="Talk Time Today"
          value={formatDuration(data?.kpis.talkTimeTodaySeconds ?? 0)}
          sub={`Avg ${formatDuration(data?.kpis.avgCallDurationSeconds ?? 0)} / call`}
          icon={<Clock className="w-4 h-4 text-sky-600" />}
        />
        <StatBox
          title="Conversions"
          value={data?.kpis.convertedLeads ?? 0}
          sub={`${data?.kpis.conversionRate ?? 0}% conversion rate`}
          icon={<TrendingUp className="w-4 h-4 text-amber-600" />}
        />
        <StatBox
          title="Follow-ups"
          value={data?.kpis.pendingFollowUps ?? 0}
          sub={`${data?.kpis.overdueFollowUps ?? 0} overdue`}
          icon={<CalendarClock className="w-4 h-4 text-rose-600" />}
        />
      </div>

      {/* Personal Performance Chart & Upcoming Follow-ups */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-sm">14-Day Personal Calling Performance</h3>
            <button
              type="button"
              onClick={() => navigate('/analytics')}
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              Detailed Report →
            </button>
          </div>
          {!data || data.dailyPerformance.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-xs text-slate-400">
              Start making calls to see your 14-day call & connection trend.
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.dailyPerformance}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="calls" name="Calls" fill="#6366f1" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="connected" name="Connected" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-600" /> My Scheduled Follow-ups
            </h3>
            <button
              type="button"
              onClick={() => navigate('/follow-ups')}
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              Manage All →
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
            {!data || data.upcomingFollowUps.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">No pending follow-ups scheduled.</div>
            ) : (
              data.upcomingFollowUps.map((fu) => (
                <button
                  key={fu.id}
                  type="button"
                  onClick={() => setSelectedLeadId(fu.lead.id)}
                  className="w-full text-left px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-semibold">{fu.lead.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {fu.lead.normalizedPhone} {fu.notes ? `· ${fu.notes}` : ''}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400 shrink-0">
                    {new Date(fu.scheduledAt).toLocaleString()}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {/* My Recent Leads & Permitted Call Recordings */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-sm">My Assigned Leads</h3>
            <button
              type="button"
              onClick={() => navigate('/leads')}
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              View All Leads →
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
            {!data || data.recentLeads.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No assigned leads yet. Import your own CSV/Excel or contact your manager.
              </div>
            ) : (
              data.recentLeads.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setSelectedLeadId(l.id)}
                  className="w-full text-left px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-semibold">{l.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {l.normalizedPhone} {l.course ? `· ${l.course.name}` : ''}
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 dark:bg-slate-800">
                    {l.status}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <FileAudio className="w-4 h-4 text-emerald-600" /> My Call Recordings
            </h3>
            <button
              type="button"
              onClick={() => navigate('/recordings')}
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              Open Player →
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
            {!data || data.recentRecordings.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No call recordings for your calls yet.
              </div>
            ) : (
              data.recentRecordings.map((r) => (
                <div key={r.id} className="px-5 py-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold">{r.lead?.name ?? 'Call Recording'}</div>
                    <div className="text-[11px] text-slate-500">
                      {r.lead?.normalizedPhone ?? ''} · {r.recordingStatus}
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-slate-400">
                    <div>{formatDuration(r.duration)}</div>
                    <div>{new Date(r.createdAt).toLocaleDateString()}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {selectedLeadId && (
        <LeadDetailDrawer
          leadId={selectedLeadId}
          onClose={() => setSelectedLeadId(null)}
          onUpdated={load}
        />
      )}
    </div>
  );
}

function StatBox({
  title,
  value,
  sub,
  icon,
}: {
  title: string;
  value: string | number;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] font-medium text-slate-500">{title}</span>
        {icon}
      </div>
      <div className="text-xl font-bold text-slate-900 dark:text-white">{value}</div>
      <div className="text-[11px] text-slate-400 mt-1">{sub}</div>
    </div>
  );
}

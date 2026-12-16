import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Award,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileAudio,
  Layers,
  PhoneCall,
  RefreshCw,
  Users,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';

interface ManagerPanelData {
  hasCompanyScope: boolean;
  teams: Array<{
    id: string;
    name: string;
    description: string | null;
    dailyCallTarget: number;
    monthlyConversionTarget: number;
    members: Array<{
      id: string;
      user: { id: string; name: string; email: string; role: string; isActive: boolean };
    }>;
  }>;
  summary: {
    teamMembersCount: number;
    totalTeamLeads: number;
    unassignedInScope: number;
    convertedLeads: number;
    conversionRate: number;
    callsToday: number;
    connectedCallsToday: number;
    talkTimeTodaySeconds: number;
    pendingFollowUpsCount: number;
    missedFollowUpsCount: number;
  };
  members: Array<{
    userId: string;
    name: string;
    email: string;
    role: string;
    assignedLeads: number;
    convertedLeads: number;
    conversionRate: number;
    callsToday: number;
    connectedCallsToday: number;
    callsThisMonth: number;
    connectedCallsMonth: number;
    talkTimeMonthSeconds: number;
    dailyCallTarget: number;
    monthlyConversionTarget: number;
    dailyTargetPct: number;
    pendingFollowUps: number;
    missedFollowUps: number;
  }>;
  leaderboard: ManagerPanelData['members'];
  pendingFollowUps: Array<{
    id: string;
    scheduledAt: string;
    notes: string | null;
    lead: { id: string; name: string; normalizedPhone: string; status: string };
    assignedTo: { id: string; name: string } | null;
  }>;
  missedFollowUps: ManagerPanelData['pendingFollowUps'];
  recentRecordings: Array<{
    id: string;
    fileName: string | null;
    duration: number;
    recordingStatus: string;
    createdAt: string;
    lead?: { id: string; name: string; normalizedPhone: string } | null;
    salesperson?: { id: string; name: string } | null;
  }>;
}

function formatDuration(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${sec}s`;
}

export function ManagerDashboardPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<ManagerPanelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [followUpTab, setFollowUpTab] = useState<'MISSED' | 'PENDING'>('MISSED');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ data: ManagerPanelData }>('/panels/manager');
      setData(res.data.data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load Manager dashboard'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const followUpsList = followUpTab === 'MISSED' ? data?.missedFollowUps ?? [] : data?.pendingFollowUps ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300 mb-1.5">
            Manager Team Panel
          </span>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Team Activity, Allocation & Conversions
          </h2>
          <p className="text-xs text-slate-500">
            {data?.hasCompanyScope
              ? 'Full organization team visibility enabled for this account.'
              : 'Strictly scoped to your assigned teams and direct team members.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/leads')}
            className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
          >
            Allocate Team Leads
          </button>
          <button
            type="button"
            onClick={() => navigate('/team')}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
          >
            Manage Team Members
          </button>
          <button
            type="button"
            onClick={() => navigate('/recordings')}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
          >
            Team Recordings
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

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <MetricBox
          label="Team Members"
          value={data?.summary.teamMembersCount ?? 0}
          sub={`${data?.teams.length ?? 0} assigned team(s)`}
          icon={<Users className="w-4 h-4 text-indigo-600" />}
        />
        <MetricBox
          label="Team Leads"
          value={data?.summary.totalTeamLeads ?? 0}
          sub={`${data?.summary.convertedLeads ?? 0} converted (${data?.summary.conversionRate ?? 0}%)`}
          icon={<Layers className="w-4 h-4 text-sky-600" />}
        />
        <MetricBox
          label="Team Calls Today"
          value={data?.summary.callsToday ?? 0}
          sub={`${data?.summary.connectedCallsToday ?? 0} connected today`}
          icon={<PhoneCall className="w-4 h-4 text-emerald-600" />}
        />
        <MetricBox
          label="Talk Time Today"
          value={formatDuration(data?.summary.talkTimeTodaySeconds ?? 0)}
          sub="Across scoped team"
          icon={<Clock className="w-4 h-4 text-teal-600" />}
        />
        <MetricBox
          label="Follow-ups"
          value={data?.summary.pendingFollowUpsCount ?? 0}
          sub={`${data?.summary.missedFollowUpsCount ?? 0} missed / overdue`}
          icon={<AlertCircle className="w-4 h-4 text-amber-600" />}
        />
      </div>

      {/* Member Activity & Target Progress */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Award className="w-4 h-4 text-amber-500" />
            <h3 className="font-bold text-sm">Team Member Performance & Daily Targets</h3>
          </div>
          <span className="text-[11px] text-slate-400">Leaderboard order</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3">Member</th>
                <th className="px-4 py-3">Leads</th>
                <th className="px-4 py-3">Today vs Target</th>
                <th className="px-4 py-3">Month Calls (Connected)</th>
                <th className="px-4 py-3">Talk Time (Mo)</th>
                <th className="px-4 py-3">Conversions</th>
                <th className="px-4 py-3">Follow-ups (Missed)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!data || data.leaderboard.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    No team members assigned to you yet.
                  </td>
                </tr>
              ) : (
                data.leaderboard.map((m) => (
                  <tr key={m.userId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="font-semibold">{m.name}</div>
                      <div className="text-[11px] text-slate-400">{m.email}</div>
                    </td>
                    <td className="px-4 py-3">{m.assignedLeads}</td>
                    <td className="px-4 py-3 min-w-[140px]">
                      <div className="flex justify-between text-[11px] mb-1">
                        <span>{m.callsToday} / {m.dailyCallTarget}</span>
                        <span>{m.dailyTargetPct}%</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 rounded-full"
                          style={{ width: `${m.dailyTargetPct}%` }}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {m.callsThisMonth} <span className="text-emerald-600">({m.connectedCallsMonth})</span>
                    </td>
                    <td className="px-4 py-3">{formatDuration(m.talkTimeMonthSeconds)}</td>
                    <td className="px-4 py-3 font-semibold">
                      {m.convertedLeads} / {m.monthlyConversionTarget} ({m.conversionRate}%)
                    </td>
                    <td className="px-4 py-3">
                      {m.pendingFollowUps}{' '}
                      {m.missedFollowUps > 0 && (
                        <span className="text-rose-600 font-semibold">({m.missedFollowUps} missed)</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Follow-ups & Recent Team Recordings */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-600" />
              <h3 className="font-bold text-sm">Team Follow-ups Queue</h3>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setFollowUpTab('MISSED')}
                className={`px-2.5 py-1 rounded-md font-semibold ${
                  followUpTab === 'MISSED' ? 'bg-rose-600 text-white' : 'text-slate-500'
                }`}
              >
                Missed ({data?.summary.missedFollowUpsCount ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setFollowUpTab('PENDING')}
                className={`px-2.5 py-1 rounded-md font-semibold ${
                  followUpTab === 'PENDING' ? 'bg-indigo-600 text-white' : 'text-slate-500'
                }`}
              >
                Pending ({data?.summary.pendingFollowUpsCount ?? 0})
              </button>
            </div>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
            {followUpsList.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                <CheckCircle2 className="w-5 h-5 mx-auto mb-1 text-emerald-500" />
                No {followUpTab.toLowerCase()} follow-ups in queue.
              </div>
            ) : (
              followUpsList.map((fu) => (
                <div key={fu.id} className="px-5 py-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold">{fu.lead.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {fu.lead.normalizedPhone} · Assigned: {fu.assignedTo?.name ?? 'Unassigned'}
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-slate-400">
                    {new Date(fu.scheduledAt).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileAudio className="w-4 h-4 text-emerald-600" />
              <h3 className="font-bold text-sm">Authorized Team Call Recordings</h3>
            </div>
            <button
              type="button"
              onClick={() => navigate('/recordings')}
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              Open Player →
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
            {!data || data.recentRecordings.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No call recordings captured by your team yet.
              </div>
            ) : (
              data.recentRecordings.map((rec) => (
                <div key={rec.id} className="px-5 py-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold">
                      {rec.lead?.name ?? 'Lead Call'} · {rec.lead?.normalizedPhone ?? ''}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {rec.salesperson?.name ?? 'Agent'} · {rec.recordingStatus}
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-slate-400">
                    <div>{formatDuration(rec.duration)}</div>
                    <div>{new Date(rec.createdAt).toLocaleDateString()}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function MetricBox({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string | number;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <div className="text-xl font-bold text-slate-900 dark:text-white">{value}</div>
      <div className="text-[11px] text-slate-400 mt-1">{sub}</div>
    </div>
  );
}

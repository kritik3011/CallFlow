import { useCallback, useEffect, useState } from 'react';
import {
  Award,
  BarChart3,
  Briefcase,
  Clock,
  IndianRupee,
  Layers,
  PhoneCall,
  RefreshCw,
  TrendingUp,
  UserCheck,
  Users,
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

interface CeoPanelData {
  periodDays: number;
  kpis: {
    totalEmployees: number;
    activeEmployees: number;
    totalManagers: number;
    totalTeams: number;
    totalLeads: number;
    callsToday: number;
    connectedCallsToday: number;
    totalCalls: number;
    connectedCalls: number;
    totalTalkTimeSeconds: number;
    interestedLeads: number;
    convertedLeads: number;
    conversionRate: number;
    revenueGenerated: number;
  };
  teamComparison: Array<{
    teamId: string;
    teamName: string;
    managerName: string;
    memberCount: number;
    totalLeads: number;
    convertedLeads: number;
    conversionRate: number;
    revenueGenerated: number;
    totalCalls: number;
    connectedCalls: number;
    talkTimeSeconds: number;
    dailyCallTarget: number;
  }>;
  employeeLeaderboard: Array<{
    userId: string;
    name: string;
    email: string;
    role: string;
    isActive: boolean;
    managerName: string;
    totalLeads: number;
    interestedLeads: number;
    convertedLeads: number;
    conversionRate: number;
    revenueGenerated: number;
    callsToday: number;
    totalCalls: number;
    connectedCalls: number;
    talkTimeSeconds: number;
    dailyCallTarget: number;
    monthlyConversionTarget: number;
  }>;
  trends: {
    daily: Array<{ label: string; calls: number; connected: number; talkTimeSeconds: number }>;
    weekly: Array<{ label: string; calls: number; connected: number; talkTimeSeconds: number }>;
    monthly: Array<{ label: string; calls: number; connected: number; talkTimeSeconds: number }>;
  };
}

function formatDuration(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatInr(amount: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount || 0);
}

export function CeoDashboardPage() {
  const [data, setData] = useState<CeoPanelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [trendMode, setTrendMode] = useState<'daily' | 'weekly' | 'monthly'>('daily');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ data: CeoPanelData }>('/panels/ceo', {
        params: { period: trendMode },
      });
      setData(res.data.data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load CEO executive dashboard'));
    } finally {
      setLoading(false);
    }
  }, [trendMode]);

  useEffect(() => {
    load();
  }, [load]);

  const trendSeries = data ? data.trends[trendMode] : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 mb-1.5">
            CEO Executive Panel
          </span>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Company-Wide Executive Overview
          </h2>
          <p className="text-xs text-slate-500">
            Real-time organizational performance, team comparisons, conversion yield, and revenue across all teams.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1">
            {(['daily', 'weekly', 'monthly'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setTrendMode(mode)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold capitalize transition-colors ${
                  trendMode === mode
                    ? 'bg-slate-900 text-white dark:bg-indigo-600'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
          {error}
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-4">
        <KpiCard
          title="Total Employees"
          value={data?.kpis.totalEmployees ?? 0}
          sub={`${data?.kpis.activeEmployees ?? 0} active`}
          icon={<Users className="w-4 h-4 text-indigo-600" />}
        />
        <KpiCard
          title="Managers & Teams"
          value={data?.kpis.totalManagers ?? 0}
          sub={`${data?.kpis.totalTeams ?? 0} active teams`}
          icon={<Layers className="w-4 h-4 text-violet-600" />}
        />
        <KpiCard
          title="Total Leads"
          value={data?.kpis.totalLeads ?? 0}
          sub={`${data?.kpis.interestedLeads ?? 0} interested`}
          icon={<Briefcase className="w-4 h-4 text-sky-600" />}
        />
        <KpiCard
          title="Calls Today"
          value={data?.kpis.callsToday ?? 0}
          sub={`${data?.kpis.connectedCallsToday ?? 0} connected today`}
          icon={<PhoneCall className="w-4 h-4 text-emerald-600" />}
        />
        <KpiCard
          title="Talk Time"
          value={formatDuration(data?.kpis.totalTalkTimeSeconds ?? 0)}
          sub={`${data?.kpis.connectedCalls ?? 0} / ${data?.kpis.totalCalls ?? 0} connected`}
          icon={<Clock className="w-4 h-4 text-teal-600" />}
        />
        <KpiCard
          title="Conversion & Revenue"
          value={formatInr(data?.kpis.revenueGenerated ?? 0)}
          sub={`${data?.kpis.convertedLeads ?? 0} converted (${data?.kpis.conversionRate ?? 0}%)`}
          icon={<IndianRupee className="w-4 h-4 text-amber-600" />}
        />
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-indigo-600" />
              <h3 className="font-bold text-sm capitalize">{trendMode} Call Performance Trend</h3>
            </div>
            <span className="text-[11px] text-slate-400">Company-wide</span>
          </div>
          {trendSeries.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-xs text-slate-400">
              No call logs recorded in this period yet.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trendSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="calls" name="Total Calls" fill="#6366f1" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="connected" name="Connected" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-violet-600" />
              <h3 className="font-bold text-sm">Team Performance Comparison</h3>
            </div>
            <span className="text-[11px] text-slate-400">{data?.teamComparison.length ?? 0} teams</span>
          </div>
          {!data || data.teamComparison.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-xs text-slate-400">
              No teams created yet. Admins can configure teams in the Teams module.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.teamComparison}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="teamName" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="totalCalls" name="Calls" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="convertedLeads" name="Converted" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Team Comparison Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-indigo-600" />
            <h3 className="font-bold text-sm">Teams Breakdown</h3>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3">Team</th>
                <th className="px-4 py-3">Manager</th>
                <th className="px-4 py-3">Members</th>
                <th className="px-4 py-3">Leads</th>
                <th className="px-4 py-3">Calls (Connected)</th>
                <th className="px-4 py-3">Talk Time</th>
                <th className="px-4 py-3">Converted (%)</th>
                <th className="px-4 py-3 text-right">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!data || data.teamComparison.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    No active teams defined yet.
                  </td>
                </tr>
              ) : (
                data.teamComparison.map((t) => (
                  <tr key={t.teamId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-semibold">{t.teamName}</td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{t.managerName}</td>
                    <td className="px-4 py-3">{t.memberCount}</td>
                    <td className="px-4 py-3">{t.totalLeads}</td>
                    <td className="px-4 py-3">
                      {t.totalCalls} <span className="text-emerald-600">({t.connectedCalls})</span>
                    </td>
                    <td className="px-4 py-3">{formatDuration(t.talkTimeSeconds)}</td>
                    <td className="px-4 py-3 font-semibold">
                      {t.convertedLeads} ({t.conversionRate}%)
                    </td>
                    <td className="px-4 py-3 text-right font-semibold">{formatInr(t.revenueGenerated)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Employee Performance Leaderboard */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Award className="w-4 h-4 text-amber-500" />
            <h3 className="font-bold text-sm">Employee Performance Leaderboard</h3>
          </div>
          <span className="text-[11px] text-slate-400">
            Sorted by conversions & connected calls
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3">Rank</th>
                <th className="px-4 py-3">Employee</th>
                <th className="px-4 py-3">Manager</th>
                <th className="px-4 py-3">Leads</th>
                <th className="px-4 py-3">Calls Today</th>
                <th className="px-4 py-3">Connected / Total</th>
                <th className="px-4 py-3">Talk Time</th>
                <th className="px-4 py-3">Converted (%)</th>
                <th className="px-4 py-3 text-right">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!data || data.employeeLeaderboard.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                    No employee accounts found.
                  </td>
                </tr>
              ) : (
                data.employeeLeaderboard.map((emp, idx) => (
                  <tr key={emp.userId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-bold text-slate-500">#{idx + 1}</td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{emp.name}</div>
                      <div className="text-[11px] text-slate-400">{emp.email}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{emp.managerName}</td>
                    <td className="px-4 py-3">{emp.totalLeads}</td>
                    <td className="px-4 py-3">
                      {emp.callsToday} / <span className="text-slate-400">{emp.dailyCallTarget}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-emerald-600 font-semibold">{emp.connectedCalls}</span> / {emp.totalCalls}
                    </td>
                    <td className="px-4 py-3">{formatDuration(emp.talkTimeSeconds)}</td>
                    <td className="px-4 py-3 font-semibold">
                      {emp.convertedLeads} ({emp.conversionRate}%)
                    </td>
                    <td className="px-4 py-3 text-right font-semibold">{formatInr(emp.revenueGenerated)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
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
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-[11px] font-medium text-slate-500">{title}</span>
        <div className="w-7 h-7 rounded-lg bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
          {icon}
        </div>
      </div>
      <div className="text-xl font-bold text-slate-900 dark:text-white truncate">{value}</div>
      <div className="text-[11px] text-slate-400 mt-1 truncate">{sub}</div>
    </div>
  );
}

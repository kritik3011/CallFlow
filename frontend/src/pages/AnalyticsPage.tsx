import { useEffect, useState } from 'react';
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
import { Download, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, Timer } from 'lucide-react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface AnalyticsOverview {
  summary: {
    totalCalls: number;
    answeredCalls: number;
    missedCalls: number;
    incomingCalls: number;
    outgoingCalls: number;
    totalTalkTimeSeconds: number;
    avgCallDurationSeconds: number;
    answerRatePercent: number;
    leadsContacted: number;
    interestedLeads: number;
    followUpsCompleted: number;
    conversions: number;
    conversionRatePercent: number;
  };
  dataSourceBreakdown: {
    ANDROID_CALL_LOG: { count: number; talkTimeSeconds: number };
    TELEPHONY_CALLBACK: { count: number; talkTimeSeconds: number };
    MANUAL: { count: number; talkTimeSeconds: number };
  };
  dailyActivity: Array<{ date: string; total: number; answered: number; missed: number; talkTimeSeconds: number }>;
  weeklyActivity: Array<{ week: string; total: number; answered: number; talkTimeSeconds: number }>;
  hourlyActivity: Array<{ hour: string; calls: number; answered: number }>;
  bySalesperson: Array<{
    userId: string;
    name: string;
    role: string;
    totalCalls: number;
    answeredCalls: number;
    answerRatePercent: number;
    totalTalkTimeSeconds: number;
    avgCallDurationSeconds: number;
    leadsContacted: number;
    interestedLeads: number;
    followUpsCompleted: number;
    conversions: number;
    conversionRatePercent: number;
  }>;
  byCourse: Array<{ courseName: string; totalCalls: number; answeredCalls: number; leadsCount: number; conversions: number }>;
  bySource: Array<{ sourceName: string; totalCalls: number; answeredCalls: number; leadsCount: number; conversions: number }>;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }
  return `${m}m ${s}s`;
}

export function AnalyticsPage() {
  const { user } = useAuth();
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [users, setUsers] = useState<Array<{ id: string; name: string }>>([]);
  const [userId, setUserId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [activityTab, setActivityTab] = useState<'DAILY' | 'WEEKLY' | 'HOURLY'>('DAILY');
  const [loading, setLoading] = useState(true);

  const loadAnalytics = async () => {
    setLoading(true);
    try {
      const res = await api.get('/analytics/overview', {
        params: {
          userId: userId || undefined,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
        },
      });
      setData(res.data.data as AnalyticsOverview);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api
      .get('/leads/catalogs')
      .then((res) => setUsers(res.data.data?.users ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadAnalytics();
  }, [userId, dateFrom, dateTo]);

  const handleExport = async (type: 'calls' | 'leads', format: 'xlsx' | 'csv') => {
    const res = await api.get('/analytics/export', {
      params: { type, format },
      responseType: 'blob',
    });
    const url = URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = `callflow-${type}-report.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const s = data?.summary;

  return (
    <div className="space-y-6">
      {/* Filters & Export Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-3">
          {(user?.role === 'ADMIN' || user?.role === 'MANAGER' || user?.canViewAllLeads) && (
            <select
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">All Salespeople</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          />
          <span className="text-xs text-slate-400">to</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => handleExport('calls', 'xlsx')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Calls (.xlsx)</span>
          </button>
          <button
            onClick={() => handleExport('calls', 'csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Calls (.csv)</span>
          </button>
          <button
            onClick={() => handleExport('leads', 'xlsx')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Leads (.xlsx)</span>
          </button>
        </div>
      </div>

      {/* Data Source Authenticity Breakdown */}
      {data && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30">
            <div className="font-bold text-emerald-700 dark:text-emerald-300">Android Call Log Synced</div>
            <div className="mt-1">
              {data.dataSourceBreakdown.ANDROID_CALL_LOG.count} calls ·{' '}
              {formatDuration(data.dataSourceBreakdown.ANDROID_CALL_LOG.talkTimeSeconds)}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30">
            <div className="font-bold text-blue-700 dark:text-blue-300">Phone Dialer / Telephony State</div>
            <div className="mt-1">
              {data.dataSourceBreakdown.TELEPHONY_CALLBACK.count} calls ·{' '}
              {formatDuration(data.dataSourceBreakdown.TELEPHONY_CALLBACK.talkTimeSeconds)}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            <div className="font-bold">Manual Entries</div>
            <div className="mt-1">
              {data.dataSourceBreakdown.MANUAL.count} calls ·{' '}
              {formatDuration(data.dataSourceBreakdown.MANUAL.talkTimeSeconds)}
            </div>
          </div>
        </div>
      )}

      {/* Summary KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Calls', value: s?.totalCalls ?? 0, icon: PhoneCall },
          { label: 'Answered', value: s?.answeredCalls ?? 0, icon: PhoneOutgoing },
          { label: 'Missed', value: s?.missedCalls ?? 0, icon: PhoneMissed },
          { label: 'In / Out', value: `${s?.incomingCalls ?? 0} / ${s?.outgoingCalls ?? 0}`, icon: PhoneIncoming },
          { label: 'Talk Time', value: formatDuration(s?.totalTalkTimeSeconds ?? 0), icon: Timer },
          { label: 'Avg Duration', value: `${s?.avgCallDurationSeconds ?? 0}s`, icon: Timer },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div
              key={kpi.label}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>{kpi.label}</span>
                <Icon className="w-4 h-4 text-brand-600 dark:text-indigo-400" />
              </div>
              <div className="text-xl font-bold mt-1">{loading ? '—' : kpi.value}</div>
            </div>
          );
        })}
      </div>

      {/* Activity Chart */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-bold text-sm">Call Activity</h3>
          <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
            {(['DAILY', 'WEEKLY', 'HOURLY'] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setActivityTab(tab)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                  activityTab === tab
                    ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {tab === 'DAILY' ? 'Daily' : tab === 'WEEKLY' ? 'Weekly' : 'By Hour'}
              </button>
            ))}
          </div>
        </div>

        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            {activityTab === 'DAILY' ? (
              <BarChart data={data?.dailyActivity ?? []}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="total" name="Total Calls" fill="#6366f1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="answered" name="Answered" fill="#10b981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="missed" name="Missed" fill="#f43f5e" radius={[4, 4, 0, 0]} />
              </BarChart>
            ) : activityTab === 'WEEKLY' ? (
              <BarChart data={data?.weeklyActivity ?? []}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="total" name="Total Calls" fill="#6366f1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="answered" name="Answered" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            ) : (
              <BarChart data={data?.hourlyActivity ?? []}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="hour" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="calls" name="Total Calls" fill="#6366f1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="answered" name="Answered" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      </div>

      {/* Course & Source Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h3 className="font-bold text-sm mb-4">Calls & Leads by Course</h3>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={(data?.byCourse ?? []).slice(0, 8)}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="courseName" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="leadsCount" name="Leads" fill="#818cf8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="totalCalls" name="Calls" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h3 className="font-bold text-sm mb-4">Calls & Leads by Source</h3>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={(data?.bySource ?? []).slice(0, 8)}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="sourceName" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="leadsCount" name="Leads" fill="#06b6d4" radius={[4, 4, 0, 0]} />
                <Bar dataKey="totalCalls" name="Calls" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Salesperson Performance Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="font-bold text-sm">Salesperson Performance</h3>
          <span className="text-xs text-slate-500">
            Overall Answer Rate: <strong>{s?.answerRatePercent ?? 0}%</strong> · Conversion Rate:{' '}
            <strong>{s?.conversionRatePercent ?? 0}%</strong>
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Salesperson</th>
                <th className="px-4 py-3">Total Calls</th>
                <th className="px-4 py-3">Talk Time</th>
                <th className="px-4 py-3">Avg Duration</th>
                <th className="px-4 py-3">Answer Rate</th>
                <th className="px-4 py-3">Contacted</th>
                <th className="px-4 py-3">Interested</th>
                <th className="px-4 py-3">Follow-ups Done</th>
                <th className="px-4 py-3">Conversions</th>
                <th className="px-4 py-3">Conv. Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {(data?.bySalesperson ?? []).map((row) => (
                <tr key={row.userId}>
                  <td className="px-4 py-3 font-semibold">
                    {row.name}{' '}
                    <span className="text-[10px] text-slate-400 font-normal">({row.role})</span>
                  </td>
                  <td className="px-4 py-3">{row.totalCalls}</td>
                  <td className="px-4 py-3 font-mono text-xs">{formatDuration(row.totalTalkTimeSeconds)}</td>
                  <td className="px-4 py-3 font-mono text-xs">{row.avgCallDurationSeconds}s</td>
                  <td className="px-4 py-3">{row.answerRatePercent}%</td>
                  <td className="px-4 py-3">{row.leadsContacted}</td>
                  <td className="px-4 py-3">{row.interestedLeads}</td>
                  <td className="px-4 py-3">{row.followUpsCompleted}</td>
                  <td className="px-4 py-3 font-semibold text-emerald-600">{row.conversions}</td>
                  <td className="px-4 py-3 font-semibold">{row.conversionRatePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

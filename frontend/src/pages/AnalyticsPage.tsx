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
import {
  Download,
  FileAudio,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Timer,
  Users,
} from 'lucide-react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { downloadApiFile } from '../utils/download';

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
  allUsers?: Array<{ id: string; name: string; email: string; role: string; isActive: boolean }>;
  bySalesperson: Array<{
    userId: string;
    name: string;
    email?: string;
    role: string;
    isActive?: boolean;
    totalCalls: number;
    answeredCalls: number;
    missedCalls?: number;
    incomingCalls?: number;
    outgoingCalls?: number;
    answerRatePercent: number;
    totalTalkTimeSeconds: number;
    avgCallDurationSeconds: number;
    leadsContacted: number;
    interestedLeads: number;
    followUpsCompleted: number;
    conversions: number;
    conversionRatePercent: number;
  }>;
  recentCalls?: Array<{
    id: string;
    normalizedPhone: string;
    direction: string;
    state: string;
    dataSource: string;
    startedAt: string;
    durationSeconds: number;
    outcome?: string | null;
    notes?: string | null;
    lead?: { id: string; name: string } | null;
    user?: { id: string; name: string; email: string; role: string } | null;
  }>;
  byCourse: Array<{ courseName: string; totalCalls: number; answeredCalls: number; leadsCount: number; conversions: number }>;
  bySource: Array<{ sourceName: string; totalCalls: number; answeredCalls: number; leadsCount: number; conversions: number }>;
  recordingStats?: {
    summary: {
      totalAttempts: number;
      totalRecordedCalls: number;
      completedCount: number;
      failedCount: number;
      notSupportedCount: number;
      consentRequiredCount: number;
      unavailableCount: number;
      recordingSuccessRate: number;
      recordingFailureRate: number;
      totalRecordingDurationSeconds: number;
    };
    bySalesperson: Array<{
      userId: string;
      name: string;
      email: string;
      total: number;
      completed: number;
      failed: number;
      successRatePercent: number;
      durationSeconds: number;
    }>;
    byCourse: Array<{
      courseName: string;
      total: number;
      completed: number;
      failed: number;
      durationSeconds: number;
    }>;
    dailyTrends: Array<{ date: string; total: number; completed: number; failed: number; durationSeconds: number }>;
    weeklyTrends: Array<{ week: string; total: number; completed: number; failed: number; durationSeconds: number }>;
  };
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
  const canViewAll =
    user?.role === 'CEO' ||
    user?.role === 'ADMIN' ||
    user?.role === 'MANAGER' ||
    user?.canViewAllLeads;

  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [userId, setUserId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [recordingStatus, setRecordingStatus] = useState('');
  const [recDirection, setRecDirection] = useState('');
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
          recordingStatus: recordingStatus || undefined,
          direction: recDirection || undefined,
        },
      });
      setData(res.data.data as AnalyticsOverview);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAnalytics();
  }, [userId, dateFrom, dateTo, recordingStatus, recDirection]);

  const handleExport = async (type: 'calls' | 'leads' | 'performance', format: 'xlsx' | 'csv') => {
    await downloadApiFile('/analytics/export', `callflow-${type}-report.${format}`, {
      type,
      format,
      userId: userId || undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      recordingStatus: recordingStatus || undefined,
      direction: recDirection || undefined,
    });
  };

  const s = data?.summary;
  const userOptions = data?.allUsers ?? [];
  const selectedUserObj = userOptions.find((u) => u.id === userId) ?? null;

  return (
    <div className="space-y-6">
      {/* Filters & Export Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {canViewAll && (
              <select
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
              >
                <option value="">All Salespeople (Combined View)</option>
                {userOptions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email}) · {u.role}
                    {!u.isActive ? ' [Inactive]' : ''}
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
            <select
              value={recDirection}
              onChange={(e) => setRecDirection(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">All Directions</option>
              <option value="OUTGOING">Outgoing</option>
              <option value="INCOMING">Incoming</option>
            </select>
            <select
              value={recordingStatus}
              onChange={(e) => setRecordingStatus(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">All Recording Statuses</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="FAILED">FAILED</option>
              <option value="NOT_SUPPORTED">NOT_SUPPORTED</option>
              <option value="CONSENT_REQUIRED">CONSENT_REQUIRED</option>
              <option value="UNAVAILABLE">UNAVAILABLE</option>
            </select>
            {(userId || dateFrom || dateTo || recordingStatus || recDirection) && (
              <button
                type="button"
                onClick={() => {
                  setUserId('');
                  setDateFrom('');
                  setDateTo('');
                  setRecordingStatus('');
                  setRecDirection('');
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs"
              >
                Clear
              </button>
            )}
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
            {canViewAll && (
              <button
                onClick={() => handleExport('performance', 'xlsx')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Team Report (.xlsx)</span>
              </button>
            )}
            <button
              onClick={() => handleExport('leads', 'xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Leads Updates (.xlsx)</span>
            </button>
          </div>
        </div>

        {/* Quick Per-ID Salesperson Switcher for Admin/Manager */}
        {canViewAll && userOptions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase text-slate-500 mr-1">
              <Users className="w-3.5 h-3.5" /> Account ID:
            </span>
            <button
              type="button"
              onClick={() => setUserId('')}
              className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                userId === ''
                  ? 'bg-brand-600 text-white border-brand-600'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              All Team ({userOptions.length})
            </button>
            {userOptions.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => setUserId(u.id)}
                className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                  userId === u.id
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {u.name} <span className="opacity-75 text-[10px]">({u.email})</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {selectedUserObj && (
        <div className="px-4 py-3 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/30 text-xs flex items-center justify-between">
          <span>
            Viewing calling analytics for <strong>{selectedUserObj.name}</strong> ({selectedUserObj.email} · {selectedUserObj.role})
          </span>
          <button onClick={() => setUserId('')} className="font-semibold text-brand-600 dark:text-indigo-300 underline">
            Show All Salespeople
          </button>
        </div>
      )}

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

      {/* Calls by Salesperson Comparison Chart (Admin/Manager) */}
      {canViewAll && (data?.bySalesperson ?? []).length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h3 className="font-bold text-sm mb-4">Calls & Conversions by Salesperson ID</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.bySalesperson ?? []}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="totalCalls" name="Total Calls" fill="#6366f1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="answeredCalls" name="Answered" fill="#10b981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="conversions" name="Conversions" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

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
          <h3 className="font-bold text-sm">Salesperson Performance (Every Account ID)</h3>
          <span className="text-xs text-slate-500">
            Overall Answer Rate: <strong>{s?.answerRatePercent ?? 0}%</strong> · Conversion Rate:{' '}
            <strong>{s?.conversionRatePercent ?? 0}%</strong>
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Account / Email ID</th>
                <th className="px-4 py-3">Total Calls</th>
                <th className="px-4 py-3">Answered / Missed</th>
                <th className="px-4 py-3">Talk Time</th>
                <th className="px-4 py-3">Avg Duration</th>
                <th className="px-4 py-3">Answer Rate</th>
                <th className="px-4 py-3">Contacted</th>
                <th className="px-4 py-3">Interested</th>
                <th className="px-4 py-3">Follow-ups Done</th>
                <th className="px-4 py-3">Conversions</th>
                <th className="px-4 py-3">Conv. Rate</th>
                {canViewAll && <th className="px-4 py-3 text-right">Inspect</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {(data?.bySalesperson ?? []).map((row) => (
                <tr key={row.userId} className={userId === row.userId ? 'bg-brand-50/50 dark:bg-brand-500/10' : ''}>
                  <td className="px-4 py-3">
                    <div className="font-semibold">
                      {row.name}{' '}
                      <span className="text-[10px] text-slate-400 font-normal">({row.role})</span>
                    </div>
                    {row.email && <div className="text-[11px] text-slate-500">{row.email}</div>}
                  </td>
                  <td className="px-4 py-3 font-semibold">{row.totalCalls}</td>
                  <td className="px-4 py-3 text-xs">
                    {row.answeredCalls} / {row.missedCalls ?? 0}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{formatDuration(row.totalTalkTimeSeconds)}</td>
                  <td className="px-4 py-3 font-mono text-xs">{row.avgCallDurationSeconds}s</td>
                  <td className="px-4 py-3">{row.answerRatePercent}%</td>
                  <td className="px-4 py-3">{row.leadsContacted}</td>
                  <td className="px-4 py-3">{row.interestedLeads}</td>
                  <td className="px-4 py-3">{row.followUpsCompleted}</td>
                  <td className="px-4 py-3 font-semibold text-emerald-600">{row.conversions}</td>
                  <td className="px-4 py-3 font-semibold">{row.conversionRatePercent}%</td>
                  {canViewAll && (
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setUserId(userId === row.userId ? '' : row.userId)}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        {userId === row.userId ? 'Show All' : 'View Calls'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Call Recording Analytics */}
      {data?.recordingStats && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileAudio className="w-5 h-5 text-brand-600" />
              <h3 className="font-bold text-sm">Call Recording Analytics</h3>
            </div>
            <span className="text-xs text-slate-500">
              {data.recordingStats.summary.totalRecordedCalls} recorded of {data.recordingStats.summary.totalAttempts} tracked
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
              <div className="text-xs text-slate-500">Total Recorded Calls</div>
              <div className="text-xl font-bold mt-1">{data.recordingStats.summary.totalRecordedCalls}</div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
              <div className="text-xs text-slate-500">Recording Success Rate</div>
              <div className="text-xl font-bold mt-1 text-emerald-600">
                {data.recordingStats.summary.recordingSuccessRate}%
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
              <div className="text-xs text-slate-500">Recording Failure Rate</div>
              <div className="text-xl font-bold mt-1 text-rose-500">
                {data.recordingStats.summary.recordingFailureRate}%
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
              <div className="text-xs text-slate-500">Total Recording Duration</div>
              <div className="text-xl font-bold mt-1">
                {formatDuration(data.recordingStats.summary.totalRecordingDurationSeconds)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <h4 className="font-semibold text-xs uppercase text-slate-500 mb-3">Salesperson Recording Stats</h4>
              {data.recordingStats.bySalesperson.length === 0 ? (
                <div className="text-xs text-slate-400">No salesperson recording data yet.</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {data.recordingStats.bySalesperson.map((sp) => (
                    <div key={sp.userId} className="flex items-center justify-between">
                      <span className="font-medium truncate">{sp.name}</span>
                      <span className="text-slate-500 font-mono">
                        {sp.completed}/{sp.total} ({sp.successRatePercent}%) · {formatDuration(sp.durationSeconds)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <h4 className="font-semibold text-xs uppercase text-slate-500 mb-3">Course-wise Recording Stats</h4>
              {data.recordingStats.byCourse.length === 0 ? (
                <div className="text-xs text-slate-400">No course recording data yet.</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {data.recordingStats.byCourse.map((c) => (
                    <div key={c.courseName} className="flex items-center justify-between">
                      <span className="font-medium truncate">{c.courseName}</span>
                      <span className="text-slate-500 font-mono">
                        {c.completed}/{c.total} rec · {formatDuration(c.durationSeconds)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Individual Calling Records for Selected ID / All Team */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="font-bold text-sm">
            {selectedUserObj
              ? `Call Logs by ${selectedUserObj.name} (${selectedUserObj.email})`
              : 'Recent Calling Activity (All Salespeople)'}
          </h3>
          <span className="text-xs text-slate-500">Latest {(data?.recentCalls ?? []).length} call(s)</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Date & Time</th>
                <th className="px-4 py-3">Salesperson (ID)</th>
                <th className="px-4 py-3">Lead</th>
                <th className="px-4 py-3">Phone</th>
                <th className="px-4 py-3">State</th>
                <th className="px-4 py-3">Duration</th>
                <th className="px-4 py-3">Outcome</th>
                <th className="px-4 py-3">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {(data?.recentCalls ?? []).length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">
                    No calling data recorded for this selection yet.
                  </td>
                </tr>
              ) : (
                (data?.recentCalls ?? []).map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                      {new Date(c.startedAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      <div className="font-semibold">{c.user?.name ?? 'Unknown'}</div>
                      {c.user?.email && <div className="text-[11px] text-slate-400">{c.user.email}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium">{c.lead?.name ?? 'Unlinked'}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{c.normalizedPhone}</td>
                    <td className="px-4 py-2.5 text-xs font-semibold">{c.state}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{c.durationSeconds}s</td>
                    <td className="px-4 py-2.5 text-xs">{c.outcome ? c.outcome.replace(/_/g, ' ') : '—'}</td>
                    <td className="px-4 py-2.5 text-[11px] font-semibold">{c.dataSource}</td>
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

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Database,
  FileAudio,
  FileSpreadsheet,
  HardDrive,
  History,
  KeyRound,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface AdminPanelData {
  canManageSuperAdmin: boolean;
  accounts: {
    totalUsers: number;
    activeUsers: number;
    superAdminCount: number;
    teamsCount: number;
    activeSessionsCount: number;
    roleBreakdown: Record<string, number>;
  };
  leads: {
    totalLeads: number;
    unassignedLeads: number;
    duplicateGroupsCount: number;
    recentImports: Array<{
      id: string;
      originalFileName: string;
      totalRows: number;
      insertedRows: number;
      duplicateRows: number;
      status: string;
      createdAt: string;
      importedBy?: { id: string; name: string; email: string } | null;
    }>;
  };
  storage: {
    recordingsCount: number;
    totalRecordingBytes: number;
    totalRecordingDurationSec: number;
    diskFilesCount: number;
    diskBytes: number;
    recordingStatusCounts: Record<string, number>;
  };
  auditLogs: Array<{
    id: string;
    action: string;
    resourceType: string;
    resourceId: string | null;
    status: string;
    ipAddress: string | null;
    createdAt: string;
    actor?: { id: string; name: string; email: string; role: string } | null;
  }>;
  loginHistory: Array<{
    id: string;
    action: string;
    status: string;
    ipAddress: string | null;
    createdAt: string;
    actor?: { id: string; name: string; email: string; role: string } | null;
  }>;
}

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function AdminDashboardPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [data, setData] = useState<AdminPanelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [logTab, setLogTab] = useState<'AUDIT' | 'LOGINS'>('AUDIT');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<{ data: AdminPanelData }>('/panels/admin');
      setData(res.data.data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load Admin operations panel'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const activeLogs = logTab === 'AUDIT' ? data?.auditLogs ?? [] : data?.loginHistory ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300">
              Admin Control Panel
            </span>
            {data?.canManageSuperAdmin ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                <ShieldCheck className="w-3 h-3" /> Super Admin Enabled
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <ShieldAlert className="w-3 h-3" /> Standard Admin ({user?.email})
              </span>
            )}
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            CRM Administration & Infrastructure
          </h2>
          <p className="text-xs text-slate-500">
            Manage users, teams, role permissions, lead imports, duplicate checks, recording storage, backups, and security logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/team')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
          >
            <Users className="w-3.5 h-3.5" />
            <span>Users, Teams & RBAC</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/import')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Import Leads</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Settings & Backups</span>
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
          {error}
        </div>
      )}

      {/* Top Operations KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <AdminStatCard
          title="Accounts & Hierarchy"
          value={data?.accounts.totalUsers ?? 0}
          sub={`${data?.accounts.activeUsers ?? 0} active · ${data?.accounts.teamsCount ?? 0} teams · ${data?.accounts.activeSessionsCount ?? 0} sessions`}
          icon={<Users className="w-4 h-4 text-indigo-600" />}
          onClick={() => navigate('/team')}
        />
        <AdminStatCard
          title="Leads & Allocation"
          value={data?.leads.totalLeads ?? 0}
          sub={`${data?.leads.unassignedLeads ?? 0} unassigned · ${data?.leads.duplicateGroupsCount ?? 0} duplicate phone groups`}
          icon={<Database className="w-4 h-4 text-sky-600" />}
          onClick={() => navigate('/leads')}
        />
        <AdminStatCard
          title="Recording Storage"
          value={formatBytes(data?.storage.totalRecordingBytes ?? 0)}
          sub={`${data?.storage.recordingsCount ?? 0} recordings · Disk: ${formatBytes(data?.storage.diskBytes ?? 0)} (${data?.storage.diskFilesCount ?? 0} files)`}
          icon={<HardDrive className="w-4 h-4 text-emerald-600" />}
          onClick={() => navigate('/recordings')}
        />
        <AdminStatCard
          title="Super Admin Guard"
          value={data?.canManageSuperAdmin ? 'Authorized' : 'Restricted'}
          sub={`${data?.accounts.superAdminCount ?? 0} Super Admin account(s) configured`}
          icon={<KeyRound className="w-4 h-4 text-amber-600" />}
          onClick={() => navigate('/settings')}
        />
      </div>

      {/* Role Distribution & Recording Health */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h3 className="font-bold text-sm mb-3 flex items-center gap-2">
            <Users className="w-4 h-4 text-indigo-600" /> Role Distribution
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {['CEO', 'ADMIN', 'MANAGER', 'EMPLOYEE', 'SALESPERSON'].map((role) => (
              <div
                key={role}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 text-center"
              >
                <div className="text-[11px] font-semibold text-slate-500">{role}</div>
                <div className="text-lg font-bold mt-1">{data?.accounts.roleBreakdown?.[role] ?? 0}</div>
              </div>
            ))}
          </div>

          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => navigate('/team')}
              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              Manage Users & Permissions
            </button>
            <button
              type="button"
              onClick={() => navigate('/leads')}
              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              Bulk Assign / Reassign Leads
            </button>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <h3 className="font-bold text-sm mb-3 flex items-center gap-2">
            <FileAudio className="w-4 h-4 text-emerald-600" /> Recording Health & Storage Breakdown
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {['COMPLETED', 'PROCESSING', 'CONSENT_REQUIRED', 'FAILED'].map((st) => (
              <div
                key={st}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60"
              >
                <div className="text-[10px] font-semibold text-slate-500 truncate">{st}</div>
                <div className="text-lg font-bold mt-1">{data?.storage.recordingStatusCounts?.[st] ?? 0}</div>
              </div>
            ))}
          </div>
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
            <span>Encrypted Audio Stored: {formatBytes(data?.storage.totalRecordingBytes ?? 0)}</span>
            <button
              type="button"
              onClick={() => navigate('/recordings')}
              className="text-indigo-600 font-semibold hover:underline"
            >
              Open Recording Console →
            </button>
          </div>
        </div>
      </div>

      {/* Recent Imports */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-sky-600" /> Recent Excel / CSV Imports
          </h3>
          <button
            type="button"
            onClick={() => navigate('/import-history')}
            className="text-xs font-semibold text-indigo-600 hover:underline"
          >
            Full History →
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-2.5">File</th>
                <th className="px-4 py-2.5">Imported By</th>
                <th className="px-4 py-2.5">Rows (Inserted / Duplicates)</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!data || data.leads.recentImports.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    No lead imports recorded yet.
                  </td>
                </tr>
              ) : (
                data.leads.recentImports.map((imp) => (
                  <tr key={imp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-medium">{imp.originalFileName}</td>
                    <td className="px-4 py-2.5">{imp.importedBy?.name ?? 'System'}</td>
                    <td className="px-4 py-2.5">
                      {imp.totalRows} ({imp.insertedRows} new · {imp.duplicateRows} dup)
                    </td>
                    <td className="px-4 py-2.5 font-semibold">{imp.status}</td>
                    <td className="px-4 py-2.5 text-slate-400">
                      {new Date(imp.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Audit Logs & Login History */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-indigo-600" />
            <h3 className="font-bold text-sm">Security Audit Logs & Login History</h3>
          </div>
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 p-1">
            <button
              type="button"
              onClick={() => setLogTab('AUDIT')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                logTab === 'AUDIT'
                  ? 'bg-slate-900 text-white dark:bg-indigo-600'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Audit Events ({data?.auditLogs.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setLogTab('LOGINS')}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold ${
                logTab === 'LOGINS'
                  ? 'bg-slate-900 text-white dark:bg-indigo-600'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <History className="w-3 h-3" />
              Login History ({data?.loginHistory.length ?? 0})
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Actor</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">IP Address</th>
                <th className="px-4 py-2.5">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {activeLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    No events recorded yet.
                  </td>
                </tr>
              ) : (
                activeLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-semibold">{log.action}</td>
                    <td className="px-4 py-2.5">
                      {log.actor ? `${log.actor.name} (${log.actor.role})` : 'System / Unknown'}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          log.status === 'SUCCESS'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        }`}
                      >
                        {log.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-500">{log.ipAddress || '—'}</td>
                    <td className="px-4 py-2.5 text-slate-400">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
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

function AdminStatCard({
  title,
  value,
  sub,
  icon,
  onClick,
}: {
  title: string;
  value: string | number;
  sub: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 rounded-2xl p-4 transition-colors"
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] font-medium text-slate-500">{title}</span>
        <div className="w-7 h-7 rounded-lg bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
          {icon}
        </div>
      </div>
      <div className="text-xl font-bold text-slate-900 dark:text-white">{value}</div>
      <div className="text-[11px] text-slate-400 mt-1">{sub}</div>
    </button>
  );
}

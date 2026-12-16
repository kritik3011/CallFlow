import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  FileAudio,
  History,
  Mic,
  Search,
  ShieldAlert,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { usePhone } from '../context/PhoneContext';
import { RecordingPlayer } from '../components/RecordingPlayer';
import { downloadApiFile } from '../utils/download';
import {
  CallRecordingItem,
  RECORDING_STATUS_BADGE,
  RECORDING_STATUS_OPTIONS,
  formatAudioClock,
  formatFileSize,
} from '../utils/recordingHelpers';

interface Catalogs {
  courses: Array<{ id: string; name: string }>;
  users: Array<{ id: string; name: string; email: string; role: string }>;
}

interface DeletionHistoryItem {
  id: string;
  callLogId: string;
  leadId?: string | null;
  deletedAt: string;
  deletionReason?: string | null;
  duration: number;
  fileSize: number;
  lead?: { id: string; name: string; normalizedPhone: string } | null;
  salesperson?: { id: string; name: string; email: string } | null;
  deletedBy?: { id: string; name: string; email: string } | null;
}

const LEAD_STATUS_OPTIONS = ['NEW', 'CONTACTED', 'INTERESTED', 'FOLLOW_UP', 'UNREACHABLE', 'CONVERTED', 'LOST'];

export function CallRecordingsPage() {
  const { user } = useAuth();
  const { connectedDevice } = usePhone();
  const isAdmin = user?.role === 'ADMIN';
  const canViewAll =
    user?.role === 'CEO' ||
    user?.role === 'ADMIN' ||
    user?.role === 'MANAGER' ||
    user?.canViewAllLeads;

  const [viewTab, setViewTab] = useState<'LIBRARY' | 'DELETIONS' | 'AUDIT'>('LIBRARY');
  const [recordings, setRecordings] = useState<CallRecordingItem[]>([]);
  const [catalogs, setCatalogs] = useState<Catalogs>({ courses: [], users: [] });
  const [summary, setSummary] = useState({
    totalAttempts: 0,
    totalRecordedCalls: 0,
    recordingSuccessRate: 0,
    recordingFailureRate: 0,
    totalRecordingDurationSeconds: 0,
  });

  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [salespersonId, setSalespersonId] = useState('');
  const [courseId, setCourseId] = useState('');
  const [leadStatus, setLeadStatus] = useState('');
  const [direction, setDirection] = useState('');
  const [recordingStatus, setRecordingStatus] = useState('');

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [activePlayerId, setActivePlayerId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CallRecordingItem | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);

  const [deletionHistory, setDeletionHistory] = useState<DeletionHistoryItem[]>([]);
  const [accessLogs, setAccessLogs] = useState<any[]>([]);

  useEffect(() => {
    api
      .get('/leads/catalogs')
      .then((res) => {
        setCatalogs({
          courses: res.data.data?.courses ?? [],
          users: res.data.data?.users ?? [],
        });
      })
      .catch(() => {});
  }, []);

  const loadRecordings = async (targetPage = page) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/recordings', {
        params: {
          page: targetPage,
          pageSize: 15,
          search: search || undefined,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          salespersonId: salespersonId || undefined,
          courseId: courseId || undefined,
          leadStatus: leadStatus || undefined,
          direction: direction || undefined,
          recordingStatus: recordingStatus || undefined,
        },
      });
      const d = res.data.data;
      setRecordings(d.items ?? []);
      setTotalPages(d.pagination?.totalPages || 1);
      setTotalCount(d.pagination?.total || 0);
      if (d.summary) setSummary(d.summary);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load call recordings'));
    } finally {
      setLoading(false);
    }
  };

  const loadAdminHistory = async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      if (viewTab === 'DELETIONS') {
        const res = await api.get('/recordings/deletion-history');
        setDeletionHistory(res.data.data?.deletedRecordings ?? []);
      } else if (viewTab === 'AUDIT') {
        const res = await api.get('/recordings/access-logs');
        setAccessLogs(res.data.data ?? []);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load admin audit history'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (viewTab === 'LIBRARY') {
      loadRecordings(page);
    } else {
      loadAdminHistory();
    }
  }, [viewTab, page, dateFrom, dateTo, salespersonId, courseId, leadStatus, direction, recordingStatus]);

  useEffect(() => {
    const handler = () => {
      if (viewTab === 'LIBRARY') loadRecordings(page);
    };
    window.addEventListener('callflow:recording-updated', handler);
    return () => window.removeEventListener('callflow:recording-updated', handler);
  }, [viewTab, page, search, dateFrom, dateTo, salespersonId, courseId, leadStatus, direction, recordingStatus]);

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget || deleteReason.trim().length < 3) return;
    setDeleting(true);
    setError('');
    try {
      await api.delete(`/recordings/${deleteTarget.id}`, {
        data: { reason: deleteReason.trim() },
      });
      setBanner(`Permanently deleted recording for ${deleteTarget.lead?.name ?? deleteTarget.callLog.normalizedPhone}.`);
      setDeleteTarget(null);
      setDeleteReason('');
      setActivePlayerId(null);
      await loadRecordings(page);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to delete recording'));
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv') => {
    try {
      await downloadApiFile('/recordings/export', `callflow-recordings.${format}`, {
        format,
        search: search || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        salespersonId: salespersonId || undefined,
        courseId: courseId || undefined,
        leadStatus: leadStatus || undefined,
        direction: direction || undefined,
        recordingStatus: recordingStatus || undefined,
      });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to export recordings'));
    }
  };

  return (
    <div className="space-y-6">
      {/* Android Companion Recording Diagnostics */}
      {connectedDevice && (() => {
        const cap = connectedDevice.recordingCapabilityJson;
        const perms = connectedDevice.permissionsJson;
        const consentOk = cap?.consentConfirmed !== false;
        const audioPermOk = perms ? Boolean(perms.readMediaAudio) : cap?.hasMediaPermission !== false;
        const mode = cap?.mode;
        const isReady = consentOk && audioPermOk && mode === 'OEM_DIALER_SYNC';
        return (
          <div
            className={`px-4 py-3 rounded-2xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
              isReady
                ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                : 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200'
            }`}
          >
            <div>
              <strong>Phone Recording Sync ({connectedDevice.deviceName}): </strong>
              {!consentOk
                ? 'Participant Consent switch is OFF inside CallFlow Companion on your phone. Open the Android app and turn it ON.'
                : !audioPermOk
                  ? 'Media Audio permission is missing in CallFlow Companion. Tap "Allow Call Recording Sync" inside the Android app.'
                  : mode === 'OEM_DIALER_SYNC'
                    ? cap?.note || 'Active — syncing verified OEM call recordings automatically.'
                    : 'No OEM call recording folder detected yet. In your phone Dialer Settings, enable "Record calls → Auto record calls" (Android restricts third-party apps from direct cellular recording).'}
            </div>
          </div>
        );
      })()}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Recorded Calls</span>
            <Mic className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-bold mt-2">{summary.totalRecordedCalls}</div>
          <div className="text-[11px] text-slate-400 mt-1">Out of {summary.totalAttempts} call attempts</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Recording Success Rate</span>
            <FileAudio className="w-4 h-4 text-brand-600" />
          </div>
          <div className="text-2xl font-bold mt-2">{summary.recordingSuccessRate}%</div>
          <div className="text-[11px] text-slate-400 mt-1">Encrypted &amp; verified audio</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Failure Rate</span>
            <ShieldAlert className="w-4 h-4 text-rose-500" />
          </div>
          <div className="text-2xl font-bold mt-2">{summary.recordingFailureRate}%</div>
          <div className="text-[11px] text-slate-400 mt-1">Excludes OS unsupported calls</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Recording Duration</span>
            <Timer className="w-4 h-4 text-violet-600" />
          </div>
          <div className="text-2xl font-bold mt-2">{formatAudioClock(summary.totalRecordingDurationSeconds)}</div>
          <div className="text-[11px] text-slate-400 mt-1">MM:SS verified playback time</div>
        </div>
      </div>

      {banner && (
        <div className="flex items-center justify-between p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
          <span>{banner}</span>
          <button onClick={() => setBanner('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Admin Audit Tabs */}
      {isAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800 gap-1">
            <button
              type="button"
              onClick={() => setViewTab('LIBRARY')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'LIBRARY'
                  ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Call Recordings
            </button>
            <button
              type="button"
              onClick={() => setViewTab('DELETIONS')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'DELETIONS'
                  ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Deletion History</span>
            </button>
            <button
              type="button"
              onClick={() => setViewTab('AUDIT')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'AUDIT'
                  ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Access Audit Logs</span>
            </button>
          </div>
        </div>
      )}

      {viewTab === 'LIBRARY' && (
        <>
          {/* Filters & Export Toolbar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setPage(1);
                  loadRecordings(1);
                }}
                className="flex gap-2 flex-1 max-w-md"
              >
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search lead name, phone, salesperson..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Search
                </button>
              </form>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleExport('xlsx')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export .xlsx</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('csv')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export .csv</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                title="From date"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                title="To date"
              />

              {canViewAll && (
                <select
                  value={salespersonId}
                  onChange={(e) => {
                    setSalespersonId(e.target.value);
                    setPage(1);
                  }}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">All Salespeople</option>
                  {catalogs.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              )}

              <select
                value={courseId}
                onChange={(e) => {
                  setCourseId(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              >
                <option value="">All Courses</option>
                {catalogs.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              <select
                value={leadStatus}
                onChange={(e) => {
                  setLeadStatus(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              >
                <option value="">All Lead Statuses</option>
                {LEAD_STATUS_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <div className="flex gap-2">
                <select
                  value={direction}
                  onChange={(e) => {
                    setDirection(e.target.value);
                    setPage(1);
                  }}
                  className="flex-1 px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">Any Direction</option>
                  <option value="OUTGOING">Outgoing</option>
                  <option value="INCOMING">Incoming</option>
                </select>
                <select
                  value={recordingStatus}
                  onChange={(e) => {
                    setRecordingStatus(e.target.value);
                    setPage(1);
                  }}
                  className="flex-1 px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                >
                  <option value="">Any Status</option>
                  {RECORDING_STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Recordings Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Lead &amp; Phone</th>
                    <th className="px-4 py-3">Salesperson</th>
                    <th className="px-4 py-3">Course</th>
                    <th className="px-4 py-3">Direction &amp; Time</th>
                    <th className="px-4 py-3">Call / Rec Duration</th>
                    <th className="px-4 py-3">Recording Status</th>
                    <th className="px-4 py-3">Size</th>
                    <th className="px-4 py-3 text-right">Playback / Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-xs text-slate-500">
                        Loading call recordings...
                      </td>
                    </tr>
                  ) : recordings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-xs text-slate-500">
                        No call recordings match these filters yet.
                      </td>
                    </tr>
                  ) : (
                    recordings.map((rec) => (
                      <React.Fragment key={rec.id}>
                        <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3">
                            <div className="font-semibold text-xs">{rec.lead?.name ?? 'Unlinked Lead'}</div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {rec.lead?.normalizedPhone ?? rec.callLog.normalizedPhone}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <div className="font-medium">{rec.salesperson?.name ?? 'Unknown'}</div>
                            {rec.salesperson?.email && (
                              <div className="text-[11px] text-slate-400">{rec.salesperson.email}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs">{rec.lead?.course?.name ?? '—'}</td>
                          <td className="px-4 py-3 text-xs">
                            <div className="inline-flex items-center gap-1 font-medium">
                              {rec.callLog.direction === 'INCOMING' ? (
                                <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <ArrowUpRight className="w-3.5 h-3.5 text-brand-600" />
                              )}
                              <span>{rec.callLog.direction}</span>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {new Date(rec.callLog.startedAt).toLocaleString()}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">
                            <div>Call: {formatAudioClock(rec.callLog.durationSeconds)}</div>
                            <div className="text-[11px] text-slate-500">Rec: {formatAudioClock(rec.duration)}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                RECORDING_STATUS_BADGE[rec.recordingStatus]
                              }`}
                            >
                              {rec.recordingStatus}
                            </span>
                            {rec.capabilityNote && (
                              <div className="text-[10px] text-slate-500 mt-1 max-w-[200px] truncate" title={rec.capabilityNote}>
                                {rec.capabilityNote}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-500">{formatFileSize(rec.fileSize)}</td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {rec.isPlayable && (
                                <button
                                  type="button"
                                  onClick={() => setActivePlayerId(activePlayerId === rec.id ? null : rec.id)}
                                  className="px-2.5 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                                >
                                  {activePlayerId === rec.id ? 'Hide Player' : 'Play'}
                                </button>
                              )}
                              {isAdmin && rec.canDelete && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeleteTarget(rec);
                                    setDeleteReason('');
                                  }}
                                  className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                                  title="Permanently delete recording (Admin only)"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {activePlayerId === rec.id && rec.isPlayable && (
                          <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                            <td colSpan={8} className="px-4 py-3">
                              <RecordingPlayer
                                recordingId={rec.id}
                                streamToken={rec.streamToken}
                                expectedDuration={rec.duration}
                                fileName={rec.fileName}
                                canDownload={rec.canDownload}
                              />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
              <span>
                Showing {recordings.length} of {totalCount} recording records
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                >
                  Previous
                </button>
                <span>
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {viewTab === 'DELETIONS' && isAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-bold text-sm">Admin Recording Deletion Audit History</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Deleted At</th>
                  <th className="px-4 py-3">Admin</th>
                  <th className="px-4 py-3">Lead</th>
                  <th className="px-4 py-3">Recording ID</th>
                  <th className="px-4 py-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {deletionHistory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                      No permanent deletions recorded yet.
                    </td>
                  </tr>
                ) : (
                  deletionHistory.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {new Date(d.deletedAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-semibold">{d.deletedBy?.name ?? 'System / Retention'}</div>
                        {d.deletedBy?.email && <div className="text-[11px] text-slate-400">{d.deletedBy.email}</div>}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {d.lead?.name ?? 'Unlinked'} ({d.lead?.normalizedPhone ?? '—'})
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-500">{d.id}</td>
                      <td className="px-4 py-3 text-xs">{d.deletionReason ?? '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {viewTab === 'AUDIT' && isAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-bold text-sm">Recording Access, Download &amp; Lifecycle Logs</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Lead</th>
                  <th className="px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {accessLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                      No recording access logs yet.
                    </td>
                  </tr>
                ) : (
                  accessLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-xs font-semibold">{log.actionType}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {log.user?.name ?? 'System'} ({log.user?.role ?? '—'})
                      </td>
                      <td className="px-4 py-2.5 text-xs">{log.lead?.name ?? 'Unlinked'}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                        {log.title} {log.description ? `— ${log.description}` : ''}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ADMIN-ONLY Permanent Delete Modal */}
      {deleteTarget && isAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base">Permanently Delete Recording?</h3>
                  <p className="text-xs text-slate-500">
                    Admin-only irreversible deletion. The encrypted audio file will be wiped permanently.
                  </p>
                </div>
              </div>
              <button onClick={() => setDeleteTarget(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmDelete} className="space-y-3">
              <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl">
                <div>
                  <strong>Lead:</strong> {deleteTarget.lead?.name ?? 'Unlinked'} (
                  {deleteTarget.lead?.normalizedPhone ?? deleteTarget.callLog.normalizedPhone})
                </div>
                <div>
                  <strong>Duration:</strong> {formatAudioClock(deleteTarget.duration)} ·{' '}
                  {formatFileSize(deleteTarget.fileSize)}
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Deletion Reason (Required for Audit Log) *</label>
                <textarea
                  required
                  minLength={3}
                  rows={2}
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="e.g. Customer erasure request, test recording cleanup..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={deleting || deleteReason.trim().length < 3}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-40"
                >
                  {deleting ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, FileAudio, Filter, PhoneIncoming, PhoneOutgoing, Search } from 'lucide-react';
import { api } from '../api/client';
import {
  RECORDING_STATUS_BADGE,
  RecordingStatusType,
  formatAudioClock,
} from '../utils/recordingHelpers';

interface CallLogRow {
  id: string;
  phoneNumber: string;
  normalizedPhone: string;
  direction: 'OUTGOING' | 'INCOMING';
  state: string;
  dataSource: 'ANDROID_CALL_LOG' | 'TELEPHONY_CALLBACK' | 'MANUAL';
  startedAt: string;
  endedAt?: string | null;
  durationSeconds: number;
  outcome?: string | null;
  notes?: string | null;
  lead?: { id: string; name: string } | null;
  user?: { id: string; name: string } | null;
  device?: { id: string; deviceName: string } | null;
  recording?: {
    id: string;
    recordingStatus: RecordingStatusType;
    duration: number;
    fileSize: number;
    deletedAt?: string | null;
  } | null;
}

const SOURCE_BADGE: Record<string, string> = {
  ANDROID_CALL_LOG: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  TELEPHONY_CALLBACK: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
  MANUAL: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
};

export function CallHistoryPage() {
  const navigate = useNavigate();
  const [calls, setCalls] = useState<CallLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [dataSourceFilter, setDataSourceFilter] = useState('');
  const [directionFilter, setDirectionFilter] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const loadCalls = async (targetPage = page) => {
    setLoading(true);
    try {
      const res = await api.get('/calls', {
        params: {
          page: targetPage,
          pageSize: 25,
          search: search || undefined,
          dataSource: dataSourceFilter || undefined,
          direction: directionFilter || undefined,
        },
      });
      setCalls(res.data.data.items);
      setTotalPages(res.data.data.pagination.totalPages || 1);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCalls(page);
  }, [page, dataSourceFilter, directionFilter]);

  useEffect(() => {
    const handler = () => loadCalls(page);
    window.addEventListener('callflow:call-updated', handler);
    return () => window.removeEventListener('callflow:call-updated', handler);
  }, [page, search, dataSourceFilter, directionFilter]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            loadCalls(1);
          }}
          className="flex gap-2 flex-1 max-w-md"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search call logs by lead name, phone, or notes..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium"
          >
            Search
          </button>
        </form>

        <div className="flex items-center gap-2">
          <Filter className="w-4 h-4 text-slate-400" />
          <select
            value={directionFilter}
            onChange={(e) => {
              setDirectionFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">All Directions</option>
            <option value="OUTGOING">Outgoing</option>
            <option value="INCOMING">Incoming</option>
          </select>
          <select
            value={dataSourceFilter}
            onChange={(e) => {
              setDataSourceFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">All Data Sources</option>
            <option value="ANDROID_CALL_LOG">Android Call Log (Verified)</option>
            <option value="TELEPHONY_CALLBACK">Telephony State Event</option>
            <option value="MANUAL">Manual Entry</option>
          </select>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">Date & Time</th>
                <th className="px-4 py-3">Lead</th>
                <th className="px-4 py-3">Phone</th>
                <th className="px-4 py-3">Direction</th>
                <th className="px-4 py-3">State</th>
                <th className="px-4 py-3">Duration</th>
                <th className="px-4 py-3">Outcome</th>
                <th className="px-4 py-3">Recording</th>
                <th className="px-4 py-3">Data Source</th>
                <th className="px-4 py-3">Salesperson / Device</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                    Loading call history...
                  </td>
                </tr>
              ) : calls.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                    No calls logged yet. Click Call on any lead or use the Calling Queue to place your first call.
                  </td>
                </tr>
              ) : (
                calls.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {new Date(c.startedAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-medium">{c.lead?.name ?? 'Unlinked Number'}</td>
                    <td className="px-4 py-3 font-mono text-xs">{c.normalizedPhone}</td>
                    <td className="px-4 py-3 text-xs">
                      <span className="inline-flex items-center gap-1">
                        {c.direction === 'INCOMING' ? (
                          <PhoneIncoming className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <PhoneOutgoing className="w-3.5 h-3.5 text-blue-500" />
                        )}
                        {c.direction}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold">{c.state}</td>
                    <td className="px-4 py-3 text-xs font-mono">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 text-slate-400" />
                        {c.durationSeconds}s
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs">{c.outcome ? c.outcome.replace(/_/g, ' ') : '—'}</td>
                    <td className="px-4 py-3 text-xs">
                      {c.recording && !c.recording.deletedAt ? (
                        <button
                          type="button"
                          onClick={() => navigate('/recordings')}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold hover:opacity-80 ${
                            RECORDING_STATUS_BADGE[c.recording.recordingStatus]
                          }`}
                        >
                          <FileAudio className="w-3 h-3" />
                          <span>
                            {c.recording.recordingStatus === 'COMPLETED'
                              ? `Play (${formatAudioClock(c.recording.duration)})`
                              : c.recording.recordingStatus}
                          </span>
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          SOURCE_BADGE[c.dataSource] ?? 'bg-slate-100'
                        }`}
                      >
                        {c.dataSource}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">
                      {c.user?.name ?? '—'}
                      {c.device ? ` · ${c.device.deviceName}` : ''}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 py-1 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

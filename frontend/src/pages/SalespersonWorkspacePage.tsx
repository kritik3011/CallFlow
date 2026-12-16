import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Download,
  Eye,
  FileAudio,
  FileSpreadsheet,
  History,
  PhoneCall,
  PhoneForwarded,
  Play,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Sparkles,
  UploadCloud,
  UserCheck,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { usePhone } from '../context/PhoneContext';
import { LeadDetailDrawer } from '../components/LeadDetailDrawer';
import { ImportExcelPage } from './ImportExcelPage';
import { ProgressiveAutoDialerPage } from './ProgressiveAutoDialerPage';
import { downloadApiFile } from '../utils/download';

type WorkspaceTab = 'LEADS' | 'IMPORT' | 'AUTODIALER' | 'HISTORY';

interface LeadRow {
  id: string;
  name: string;
  normalizedPhone: string;
  status: string;
  callCount: number;
  lastCallAt?: string | null;
  lastCallOutcome?: string | null;
  nextFollowUpAt?: string | null;
  course?: { name: string } | null;
  source?: { name: string } | null;
}

interface CallRow {
  id: string;
  normalizedPhone: string;
  direction: string;
  state: string;
  durationSeconds: number;
  outcome?: string | null;
  startedAt: string;
  lead?: { id: string; name: string } | null;
  recording?: { id: string; recordingStatus: string; deletedAt?: string | null } | null;
}

interface FollowUpRow {
  id: string;
  scheduledAt: string;
  status: string;
  priority: string;
  notes?: string | null;
  lead?: { id: string; name: string; normalizedPhone: string } | null;
}

interface ImportRow {
  id: string;
  originalFileName: string;
  totalRows: number;
  insertedRows: number;
  skippedRows: number;
  createdAt: string;
}

const STATUS_BADGE: Record<string, string> = {
  NEW: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
  CONTACTED: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
  INTERESTED: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  FOLLOW_UP: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300',
  UNREACHABLE: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  CONVERTED: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  LOST: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
};

export function SalespersonWorkspacePage() {
  const { user } = useAuth();
  const { connectedDevice, startCall, openPairModal } = usePhone();
  const navigate = useNavigate();

  const [tab, setTab] = useState<WorkspaceTab>('LEADS');
  const [summary, setSummary] = useState({
    totalLeads: 0,
    pendingCalls: 0,
    callsCompletedToday: 0,
    followUpsDueToday: 0,
  });

  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [totalLeadsCount, setTotalLeadsCount] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [loadingLeads, setLoadingLeads] = useState(true);

  const [calls, setCalls] = useState<CallRow[]>([]);
  const [followUps, setFollowUps] = useState<FollowUpRow[]>([]);
  const [imports, setImports] = useState<ImportRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [showAddLead, setShowAddLead] = useState(false);
  const [newLead, setNewLead] = useState({ name: '', phone: '', courseName: '', sourceName: '', notes: '' });
  const [addError, setAddError] = useState('');
  const [savingLead, setSavingLead] = useState(false);

  const [startingDialer, setStartingDialer] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');

  const loadWorkspaceData = useCallback(async () => {
    setLoadingLeads(true);
    try {
      const [sumRes, leadsRes] = await Promise.all([
        api.get('/leads/summary'),
        api.get('/leads', {
          params: {
            page: 1,
            pageSize: 50,
            search: search || undefined,
            status: statusFilter || undefined,
          },
        }),
      ]);
      const s = sumRes.data.data ?? {};
      setSummary({
        totalLeads: s.totalLeads ?? 0,
        pendingCalls: s.pendingCalls ?? 0,
        callsCompletedToday: s.callsCompletedToday ?? 0,
        followUpsDueToday: s.followUpsDueToday ?? 0,
      });
      setLeads(leadsRes.data.data?.items ?? []);
      setTotalLeadsCount(leadsRes.data.data?.pagination?.total ?? 0);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load your personal leads'));
    } finally {
      setLoadingLeads(false);
    }
  }, [search, statusFilter]);

  const loadHistoryData = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const [callsRes, fuRes, impRes] = await Promise.all([
        api.get('/calls', { params: { page: 1, pageSize: 30 } }),
        api.get('/followups', { params: { bucket: 'today' } }),
        api.get('/imports/history', { params: { page: 1, pageSize: 15 } }),
      ]);
      setCalls(callsRes.data.data?.items ?? []);
      setFollowUps(fuRes.data.data?.items ?? []);
      setImports(impRes.data.data?.items ?? []);
    } catch {
      // ignore transient errors
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (tab === 'HISTORY') {
      void loadHistoryData();
    }
  }, [tab, loadHistoryData]);

  useEffect(() => {
    const refreshAll = () => {
      void loadWorkspaceData();
      if (tab === 'HISTORY') void loadHistoryData();
    };
    window.addEventListener('callflow:call-updated', refreshAll);
    return () => window.removeEventListener('callflow:call-updated', refreshAll);
  }, [loadWorkspaceData, loadHistoryData, tab]);

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError('');
    setSavingLead(true);
    try {
      await api.post('/leads', newLead);
      setShowAddLead(false);
      setNewLead({ name: '', phone: '', courseName: '', sourceName: '', notes: '' });
      setBanner('Lead added to your personal data sheet.');
      await loadWorkspaceData();
    } catch (err) {
      setAddError(getApiErrorMessage(err, 'Unable to add lead'));
    } finally {
      setSavingLead(false);
    }
  };

  const handleLaunchAutoDialer = async (customIds?: string[]) => {
    setError('');
    setStartingDialer(true);
    try {
      const payload =
        customIds && customIds.length > 0
          ? {
              name: `${user?.name ?? 'My'} Selected Leads (${customIds.length})`,
              leadIds: customIds,
              gapSeconds: 30,
              allowDuplicateLeads: false,
            }
          : {
              name: `${user?.name ?? 'My'} Personal Sheet Batch`,
              count: 50,
              gapSeconds: 30,
              allowDuplicateLeads: false,
              filters: { status: 'ALL', excludeInActiveCampaign: true },
            };
      await api.post('/autodialer/campaigns', payload);
      setSelectedLeadIds([]);
      setBanner('Auto Dialer batch created from your personal leads. Click Start Auto Dialer below to begin SIM calling.');
      setTab('AUTODIALER');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to prepare auto dialer from your leads'));
    } finally {
      setStartingDialer(false);
    }
  };

  const handleExportMySheet = async () => {
    setExporting(true);
    try {
      const saved = await downloadApiFile('/leads/export', 'my-leads-updates.xlsx', { format: 'xlsx' });
      setBanner(`Downloaded "${saved}" with all your personal lead updates & call outcomes.`);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to download your Excel sheet'));
    } finally {
      setExporting(false);
    }
  };

  const toggleLeadSelection = (id: string) => {
    setSelectedLeadIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCompleteFollowUp = async (id: string) => {
    try {
      await api.patch(`/followups/${id}`, { status: 'COMPLETED' });
      await loadHistoryData();
      await loadWorkspaceData();
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-6">
      {/* Personal Welcome & Phone Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold mb-1.5">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Isolated Personal Workspace · {user?.name}</span>
          </div>
          <h2 className="text-xl font-bold tracking-tight">My Sales Workspace</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Shows only leads you import and leads assigned to you by Admin — completely separated from all other team members.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!connectedDevice ? (
            <button
              type="button"
              onClick={openPairModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
            >
              <Smartphone className="w-4 h-4" />
              <span>Pair Android SIM Phone</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={openPairModal}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-semibold"
            >
              <Smartphone className="w-4 h-4" />
              <span>SIM Ready: {connectedDevice.deviceName}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportMySheet}
            disabled={exporting || summary.totalLeads === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <Download className="w-4 h-4" />
            <span>{exporting ? 'Exporting...' : 'Download My Sheet (.xlsx)'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadWorkspaceData();
              if (tab === 'HISTORY') void loadHistoryData();
            }}
            className="p-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Refresh workspace"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Personal KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>My Leads</span>
            <UserCheck className="w-4 h-4 text-brand-600" />
          </div>
          <div className="text-2xl font-bold mt-1.5">{summary.totalLeads}</div>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>My Pending Calls</span>
            <PhoneCall className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-bold mt-1.5">{summary.pendingCalls}</div>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>My Calls Today</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-bold mt-1.5">{summary.callsCompletedToday}</div>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>My Follow-ups Due</span>
            <CalendarClock className="w-4 h-4 text-cyan-600" />
          </div>
          <div className="text-2xl font-bold mt-1.5">{summary.followUpsDueToday}</div>
        </div>
      </div>

      {banner && (
        <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-800 dark:text-emerald-300">
          <span>{banner}</span>
          <button onClick={() => setBanner('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
          <span>{error}</span>
          <button onClick={() => setError('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Workspace Navigation Tabs */}
      <div className="inline-flex flex-wrap p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800 gap-1">
        {[
          { key: 'LEADS' as const, label: `My Leads (${totalLeadsCount})`, icon: UserCheck },
          { key: 'IMPORT' as const, label: 'Import My Excel Sheet', icon: UploadCloud },
          { key: 'AUTODIALER' as const, label: 'Progressive Auto Dialer', icon: PhoneForwarded },
          { key: 'HISTORY' as const, label: 'My Call History & Follow-ups', icon: History },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition ${
                active
                  ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: MY LEADS */}
      {tab === 'LEADS' && (
        <div className="space-y-4">
          {totalLeadsCount === 0 && !loadingLeads && !search && !statusFilter ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center space-y-4">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 flex items-center justify-center">
                <FileSpreadsheet className="w-7 h-7" />
              </div>
              <div>
                <h3 className="text-lg font-bold">Your Personal Lead Sheet is Fresh &amp; Empty</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto mt-1">
                  Upload your own Excel / CSV sheet or wait for Admin to assign leads to you. Only your own leads and call history will ever appear in this workspace.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setTab('IMPORT')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                >
                  <UploadCloud className="w-4 h-4" />
                  <span>Import My Excel Sheet</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddLead(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Lead Manually</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1 max-w-xl">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search your leads by name or phone..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                  </div>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="">All Statuses</option>
                    {['NEW', 'CONTACTED', 'INTERESTED', 'FOLLOW_UP', 'UNREACHABLE', 'CONVERTED', 'LOST'].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap gap-2">
                  {selectedLeadIds.length > 0 && (
                    <button
                      type="button"
                      disabled={startingDialer}
                      onClick={() => void handleLaunchAutoDialer(selectedLeadIds)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Auto Dial Selected ({selectedLeadIds.length})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={startingDialer || totalLeadsCount === 0}
                    onClick={() => void handleLaunchAutoDialer()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-40"
                  >
                    <PhoneForwarded className="w-3.5 h-3.5" />
                    <span>{startingDialer ? 'Preparing...' : 'Auto Dial My Leads'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('IMPORT')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>Import Excel</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddLead(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Lead</span>
                  </button>
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-800/80 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-3 w-8">
                          <input
                            type="checkbox"
                            checked={leads.length > 0 && leads.every((l) => selectedLeadIds.includes(l.id))}
                            onChange={() => {
                              if (leads.every((l) => selectedLeadIds.includes(l.id))) {
                                setSelectedLeadIds([]);
                              } else {
                                setSelectedLeadIds(leads.map((l) => l.id));
                              }
                            }}
                          />
                        </th>
                        <th className="px-3 py-3">Name</th>
                        <th className="px-3 py-3">Phone</th>
                        <th className="px-3 py-3">Course / Source</th>
                        <th className="px-3 py-3">Status</th>
                        <th className="px-3 py-3">Last Outcome</th>
                        <th className="px-3 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {loadingLeads ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                            Loading your leads...
                          </td>
                        </tr>
                      ) : leads.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                            No matching leads found in your sheet.
                          </td>
                        </tr>
                      ) : (
                        leads.map((lead) => (
                          <tr key={lead.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="px-3 py-3">
                              <input
                                type="checkbox"
                                checked={selectedLeadIds.includes(lead.id)}
                                onChange={() => toggleLeadSelection(lead.id)}
                              />
                            </td>
                            <td className="px-3 py-3 font-semibold">{lead.name}</td>
                            <td className="px-3 py-3 font-mono">{lead.normalizedPhone}</td>
                            <td className="px-3 py-3">
                              <div>{lead.course?.name ?? '—'}</div>
                              <div className="text-[11px] text-slate-400">{lead.source?.name ?? '—'}</div>
                            </td>
                            <td className="px-3 py-3">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  STATUS_BADGE[lead.status] ?? 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {lead.status}
                              </span>
                            </td>
                            <td className="px-3 py-3 text-slate-500">
                              {lead.lastCallOutcome ? lead.lastCallOutcome.replace(/_/g, ' ') : '—'}
                            </td>
                            <td className="px-3 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!connectedDevice) {
                                      openPairModal();
                                      return;
                                    }
                                    void startCall({
                                      leadId: lead.id,
                                      leadName: lead.name,
                                      phoneNumber: lead.normalizedPhone,
                                      mode: 'ANDROID',
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                                >
                                  <PhoneCall className="w-3 h-3" />
                                  <span>Call</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSelectedLeadId(lead.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>Details</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: IMPORT MY EXCEL */}
      {tab === 'IMPORT' && <ImportExcelPage />}

      {/* TAB 3: PROGRESSIVE AUTO DIALER */}
      {tab === 'AUTODIALER' && <ProgressiveAutoDialerPage />}

      {/* TAB 4: MY CALL HISTORY, FOLLOW-UPS & IMPORT HISTORY */}
      {tab === 'HISTORY' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">My Recent Call History ({calls.length})</h3>
              <button
                type="button"
                onClick={() => navigate('/recordings')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline"
              >
                <FileAudio className="w-3.5 h-3.5" />
                <span>All My Recordings</span>
              </button>
            </div>
            {loadingHistory ? (
              <p className="text-xs text-slate-500 py-6 text-center">Loading your calls...</p>
            ) : calls.length === 0 ? (
              <p className="text-xs text-slate-400 py-6 text-center">No calls placed from your login yet.</p>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {calls.map((c) => (
                  <div
                    key={c.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-semibold">{c.lead?.name ?? c.normalizedPhone}</div>
                      <div className="text-[11px] text-slate-500">
                        {c.direction} · {c.state} · {c.durationSeconds}s
                        {c.outcome ? ` · ${c.outcome.replace(/_/g, ' ')}` : ''}
                      </div>
                    </div>
                    <div className="text-right text-[11px] text-slate-400">
                      <div>{new Date(c.startedAt).toLocaleString()}</div>
                      {c.recording && !c.recording.deletedAt && c.recording.recordingStatus === 'COMPLETED' && (
                        <button
                          type="button"
                          onClick={() => navigate('/recordings')}
                          className="text-brand-600 font-semibold hover:underline"
                        >
                          Play Recording
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
              <h3 className="text-sm font-bold">My Follow-ups Due Today ({followUps.length})</h3>
              {followUps.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">No follow-ups due today.</p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {followUps.map((f) => (
                    <div
                      key={f.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="font-semibold">{f.lead?.name ?? 'Lead'}</div>
                        <div className="text-[11px] text-slate-500">
                          {new Date(f.scheduledAt).toLocaleTimeString()} · {f.notes || f.priority}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCompleteFollowUp(f.id)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-[11px]"
                      >
                        Done
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
              <h3 className="text-sm font-bold">My Excel Imports ({imports.length})</h3>
              {imports.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">No Excel files imported by you yet.</p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {imports.map((imp) => (
                    <div
                      key={imp.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{imp.originalFileName}</div>
                        <div className="text-[11px] text-slate-500">
                          {imp.insertedRows} imported · {imp.skippedRows} skipped
                        </div>
                      </div>
                      <span className="text-[11px] text-slate-400 shrink-0">
                        {new Date(imp.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <LeadDetailDrawer
        leadId={selectedLeadId}
        onClose={() => setSelectedLeadId(null)}
        onUpdated={() => {
          void loadWorkspaceData();
          if (tab === 'HISTORY') void loadHistoryData();
        }}
      />

      {showAddLead && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">Add Lead to My Personal Sheet</h3>
              <button onClick={() => setShowAddLead(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            {addError && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
                {addError}
              </div>
            )}
            <form onSubmit={handleCreateLead} className="space-y-3 text-xs">
              <input
                required
                placeholder="Customer Name *"
                value={newLead.name}
                onChange={(e) => setNewLead({ ...newLead, name: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                required
                placeholder="Phone Number (e.g. 9876543210) *"
                value={newLead.phone}
                onChange={(e) => setNewLead({ ...newLead, phone: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  placeholder="Course Interest"
                  value={newLead.courseName}
                  onChange={(e) => setNewLead({ ...newLead, courseName: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
                <input
                  placeholder="Lead Source"
                  value={newLead.sourceName}
                  onChange={(e) => setNewLead({ ...newLead, sourceName: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              <textarea
                rows={2}
                placeholder="Notes"
                value={newLead.notes}
                onChange={(e) => setNewLead({ ...newLead, notes: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddLead(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingLead}
                  className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white font-semibold"
                >
                  {savingLead ? 'Saving...' : 'Save to My Sheet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

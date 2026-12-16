import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  Download,
  Eye,
  FileSpreadsheet,
  Filter,
  PhoneCall,
  PhoneForwarded,
  Plus,
  Search,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { usePhone } from '../context/PhoneContext';
import { LeadDetailDrawer } from '../components/LeadDetailDrawer';
import { downloadApiFile } from '../utils/download';

interface LeadItem {
  id: string;
  name: string;
  rawPhone: string;
  normalizedPhone: string;
  email?: string | null;
  city?: string | null;
  status: string;
  callCount: number;
  lastCallAt?: string | null;
  lastCallOutcome?: string | null;
  nextFollowUpAt?: string | null;
  course?: { id: string; name: string } | null;
  source?: { id: string; name: string } | null;
}

interface Catalogs {
  courses: Array<{ id: string; name: string }>;
  sources: Array<{ id: string; name: string }>;
}

const STATUS_OPTIONS = ['NEW', 'CONTACTED', 'INTERESTED', 'FOLLOW_UP', 'UNREACHABLE', 'CONVERTED', 'LOST'];

const STATUS_BADGE: Record<string, string> = {
  NEW: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
  CONTACTED: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
  INTERESTED: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  FOLLOW_UP: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300',
  UNREACHABLE: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  CONVERTED: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  LOST: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
};

export function LeadsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { startCall, connectedDevice, openPairModal } = usePhone();
  const isAdmin = user?.role === 'ADMIN';
  const isManagerOrAdmin = user?.role === 'ADMIN' || user?.role === 'MANAGER' || user?.role === 'CEO';
  const hasTeamView =
    user?.role === 'CEO' ||
    user?.role === 'ADMIN' ||
    user?.role === 'MANAGER' ||
    Boolean(user?.canViewAllLeads);
  const [scopeMine, setScopeMine] = useState(false);

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [catalogs, setCatalogs] = useState<Catalogs>({ courses: [], sources: [] });
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [courseFilter, setCourseFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [followUpFilter, setFollowUpFilter] = useState('');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [showFilters, setShowFilters] = useState(false);

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [showDialerAssignModal, setShowDialerAssignModal] = useState(false);
  const [salespeople, setSalespeople] = useState<Array<{ id: string; name: string; role: string; isActive: boolean }>>([]);
  const [dialerForm, setDialerForm] = useState({
    name: '',
    salespersonId: user?.id ?? '',
    gapSeconds: 30,
    preventDuplicates: true,
  });
  const [assigningDialer, setAssigningDialer] = useState(false);
  const [assignDialerError, setAssignDialerError] = useState('');

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showDeleteAllModal, setShowDeleteAllModal] = useState(false);
  const [deleteTargetScope, setDeleteTargetScope] = useState<string>('ALL');
  const [deletingAll, setDeletingAll] = useState(false);
  const [deleteAllError, setDeleteAllError] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);
  const [bannerMessage, setBannerMessage] = useState('');

  const [form, setForm] = useState({
    name: '',
    phone: '',
    email: '',
    courseName: '',
    sourceName: '',
    city: '',
    notes: '',
  });
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const loadLeads = async (targetPage = page) => {
    setLoading(true);
    try {
      const res = await api.get('/leads', {
        params: {
          page: targetPage,
          pageSize: 20,
          search: search || undefined,
          status: statusFilter || undefined,
          courseId: courseFilter || undefined,
          sourceId: sourceFilter || undefined,
          assignedToId: !scopeMine ? employeeFilter || undefined : undefined,
          scope: hasTeamView && scopeMine ? 'mine' : undefined,
          dateFrom: dateFrom || undefined,
          followUpDate: followUpFilter || undefined,
          sortBy,
          sortOrder,
        },
      });
      setLeads(res.data.data.items);
      setTotalPages(res.data.data.pagination.totalPages || 1);
      setTotalCount(res.data.data.pagination.total || 0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api
      .get('/leads/catalogs')
      .then((res) => {
        setCatalogs({
          courses: res.data.data?.courses ?? [],
          sources: res.data.data?.sources ?? [],
        });
      })
      .catch(() => {});
    if (isManagerOrAdmin) {
      api
        .get('/team/users')
        .then((res) => {
          const list = (res.data.data?.users ?? res.data.data ?? []).filter(
            (u: { isActive: boolean }) => u.isActive
          );
          setSalespeople(list);
        })
        .catch(() => {});
    }
  }, [isManagerOrAdmin]);

  useEffect(() => {
    loadLeads(page);
  }, [page, statusFilter, courseFilter, sourceFilter, employeeFilter, scopeMine, dateFrom, followUpFilter, sortBy, sortOrder]);

  useEffect(() => {
    const onCallUpdated = () => loadLeads(page);
    window.addEventListener('callflow:call-updated', onCallUpdated);
    return () => window.removeEventListener('callflow:call-updated', onCallUpdated);
  }, [page, search, statusFilter, courseFilter, sourceFilter, employeeFilter, scopeMine, dateFrom, followUpFilter, sortBy, sortOrder]);

  const toggleSort = (field: string) => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortOrder('asc');
    }
    setPage(1);
  };

  const toggleLeadSelected = (id: string) => {
    setSelectedLeadIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllOnPage = () => {
    const pageIds = leads.map((l) => l.id);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedLeadIds.includes(id));
    if (allSelected) {
      setSelectedLeadIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedLeadIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const openAssignToDialerModal = () => {
    setAssignDialerError('');
    setDialerForm((prev) => ({ ...prev, salespersonId: prev.salespersonId || user?.id || '' }));
    setShowDialerAssignModal(true);
    if (isManagerOrAdmin && salespeople.length === 0) {
      api
        .get('/team/users')
        .then((res) => {
          const list = (res.data.data?.users ?? res.data.data ?? []).filter(
            (u: { isActive: boolean }) => u.isActive
          );
          setSalespeople(list);
        })
        .catch(() => {});
    }
  };

  const handleAssignSelectedToAutoDialer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedLeadIds.length === 0) return;
    setAssigningDialer(true);
    setAssignDialerError('');
    try {
      const res = await api.post('/autodialer/campaigns', {
        name: dialerForm.name.trim() || undefined,
        salespersonId: isManagerOrAdmin ? dialerForm.salespersonId || user?.id : user?.id,
        leadIds: selectedLeadIds,
        gapSeconds: dialerForm.gapSeconds,
        allowDuplicateLeads: !dialerForm.preventDuplicates,
        assignLeadsToSalesperson: true,
      });
      const created = res.data.data;
      setShowDialerAssignModal(false);
      setSelectedLeadIds([]);
      setBannerMessage(
        `Assigned ${created.counts.total} selected leads to ${created.salesperson.name} in Progressive Auto Dialer.`
      );
      navigate('/auto-dialer');
    } catch (err) {
      setAssignDialerError(getApiErrorMessage(err, 'Unable to assign selected leads to Auto Dialer'));
    } finally {
      setAssigningDialer(false);
    }
  };

  const handleCallLead = async (lead: LeadItem) => {
    if (!connectedDevice) {
      openPairModal();
      return;
    }
    await startCall({
      leadId: lead.id,
      leadName: lead.name,
      phoneNumber: lead.normalizedPhone,
      mode: 'ANDROID',
    });
  };

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      await api.post('/leads', form);
      setShowAdd(false);
      setForm({ name: '', phone: '', email: '', courseName: '', sourceName: '', city: '', notes: '' });
      setPage(1);
      loadLeads(1);
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Unable to create lead'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAllLeads = async () => {
    setDeletingAll(true);
    setDeleteAllError('');
    try {
      const res = await api.delete('/leads/all', {
        params:
          deleteTargetScope && deleteTargetScope !== 'ALL'
            ? { assignedToId: deleteTargetScope }
            : undefined,
      });
      const count = res.data.data?.deletedCount ?? 0;
      const scopeLabel = res.data.data?.scopeLabel ?? 'leads';
      setShowDeleteAllModal(false);
      setSelectedLeadId(null);
      setSelectedLeadIds([]);
      setPage(1);
      setBannerMessage(`Deleted ${count.toLocaleString()} leads (${scopeLabel}).`);
      await loadLeads(1);
      window.dispatchEvent(new CustomEvent('callflow:call-updated'));
    } catch (err) {
      setDeleteAllError(getApiErrorMessage(err, 'Unable to delete leads'));
    } finally {
      setDeletingAll(false);
    }
  };

  const handleExportUpdatedExcel = async () => {
    setExportingExcel(true);
    try {
      const savedFilename = await downloadApiFile('/leads/export', 'callflow-leads-updates.xlsx', {
        format: 'xlsx',
        search: search || undefined,
        status: statusFilter || undefined,
        courseId: courseFilter || undefined,
        sourceId: sourceFilter || undefined,
        assignedToId: !scopeMine ? employeeFilter || undefined : undefined,
        scope: hasTeamView && scopeMine ? 'mine' : undefined,
        dateFrom: dateFrom || undefined,
        followUpDate: followUpFilter || undefined,
        sortBy,
        sortOrder,
      });
      setBannerMessage(`Saved "${savedFilename}" with all lead updates, statuses, call outcomes, and follow-ups.`);
    } catch (err) {
      setBannerMessage(getApiErrorMessage(err, 'Unable to download Excel file'));
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="space-y-5">
      {bannerMessage && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-800 dark:text-emerald-300">
          <span>{bannerMessage}</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => navigate('/import')}
              className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white font-semibold"
            >
              Import New Excel
            </button>
            <button onClick={() => setBannerMessage('')} className="text-emerald-700">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
      {/* Phone Status Strip */}
      {!connectedDevice && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <Smartphone className="w-4 h-4 shrink-0" />
            <span>
              <strong>Android phone not connected.</strong> Connect your phone via QR code to dial leads with one click.
            </span>
          </div>
          <button
            onClick={openPairModal}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
          >
            Connect Phone
          </button>
        </div>
      )}

      {/* Search & Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            loadLeads(1);
          }}
          className="flex gap-2 flex-1 max-w-lg"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by customer name, phone, email, or city..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Search
          </button>
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm font-medium ${
              showFilters
                ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-indigo-300'
                : 'border-slate-300 dark:border-slate-700'
            }`}
          >
            <Filter className="w-4 h-4" />
            <span>Filters</span>
          </button>
        </form>

        <div className="flex flex-wrap gap-2 items-center">
          {hasTeamView ? (
            <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 p-0.5 text-xs bg-white dark:bg-slate-900">
              <button
                type="button"
                onClick={() => {
                  setScopeMine(false);
                  setPage(1);
                }}
                className={`px-2.5 py-1.5 rounded-md font-semibold ${
                  !scopeMine
                    ? 'bg-brand-600 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                All Team
              </button>
              <button
                type="button"
                onClick={() => {
                  setScopeMine(true);
                  setPage(1);
                }}
                className={`px-2.5 py-1.5 rounded-md font-semibold ${
                  scopeMine
                    ? 'bg-brand-600 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                My Sheet Only
              </button>
            </div>
          ) : (
            <span className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              {user?.name}&apos;s Personal Data Sheet
            </span>
          )}
          <button
            onClick={() => navigate('/calling')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
          >
            <PhoneCall className="w-4 h-4" />
            <span>Calling Queue</span>
          </button>
          <button
            onClick={() => navigate('/import')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Import Excel</span>
          </button>
          <button
            type="button"
            onClick={handleExportUpdatedExcel}
            disabled={exportingExcel || totalCount === 0}
            title="Download updated Excel workbook (.xlsx) with Phone No, Name, Status, Call Outcomes & Follow-Ups"
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-40"
          >
            <Download className="w-4 h-4" />
            <span>{exportingExcel ? 'Preparing Excel...' : 'Download Excel Updates'}</span>
          </button>
          <button
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold"
          >
            <Plus className="w-4 h-4" />
            <span>Add Lead</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setDeleteAllError('');
                setDeleteTargetScope(employeeFilter || 'ALL');
                setShowDeleteAllModal(true);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-500/40 text-rose-700 dark:text-rose-300 text-sm font-semibold hover:bg-rose-50 dark:hover:bg-rose-500/10"
            >
              <Trash2 className="w-4 h-4" />
              <span>Delete All Leads</span>
            </button>
          )}
        </div>
      </div>

      {/* Filters Panel */}
      {showFilters && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">All Statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={courseFilter}
            onChange={(e) => {
              setCourseFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">All Courses</option>
            {catalogs.courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">All Lead Sources</option>
            {catalogs.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            value={followUpFilter}
            onChange={(e) => {
              setFollowUpFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          >
            <option value="">All Follow-ups</option>
            <option value="today">Follow-ups Due Today</option>
            <option value="overdue">Overdue Follow-ups</option>
            <option value="upcoming">Upcoming Follow-ups</option>
          </select>

          {isManagerOrAdmin && (
            <select
              value={employeeFilter}
              onChange={(e) => {
                setEmployeeFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">All Employees</option>
              <option value="UNASSIGNED">Unassigned Leads</option>
              {salespeople.map((sp) => (
                <option key={sp.id} value={sp.id}>
                  {sp.name} ({sp.role})
                </option>
              ))}
            </select>
          )}

          <div className="flex gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="flex-1 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              title="Created from date"
            />
            <button
              type="button"
              onClick={() => {
                setStatusFilter('');
                setCourseFilter('');
                setSourceFilter('');
                setEmployeeFilter('');
                setFollowUpFilter('');
                setDateFrom('');
                setSearch('');
                setPage(1);
              }}
              className="px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs"
            >
              Reset
            </button>
          </div>
        </div>
      )}

      {/* Multi-select Auto Dialer Action Strip */}
      {selectedLeadIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-brand-50 dark:bg-brand-500/10 border border-brand-200 dark:border-brand-500/30 text-xs">
          <span className="font-semibold text-brand-900 dark:text-indigo-200">
            {selectedLeadIds.length} lead{selectedLeadIds.length === 1 ? '' : 's'} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openAssignToDialerModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white font-semibold"
            >
              <PhoneForwarded className="w-3.5 h-3.5" />
              <span>Assign to Auto Dialer</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedLeadIds([])}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Leads Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-3 py-3 w-9">
                  <input
                    type="checkbox"
                    checked={leads.length > 0 && leads.every((l) => selectedLeadIds.includes(l.id))}
                    onChange={toggleSelectAllOnPage}
                    title="Select all leads on this page"
                  />
                </th>
                <th className="px-4 py-3">
                  <button onClick={() => toggleSort('name')} className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200">
                    <span>Customer Name</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3">Phone Number</th>
                <th className="px-4 py-3">Course Interest</th>
                <th className="px-4 py-3">Lead Source</th>
                <th className="px-4 py-3">
                  <button onClick={() => toggleSort('status')} className="inline-flex items-center gap-1">
                    <span>Status</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button onClick={() => toggleSort('lastCallAt')} className="inline-flex items-center gap-1">
                    <span>Last Call</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3">Last Outcome</th>
                <th className="px-4 py-3">
                  <button onClick={() => toggleSort('nextFollowUpAt')} className="inline-flex items-center gap-1">
                    <span>Next Follow-up</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                    Loading leads...
                  </td>
                </tr>
              ) : leads.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">
                    No leads found. Click "Import Excel" or "Add Lead" to get started.
                  </td>
                </tr>
              ) : (
                leads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        checked={selectedLeadIds.includes(lead.id)}
                        onChange={() => toggleLeadSelected(lead.id)}
                      />
                    </td>
                    <td className="px-4 py-3 font-medium">{lead.name}</td>
                    <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">{lead.normalizedPhone}</td>
                    <td className="px-4 py-3 text-xs">{lead.course?.name ?? '—'}</td>
                    <td className="px-4 py-3 text-xs">{lead.source?.name ?? '—'}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${
                          STATUS_BADGE[lead.status] ?? 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {lead.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {lead.lastCallAt ? new Date(lead.lastCallAt).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      {lead.lastCallOutcome ? lead.lastCallOutcome.replace(/_/g, ' ') : '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {lead.nextFollowUpAt ? new Date(lead.nextFollowUpAt).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => handleCallLead(lead)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm"
                          title={connectedDevice ? `Call on ${connectedDevice.deviceName}` : 'Connect phone to call'}
                        >
                          <PhoneCall className="w-3.5 h-3.5" />
                          <span>Call</span>
                        </button>
                        <button
                          onClick={() => setSelectedLeadId(lead.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Eye className="w-3.5 h-3.5" />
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

        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
          <span>
            Showing page {page} of {totalPages} ({totalCount.toLocaleString()} leads)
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

      {/* Lead Detail Slide-Over Drawer */}
      <LeadDetailDrawer
        leadId={selectedLeadId}
        onClose={() => setSelectedLeadId(null)}
        onUpdated={() => loadLeads(page)}
      />

      {/* Delete All Leads Confirmation Modal (Admin Only) */}
      {showDeleteAllModal && isAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base">Delete Leads (Admin Only)</h3>
                  <p className="text-xs text-slate-500">
                    Choose whether to delete all leads across the CRM or all leads assigned to a specific employee.
                  </p>
                </div>
              </div>
              <button onClick={() => setShowDeleteAllModal(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <label className="block font-semibold text-slate-700 dark:text-slate-300">
                Which leads do you want to delete?
              </label>
              <select
                value={deleteTargetScope}
                onChange={(e) => setDeleteTargetScope(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              >
                <option value="ALL">All Leads in CRM ({totalCount.toLocaleString()} shown / all employees)</option>
                <option value="UNASSIGNED">All Unassigned Leads Only</option>
                {salespeople.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    Employee: {sp.name} ({sp.role})
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-rose-600 dark:text-rose-400">
                {deleteTargetScope === 'ALL'
                  ? 'This will permanently delete every lead in the CRM along with their follow-ups and dispositions.'
                  : deleteTargetScope === 'UNASSIGNED'
                    ? 'This will permanently delete all unassigned leads and their follow-ups/dispositions.'
                    : `This will permanently delete all leads assigned to ${
                        salespeople.find((s) => s.id === deleteTargetScope)?.name ?? 'this employee'
                      } along with their follow-ups/dispositions.`}
              </p>
            </div>

            {deleteAllError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-500/10 text-xs text-red-700 dark:text-red-300">
                {deleteAllError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowDeleteAllModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingAll}
                onClick={handleDeleteAllLeads}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {deletingAll
                    ? 'Deleting...'
                    : deleteTargetScope === 'ALL'
                      ? 'Confirm Delete All Leads'
                      : 'Confirm Delete Selected Employee Leads'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Lead Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">Add New Lead</h3>
              <button onClick={() => setShowAdd(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            {formError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-500/10 text-xs text-red-700 dark:text-red-300">
                {formError}
              </div>
            )}
            <form onSubmit={handleCreateLead} className="space-y-3">
              <input
                required
                placeholder="Customer Name *"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                required
                placeholder="Indian Mobile Number (e.g. 9876543210) *"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="email"
                  placeholder="Email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
                <input
                  placeholder="City"
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  placeholder="Course Interest"
                  value={form.courseName}
                  onChange={(e) => setForm({ ...form, courseName: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
                <input
                  placeholder="Lead Source"
                  value={form.sourceName}
                  onChange={(e) => setForm({ ...form, sourceName: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              <textarea
                rows={2}
                placeholder="Notes"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold"
                >
                  {saving ? 'Saving...' : 'Create Lead'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Selected Leads to Progressive Auto Dialer Modal */}
      {showDialerAssignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">
                Send {selectedLeadIds.length} Lead{selectedLeadIds.length === 1 ? '' : 's'} to Auto Dialer
              </h3>
              <button onClick={() => setShowDialerAssignModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            {assignDialerError && (
              <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
                {assignDialerError}
              </div>
            )}
            <form onSubmit={handleAssignSelectedToAutoDialer} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Campaign Name (optional)</label>
                <input
                  type="text"
                  placeholder="Selected Leads Campaign"
                  value={dialerForm.name}
                  onChange={(e) => setDialerForm({ ...dialerForm, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              {isManagerOrAdmin && (
                <div>
                  <label className="block font-semibold mb-1">Assign To Salesperson</label>
                  <select
                    value={dialerForm.salespersonId}
                    onChange={(e) => setDialerForm({ ...dialerForm, salespersonId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    {salespeople.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name} ({sp.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block font-semibold mb-1">Gap Between Calls (seconds)</label>
                <select
                  value={dialerForm.gapSeconds}
                  onChange={(e) => setDialerForm({ ...dialerForm, gapSeconds: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  {[10, 15, 20, 30, 45, 60].map((s) => (
                    <option key={s} value={s}>
                      {s} seconds
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={dialerForm.preventDuplicates}
                  onChange={(e) => setDialerForm({ ...dialerForm, preventDuplicates: e.target.checked })}
                />
                <span>Prevent duplicate calling inside this campaign</span>
              </label>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowDialerAssignModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assigningDialer}
                  className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-40"
                >
                  {assigningDialer ? 'Assigning...' : 'Create & Open Dialer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

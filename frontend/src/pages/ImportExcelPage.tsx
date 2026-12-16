import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  RefreshCw,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';

type AppField = 'name' | 'phone' | 'email' | 'course' | 'source' | 'city' | 'notes';
type DuplicateStrategy = 'SKIP' | 'UPDATE' | 'RETAIN';

interface ParseResponse {
  uploadId: string;
  fileName: string;
  fileSizeBytes: number;
  fileType: string;
  headers: string[];
  suggestedMapping: Partial<Record<AppField, string>>;
  totalRows: number;
  sampleRows: Record<string, string>[];
}

interface PreviewRow {
  rowNumber: number;
  mapped: {
    name: string;
    rawPhone: string;
    normalizedPhone: string | null;
    displayPhone: string | null;
    email: string | null;
    course: string | null;
    source: string | null;
    city: string | null;
    notes: string | null;
  };
  status: 'VALID' | 'INVALID' | 'DUPLICATE_DB' | 'DUPLICATE_FILE';
  existingLeadName?: string;
  errors: string[];
}

interface PreviewResponse {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  previewRows: PreviewRow[];
  errors: Array<{ rowNumber: number; name: string; phone: string; reason: string }>;
}

interface ImportCommitResult {
  id: string;
  originalFileName: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  retainedRows: number;
  status: string;
}

const APP_FIELDS: Array<{ key: AppField; label: string; required?: boolean }> = [
  { key: 'name', label: 'Customer Name', required: true },
  { key: 'phone', label: 'Phone Number (Indian Mobile)', required: true },
  { key: 'email', label: 'Email Address' },
  { key: 'course', label: 'Course Interest' },
  { key: 'source', label: 'Lead Source' },
  { key: 'city', label: 'City' },
  { key: 'notes', label: 'Notes' },
];

export function ImportExcelPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [downloadingErrors, setDownloadingErrors] = useState(false);
  const [error, setError] = useState('');

  const [parsed, setParsed] = useState<ParseResponse | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<AppField, string>>>({});
  const [duplicateStrategy, setDuplicateStrategy] = useState<DuplicateStrategy>('SKIP');
  const [assignToUserId, setAssignToUserId] = useState<string>('');
  const [teamUsers, setTeamUsers] = useState<Array<{ id: string; name: string; role: string }>>([]);

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [filterTab, setFilterTab] = useState<'ALL' | 'VALID' | 'DUPLICATE' | 'INVALID'>('ALL');
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);

  useEffect(() => {
    api
      .get('/leads/catalogs')
      .then((res) => {
        setTeamUsers(res.data.data?.users ?? []);
      })
      .catch(() => {});
  }, []);

  const handleFileUpload = async (file: File) => {
    setError('');
    setCommitResult(null);
    setPreview(null);
    setUploading(true);

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post('/imports/parse', formData);
      const data = res.data.data as ParseResponse;
      setParsed(data);
      setMapping(data.suggestedMapping || {});

      if (data.suggestedMapping?.name && data.suggestedMapping?.phone) {
        await runPreview(data.uploadId, data.suggestedMapping);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to parse spreadsheet'));
    } finally {
      setUploading(false);
    }
  };

  const canAssignOthers = user?.role === 'ADMIN' || Boolean(user?.canViewAllLeads);

  const runPreview = async (uploadId: string, currentMapping: Partial<Record<AppField, string>>) => {
    if (!currentMapping.name || !currentMapping.phone) {
      setError('Please map both Customer Name and Phone Number before previewing.');
      return;
    }
    setError('');
    setPreviewing(true);
    try {
      const res = await api.post('/imports/preview', {
        uploadId,
        mapping: currentMapping,
        assignToUserId: canAssignOthers ? assignToUserId || undefined : undefined,
      });
      setPreview(res.data.data as PreviewResponse);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Preview failed'));
    } finally {
      setPreviewing(false);
    }
  };

  const handleDownloadSample = async () => {
    try {
      const res = await api.get('/imports/sample-template', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'callflow-leads-template.xlsx';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to download sample template'));
    }
  };

  const handleDownloadErrors = async () => {
    if (!parsed) return;
    setDownloadingErrors(true);
    try {
      const res = await api.post(
        '/imports/error-report',
        {
          uploadId: parsed.uploadId,
          mapping,
          assignToUserId: canAssignOthers ? assignToUserId || undefined : undefined,
        },
        { responseType: 'blob' }
      );
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `errors-${parsed.fileName}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to generate error report'));
    } finally {
      setDownloadingErrors(false);
    }
  };

  const handleCommitImport = async () => {
    if (!parsed) return;
    setError('');
    setCommitting(true);
    try {
      const res = await api.post('/imports/commit', {
        uploadId: parsed.uploadId,
        mapping,
        duplicateStrategy,
        assignToUserId: canAssignOthers ? assignToUserId || null : null,
      });
      setCommitResult(res.data.data as ImportCommitResult);
      setParsed(null);
      setPreview(null);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Import failed'));
    } finally {
      setCommitting(false);
    }
  };

  const resetImport = () => {
    setParsed(null);
    setPreview(null);
    setCommitResult(null);
    setError('');
  };

  const filteredPreviewRows = (preview?.previewRows ?? []).filter((r) => {
    if (filterTab === 'ALL') return true;
    if (filterTab === 'VALID') return r.status === 'VALID';
    if (filterTab === 'INVALID') return r.status === 'INVALID';
    return r.status === 'DUPLICATE_DB' || r.status === 'DUPLICATE_FILE';
  });

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Import Leads from Excel / CSV</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Upload <code className="font-mono">.xlsx</code>, <code className="font-mono">.xls</code>, or <code className="font-mono">.csv</code> into{' '}
            <strong>{user?.name}&apos;s Personal Data Sheet</strong> — duplicates are checked only against your own leads.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleDownloadSample}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Download className="w-4 h-4" />
            <span>Sample Template (.xlsx)</span>
          </button>
          <button
            onClick={() => navigate('/import-history')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-sm font-medium hover:bg-slate-800 dark:hover:bg-slate-700"
          >
            <span>View Import History</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-sm text-red-700 dark:text-red-300 flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Commit Result Card */}
      {commitResult && (
        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-500/30 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg font-bold">Import Completed — {commitResult.originalFileName}</h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">Status: {commitResult.status}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800">
              <div className="text-xs text-slate-500">Total Rows</div>
              <div className="text-xl font-bold mt-1">{commitResult.totalRows}</div>
            </div>
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10">
              <div className="text-xs text-emerald-700 dark:text-emerald-300">Inserted</div>
              <div className="text-xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">
                {commitResult.insertedRows}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-500/10">
              <div className="text-xs text-blue-700 dark:text-blue-300">Updated</div>
              <div className="text-xl font-bold text-blue-700 dark:text-blue-300 mt-1">
                {commitResult.updatedRows}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10">
              <div className="text-xs text-amber-700 dark:text-amber-300">Retained Dupes</div>
              <div className="text-xl font-bold text-amber-700 dark:text-amber-300 mt-1">
                {commitResult.retainedRows}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800">
              <div className="text-xs text-slate-500">Skipped / Invalid</div>
              <div className="text-xl font-bold mt-1">{commitResult.skippedRows}</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            <button
              onClick={() => navigate('/leads')}
              className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold"
            >
              Go to Leads
            </button>
            <button
              onClick={() => navigate('/import-history')}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Open Import History
            </button>
            <button
              onClick={resetImport}
              className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Import Another File
            </button>
          </div>
        </div>
      )}

      {/* Step 1: Upload Dropzone */}
      {!parsed && !commitResult && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) handleFileUpload(file);
          }}
          className={`border-2 border-dashed rounded-2xl p-12 text-center transition-colors bg-white dark:bg-slate-900 ${
            isDragging
              ? 'border-brand-500 bg-brand-50/40 dark:bg-brand-500/10'
              : 'border-slate-300 dark:border-slate-700'
          }`}
        >
          <div className="w-14 h-14 mx-auto rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 dark:text-indigo-400 flex items-center justify-center mb-4">
            <UploadCloud className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-semibold">
            {uploading ? 'Parsing spreadsheet...' : 'Drag and drop your Excel or CSV file here'}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 mb-5">
            Supports <code className="font-mono">.xlsx</code>, <code className="font-mono">.xls</code>, and{' '}
            <code className="font-mono">.csv</code> up to 20 MB
          </p>
          <label className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold cursor-pointer">
            <FileSpreadsheet className="w-4 h-4" />
            <span>{uploading ? 'Processing...' : 'Browse File'}</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              disabled={uploading}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileUpload(file);
              }}
            />
          </label>
        </div>
      )}

      {/* Step 2 & 3: Column Mapping + Validation Preview */}
      {parsed && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <FileSpreadsheet className="w-5 h-5 text-brand-600" />
                  <span>{parsed.fileName}</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {parsed.totalRows} rows detected · {parsed.headers.length} columns · Format: .{parsed.fileType}
                </p>
              </div>
              <button
                onClick={resetImport}
                className="text-xs font-semibold text-slate-500 hover:text-red-600 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
              >
                Choose Different File
              </button>
            </div>

            <div>
              <h4 className="text-sm font-semibold mb-3">1. Map Spreadsheet Columns to Lead Fields</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {APP_FIELDS.map((field) => {
                  const selectedHeader = mapping[field.key] ?? '';
                  const sampleVal = selectedHeader ? parsed.sampleRows[0]?.[selectedHeader] : '';
                  return (
                    <div
                      key={field.key}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50"
                    >
                      <label className="block text-xs font-semibold mb-1.5">
                        {field.label}{' '}
                        {field.required && <span className="text-red-500">*</span>}
                      </label>
                      <select
                        value={selectedHeader}
                        onChange={(e) => {
                          const next = { ...mapping, [field.key]: e.target.value || undefined };
                          setMapping(next);
                        }}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      >
                        <option value="">-- Ignore / Not mapped --</option>
                        {parsed.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                      {sampleVal && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 truncate">
                          Sample: <span className="font-mono">{sampleVal}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div>
                <h4 className="text-sm font-semibold mb-2">2. Duplicate Phone Number Strategy</h4>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { value: 'SKIP', label: 'Skip', desc: 'Keep existing lead' },
                      { value: 'UPDATE', label: 'Update', desc: 'Overwrite empty/new info' },
                      { value: 'RETAIN', label: 'Retain', desc: 'Insert as duplicate' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setDuplicateStrategy(opt.value)}
                      className={`p-3 rounded-xl border text-left transition-colors ${
                        duplicateStrategy === opt.value
                          ? 'border-brand-600 bg-brand-50 dark:bg-brand-500/15'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div className="text-sm font-semibold">{opt.label}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {canAssignOthers ? (
                <div>
                  <h4 className="text-sm font-semibold mb-2">3. Assign Imported Leads To</h4>
                  <select
                    value={assignToUserId}
                    onChange={(e) => setAssignToUserId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    <option value="">Myself ({user?.name})</option>
                    {teamUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <h4 className="text-sm font-semibold mb-2">3. Target Data Sheet</h4>
                  <div className="px-3 py-2.5 rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-500/10 text-xs text-emerald-800 dark:text-emerald-300 font-medium">
                    Importing directly into <strong>{user?.name}&apos;s Personal Leads</strong> (isolated from other users).
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              <button
                onClick={() => runPreview(parsed.uploadId, mapping)}
                disabled={previewing}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`w-4 h-4 ${previewing ? 'animate-spin' : ''}`} />
                <span>{previewing ? 'Validating...' : 'Validate & Preview Data'}</span>
              </button>
            </div>
          </div>

          {/* Preview Results */}
          {preview && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/80">
                  <div className="text-xs font-medium text-slate-500">Total Rows</div>
                  <div className="text-2xl font-bold mt-1">{preview.totalRows}</div>
                </div>
                <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-500/10">
                  <div className="text-xs font-medium text-emerald-700 dark:text-emerald-300">Valid New Leads</div>
                  <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">
                    {preview.validRows}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-500/10">
                  <div className="text-xs font-medium text-amber-700 dark:text-amber-300">Duplicates Found</div>
                  <div className="text-2xl font-bold text-amber-700 dark:text-amber-300 mt-1">
                    {preview.duplicateRows}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-red-50 dark:bg-red-500/10">
                  <div className="text-xs font-medium text-red-700 dark:text-red-300">Invalid Rows</div>
                  <div className="text-2xl font-bold text-red-700 dark:text-red-300 mt-1">
                    {preview.invalidRows}
                  </div>
                </div>
              </div>

              {/* Filter Tabs + Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                  {(['ALL', 'VALID', 'DUPLICATE', 'INVALID'] as const).map((tab) => (
                    <button
                      key={tab}
                      onClick={() => setFilterTab(tab)}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                        filterTab === tab
                          ? 'bg-white dark:bg-slate-900 shadow-sm text-brand-600 dark:text-indigo-300'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-3">
                  {preview.errors.length > 0 && (
                    <button
                      onClick={handleDownloadErrors}
                      disabled={downloadingErrors}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-red-300 dark:border-red-500/40 text-red-700 dark:text-red-300 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-500/10"
                    >
                      <Download className="w-4 h-4" />
                      <span>{downloadingErrors ? 'Generating...' : 'Download Error Report (.xlsx)'}</span>
                    </button>
                  )}

                  <button
                    onClick={handleCommitImport}
                    disabled={committing || (preview.validRows === 0 && preview.duplicateRows === 0)}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{committing ? 'Importing to PostgreSQL...' : 'Confirm & Import Leads'}</span>
                  </button>
                </div>
              </div>

              {/* Preview Table */}
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Row</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Normalized Phone</th>
                      <th className="px-4 py-3">Course</th>
                      <th className="px-4 py-3">Source</th>
                      <th className="px-4 py-3">City</th>
                      <th className="px-4 py-3">Validation / Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredPreviewRows.slice(0, 100).map((r) => (
                      <tr key={r.rowNumber} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{r.rowNumber}</td>
                        <td className="px-4 py-2.5">
                          {r.status === 'VALID' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                              <CheckCircle2 className="w-3 h-3" /> Valid
                            </span>
                          )}
                          {r.status === 'INVALID' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300">
                              <XCircle className="w-3 h-3" /> Invalid
                            </span>
                          )}
                          {(r.status === 'DUPLICATE_DB' || r.status === 'DUPLICATE_FILE') && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                              <Copy className="w-3 h-3" />{' '}
                              {r.status === 'DUPLICATE_DB' ? 'Exists in CRM' : 'In-File Dupe'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-medium">{r.mapped.name || '—'}</td>
                        <td className="px-4 py-2.5 font-mono text-xs">
                          {r.mapped.displayPhone ?? r.mapped.rawPhone ?? '—'}
                        </td>
                        <td className="px-4 py-2.5">{r.mapped.course ?? '—'}</td>
                        <td className="px-4 py-2.5">{r.mapped.source ?? '—'}</td>
                        <td className="px-4 py-2.5">{r.mapped.city ?? '—'}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                          {r.errors.length > 0
                            ? r.errors.join('; ')
                            : r.existingLeadName
                              ? `Matches existing lead: ${r.existingLeadName} (${duplicateStrategy})`
                              : 'Ready to import'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filteredPreviewRows.length > 100 && (
                <p className="text-xs text-slate-500">
                  Showing first 100 matching rows in preview. All {preview.totalRows} rows will be processed on import.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

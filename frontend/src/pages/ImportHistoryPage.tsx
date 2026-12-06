import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, FileSpreadsheet, Plus, Search } from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';

interface ImportHistoryItem {
  id: string;
  originalFileName: string;
  fileType: string;
  fileSizeBytes: number;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  retainedRows: number;
  duplicateStrategy: string;
  status: string;
  createdAt: string;
  importedBy?: { id: string; name: string; email: string } | null;
}

export function ImportHistoryPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ImportHistoryItem[]>([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchHistory = async (targetPage = page, query = search) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/imports/history', {
        params: { page: targetPage, pageSize: 15, search: query || undefined },
      });
      setItems(res.data.data.items);
      setTotalPages(res.data.data.pagination.totalPages || 1);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load import history'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistory(page, search);
  }, [page]);

  const handleDownloadErrors = async (item: ImportHistoryItem) => {
    try {
      const res = await api.get(`/imports/history/${item.id}/error-report`, {
        responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `errors-${item.originalFileName}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to download error report'));
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Lead Import History</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Audit log of all Excel & CSV imports with error report downloads.
          </p>
        </div>
        <button
          onClick={() => navigate('/import')}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold"
        >
          <Plus className="w-4 h-4" />
          <span>New Import</span>
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          fetchHistory(1, search);
        }}
        className="flex gap-2 max-w-md"
      >
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by file name..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          Search
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-500/10 text-sm text-red-600 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3">File Name</th>
                <th className="px-4 py-3">Imported By</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Total / Valid</th>
                <th className="px-4 py-3">Inserted / Updated</th>
                <th className="px-4 py-3">Dupes / Invalid</th>
                <th className="px-4 py-3">Strategy</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Error Report</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                    Loading import history...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                    No spreadsheet imports recorded yet.
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-medium">
                      <div className="flex items-center gap-2">
                        <FileSpreadsheet className="w-4 h-4 text-brand-600 shrink-0" />
                        <span>{item.originalFileName}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      {item.importedBy?.name ?? 'System'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">
                      {new Date(item.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {item.totalRows} / <span className="text-emerald-600">{item.validRows}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      +{item.insertedRows} / ~{item.updatedRows}
                      {item.retainedRows > 0 ? ` (+${item.retainedRows} dup)` : ''}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      <span className="text-amber-600">{item.duplicateRows}</span> /{' '}
                      <span className="text-red-600">{item.invalidRows}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-xs font-semibold">
                        {item.duplicateStrategy}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                          item.status === 'COMPLETED'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : item.status === 'PARTIAL'
                              ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                              : 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {item.invalidRows + item.duplicateRows > 0 ? (
                        <button
                          onClick={() => handleDownloadErrors(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Report</span>
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">None</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

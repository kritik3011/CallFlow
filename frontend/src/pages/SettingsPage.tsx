import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  FileAudio,
  Plus,
  QrCode,
  Save,
  Shield,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import { API_BASE_URL, api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { usePhone } from '../context/PhoneContext';
import { useTheme } from '../context/ThemeContext';

interface PipelineStage {
  id: string;
  key: string;
  name: string;
  color: string;
  sortOrder: number;
  isSystem: boolean;
  isTerminal: boolean;
}

export function SettingsPage() {
  const { user } = useAuth();
  const { darkMode, toggleDarkMode } = useTheme();
  const { connectedDevice, devices, openPairModal, setAutoDialerDispositionMinGapSec } = usePhone();

  const isAdmin = user?.role === 'ADMIN';
  const isSuperAdmin = Boolean(user?.isSuperAdmin || user?.permissions?.includes('SUPER_ADMIN'));
  const canEditSettings = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [newStageName, setNewStageName] = useState('');
  const [newStageColor, setNewStageColor] = useState('#6366f1');

  const [prefs, setPrefs] = useState({
    companyName: 'CallFlow CRM',
    defaultCountryCode: '+91',
    autoAdvanceQueue: true,
    followUpReminderMinutes: 15,
    requireDispositionNotes: false,
    autoDialerDispositionMinGapSec: 30,
  });

  const [recordingPolicy, setRecordingPolicy] = useState({
    autoRecordEnabled: true,
    requireParticipantConsent: true,
    retentionDays: 90,
    allowManagerDownload: true,
    allowSalespersonDownload: false,
  });
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [savingPrefs, setSavingPrefs] = useState(false);

  const loadSettings = async () => {
    try {
      const [stagesRes, appRes, recPolicyRes] = await Promise.all([
        api.get('/settings/pipeline-stages'),
        api.get('/settings/app'),
        api.get('/settings/recording-policy').catch(() => ({ data: { data: null } })),
      ]);
      setStages(stagesRes.data.data ?? []);
      if (appRes.data.data) setPrefs(appRes.data.data);
      if (recPolicyRes.data.data) setRecordingPolicy(recPolicyRes.data.data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load settings'));
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    setError('');
    setMessage('');
    try {
      await api.put('/settings/app', prefs);
      setAutoDialerDispositionMinGapSec(prefs.autoDialerDispositionMinGapSec);
      setMessage('Application preferences saved.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to save preferences'));
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleSaveRecordingPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setError('');
    setMessage('');
    try {
      const res = await api.put('/settings/recording-policy', recordingPolicy);
      if (res.data.data) setRecordingPolicy(res.data.data);
      setMessage('Call recording privacy and retention policy updated.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to update recording policy'));
    } finally {
      setSavingPolicy(false);
    }
  };

  const handlePurgeExpired = async () => {
    setError('');
    setMessage('');
    try {
      const res = await api.post('/settings/recording-retention/purge');
      setMessage(`Retention sweep completed: ${res.data.data?.purgedCount ?? 0} expired recording(s) removed.`);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to run retention purge'));
    }
  };

  const handleAddStage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStageName.trim()) return;
    setError('');
    try {
      await api.post('/settings/pipeline-stages', { name: newStageName.trim(), color: newStageColor });
      setNewStageName('');
      loadSettings();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to add pipeline stage'));
    }
  };

  const handleDeleteStage = async (id: string) => {
    setError('');
    try {
      await api.delete(`/settings/pipeline-stages/${id}`);
      loadSettings();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to remove stage'));
    }
  };

  const handleDownloadBackup = async () => {
    setError('');
    try {
      const res = await api.get('/settings/backup', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `callflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setMessage('Database backup downloaded.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Backup export failed'));
    }
  };

  const handleRestoreBackup = async (file: File) => {
    setError('');
    setMessage('');
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await api.post('/settings/restore', json);
      setMessage(`Database restored: ${JSON.stringify(res.data.data.restored)}`);
      loadSettings();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Invalid backup file or restore failed'));
    }
  };

  return (
    <div className="max-w-5xl space-y-6">
      {message && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          <span>{message}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Phone Integration */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-brand-600 text-white flex items-center justify-center">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-base">Android Phone Integration</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {connectedDevice
                ? `Connected to ${connectedDevice.deviceName} · ${devices.length} paired device(s)`
                : `${devices.length} paired device(s) · Currently disconnected`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={`${API_BASE_URL}/devices/companion-apk`}
            download="CallFlow-Companion.apk"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Download className="w-4 h-4" />
            <span>Download Mobile App (.apk)</span>
          </a>
          <button
            onClick={openPairModal}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
          >
            <QrCode className="w-4 h-4" />
            <span>Open QR & Device Manager</span>
          </button>
        </div>
      </div>

      {/* General & Appearance Preferences */}
      <form
        onSubmit={handleSavePrefs}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-base">Application Preferences</h3>
          <button
            type="button"
            onClick={toggleDarkMode}
            className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
          >
            Theme: {darkMode ? 'Dark Mode' : 'Light Mode'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-semibold mb-1">Workspace / Team Name</label>
            <input
              disabled={!canEditSettings}
              value={prefs.companyName}
              onChange={(e) => setPrefs({ ...prefs, companyName: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">Default Country Code</label>
            <input
              disabled={!canEditSettings}
              value={prefs.defaultCountryCode}
              onChange={(e) => setPrefs({ ...prefs, defaultCountryCode: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">Follow-up Reminder Window (min)</label>
            <input
              disabled={!canEditSettings}
              type="number"
              min={1}
              max={120}
              value={prefs.followUpReminderMinutes}
              onChange={(e) => setPrefs({ ...prefs, followUpReminderMinutes: Number(e.target.value) || 15 })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">Auto-Dialer Disposition Popup Min Gap (sec)</label>
            <input
              disabled={!canEditSettings}
              type="number"
              min={0}
              max={600}
              value={prefs.autoDialerDispositionMinGapSec ?? 30}
              onChange={(e) =>
                setPrefs({ ...prefs, autoDialerDispositionMinGapSec: Math.max(0, Number(e.target.value) || 0) })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
            <span className="text-[10px] text-slate-400">Open popup when gap &gt; X sec (0 = always open)</span>
          </div>
        </div>

        {canEditSettings && (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPrefs}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingPrefs ? 'Saving...' : 'Save Preferences'}</span>
            </button>
          </div>
        )}
      </form>

      {/* Customizable Sales Pipeline Stages */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
        <div>
          <h3 className="font-bold text-base">Sales Pipeline Stages</h3>
          <p className="text-xs text-slate-500">
            Default flow: New Lead → Contacted → Interested → Follow-up → Converted / Lost. Add custom stages below.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {stages.map((st) => (
            <div
              key={st.id}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold"
            >
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: st.color }} />
              <span>{st.name}</span>
              {!st.isSystem && canEditSettings && (
                <button
                  onClick={() => handleDeleteStage(st.id)}
                  className="text-slate-400 hover:text-red-500 ml-1"
                  title="Remove custom stage"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>

        {canEditSettings && (
          <form onSubmit={handleAddStage} className="flex flex-wrap gap-2 pt-2">
            <input
              type="text"
              value={newStageName}
              onChange={(e) => setNewStageName(e.target.value)}
              placeholder="New custom stage name (e.g. Demo Scheduled)..."
              className="flex-1 min-w-[200px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
            <input
              type="color"
              value={newStageColor}
              onChange={(e) => setNewStageColor(e.target.value)}
              className="w-10 h-9 rounded-lg border border-slate-300 dark:border-slate-700 p-1 bg-white"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Stage</span>
            </button>
          </form>
        )}
      </div>

      {/* Call Recording Policy & Retention */}
      <form
        onSubmit={handleSaveRecordingPolicy}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
      >
        <div className="flex items-center gap-3">
          <FileAudio className="w-5 h-5 text-brand-600" />
          <div>
            <h3 className="font-bold text-base">Call Recording Policy &amp; Retention</h3>
            <p className="text-xs text-slate-500">
              Configure consent enforcement, encrypted retention window, and role download permissions. Only Admins can delete recordings.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEditSettings}
              checked={recordingPolicy.autoRecordEnabled}
              onChange={(e) => setRecordingPolicy({ ...recordingPolicy, autoRecordEnabled: e.target.checked })}
            />
            <span className="font-medium">Enable Call Recording Sync When Supported</span>
          </label>

          <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEditSettings}
              checked={recordingPolicy.requireParticipantConsent}
              onChange={(e) =>
                setRecordingPolicy({ ...recordingPolicy, requireParticipantConsent: e.target.checked })
              }
            />
            <span className="font-medium">Require Participant Consent Before Saving</span>
          </label>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800">
            <label className="block font-semibold mb-1">Retention Period (Days)</label>
            <input
              type="number"
              min={1}
              max={3650}
              disabled={!canEditSettings}
              value={recordingPolicy.retentionDays}
              onChange={(e) =>
                setRecordingPolicy({ ...recordingPolicy, retentionDays: Number(e.target.value) || 90 })
              }
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>

          <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEditSettings}
              checked={recordingPolicy.allowManagerDownload}
              onChange={(e) => setRecordingPolicy({ ...recordingPolicy, allowManagerDownload: e.target.checked })}
            />
            <span className="font-medium">Allow Manager Download</span>
          </label>

          <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              disabled={!canEditSettings}
              checked={recordingPolicy.allowSalespersonDownload}
              onChange={(e) =>
                setRecordingPolicy({ ...recordingPolicy, allowSalespersonDownload: e.target.checked })
              }
            />
            <span className="font-medium">Allow Salesperson Download</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={handlePurgeExpired}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-300 dark:border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-semibold hover:bg-amber-50 dark:hover:bg-amber-500/10"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Run Retention Cleanup Now</span>
            </button>
          ) : (
            <span className="text-[11px] text-slate-400">
              {isAdmin ? 'Super Admin privilege required for retention cleanup & policy changes.' : ''}
            </span>
          )}

          {isSuperAdmin && (
            <button
              type="submit"
              disabled={savingPolicy}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingPolicy ? 'Saving Policy...' : 'Save Recording Policy'}</span>
            </button>
          )}
        </div>
      </form>

      {/* Database Backup & Restore */}
      {isSuperAdmin && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3">
            <Database className="w-5 h-5 text-brand-600" />
            <div>
              <h3 className="font-bold text-base">PostgreSQL Backup & Restore</h3>
              <p className="text-xs text-slate-500">
                Export all leads, call logs, dispositions, follow-ups, courses, and pipeline settings as JSON, or restore from a backup file.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              onClick={handleDownloadBackup}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
            >
              <Download className="w-4 h-4" />
              <span>Download Full Backup (.json)</span>
            </button>

            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
              <Upload className="w-4 h-4" />
              <span>Restore from Backup (.json)</span>
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleRestoreBackup(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  PhoneCall,
  Smartphone,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { usePhone } from '../context/PhoneContext';

const OUTCOMES = [
  { value: 'INTERESTED', label: 'Interested', nextStatus: 'INTERESTED' },
  { value: 'FOLLOW_UP_REQUIRED', label: 'Follow-up Required', nextStatus: 'FOLLOW_UP' },
  { value: 'CALLBACK_REQUESTED', label: 'Callback Requested', nextStatus: 'FOLLOW_UP' },
  { value: 'NO_ANSWER', label: 'No Answer', nextStatus: 'CONTACTED' },
  { value: 'BUSY', label: 'Busy', nextStatus: 'CONTACTED' },
  { value: 'SWITCHED_OFF', label: 'Switched Off', nextStatus: 'UNREACHABLE' },
  { value: 'NOT_INTERESTED', label: 'Not Interested', nextStatus: 'LOST' },
  { value: 'WRONG_NUMBER', label: 'Wrong Number', nextStatus: 'LOST' },
  { value: 'CONVERTED', label: 'Converted', nextStatus: 'CONVERTED' },
  { value: 'OTHER', label: 'Other', nextStatus: 'CONTACTED' },
] as const;

const CALL_STEPS = ['INITIATED', 'DIALER_OPENED', 'RINGING', 'ANSWERED', 'COMPLETED'];

interface LeadDetailBrief {
  status?: string;
  city?: string | null;
  notes?: string | null;
  lastCallOutcome?: string | null;
  callCount?: number;
  course?: { name: string } | null;
  source?: { name: string } | null;
}

export function CallDispositionModal() {
  const { activeCall, clearActiveCall, callError, clearCallError, openPairModal } = usePhone();

  const [outcome, setOutcome] = useState<string>('INTERESTED');
  const [notes, setNotes] = useState('');
  const [followUpAt, setFollowUpAt] = useState('');
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('MEDIUM');
  const [manualDuration, setManualDuration] = useState('0');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [leadInfo, setLeadInfo] = useState<LeadDetailBrief | null>(null);

  useEffect(() => {
    setOutcome('INTERESTED');
    setNotes('');
    setFollowUpAt('');
    setPriority('MEDIUM');
    setManualDuration('0');
    setSaveError('');
    setLeadInfo(null);

    if (!activeCall?.leadId) return;
    let cancelled = false;
    api
      .get(`/leads/${activeCall.leadId}`)
      .then((res) => {
        if (!cancelled) {
          setLeadInfo(res.data.data ?? null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeCall?.callLogId, activeCall?.leadId]);

  if (!activeCall && !callError) return null;

  const handleSaveDisposition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCall) return;
    setSaveError('');
    setSaving(true);

    try {
      await api.post(`/calls/${activeCall.callLogId}/disposition`, {
        outcome,
        notes: notes.trim() || undefined,
        followUpScheduledAt: followUpAt ? new Date(followUpAt).toISOString() : null,
        followUpPriority: priority,
        ...(activeCall.dataSource !== 'ANDROID_CALL_LOG'
          ? { durationSeconds: Number(manualDuration) || 0 }
          : {}),
      });
      setNotes('');
      setFollowUpAt('');
      setManualDuration('0');
      clearActiveCall();
      window.dispatchEvent(new CustomEvent('callflow:call-updated'));
    } catch (err) {
      setSaveError(getApiErrorMessage(err, 'Failed to save call disposition'));
    } finally {
      setSaving(false);
    }
  };

  if (callError && !activeCall) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base">Android Phone Disconnected</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Cannot send number directly to your phone dialer right now.
                </p>
              </div>
            </div>
            <button onClick={clearCallError} className="text-slate-400 hover:text-slate-600">
              <X className="w-5 h-5" />
            </button>
          </div>
          <p className="text-sm text-slate-700 dark:text-slate-300">{callError}</p>
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={clearCallError}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium"
            >
              Close
            </button>
            <button
              onClick={() => {
                clearCallError();
                openPairModal();
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold"
            >
              <Smartphone className="w-4 h-4" />
              <span>Pair / Reconnect Phone</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!activeCall) return null;

  const currentStepIdx = CALL_STEPS.indexOf(activeCall.state);
  const selectedOutcomeMeta = OUTCOMES.find((o) => o.value === outcome);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-xl max-h-[92vh] overflow-y-auto shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
              <PhoneCall className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">{activeCall.leadName}</h3>
              <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {activeCall.phoneNumber}
                {activeCall.deviceName ? ` · via ${activeCall.deviceName}` : ' · Manual Offline Call'}
              </div>
            </div>
          </div>
          <button
            onClick={clearActiveCall}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            title="Close without saving disposition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Live Call State Progress */}
        <div className="px-6 py-4 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold">
              Call State:{' '}
              <span className="text-brand-600 dark:text-indigo-400">{activeCall.state}</span>
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
              Source: {activeCall.dataSource}
            </span>
          </div>

          <div className="grid grid-cols-5 gap-1.5">
            {CALL_STEPS.map((st, idx) => {
              const reached = currentStepIdx >= idx;
              return (
                <div key={st} className="text-center">
                  <div
                    className={`h-1.5 rounded-full mb-1 ${
                      reached ? 'bg-emerald-500' : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  />
                  <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                    {st.replace('_', ' ')}
                  </span>
                </div>
              );
            })}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {activeCall.state === 'INITIATED' || activeCall.state === 'DIALER_OPENED'
              ? 'Number sent to your Android dialer. Save the outcome below once finished.'
              : activeCall.dataSource === 'ANDROID_CALL_LOG'
                ? `Verified from Android Call Log (${activeCall.durationSeconds}s).`
                : 'Save the call disposition below to update the lead pipeline.'}
          </p>

          {leadInfo && (
            <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                <span>
                  Course: <strong>{leadInfo.course?.name ?? '—'}</strong>
                </span>
                <span>
                  Source: <strong>{leadInfo.source?.name ?? '—'}</strong>
                </span>
                <span>
                  Status: <strong>{leadInfo.status ?? '—'}</strong>
                </span>
                {leadInfo.lastCallOutcome && (
                  <span>
                    Prev Outcome: <strong>{leadInfo.lastCallOutcome.replace(/_/g, ' ')}</strong>
                  </span>
                )}
              </div>
              {leadInfo.notes && (
                <p className="text-slate-500 dark:text-slate-400 line-clamp-2">Notes: {leadInfo.notes}</p>
              )}
            </div>
          )}
        </div>

        {/* Disposition Form */}
        <form onSubmit={handleSaveDisposition} className="p-6 space-y-4">
          {saveError && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-500/10 text-xs text-red-700 dark:text-red-300">
              {saveError}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Call Outcome
              </label>
              {selectedOutcomeMeta && (
                <span className="text-[11px] text-slate-500">
                  Lead status → <strong>{selectedOutcomeMeta.nextStatus}</strong>
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {OUTCOMES.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setOutcome(opt.value)}
                  className={`px-3 py-2 rounded-xl border text-xs font-semibold text-left transition-colors ${
                    outcome === opt.value
                      ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-indigo-300'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Call Notes
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Summarize what the customer said, objections, course preference..."
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                <CalendarClock className="w-3.5 h-3.5" />
                <span>Schedule Follow-up (Optional)</span>
              </label>
              <input
                type="datetime-local"
                value={followUpAt}
                onChange={(e) => setFollowUpAt(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                {activeCall.dataSource === 'ANDROID_CALL_LOG' ? 'Synced Duration' : 'Duration (sec)'}
              </label>
              {activeCall.dataSource === 'ANDROID_CALL_LOG' ? (
                <div className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-sm font-mono font-bold text-emerald-700 dark:text-emerald-300">
                  {activeCall.durationSeconds}s (Phone Log)
                </div>
              ) : (
                <input
                  type="number"
                  min={0}
                  value={manualDuration}
                  onChange={(e) => setManualDuration(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              )}
            </div>
          </div>

          {followUpAt && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Follow-up Priority
              </label>
              <div className="flex gap-2">
                {(['LOW', 'MEDIUM', 'HIGH'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPriority(p)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                      priority === p
                        ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={clearActiveCall}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium"
            >
              Skip for Now
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold shadow-sm"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{saving ? 'Saving...' : 'Save Call Disposition'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

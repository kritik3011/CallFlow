import { useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  Clock,
  PhoneCall,
  Plus,
  Tag as TagIcon,
  User,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { usePhone } from '../context/PhoneContext';
import { useAuth } from '../context/AuthContext';
import { RecordingPlayer } from './RecordingPlayer';
import {
  CallRecordingItem,
  RECORDING_STATUS_BADGE,
  formatAudioClock,
  formatFileSize,
} from '../utils/recordingHelpers';

interface LeadDetailDrawerProps {
  leadId: string | null;
  onClose: () => void;
  onUpdated: () => void;
}

interface Catalogs {
  courses: Array<{ id: string; name: string }>;
  sources: Array<{ id: string; name: string }>;
  stages: Array<{ id: string; key: string; name: string; color: string }>;
  users: Array<{ id: string; name: string; role: string }>;
  tags: Array<{ id: string; name: string; color: string }>;
}

const LEAD_STATUSES = ['NEW', 'CONTACTED', 'INTERESTED', 'FOLLOW_UP', 'UNREACHABLE', 'CONVERTED', 'LOST'];

export function LeadDetailDrawer({ leadId, onClose, onUpdated }: LeadDetailDrawerProps) {
  const { user } = useAuth();
  const { startCall, connectedDevice, openPairModal } = usePhone();

  const [lead, setLead] = useState<any>(null);
  const [recordings, setRecordings] = useState<CallRecordingItem[]>([]);
  const [catalogs, setCatalogs] = useState<Catalogs | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<'TIMELINE' | 'CALLS' | 'RECORDINGS' | 'FOLLOWUPS'>('TIMELINE');

  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState('NEW');
  const [stageId, setStageId] = useState('');
  const [assignedToId, setAssignedToId] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [newTagName, setNewTagName] = useState('');

  const loadData = async () => {
    if (!leadId) return;
    setLoading(true);
    setError('');
    try {
      const [leadRes, catRes, recRes] = await Promise.all([
        api.get(`/leads/${leadId}`),
        api.get('/leads/catalogs'),
        api.get(`/leads/${leadId}/recordings`).catch(() => ({ data: { data: [] } })),
      ]);
      const l = leadRes.data.data;
      setLead(l);
      setCatalogs(catRes.data.data);
      setRecordings(recRes.data.data ?? []);
      setNotes(l.notes ?? '');
      setStatus(l.status);
      setStageId(l.pipelineStageId ?? '');
      setAssignedToId(l.assignedToId ?? '');
      setSelectedTagIds((l.tags ?? []).map((t: any) => t.tag.id));
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load lead details'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (leadId) loadData();
  }, [leadId]);

  useEffect(() => {
    const handler = () => {
      if (leadId) loadData();
    };
    window.addEventListener('callflow:call-updated', handler);
    window.addEventListener('callflow:recording-updated', handler);
    return () => {
      window.removeEventListener('callflow:call-updated', handler);
      window.removeEventListener('callflow:recording-updated', handler);
    };
  }, [leadId]);

  if (!leadId) return null;

  const handleSaveChanges = async () => {
    setSaving(true);
    setError('');
    try {
      await api.patch(`/leads/${leadId}`, {
        notes,
        status,
        pipelineStageId: stageId || null,
        ...(user?.role === 'ADMIN' || user?.role === 'MANAGER' || user?.role === 'CEO'
          ? { assignedToId: assignedToId || null }
          : {}),
        tagIds: selectedTagIds,
      });
      await loadData();
      onUpdated();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to save changes'));
    } finally {
      setSaving(false);
    }
  };

  const handleAddTag = async () => {
    const name = newTagName.trim();
    if (!name) return;
    try {
      const res = await api.post('/leads/tags', { name });
      const created = res.data.data;
      setNewTagName('');
      if (catalogs) {
        const exists = catalogs.tags.some((t) => t.id === created.id);
        if (!exists) setCatalogs({ ...catalogs, tags: [...catalogs.tags, created] });
      }
      if (!selectedTagIds.includes(created.id)) {
        setSelectedTagIds([...selectedTagIds, created.id]);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not create tag'));
    }
  };

  const toggleTag = (id: string) => {
    setSelectedTagIds((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]));
  };

  return (
    <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-sm flex justify-end">
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full overflow-y-auto shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between sticky top-0 bg-white dark:bg-slate-900 z-10">
          <div className="min-w-0">
            <h3 className="font-bold text-lg truncate">{lead?.name ?? 'Loading lead...'}</h3>
            {lead && (
              <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {lead.normalizedPhone} {lead.email ? `· ${lead.email}` : ''} {lead.city ? `· ${lead.city}` : ''}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {lead && (
              <>
                <button
                  onClick={() =>
                    startCall({
                      leadId: lead.id,
                      leadName: lead.name,
                      phoneNumber: lead.normalizedPhone,
                      mode: connectedDevice ? 'ANDROID' : 'MANUAL',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm"
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>{connectedDevice ? 'Call via Phone' : 'Log Manual Call'}</span>
                </button>
                {!connectedDevice && (
                  <button
                    onClick={openPairModal}
                    className="px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-semibold"
                  >
                    Connect Phone
                  </button>
                )}
              </>
            )}
            <button
              onClick={onClose}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {loading && !lead ? (
          <div className="p-10 text-center text-sm text-slate-500">Loading lead profile...</div>
        ) : error ? (
          <div className="m-6 p-4 rounded-xl bg-red-50 dark:bg-red-500/10 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        ) : lead ? (
          <div className="p-6 space-y-6 flex-1">
            {/* Lead Info & Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Lead Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  {LEAD_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Pipeline Stage
                </label>
                <select
                  value={stageId}
                  onChange={(e) => setStageId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  <option value="">— Unassigned Stage —</option>
                  {catalogs?.stages.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Course / Source
                </label>
                <div className="text-sm font-medium py-1.5">
                  {lead.course?.name ?? '—'} · {lead.source?.name ?? '—'}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                  Assigned Salesperson
                </label>
                {user?.role === 'ADMIN' || user?.role === 'MANAGER' || user?.role === 'CEO' ? (
                  <select
                    value={assignedToId}
                    onChange={(e) => setAssignedToId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    <option value="">Unassigned</option>
                    {catalogs?.users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="text-sm font-medium py-1.5 flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    <span>{lead.assignedTo?.name ?? 'Unassigned'}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Tags */}
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase text-slate-500 mb-2">
                <TagIcon className="w-3.5 h-3.5" />
                <span>Custom Tags</span>
              </div>
              <div className="flex flex-wrap gap-2 mb-2">
                {catalogs?.tags.map((tag) => {
                  const active = selectedTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.id)}
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                        active
                          ? 'bg-brand-600 text-white border-brand-600'
                          : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {tag.name}
                    </button>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  placeholder="Create custom tag (e.g. Hot, Weekend Batch)..."
                  className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
                <button
                  type="button"
                  onClick={handleAddTag}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Tag</span>
                </button>
              </div>
            </div>

            {/* Notes + Save */}
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1.5">Lead Notes</label>
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <div className="flex justify-end mt-2">
                <button
                  onClick={handleSaveChanges}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving...' : 'Save Lead Updates'}</span>
                </button>
              </div>
            </div>

            {/* Tabs */}
            <div>
              <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 mb-4">
                {(['TIMELINE', 'CALLS', 'RECORDINGS', 'FOLLOWUPS'] as const).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
                      activeTab === tab
                        ? 'border-brand-600 text-brand-600 dark:text-indigo-400'
                        : 'border-transparent text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {tab === 'TIMELINE'
                      ? `Activity (${lead.activities?.length ?? 0})`
                      : tab === 'CALLS'
                        ? `Call Logs (${lead.callLogs?.length ?? 0})`
                        : tab === 'RECORDINGS'
                          ? `Call Recordings (${recordings.length})`
                          : `Follow-ups (${lead.followUps?.length ?? 0})`}
                  </button>
                ))}
              </div>

              {activeTab === 'TIMELINE' && (
                <div className="space-y-3">
                  {(lead.activities ?? []).length === 0 ? (
                    <div className="text-xs text-slate-500 py-4">No activities recorded yet.</div>
                  ) : (
                    lead.activities.map((a: any) => (
                      <div
                        key={a.id}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold">{a.title}</span>
                          <span className="text-[11px] text-slate-400">
                            {new Date(a.createdAt).toLocaleString()}
                          </span>
                        </div>
                        {a.description && (
                          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{a.description}</p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'CALLS' && (
                <div className="space-y-3">
                  {(lead.callLogs ?? []).length === 0 ? (
                    <div className="text-xs text-slate-500 py-4">No calls recorded yet.</div>
                  ) : (
                    lead.callLogs.map((c: any) => (
                      <div
                        key={c.id}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">{c.outcome || c.state}</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800">
                              {c.dataSource}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-400 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> {c.durationSeconds}s · {new Date(c.startedAt).toLocaleString()}
                          </span>
                        </div>
                        {c.notes && <p className="text-xs text-slate-600 dark:text-slate-300">{c.notes}</p>}
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'RECORDINGS' && (
                <div className="space-y-4">
                  {recordings.length === 0 ? (
                    <div className="text-xs text-slate-500 py-4">
                      No call recordings saved for this lead yet.
                    </div>
                  ) : (
                    recordings.map((rec) => {
                      const disp = rec.callLog.disposition;
                      const nextFollowUp = disp?.followUpScheduledAt || lead.nextFollowUpAt;
                      return (
                        <div
                          key={rec.id}
                          className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  RECORDING_STATUS_BADGE[rec.recordingStatus]
                                }`}
                              >
                                {rec.recordingStatus}
                              </span>
                              <span className="font-semibold">{rec.callLog.direction}</span>
                              {rec.salesperson?.name && (
                                <span className="text-slate-500">by {rec.salesperson.name}</span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 flex items-center gap-2">
                              <span>{formatAudioClock(rec.duration)}</span>
                              <span>·</span>
                              <span>{formatFileSize(rec.fileSize)}</span>
                              <span>·</span>
                              <span>{new Date(rec.createdAt).toLocaleString()}</span>
                            </div>
                          </div>

                          {rec.isPlayable ? (
                            <RecordingPlayer
                              recordingId={rec.id}
                              streamToken={rec.streamToken}
                              expectedDuration={rec.duration}
                              fileName={rec.fileName}
                              canDownload={rec.canDownload}
                              compact
                            />
                          ) : (
                            rec.capabilityNote && (
                              <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 rounded-lg">
                                {rec.capabilityNote}
                              </div>
                            )
                          )}

                          {/* Linked Call Disposition & Follow-up Context */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs">
                            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                              <div className="text-[10px] uppercase font-bold text-slate-400">Call Disposition</div>
                              <div className="font-semibold mt-0.5">
                                {disp ? disp.outcome.replace(/_/g, ' ') : rec.callLog.outcome || 'Pending disposition'}
                              </div>
                              {(disp?.notes || rec.callLog.notes) && (
                                <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                                  {disp?.notes || rec.callLog.notes}
                                </p>
                              )}
                            </div>
                            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                              <div className="text-[10px] uppercase font-bold text-slate-400">Follow-up Info</div>
                              <div className="font-medium mt-0.5">
                                {nextFollowUp
                                  ? `Scheduled: ${new Date(nextFollowUp).toLocaleString()}`
                                  : 'No follow-up scheduled'}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Consent: {rec.consentObtained ? `Verified (${rec.consentMethod || 'Yes'})` : 'Not recorded'}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {activeTab === 'FOLLOWUPS' && (
                <div className="space-y-3">
                  {(lead.followUps ?? []).length === 0 ? (
                    <div className="text-xs text-slate-500 py-4">No follow-ups scheduled yet.</div>
                  ) : (
                    lead.followUps.map((f: any) => (
                      <div
                        key={f.id}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between"
                      >
                        <div>
                          <div className="text-xs font-semibold flex items-center gap-1.5">
                            <CalendarClock className="w-3.5 h-3.5 text-cyan-600" />
                            <span>{new Date(f.scheduledAt).toLocaleString()}</span>
                          </div>
                          {f.notes && <p className="text-xs text-slate-500 mt-1">{f.notes}</p>}
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800">
                          {f.status}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

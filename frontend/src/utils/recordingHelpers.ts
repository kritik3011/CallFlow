import { API_BASE_URL } from '../api/client';

export type RecordingStatusType =
  | 'RECORDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'
  | 'NOT_SUPPORTED'
  | 'CONSENT_REQUIRED'
  | 'UNAVAILABLE';

export interface CallRecordingItem {
  id: string;
  callLogId: string;
  leadId?: string | null;
  salespersonId?: string | null;
  deviceId?: string | null;
  fileName?: string | null;
  fileSize: number;
  duration: number;
  mimeType?: string | null;
  sha256?: string | null;
  sampleRate?: number | null;
  codec?: string | null;
  channelInfo?: string | null;
  capabilityNote?: string | null;
  recordingStatus: RecordingStatusType;
  consentObtained: boolean;
  consentMethod?: string | null;
  consentRecordedAt?: string | null;
  recordingStartedAt?: string | null;
  recordingEndedAt?: string | null;
  retentionExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
  isPlayable: boolean;
  streamToken?: string | null;
  canDownload: boolean;
  canDelete: boolean;
  callLog: {
    id: string;
    phoneNumber: string;
    normalizedPhone: string;
    direction: 'INCOMING' | 'OUTGOING';
    state: string;
    dataSource: string;
    startedAt: string;
    endedAt?: string | null;
    durationSeconds: number;
    outcome?: string | null;
    notes?: string | null;
    disposition?: {
      id: string;
      outcome: string;
      notes?: string | null;
      followUpScheduledAt?: string | null;
      previousLeadStatus?: string | null;
      newLeadStatus?: string | null;
      createdAt: string;
    } | null;
  };
  lead?: {
    id: string;
    name: string;
    normalizedPhone: string;
    status: string;
    nextFollowUpAt?: string | null;
    course?: { id: string; name: string } | null;
    followUps?: Array<{
      id: string;
      scheduledAt: string;
      status: string;
      priority: string;
      notes?: string | null;
    }>;
  } | null;
  salesperson?: {
    id: string;
    name: string;
    email: string;
    role: string;
  } | null;
  device?: {
    id: string;
    deviceName: string;
    androidVersion?: string | null;
  } | null;
}

export const RECORDING_STATUS_OPTIONS: RecordingStatusType[] = [
  'COMPLETED',
  'RECORDING',
  'PROCESSING',
  'FAILED',
  'NOT_SUPPORTED',
  'CONSENT_REQUIRED',
  'UNAVAILABLE',
];

export const RECORDING_STATUS_BADGE: Record<RecordingStatusType, string> = {
  COMPLETED: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  RECORDING: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  PROCESSING: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
  FAILED: 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300',
  NOT_SUPPORTED: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  CONSENT_REQUIRED: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
  UNAVAILABLE: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
};

export function formatAudioClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildRecordingPlayUrl(recordingId: string, streamToken: string): string {
  return `${API_BASE_URL}/recordings/${recordingId}/play?streamToken=${encodeURIComponent(streamToken)}`;
}

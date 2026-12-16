import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api } from '../api/client';
import { downloadApiFile } from '../utils/download';
import { buildRecordingPlayUrl, formatAudioClock } from '../utils/recordingHelpers';

interface RecordingPlayerProps {
  recordingId: string;
  streamToken?: string | null;
  expectedDuration?: number;
  fileName?: string | null;
  canDownload?: boolean;
  compact?: boolean;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;

export function RecordingPlayer({
  recordingId,
  streamToken,
  expectedDuration = 0,
  fileName,
  canDownload = false,
  compact = false,
}: RecordingPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(expectedDuration);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [blobSrc, setBlobSrc] = useState<string | null>(null);
  const [triedBlobFallback, setTriedBlobFallback] = useState(false);

  const rawStreamUrl = streamToken ? buildRecordingPlayUrl(recordingId, streamToken) : '';
  const srcUrl = blobSrc || rawStreamUrl;

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(expectedDuration);
    setError('');
    setTriedBlobFallback(false);
    setBlobSrc((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [recordingId, streamToken, expectedDuration]);

  useEffect(() => {
    return () => {
      if (blobSrc) URL.revokeObjectURL(blobSrc);
    };
  }, [blobSrc]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = muted ? 0 : volume;
  }, [volume, muted]);

  if (!srcUrl) {
    return (
      <div className="text-xs text-slate-500 dark:text-slate-400 italic">
        Audio stream unavailable for this recording status.
      </div>
    );
  }

  const fetchAuthenticatedBlobAndPlay = async (): Promise<boolean> => {
    if (triedBlobFallback) return false;
    setTriedBlobFallback(true);
    try {
      setIsBuffering(true);
      const resp = await api.get(`/recordings/${recordingId}/play`, { responseType: 'blob' });
      const nextUrl = URL.createObjectURL(resp.data as Blob);
      setBlobSrc((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      // Give React one tick to bind the blob URL to <audio> before calling play()
      await new Promise((r) => window.setTimeout(r, 60));
      const el = audioRef.current;
      if (el) {
        await el.play();
        setIsPlaying(true);
        setError('');
        return true;
      }
      return false;
    } catch (err: any) {
      let msg = 'Unable to play this call recording.';
      try {
        const blobErr = err?.response?.data;
        if (blobErr instanceof Blob) {
          const parsed = JSON.parse(await blobErr.text());
          if (parsed?.error?.message) msg = parsed.error.message;
        } else if (err?.response?.data?.error?.message) {
          msg = err.response.data.error.message;
        }
      } catch {
        // ignore JSON parse errors
      }
      setError(msg);
      return false;
    } finally {
      setIsBuffering(false);
    }
  };

  const togglePlayPause = async () => {
    const el = audioRef.current;
    if (!el) return;
    setError('');
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
      return;
    }
    try {
      setIsBuffering(true);
      await el.play();
      setIsPlaying(true);
    } catch {
      const recovered = await fetchAuthenticatedBlobAndPlay();
      if (!recovered) {
        setIsPlaying(false);
      }
    } finally {
      setIsBuffering(false);
    }
  };

  const handleSeek = (nextSec: number) => {
    const el = audioRef.current;
    if (!el) return;
    const maxDur = duration || el.duration || 0;
    const clamped = Math.max(0, Math.min(nextSec, maxDur > 0 ? maxDur : nextSec));
    el.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const handleDownload = async () => {
    if (!canDownload) return;
    setDownloading(true);
    setError('');
    try {
      await downloadApiFile(`/recordings/${recordingId}/download`, fileName || `recording-${recordingId}.m4a`);
    } catch {
      setError('Download failed or is restricted by policy.');
    } finally {
      setDownloading(false);
    }
  };

  const effectiveDuration = duration > 0 ? duration : expectedDuration;

  return (
    <div
      className={`rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/90 dark:bg-slate-800/60 ${
        compact ? 'p-3 space-y-2' : 'p-4 space-y-3'
      }`}
    >
      <audio
        ref={audioRef}
        src={srcUrl}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onWaiting={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onEnded={() => setIsPlaying(false)}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
        onError={() => {
          setIsPlaying(false);
          if (!triedBlobFallback) {
            void fetchAuthenticatedBlobAndPlay();
            return;
          }
          setIsBuffering(false);
          setError('Audio format unsupported by browser or recording file unavailable.');
        }}
      />

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={togglePlayPause}
          aria-label={isPlaying ? 'Pause recording' : 'Play recording'}
          className="w-9 h-9 rounded-full bg-brand-600 hover:bg-brand-700 text-white flex items-center justify-center shrink-0 shadow-sm transition-colors"
        >
          {isBuffering ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : isPlaying ? (
            <Pause className="w-4 h-4" />
          ) : (
            <Play className="w-4 h-4 ml-0.5" />
          )}
        </button>

        <button
          type="button"
          onClick={() => handleSeek(currentTime - 10)}
          title="Seek backward 10s"
          className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 text-[11px] font-semibold inline-flex items-center gap-0.5"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>10s</span>
        </button>

        <button
          type="button"
          onClick={() => handleSeek(currentTime + 10)}
          title="Seek forward 10s"
          className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 text-[11px] font-semibold inline-flex items-center gap-0.5"
        >
          <span>10s</span>
          <RotateCw className="w-3.5 h-3.5" />
        </button>

        <div className="flex-1 min-w-[140px] flex items-center gap-2">
          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 w-11 text-right">
            {formatAudioClock(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={effectiveDuration > 0 ? effectiveDuration : 100}
            step={0.1}
            value={Math.min(currentTime, effectiveDuration > 0 ? effectiveDuration : currentTime)}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => handleSeek(Number(e.target.value))}
            aria-label="Seek audio position"
            className="flex-1 accent-brand-600 cursor-pointer h-1.5 rounded-lg"
          />
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 w-11">
            {formatAudioClock(effectiveDuration)}
          </span>
        </div>

        {/* Volume */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolume(v);
              if (v > 0 && muted) setMuted(false);
            }}
            aria-label="Volume"
            className="w-16 accent-brand-600 cursor-pointer h-1.5"
          />
        </div>

        {/* Playback Speed */}
        <select
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          aria-label="Playback speed"
          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold"
        >
          {SPEED_OPTIONS.map((sp) => (
            <option key={sp} value={sp}>
              {sp}x
            </option>
          ))}
        </select>

        {canDownload && (
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            title="Download recording"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-200/70 dark:hover:bg-slate-700"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloading ? '...' : 'Save'}</span>
          </button>
        )}
      </div>

      {error && <div className="text-[11px] text-rose-600 dark:text-rose-400">{error}</div>}
    </div>
  );
}

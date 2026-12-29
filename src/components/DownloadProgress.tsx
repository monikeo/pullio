import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppState } from '../store/useAppStore';
import { DownloadCloud, XCircle, AlertTriangle, CheckCircle2, RefreshCw, Download, ArrowLeft, Pause, Play, ChevronUp, ChevronDown, AudioLines, Archive, Loader2, Info } from 'lucide-react';
import ShowInFolder from './ShowInFolder';
import Thumb from './Thumb';
import type { DownloadState } from '../types';
import { getMediaErrorGuidance } from '../lib/mediaErrors';
import { DOWNLOAD_STAGE_LABELS } from '../lib/downloads';
import { startFileDownload } from '../lib/browser';
import { desktop } from '../lib/desktop';
import { useGradualList } from '../lib/useGradualList';

type TransferFilter = 'all' | 'active' | 'paused' | 'failed' | 'completed';
type QueueAction = 'pause' | 'resume' | 'up' | 'down';

const STATUS_ORDER: Record<string, number> = { downloading: 0, queued: 1, paused: 2, failed: 3, completed: 4 };
const PROCESSING_STAGES = ['extracting', 'merging', 'converting', 'finalizing'];

interface TransferCardProps {
  job: DownloadState;
  isLastInQueue: boolean;
  isSelectedForZip: boolean;
  /** Any queue change is running, so the queue buttons wait. */
  isLocked: boolean;
  runningAction: QueueAction | null;
  onQueueAction: (jobId: string, action: QueueAction) => void;
  onSelectForZip: (jobId: string, selected: boolean) => void;
  onEnhance: (job: DownloadState) => void;
  onRetry: (jobId: string) => void;
  onRemove: (jobId: string) => void;
}

/** One transfer. Memoized, so a progress message redraws only the card it belongs to. */
const TransferCard = memo(function TransferCard({ job, isLastInQueue, isSelectedForZip, isLocked, runningAction, onQueueAction, onSelectForZip, onEnhance, onRetry, onRemove }: TransferCardProps) {
  const isQueued = job.status === 'queued';
  const isPaused = job.status === 'paused';
  const isFailed = job.status === 'failed';
  const isCompleted = job.status === 'completed';
  const isRunning = !isQueued && !isPaused && !isFailed && !isCompleted;
  const isProcessing = PROCESSING_STAGES.includes(job.stage || '');
  const title = job.title || 'Untitled media';
  const statusLabel = isPaused
    ? 'Paused'
    : isQueued
      ? `Queued${job.queuePosition ? ` · #${job.queuePosition}` : ''}`
      : isFailed ? 'Failed' : isCompleted ? 'Completed' : DOWNLOAD_STAGE_LABELS[job.stage || 'downloading'];
  const percent = Math.max(0, Math.min(100, job.stageProgress ?? job.progress ?? 0));
  const removeLabel = isCompleted || isFailed ? 'Remove from list' : 'Cancel download';

  return (
    <li className="transfer-card glass-card p-4 sm:p-5 relative flex flex-col justify-between min-h-[165px]">
      <div className="flex gap-3.5 min-w-0 flex-1">
        {job.thumbnail && (
          <div className="size-16 rounded-[8px] overflow-hidden bg-black/40 shrink-0 relative border border-white/10">
            <Thumb src={job.thumbnail} className="w-full h-full object-cover opacity-80" fallback={null} />
            <div className={`absolute inset-0 flex items-center justify-center ${isFailed ? 'bg-red-950/80 text-red-400' : isCompleted ? 'bg-green-950/80 text-green-400' : isPaused ? 'bg-amber-950/80 text-amber-300' : 'bg-black/40 text-[var(--accent-ink)]'}`}>
              {isFailed ? <AlertTriangle className="size-5" /> : isCompleted ? <CheckCircle2 className="size-5" /> : isPaused ? <Pause className="size-5" /> : <DownloadCloud className={`size-5 ${isRunning ? 'animate-bounce' : ''}`} />}
            </div>
          </div>
        )}

        <div className="min-w-0 flex-1">
          <h3 className="font-bold text-xs sm:text-sm text-white truncate leading-snug pr-9" title={title}>{title}</h3>
          <p className="text-[10px] text-gray-400 leading-relaxed mt-1 break-words pr-6">{job.format || 'Best available'}</p>
          <p className={`text-xs mt-1 font-medium ${isFailed ? 'text-red-300' : isCompleted ? 'text-green-400' : isPaused ? 'text-amber-300' : 'text-[var(--accent-ink)]'}`}>
            {statusLabel}{isRunning && !isProcessing && job.stageProgress !== undefined ? ` · ${Math.round(job.stageProgress)}%` : ''}
          </p>
          {job.recoveryMessage && !isCompleted && !isFailed && <p className="text-[10px] text-neutral-400 leading-relaxed mt-1">{job.recoveryMessage}</p>}

          {isRunning && (
            <button type="button" onClick={() => onQueueAction(job.jobId, 'pause')} disabled={isLocked} aria-label={`Pause ${title}`}
              className="mt-2 inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg border border-white/10 bg-white/5 text-xs text-neutral-200 hover:bg-white/10 disabled:opacity-50 cursor-pointer">
              <Pause className="size-3.5" />{runningAction === 'pause' ? 'Pausing…' : 'Pause'}
            </button>
          )}

          {isQueued && typeof job.queuePosition === 'number' && (
            <div className="mt-2 flex items-center gap-1">
              <button type="button" onClick={() => onQueueAction(job.jobId, 'up')} disabled={isLocked || job.queuePosition <= 1} title="Move earlier in the queue" aria-label={`Move ${title} earlier in queue`}
                className="size-11 flex items-center justify-center rounded-[6px] border border-white/10 bg-white/5 text-gray-300 hover:text-white disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"><ChevronUp className="size-3.5" /></button>
              <button type="button" onClick={() => onQueueAction(job.jobId, 'down')} disabled={isLocked || isLastInQueue} title="Move later in the queue" aria-label={`Move ${title} later in queue`}
                className="size-11 flex items-center justify-center rounded-[6px] border border-white/10 bg-white/5 text-gray-300 hover:text-white disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"><ChevronDown className="size-3.5" /></button>
              <button type="button" onClick={() => onQueueAction(job.jobId, 'pause')} disabled={isLocked} aria-label={`Pause ${title}`}
                className="ml-1 inline-flex items-center gap-1.5 min-h-11 rounded-[6px] border border-white/10 bg-white/5 px-3 text-xs text-neutral-200 hover:bg-white/10 disabled:opacity-50 cursor-pointer"><Pause className="size-3.5" /> Pause</button>
            </div>
          )}

          {isPaused && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] text-amber-300 font-mono">Not using a download slot</span>
              <button type="button" onClick={() => onQueueAction(job.jobId, 'resume')} disabled={isLocked} aria-label={`Resume ${title}`}
                className="inline-flex items-center gap-1.5 min-h-11 rounded-[6px] border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-3 text-xs font-bold text-white hover:bg-[var(--accent)]/20 disabled:opacity-50 cursor-pointer">
                <Play className="size-3.5" /> {runningAction === 'resume' ? 'Resuming…' : 'Resume'}
              </button>
            </div>
          )}

          {isFailed && job.error && (
            <div className="mt-1.5 bg-red-950/20 border border-red-500/10 p-2 rounded-[6px] break-words">
              <p className="text-[11px] text-red-300 leading-relaxed font-medium">{job.error}</p>
              <p className="text-[11px] text-red-200/80 leading-relaxed mt-1">{getMediaErrorGuidance(job.error)}</p>
            </div>
          )}
        </div>

        <button type="button" onClick={() => onRemove(job.jobId)} title={removeLabel} aria-label={`${removeLabel}: ${title}`}
          className="absolute top-1 right-1 size-9 flex items-center justify-center text-neutral-400 hover:text-red-400 transition-colors cursor-pointer">
          <XCircle className="size-4" />
        </button>
      </div>

      {isCompleted && (
        <div className="mt-3 pt-2 border-t border-white/5 flex items-center justify-between gap-2 flex-wrap">
          <label className="text-xs min-h-11 text-green-400 flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={isSelectedForZip} aria-label={`Include ${title} in ZIP`} className="size-4 accent-[var(--accent)]" onChange={(event) => onSelectForZip(job.jobId, event.currentTarget.checked)} />
            Ready · select for ZIP
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => onEnhance(job)} className="px-3 py-2 rounded-[6px] bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-200 text-xs font-bold flex items-center gap-1.5 min-h-[36px] cursor-pointer">
              <AudioLines className="size-3.5 text-[var(--accent-ink)]" /> Enhance audio
            </button>
            {desktop
              ? <ShowInFolder id={job.jobId} name={title} className="touch-target px-3.5 py-2 rounded-[6px] font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 btn-accent min-h-[36px] cursor-pointer" />
              : <a href={`/api/files/${job.jobId}`} download className="touch-target px-3.5 py-2 rounded-[6px] font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 btn-accent min-h-[36px]">
                <Download className="size-3.5" /> Save File
              </a>}
          </div>
        </div>
      )}

      {isFailed && (
        <div className="mt-3 pt-2 border-t border-white/5 flex items-center justify-end">
          <button type="button" onClick={() => onRetry(job.jobId)} aria-label={`Retry ${title}`}
            className="px-3 py-1.5 rounded-[6px] bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/30 font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer min-h-[36px]">
            <RefreshCw className="size-3.5" /> Retry
          </button>
        </div>
      )}

      {(isRunning || isQueued) && (
        <div className="w-full mt-4 flex flex-col gap-2">
          <div role="progressbar" aria-label={`${title}: ${statusLabel}`} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={isQueued || isProcessing ? undefined : Math.round(percent)} aria-valuetext={statusLabel}
            className="w-full h-1.5 bg-white/5 border border-white/5 rounded-full overflow-hidden relative">
            {isProcessing && isRunning
              ? <div className="h-full w-full bg-[var(--accent)]/10 animate-shimmer" />
              : isRunning && <div className="progress-fill h-full w-full rounded-full" style={{ transform: `translateX(${percent - 100}%)` }} />}
          </div>
          <div className="flex flex-wrap justify-between gap-2 font-mono text-[10px] text-gray-400">
            <span>{isQueued ? 'Waiting for a free download slot' : isProcessing ? 'Working on your file…' : `${job.bytesDownloaded || '0.0 MB'} / ${job.fileSize || 'Unknown'} · ${job.speed}`}</span>
            {isRunning && !isProcessing && <span>ETA: {job.eta}</span>}
          </div>
        </div>
      )}
    </li>
  );
});

export default function DownloadProgress() {
  const { activeJobs, removeJob, clearCompletedJobs, setActiveTab, retryJob, pauseJob, resumeJob, reorderQueuedJob, setAudioStudioSource,
    queueRecoveryError, recoverDownloads, downloadNotice, duplicateJobId, downloadAnotherCopy, dismissDownloadNotice } = useAppState(
    'activeJobs', 'removeJob', 'clearCompletedJobs', 'setActiveTab', 'retryJob', 'pauseJob', 'resumeJob', 'reorderQueuedJob', 'setAudioStudioSource',
    'queueRecoveryError', 'recoverDownloads', 'downloadNotice', 'duplicateJobId', 'downloadAnotherCopy', 'dismissDownloadNotice');
  const [filter, setFilter] = useState<TransferFilter>('all');
  const [isRetryingFailed, setIsRetryingFailed] = useState(false);
  /** The queue change that is running now. One at a time, because each answer carries the new order. */
  const [running, setRunning] = useState<{ id: string; action: QueueAction | null } | null>(null);
  const isBusy = useRef(false);
  const [queueActionError, setQueueActionError] = useState<string | null>(null);
  const [isPreparingZip, setIsPreparingZip] = useState(false);
  const [zipSelection, setZipSelection] = useState<Set<string>>(() => new Set());

  const jobsList = useMemo(() => Object.values(activeJobs).sort((a, b) => {
    const statusOrder = (STATUS_ORDER[a.status] ?? 5) - (STATUS_ORDER[b.status] ?? 5);
    if (statusOrder !== 0) return statusOrder;
    if (a.status === 'queued' && b.status === 'queued') return (a.queuePosition ?? Number.MAX_SAFE_INTEGER) - (b.queuePosition ?? Number.MAX_SAFE_INTEGER);
    return 0;
  }), [activeJobs]);
  const completedJobs = jobsList.filter(j => j.status === 'completed');
  const selectedCompleted = completedJobs.filter(job => zipSelection.has(job.jobId));
  const archiveJobs = selectedCompleted.length ? selectedCompleted : completedJobs;
  const failedJobs = jobsList.filter(j => j.status === 'failed');
  const pausedCount = jobsList.filter(j => j.status === 'paused').length;
  const queuedCount = jobsList.filter(j => j.status === 'queued').length;
  const activeCount = jobsList.filter(j => j.status === 'downloading' || j.status === 'queued').length;
  const visibleJobs = filter === 'all' ? jobsList : jobsList.filter((job) => filter === 'active' ? job.status === 'downloading' || job.status === 'queued' : job.status === filter);
  const shownJobs = useGradualList(visibleJobs);

  // Downloads started in another window or on another device appear when this tab opens.
  useEffect(() => { void recoverDownloads(); }, [recoverDownloads]);

  // Tell screen-reader users when a transfer ends. Sighted users see the card change.
  const lastStatuses = useRef<Record<string, string>>({});
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    for (const job of jobsList) {
      const before = lastStatuses.current[job.jobId];
      if (before && before !== job.status && (job.status === 'completed' || job.status === 'failed')) {
        setAnnouncement(`${job.title || 'Transfer'} ${job.status === 'completed' ? 'is ready to save' : 'failed'}.`);
      }
      lastStatuses.current[job.jobId] = job.status;
    }
  }, [jobsList]);

  const retryFailedJobs = async () => {
    if (isRetryingFailed || failedJobs.length === 0) return;
    setIsRetryingFailed(true);
    try {
      // Re-queue one at a time to avoid launching a burst of extractor processes.
      for (const job of failedJobs) await retryJob(job.jobId);
    } finally {
      setIsRetryingFailed(false);
    }
  };

  const runExclusive = useCallback(async (id: string, action: QueueAction | null, work: () => Promise<unknown>, fallback: string) => {
    if (isBusy.current) return;
    isBusy.current = true;
    setRunning({ id, action });
    setQueueActionError(null);
    try {
      await work();
    } catch (error) {
      setQueueActionError(error instanceof Error ? error.message : fallback);
    } finally {
      isBusy.current = false;
      setRunning(null);
    }
  }, []);

  const handleQueueAction = useCallback((jobId: string, action: QueueAction) => {
    void runExclusive(jobId, action, () => action === 'pause' ? pauseJob(jobId) : action === 'resume' ? resumeJob(jobId) : reorderQueuedJob(jobId, action), 'Could not update the queue. Please try again.');
  }, [runExclusive, pauseJob, resumeJob, reorderQueuedJob]);
  const handleSelectForZip = useCallback((jobId: string, selected: boolean) => {
    setZipSelection(current => { const next = new Set(current); if (selected) next.add(jobId); else next.delete(jobId); return next; });
  }, []);
  const handleEnhance = useCallback((job: DownloadState) => setAudioStudioSource({ kind: 'download', id: job.jobId, name: job.title || 'Downloaded audio' }), [setAudioStudioSource]);
  const handleRetry = useCallback((jobId: string) => { void retryJob(jobId); }, [retryJob]);
  const handleRemove = useCallback((jobId: string) => { void removeJob(jobId); }, [removeJob]);

  const handleDownloadAllCompleted = async () => {
    if (isPreparingZip) return;
    setIsPreparingZip(true); setQueueActionError(null);
    try {
      const response = await fetch('/api/downloads/archive', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30_000), body: JSON.stringify({ jobIds: archiveJobs.map(job => job.jobId) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not prepare the ZIP. Please try again.');
      if (typeof data.downloadUrl !== 'string' || !/^\/api\/downloads\/archive\/[a-f0-9-]+$/i.test(data.downloadUrl)) throw new Error('The server returned an invalid ZIP link.');
      startFileDownload(data.downloadUrl);
    } catch (error) { setQueueActionError(error instanceof Error ? error.message : 'Could not save these downloads as ZIP.'); }
    finally { setIsPreparingZip(false); }
  };

  if (jobsList.length === 0 && !queueRecoveryError && !downloadNotice) {
    return (
      <div className="w-full max-w-4xl mx-auto mt-8 text-center p-8 sm:p-12 glass-panel">
        <div className="size-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center mx-auto text-gray-400 mb-3">
          <DownloadCloud className="size-6" />
        </div>
        <h2 className="text-sm font-bold text-gray-300">No Active Transfers</h2>
        <p className="text-xs text-gray-400 mt-1 max-w-xs mx-auto">
          Downloads appear here with live progress as soon as you start one.
        </p>
        <button
          onClick={() => setActiveTab('downloader')}
          className="mt-4 px-4 py-2.5 bg-white/10 hover:bg-white/15 text-white text-xs font-bold uppercase tracking-wider rounded-[8px] transition-all cursor-pointer inline-flex items-center gap-1.5 min-h-[40px]"
        >
          <ArrowLeft className="size-3.5" /> Back to Downloader
        </button>
      </div>
    );
  }

  return (
    <div className="w-full max-w-4xl mx-auto mt-6 flex flex-col gap-4 px-2 sm:px-0">
      <p className="sr-only" role="status">{announcement}</p>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
        <h2 className="text-xs font-bold uppercase tracking-widest text-neutral-400 flex items-center gap-2">
          <DownloadCloud className="size-4 text-[var(--accent-ink)]" />
          <span>Transfers ({jobsList.length}) {activeCount > 0 && `· ${activeCount} Active or Queued`}</span>
        </h2>

        <div className="flex items-center gap-2 flex-wrap">
          {failedJobs.length > 0 && (
            <button
              onClick={retryFailedJobs}
              disabled={isRetryingFailed}
              className="text-xs px-3 py-2 rounded-[6px] bg-red-500/15 hover:bg-red-500/25 text-red-200 border border-red-500/25 font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50 min-h-[36px]"
            >
              <RefreshCw className={`size-3.5 ${isRetryingFailed ? 'animate-spin' : ''}`} />
              {isRetryingFailed ? 'Retrying…' : `Retry Failed (${failedJobs.length})`}
            </button>
          )}

          {completedJobs.length > 0 && (
            <button
              onClick={() => void handleDownloadAllCompleted()}
              disabled={isPreparingZip}
              className="text-xs px-3 py-2 rounded-[6px] font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer btn-accent shadow-sm min-h-[36px] disabled:opacity-60"
            >
              {isPreparingZip ? <Loader2 className="size-3.5 animate-spin" /> : <Archive className="size-3.5" />}
              {isPreparingZip ? 'Preparing ZIP…' : `${selectedCompleted.length ? 'Save selected ZIP' : 'Save all as ZIP'} (${archiveJobs.length})`}
            </button>
          )}

          <button
            onClick={() => setActiveTab('downloader')}
            className="text-xs text-gray-400 hover:text-white transition-colors flex items-center gap-1.5 cursor-pointer font-medium px-2.5 py-1.5 min-h-[36px]"
          >
            <ArrowLeft className="size-3.5" /> New Download
          </button>
        </div>
      </div>
      {selectedCompleted.length > 0 && <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
        <span>{selectedCompleted.length} selected for ZIP</span><button className="min-h-11 px-2 text-[var(--accent-ink)] cursor-pointer" onClick={() => setZipSelection(new Set())}>Clear selection</button>
      </div>}

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter transfers">
        {([
          ['all', 'All', jobsList.length],
          ['active', 'Active', activeCount],
          ['paused', 'Paused', pausedCount],
          ['failed', 'Failed', failedJobs.length],
          ['completed', 'Completed', completedJobs.length],
        ] as const).map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
            className={`px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider border transition-colors cursor-pointer min-h-[36px] ${filter === value ? 'bg-[var(--accent)]/15 border-[var(--accent)]/40 text-white' : 'bg-white/5 border-white/10 text-gray-400 hover:text-white'}`}
          >
            {label} <span>{count}</span>
          </button>
        ))}
      </div>

      {queueRecoveryError && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-xs text-amber-200">
        <AlertTriangle className="size-4 shrink-0" /><p className="min-w-0 flex-1">{queueRecoveryError}</p>
        <button onClick={() => void recoverDownloads()} className="min-h-11 px-2 underline cursor-pointer">Retry recovery</button>
      </div>}
      {downloadNotice && <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-white/5 p-3 text-xs text-neutral-300">
        <Info className="size-4 shrink-0 text-[var(--accent-ink)]" /><p className="min-w-0 flex-1 basis-52">{downloadNotice}</p>
        {duplicateJobId && <button disabled={Boolean(running)} onClick={() => void runExclusive(duplicateJobId, null, () => downloadAnotherCopy(duplicateJobId), 'Could not queue another copy.')}
          className="min-h-11 px-2 font-semibold text-[var(--accent-ink)] disabled:opacity-50 cursor-pointer">Download another copy</button>}
        <button onClick={dismissDownloadNotice} className="min-h-11 px-2 text-neutral-400 hover:text-white cursor-pointer">Dismiss</button>
      </div>}

      {queueActionError && (
        <div className="flex items-center justify-between gap-3 rounded-[8px] border border-red-500/20 bg-red-950/30 px-3 py-2 text-xs text-red-200" role="alert">
          <span className="min-w-0 break-words">{queueActionError}</span>
          <button type="button" onClick={() => setQueueActionError(null)} className="min-h-6 px-1 text-red-200/80 hover:text-white cursor-pointer">Dismiss</button>
        </div>
      )}

      {visibleJobs.length === 0 ? (
        <div className="glass-panel p-6 text-center text-xs text-gray-400">
          <p>No {filter === 'all' ? '' : `${filter} `}transfers to show.</p>
          {filter !== 'all' && <button onClick={() => setFilter('all')} className="mt-2 min-h-6 text-[var(--accent-ink)] hover:underline cursor-pointer">Show all transfers</button>}
        </div>
      ) : <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {shownJobs.map((job) => (
          <TransferCard
            key={job.jobId}
            job={job}
            isLastInQueue={(job.queuePosition ?? 0) >= queuedCount}
            isSelectedForZip={zipSelection.has(job.jobId)}
            isLocked={Boolean(running)}
            runningAction={running?.id === job.jobId ? running.action : null}
            onQueueAction={handleQueueAction}
            onSelectForZip={handleSelectForZip}
            onEnhance={handleEnhance}
            onRetry={handleRetry}
            onRemove={handleRemove}
          />
        ))}
      </ul>}

      {(failedJobs.length > 0 || completedJobs.length > 0) && (
        <div className="flex justify-end pt-2">
          <button
            disabled={Boolean(running)}
            onClick={() => void runExclusive('clear', null, clearCompletedJobs, 'Could not clear finished transfers.')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/5 text-gray-300 hover:text-white transition-colors cursor-pointer text-[11px] font-bold uppercase tracking-wider min-h-[36px] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className="size-3.5" /> Clear Finished
          </button>
        </div>
      )}
    </div>
  );
}

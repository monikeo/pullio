import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useAppState, useAppStore } from '../store/useAppStore';
import {
  Upload, FileVideo, FileAudio, Check, AlertCircle, Clock,
  Loader2, Download, Trash2, ArrowRight, Sparkles, Layers,
  Sliders, Music, Video, X, Play, Zap, RefreshCw,
  AudioLines
} from 'lucide-react';
import { cn } from '../lib/utils';
import { TargetMediaFormat, ConversionItem } from '../types';
import { validateMediaUpload, sanitizeFilename, sanitizeUrl } from '../lib/security';
import { newId, startFileDownload } from '../lib/browser';
import { desktop, fileIdOf } from '../lib/desktop';
import ShowInFolder from './ShowInFolder';

const VIDEO_FORMATS: { format: TargetMediaFormat; label: string; desc: string }[] = [
  { format: 'mp4', label: 'MP4', desc: 'Universal H.264 + AAC' },
  { format: 'mkv', label: 'MKV', desc: 'Matroska High Fidelity' },
  { format: 'webm', label: 'WEBM', desc: 'Modern Web / VP9' },
  { format: 'mov', label: 'MOV', desc: 'Apple QuickTime' },
  { format: 'avi', label: 'AVI', desc: 'Classic Audio Video' },
  { format: 'flv', label: 'FLV', desc: 'Flash Video Container' },
  { format: 'wmv', label: 'WMV', desc: 'Windows Media Video' },
  { format: 'gif', label: 'GIF', desc: 'Animated 15fps Loop' },
];

const AUDIO_FORMATS: { format: TargetMediaFormat; label: string; desc: string }[] = [
  { format: 'mp3', label: 'MP3', desc: 'Universal 320k Studio' },
  { format: 'wav', label: 'WAV', desc: 'Uncompressed Studio PCM' },
  { format: 'flac', label: 'FLAC', desc: 'Lossless Audio Master' },
  { format: 'aac', label: 'AAC', desc: 'Advanced Audio Coding' },
  { format: 'm4a', label: 'M4A', desc: 'Apple Lossy Container' },
  { format: 'ogg', label: 'OGG', desc: 'Vorbis Open Container' },
  { format: 'opus', label: 'OPUS', desc: 'Ultra-low Latency HD' },
];

const AUDIO_BITRATES = [
  { value: '320k', label: '320 kbps', hint: 'Studio High Fidelity' },
  { value: '256k', label: '256 kbps', hint: 'High Quality' },
  { value: '192k', label: '192 kbps', hint: 'Standard Balance' },
  { value: '128k', label: '128 kbps', hint: 'Compact Streaming' },
];

const VIDEO_RESOLUTIONS = [
  { value: 'original', label: 'Original', hint: 'Match Source Dimensions' },
  { value: '4320p', label: '4320p 8K', hint: 'Up to 7680 × 4320' },
  { value: '2160p', label: '2160p 4K', hint: 'Up to 3840 × 2160' },
  { value: '1440p', label: '1440p QHD', hint: 'Up to 2560 × 1440' },
  { value: '1080p', label: '1080p FHD', hint: '1920 × 1080' },
  { value: '720p', label: '720p HD', hint: '1280 × 720' },
  { value: '480p', label: '480p SD', hint: '854 × 480' },
  { value: '360p', label: '360p', hint: '640 × 360' },
];

const VIDEO_MODES = [
  { value: 'small', label: 'Smaller file', hint: 'Takes longer and uses the processor.' },
  { value: 'fast', label: 'Fast', hint: 'Uses the graphics chip if there is one. The file can be larger.' },
] as const;
const hasVideoModes = (format: TargetMediaFormat) => ['mp4', 'mov', 'mkv'].includes(format);
/** On a personal computer speed matters more than size. A server is shared, so there the smaller file stays the default. */
const DEFAULT_VIDEO_MODE = desktop ? 'fast' : 'small';

/** Uploads and conversion requests that are running. Kept outside the panel, so changing tabs does not lose them. */
const runningUploads = new Map<string, XMLHttpRequest>();
const startingItems = new Set<string>();

const findItem = (id: string) => useAppStore.getState().conversionQueue.find((item) => item.id === id);
const canStart = (item: ConversionItem | undefined) => Boolean(item && (item.status === 'idle' || item.status === 'failed') && !startingItems.has(item.id));

function uploadConversionFile(id: string, file: File, onProgress: (percent: number) => void): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const formData = new FormData();
    formData.append('files', file);

    const xhr = new XMLHttpRequest();
    runningUploads.set(id, xhr);
    xhr.open('POST', '/api/convert/upload');
    // Allow slow connections to upload large (up to 1 GB) files while still
    // surfacing a stalled connection instead of leaving the queue spinning forever.
    xhr.timeout = 60 * 60 * 1000;
    let shownPercent = 0;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
      if (percent !== shownPercent) { shownPercent = percent; onProgress(percent); }
    };
    xhr.onerror = () => reject(new Error('Upload connection failed. Check the server connection and retry.'));
    xhr.onabort = () => reject(new Error('Upload was cancelled.'));
    xhr.ontimeout = () => reject(new Error('Upload timed out. Check your connection and retry.'));
    xhr.onload = () => {
      let response: any;
      try {
        response = JSON.parse(xhr.responseText);
      } catch {
        reject(new Error('The upload server returned an invalid response.'));
        return;
      }
      const uploadId = response?.files?.[0]?.uploadId;
      if (xhr.status < 200 || xhr.status >= 300 || !uploadId) reject(new Error(response?.error || 'Failed to upload media file'));
      else resolve(uploadId);
    };
    xhr.send(formData);
  }).finally(() => runningUploads.delete(id));
}

/** Stop a conversion on the server and delete its uploaded and converted files. */
function discardOnServer(id: string, uploadId?: string) {
  const query = uploadId ? `?uploadId=${encodeURIComponent(uploadId)}` : '';
  void fetch(`/api/convert/${encodeURIComponent(id)}${query}`, { method: 'DELETE' }).catch(() => { /* The server removes old files by itself. */ });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

const detectType = (ext: string): 'video' | 'audio' | 'unknown' => {
  if (['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm4v', '3gp', 'ts', 'gif'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma', 'aiff'].includes(ext)) return 'audio';
  return 'unknown';
};

const LOSSLESS_FORMATS: TargetMediaFormat[] = ['wav', 'flac'];
const MAX_FILES_PER_PICK = 20;

export default function ConverterPanel() {
  const {
    conversionQueue,
    addConversionItems,
    updateConversionItem,
    removeConversionItem,
    clearConversionQueue,
    setBatchTargetFormat,
    ensureWebSocketConnected,
    subscribeConversionJobs,
    setAudioStudioSource
  } = useAppState('conversionQueue', 'addConversionItems', 'updateConversionItem', 'removeConversionItem', 'clearConversionQueue',
    'setBatchTargetFormat', 'ensureWebSocketConnected', 'subscribeConversionJobs', 'setAudioStudioSource');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [activeFormatTab, setActiveFormatTab] = useState<'video' | 'audio'>('audio');
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [isProcessingBatch, setIsProcessingBatch] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMessage(null), 3500);
  }, []);

  // Handle local file picking
  const handleFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;

    const newItems: ConversionItem[] = [];
    const errors: string[] = [];
    if (files.length > MAX_FILES_PER_PICK) errors.push(`Only the first ${MAX_FILES_PER_PICK} of ${files.length} files were added. Add the rest in another step.`);

    for (const file of Array.from(files).slice(0, MAX_FILES_PER_PICK)) {
      const validation = validateMediaUpload(file);
      if (!validation.valid) {
        errors.push(validation.error || `${file.name} is not a supported media file.`);
        continue;
      }

      const safeName = sanitizeFilename(file.name);
      const ext = safeName.includes('.') ? safeName.split('.').pop()!.toLowerCase() : '';
      const mediaType = detectType(ext);

      // Default target: extract MP3 from video; convert audio to MP3, or MP3 to WAV, so the
      // default is never a same-format "conversion".
      const defaultTarget: TargetMediaFormat = mediaType === 'audio' && ext === 'mp3' ? 'wav' : 'mp3';

      newItems.push({
        id: newId(),
        file,
        fileName: safeName,
        fileSize: file.size,
        fileSizeFormatted: formatBytes(file.size),
        sourceExt: ext || 'media',
        mediaType,
        options: {
          targetFormat: defaultTarget,
          qualityPreset: defaultTarget === 'wav' ? 'lossless' : '320k',
          audioBitrate: '320k',
          videoResolution: 'original',
        },
        status: 'idle',
        uploadProgress: 0,
        convertProgress: 0,
      });
    }

    setFileErrors(errors);
    if (newItems.length > 0) {
      addConversionItems(newItems);
      showToast(`Added ${newItems.length} file${newItems.length > 1 ? 's' : ''} to converter queue`);
    }
  }, [addConversionItems, showToast]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files) {
      handleFiles(e.dataTransfer.files);
    }
  };

  /** Upload one file if needed, then ask the server to convert it. Returns false when it failed or was removed. */
  const startConversion = async (id: string): Promise<boolean> => {
    if (!canStart(findItem(id))) return false;
    startingItems.add(id);
    ensureWebSocketConnected();
    let uploadId: string | undefined;
    try {
      const item = findItem(id)!;
      uploadId = item.uploadId;
      const convert = async () => {
        // Settings can change while the file uploads, so read them at the last moment.
        const { options, fileName } = findItem(id) || item;
        updateConversionItem(id, { uploadId, uploadProgress: 100, status: 'queued', convertProgress: 0, error: undefined });
        const response = await fetch('/api/convert/process', {
          method: 'POST',
          signal: AbortSignal.timeout(30_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: [{
              jobId: id,
              uploadId,
              originalName: fileName,
              targetFormat: options.targetFormat,
              qualityPreset: options.qualityPreset,
              videoResolution: options.videoResolution,
              audioBitrate: options.audioBitrate,
              ...(hasVideoModes(options.targetFormat) ? { videoMode: options.videoMode || DEFAULT_VIDEO_MODE } : {}),
            }],
          }),
        });
        return { response, data: await response.json().catch(() => null) };
      };
      const upload = async () => {
        if (!item.file) throw new Error('The source file is no longer available. Add it again.');
        updateConversionItem(id, { status: 'uploading', uploadProgress: 0, error: undefined });
        uploadId = await uploadConversionFile(id, item.file, (uploadProgress) => updateConversionItem(id, { uploadProgress }));
      };

      if (!uploadId) await upload();
      if (!findItem(id)) { discardOnServer(id, uploadId); return false; }
      let result = await convert();
      // The server removes uploads after a day or when another entry of the same file is removed: send it once more.
      if (result.response.status === 404 && item.file && findItem(id)) { await upload(); result = await convert(); }
      if (!result.response.ok) throw new Error(result.data?.error || 'Failed to start media conversion');
      if (!Array.isArray(result.data?.jobs) || !result.data.jobs.some((job: any) => job?.jobId === id)) {
        throw new Error('The server did not confirm this conversion job. Please retry.');
      }
      if (!findItem(id)) { discardOnServer(id, uploadId); return false; }
      subscribeConversionJobs([id]);
      return true;
    } catch (err: unknown) {
      if (!findItem(id)) { if (uploadId) discardOnServer(id, uploadId); return false; }
      updateConversionItem(id, {
        status: 'failed',
        error: err instanceof Error && err.name === 'TimeoutError' ? 'The server took too long to start the conversion. Please retry.'
          : err instanceof TypeError ? 'The server cannot be reached. Check your connection and retry.'
            : err instanceof Error ? err.message : 'The conversion could not be started. Please retry.',
      });
      return false;
    } finally {
      startingItems.delete(id);
    }
  };

  // Convert everything that is waiting. Files upload one by one, and each starts converting as soon as it arrives.
  const handleConvertAll = async () => {
    const pendingIds = conversionQueue.filter(canStart).map((item) => item.id);
    if (pendingIds.length === 0) return;
    setIsProcessingBatch(true);
    let started = 0;
    for (const id of pendingIds) if (await startConversion(id)) started++;
    setIsProcessingBatch(false);
    showToast(started === pendingIds.length
      ? `Converting ${started} file${started === 1 ? '' : 's'}`
      : `Started ${started} of ${pendingIds.length}. Failed files show the reason and a Retry button.`);
  };

  /** Finished files keep their result. Converting again adds a second entry with its own settings. */
  const handleConvertAgain = (item: ConversionItem) => {
    const copy: ConversionItem = {
      ...item, id: newId(), status: 'idle', uploadProgress: 0, convertProgress: 0, speed: undefined, eta: undefined,
      error: undefined, convertedFileName: undefined, convertedFileSize: undefined, downloadUrl: undefined,
    };
    addConversionItems([copy]);
    setEditingItemId(copy.id);
    showToast('Added another copy. Choose its format, then press Convert.');
  };

  // Download all completed files
  const handleDownloadAll = () => {
    const completedItems = conversionQueue.filter((item) => item.status === 'completed' && item.downloadUrl);
    completedItems.forEach((item, index) => {
      setTimeout(() => startFileDownload(sanitizeUrl(item.downloadUrl), item.convertedFileName || ''), index * 350);
    });
    showToast(`Downloading ${completedItems.length} converted file${completedItems.length === 1 ? '' : 's'}...`);
  };

  const handleRemoveItem = (item: ConversionItem) => {
    removeConversionItem(item.id);
    runningUploads.get(item.id)?.abort();
    if (item.uploadId) discardOnServer(item.id, item.uploadId);
  };

  const handleClearQueue = () => {
    const items = useAppStore.getState().conversionQueue;
    clearConversionQueue();
    items.forEach((item) => {
      runningUploads.get(item.id)?.abort();
      if (item.uploadId) discardOnServer(item.id, item.uploadId);
    });
  };

  // Overall batch metrics
  const totalItems = conversionQueue.length;
  const completedCount = conversionQueue.filter((i) => i.status === 'completed').length;
  const convertingCount = conversionQueue.filter((i) => i.status === 'converting' || i.status === 'queued').length;
  const totalSizeFormatted = useMemo(() => {
    const sum = conversionQueue.reduce((acc, i) => acc + (i.fileSize || 0), 0);
    return formatBytes(sum);
  }, [conversionQueue]);

  const pendingCount = conversionQueue.filter((i) => i.status === 'idle' || i.status === 'failed').length;

  return (
    <div className="fade-in w-full max-w-5xl mx-auto flex flex-col gap-6 pt-2 pb-16">
      {/* ─── HERO HEADER ──────────────────────────────────────────────────────── */}
      <div className="text-center max-w-2xl mx-auto flex flex-col gap-2">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[11px] font-bold uppercase tracking-wider text-neutral-300 self-center">
          <Zap className="size-3.5 text-[var(--accent-ink)]" /> FFmpeg Media Transcoder Engine
        </div>
        <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white">
          Universal <span className="text-[var(--accent-ink)]">Media Converter</span>
        </h2>
        <p className="text-xs sm:text-sm text-neutral-400 max-w-lg mx-auto">
          Convert any video to MP4, MKV, GIF or extract high-fidelity MP3, WAV &amp; FLAC audio. Full batch support with customizable bitrates and resolutions.
        </p>
      </div>

      {/* ─── DRAG & DROP UPLOAD ZONE ────────────────────────────────────────── */}
      <label
        onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        className={cn(
          "drop-zone relative group cursor-pointer rounded-2xl border-2 border-dashed p-6 sm:p-10 transition-colors duration-300 text-center flex flex-col items-center justify-center gap-3 overflow-hidden",
          isDragOver
            ? "border-[var(--accent)] bg-[var(--accent)]/10"
            : "border-white/15 bg-white/[0.02] hover:border-white/30 hover:bg-white/[0.04]"
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          aria-label="Choose video or audio files to convert"
          accept="video/*,audio/*,.gif,.mp4,.mkv,.webm,.mov,.avi,.flv,.wmv,.m4v,.3gp,.ts,.mp3,.wav,.flac,.aac,.m4a,.ogg,.opus,.wma,.aiff"
          className="sr-only"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.currentTarget.value = '';
          }}
        />

        <span className="size-14 sm:size-16 rounded-2xl bg-[var(--accent)]/15 border border-[var(--accent)]/30 flex items-center justify-center text-[var(--accent-ink)] group-hover:scale-110 transition-transform duration-300 shadow-lg">
          <Upload className="size-7" />
        </span>

        <span className="flex flex-col gap-1">
          <span className="text-sm sm:text-base font-bold text-white tracking-wide">
            Click to upload or drag &amp; drop video &amp; audio files
          </span>
          <span className="text-xs text-neutral-400">
            Supports MP4, MKV, WEBM, MOV, AVI, MP3, WAV, FLAC, AAC, M4A, OGG &amp; more (up to 1 GB each)
          </span>
        </span>

        <span className="flex flex-wrap items-center justify-center gap-2 pt-2 text-[10px] font-mono uppercase tracking-wider text-neutral-400">
          {['Video to Video', 'Video to Audio', 'Audio to Audio', 'Multi-File Batch'].map((label) => (
            <span key={label} className="px-2 py-0.5 rounded bg-white/5 border border-white/5">{label}</span>
          ))}
        </span>
      </label>

      {fileErrors.length > 0 && (
        <div role="alert" className="p-3 rounded-xl bg-red-950/40 border border-red-500/30 flex items-start justify-between gap-3 text-xs text-red-300">
          <ul className="min-w-0 flex flex-col gap-1 break-words">{fileErrors.map((message, index) => <li key={index}>{message}</li>)}</ul>
          <button type="button" onClick={() => setFileErrors([])} aria-label="Dismiss messages" className="p-1.5 -m-1 rounded text-gray-300 hover:text-white cursor-pointer flex items-center justify-center shrink-0"><X className="size-4" /></button>
        </div>
      )}

      {/* ─── BATCH CONTROLS & QUEUE STATUS ──────────────────────────────────── */}
      {totalItems > 0 && (
        <div className="fade-in glass-panel p-4 sm:p-5 rounded-2xl flex flex-col gap-4">
          {/* Top Row: Metrics & Action Buttons */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div className="flex items-center gap-3">
              <div className="size-9 rounded-xl bg-white/10 flex items-center justify-center text-[var(--accent-ink)] font-bold">
                <Layers className="size-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  Batch Queue ({totalItems} {totalItems === 1 ? 'File' : 'Files'})
                  <span className="text-[11px] font-normal text-neutral-400 font-mono">
                    [{totalSizeFormatted}]
                  </span>
                </h3>
                <p className="text-[11px] text-neutral-400">
                  {completedCount} completed · {convertingCount} processing · {pendingCount} waiting to start
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {completedCount > 0 && (desktop ? (
                <ShowInFolder className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold uppercase tracking-wider transition-colors flex items-center justify-center gap-1.5 cursor-pointer border border-white/10 whitespace-nowrap" />
              ) : (
                <button
                  type="button"
                  onClick={handleDownloadAll}
                  className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold uppercase tracking-wider transition-colors flex items-center justify-center gap-1.5 cursor-pointer border border-white/10 whitespace-nowrap"
                >
                  <Download className="size-3.5 text-green-400" />
                  Download All ({completedCount})
                </button>
              ))}

              <button
                type="button"
                onClick={() => void handleConvertAll()}
                disabled={isProcessingBatch || pendingCount === 0}
                className="flex-1 sm:flex-none px-5 py-2 rounded-xl text-xs uppercase tracking-wider btn-accent flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-md whitespace-nowrap"
              >
                {isProcessingBatch ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <Sparkles className="size-3.5" />
                    Convert All
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleClearQueue}
                className="p-2 rounded-xl text-neutral-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer border border-transparent hover:border-red-500/20 flex items-center justify-center"
                title="Clear all queue items"
                aria-label="Clear all queue items"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          </div>

          {/* Batch Quick Format Applicator */}
          <div className="flex flex-col gap-2">
            <h4 className="text-[11px] uppercase font-bold tracking-wider text-neutral-400 flex items-center gap-1.5">
              <Sliders className="size-3 text-[var(--accent-ink)] shrink-0" /> 1-Click Apply Target Format to Entire Batch:
            </h4>
            {([['Audio', AUDIO_FORMATS], ['Video', VIDEO_FORMATS]] as const).map(([group, formats]) => (
              <div key={group} role="group" aria-label={`Apply one ${group.toLowerCase()} format to every waiting file`} className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] text-neutral-400 uppercase font-mono w-10">{group}:</span>
                {formats.map(({ format: fmt }) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => {
                      const quality = group === 'Audio' ? (LOSSLESS_FORMATS.includes(fmt) ? 'lossless' : '320k') : fmt === 'mp4' ? '1080p' : 'original';
                      setBatchTargetFormat(fmt, quality);
                      showToast(`Waiting files will become ${fmt.toUpperCase()}${quality === '1080p' ? ' (up to 1080p)' : ''}`);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/15 border border-white/10 text-xs font-mono font-bold uppercase tracking-wider text-neutral-300 hover:text-white transition-colors cursor-pointer"
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── QUEUE ITEM CARDS ───────────────────────────────────────────────── */}
      {totalItems > 0 && (
        <ul className="flex flex-col gap-3">
            {conversionQueue.map((item) => {
              const isAudio = item.mediaType === 'audio';
              const targetIsAudio = AUDIO_FORMATS.some((a) => a.format === item.options.targetFormat);
              const isLossless = LOSSLESS_FORMATS.includes(item.options.targetFormat);
              const isWaiting = item.status === 'idle' || item.status === 'failed';
              const isEditing = editingItemId === item.id && isWaiting;

              return (
                <li key={item.id} className="converter-row glass-card p-4 sm:p-5 rounded-2xl flex flex-col gap-3 relative">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    {/* Left: Media Icon & Title */}
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={cn(
                        "size-11 rounded-xl flex items-center justify-center shrink-0 border",
                        isAudio 
                          ? "bg-purple-950/40 border-purple-500/30 text-purple-300" 
                          : "bg-blue-950/40 border-blue-500/30 text-blue-300"
                      )}>
                        {isAudio ? <FileAudio className="size-5" /> : <FileVideo className="size-5" />}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-bold text-white truncate" title={item.fileName}>
                            {item.fileName}
                          </h3>
                          <span className="px-1.5 py-0.5 rounded text-[10px] uppercase font-mono font-bold bg-white/10 text-neutral-300 border border-white/5 shrink-0">
                            {item.sourceExt}
                          </span>
                        </div>
                        <p className="text-[11px] text-neutral-400 font-mono mt-0.5">
                          {item.fileSizeFormatted}
                          {item.convertedFileSize && (
                            <span className="text-green-400 ml-2 font-bold">
                              ➔ {item.convertedFileSize}
                            </span>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Right: Target Format Pipeline Indicator & Trigger */}
                    <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 self-stretch sm:self-center flex-wrap justify-end">
                      <div className="flex items-center gap-1.5 bg-black/40 border border-white/10 rounded-xl px-2.5 py-1.5">
                        <span className="text-[11px] font-mono font-bold text-neutral-400 uppercase">
                          {item.sourceExt}
                        </span>
                        <ArrowRight className="size-3.5 text-[var(--accent-ink)]" />
                        <span className="text-xs font-mono font-bold text-[var(--accent-ink)] uppercase">
                          {item.options.targetFormat}
                        </span>
                        <span className="text-[10px] text-neutral-400 font-mono">
                          ({isLossless ? 'lossless' : item.options.qualityPreset})
                        </span>
                      </div>

                      {/* Customize button */}
                      {item.options.targetFormat !== 'gif' && ['idle', 'failed', 'completed'].includes(item.status) && (item.file || item.uploadId || item.status === 'completed') && (
                        <button
                          type="button"
                          onClick={() => setAudioStudioSource(item.status === 'completed'
                            ? { kind: 'conversion', id: item.id, name: item.convertedFileName || item.fileName }
                            : item.uploadId ? { kind: 'upload', id: item.uploadId, name: item.fileName }
                            : { kind: 'local', file: item.file!, name: item.fileName })}
                          className="px-2.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 flex items-center gap-1.5 min-h-[36px] cursor-pointer"
                          title="Preview and enhance this file’s audio"
                        >
                          <AudioLines className="size-3.5 text-[var(--accent-ink)]" /> Enhance audio
                        </button>
                      )}
                      {item.status === 'completed' ? (
                        (item.file || item.uploadId) && <button
                          type="button"
                          onClick={() => handleConvertAgain(item)}
                          className="px-2.5 py-1.5 min-h-[36px] rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 hover:text-white transition-colors cursor-pointer flex items-center justify-center"
                          title="Convert this file to another format"
                          aria-label={`Convert ${item.fileName} to another format`}
                        >
                          <RefreshCw className="size-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveFormatTab(targetIsAudio ? 'audio' : 'video');
                            setEditingItemId(isEditing ? null : item.id);
                          }}
                          disabled={!isWaiting}
                          aria-expanded={isEditing}
                          className="px-2.5 py-1.5 min-h-[36px] rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 hover:text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center"
                          title="Customize format & options"
                          aria-label={`Customize format and quality for ${item.fileName}`}
                        >
                          <Sliders className="size-3.5" />
                        </button>
                      )}

                      {/* Action Button: Convert, Download, or Status */}
                      {item.status === 'completed' && item.downloadUrl ? desktop ? (
                        <ShowInFolder id={fileIdOf(item.downloadUrl)} name={item.convertedFileName || item.fileName}
                          className="touch-target px-3.5 py-1.5 min-h-[36px] rounded-xl bg-green-500/20 hover:bg-green-500/30 border border-green-500/40 text-green-300 text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 cursor-pointer shadow-md" />
                      ) : (
                        <a
                          href={sanitizeUrl(item.downloadUrl)}
                          download={sanitizeFilename(item.convertedFileName || 'media')}
                          className="touch-target px-3.5 py-1.5 min-h-[36px] rounded-xl bg-green-500/20 hover:bg-green-500/30 border border-green-500/40 text-green-300 text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 cursor-pointer shadow-md"
                        >
                          <Download className="size-3.5" />
                          Download
                        </a>
                      ) : item.status === 'converting' || item.status === 'uploading' ? (
                        <span className="px-3 py-1.5 min-h-[36px] rounded-xl bg-white/5 text-[var(--accent-ink)] text-xs font-bold uppercase font-mono flex items-center gap-1.5">
                          <Loader2 className="size-3.5 animate-spin" />
                          {item.status === 'uploading' ? `${item.uploadProgress}%` : `${item.convertProgress}%`}
                        </span>
                      ) : item.status === 'queued' ? (
                        <span className="px-3 py-1.5 min-h-[36px] rounded-xl bg-white/5 text-neutral-300 text-xs font-bold flex items-center gap-1.5">
                          <Clock className="size-3.5" /> Waiting
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void startConversion(item.id)}
                          aria-label={`Convert ${item.fileName}`}
                          className="px-3.5 py-1.5 min-h-[36px] rounded-xl text-xs uppercase tracking-wider btn-accent flex items-center gap-1.5 cursor-pointer shadow-md"
                        >
                          <Play className="size-3.5 fill-current" />
                          Convert
                        </button>
                      )}

                      {/* Delete */}
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(item)}
                        className="size-8 flex items-center justify-center text-neutral-400 hover:text-red-400 transition-colors cursor-pointer"
                        title={isWaiting || item.status === 'completed' ? 'Remove' : 'Cancel and remove'}
                        aria-label={`${isWaiting || item.status === 'completed' ? 'Remove' : 'Cancel and remove'} ${item.fileName}`}
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  </div>

                  {/* Inline Format & Quality Customizer Dropdown Panel */}
                    {isEditing && (
                      <div className="fade-in pt-3 border-t border-white/10 flex flex-col gap-3">
                        {/* Format Tabs (Video vs Audio) */}
                        <div className="flex items-center gap-2" role="group" aria-label="Kind of output">
                          {([['audio', 'Audio Formats', Music], ['video', 'Video Formats', Video]] as const).map(([value, label, Icon]) => (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={activeFormatTab === value}
                              onClick={() => setActiveFormatTab(value)}
                              className={cn(
                                "px-3 py-1 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1 cursor-pointer min-h-[30px]",
                                activeFormatTab === value ? "accent-fill" : "bg-white/5 text-neutral-400 hover:text-white"
                              )}
                            >
                              <Icon className="size-3" /> {label}
                            </button>
                          ))}
                        </div>

                        {/* Format Pill Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
                          {(activeFormatTab === 'audio' ? AUDIO_FORMATS : VIDEO_FORMATS).map((f) => {
                            const isSelected = item.options.targetFormat === f.format;
                            return (
                              <button
                                key={f.format}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => {
                                  const nextIsAudio = AUDIO_FORMATS.some((audioFormat) => audioFormat.format === f.format);
                                  const nextPreset = nextIsAudio
                                    ? (f.format === 'wav' || f.format === 'flac' ? 'lossless' : item.options.audioBitrate || '320k')
                                    : item.options.videoResolution || 'original';
                                  updateConversionItem(item.id, {
                                    options: {
                                      ...item.options,
                                      targetFormat: f.format,
                                      qualityPreset: nextPreset,
                                      audioBitrate: nextIsAudio ? (item.options.audioBitrate || '320k') : item.options.audioBitrate,
                                      videoResolution: nextIsAudio ? item.options.videoResolution : (item.options.videoResolution || 'original'),
                                    },
                                  });
                                }}
                                className={cn(
                                  "p-2 rounded-xl text-left border transition-all cursor-pointer",
                                  isSelected 
                                    ? "bg-[var(--accent)]/15 border-[var(--accent)] text-white" 
                                    : "bg-white/5 border-white/5 hover:border-white/15 text-neutral-300"
                                )}
                              >
                                <div className="text-xs font-bold uppercase font-mono flex items-center justify-between">
                                  {f.label}
                                  {isSelected && <Check className="size-3 text-[var(--accent-ink)]" />}
                                </div>
                                <div className="text-[10px] text-neutral-400 mt-0.5">
                                  {f.desc}
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        {/* Quality & Bitrate Options */}
                        <div className="pt-2 border-t border-white/5 flex flex-wrap items-center gap-3">
                          <span className="text-[11px] font-bold uppercase text-neutral-400 tracking-wider">
                            Quality Tuning:
                          </span>

                          {isLossless ? (
                            <span className="text-xs text-neutral-300">{item.options.targetFormat.toUpperCase()} keeps full quality, so there is no bitrate to choose.</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={targetIsAudio ? 'Audio bitrate' : 'Video resolution'}>
                              {(targetIsAudio ? AUDIO_BITRATES : VIDEO_RESOLUTIONS).map((option) => {
                                const isSelected = item.options.qualityPreset === option.value;
                                return (
                                  <button
                                    key={option.value}
                                    type="button"
                                    aria-pressed={isSelected}
                                    title={option.hint}
                                    onClick={() => updateConversionItem(item.id, {
                                      options: { ...item.options, qualityPreset: option.value, ...(targetIsAudio ? { audioBitrate: option.value } : { videoResolution: option.value }) },
                                    })}
                                    className={cn(
                                      "px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors cursor-pointer border",
                                      isSelected ? "accent-fill border-[var(--accent)]" : "bg-white/5 border-white/10 text-neutral-300 hover:text-white"
                                    )}
                                  >
                                    {option.label}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {hasVideoModes(item.options.targetFormat) && (
                            <div className="basis-full flex flex-wrap items-center gap-x-3 gap-y-1.5">
                              <span className="text-[11px] font-bold uppercase text-neutral-400 tracking-wider">Encoding:</span>
                              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Video encoding">
                                {VIDEO_MODES.map((mode) => {
                                  const isSelected = (item.options.videoMode || DEFAULT_VIDEO_MODE) === mode.value;
                                  return (
                                    <button
                                      key={mode.value}
                                      type="button"
                                      aria-pressed={isSelected}
                                      onClick={() => updateConversionItem(item.id, { options: { ...item.options, videoMode: mode.value } })}
                                      className={cn(
                                        "px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors cursor-pointer border",
                                        isSelected ? "accent-fill border-[var(--accent)]" : "bg-white/5 border-white/10 text-neutral-300 hover:text-white"
                                      )}
                                    >
                                      {mode.label}
                                    </button>
                                  );
                                })}
                              </div>
                              <span className="text-xs text-neutral-400">{VIDEO_MODES.find((mode) => mode.value === (item.options.videoMode || DEFAULT_VIDEO_MODE))!.hint}</span>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => setEditingItemId(null)}
                            className="ml-auto px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold uppercase cursor-pointer"
                          >
                            Done
                          </button>
                        </div>
                      </div>
                    )}

                  {/* Progress Bar (Active During Uploading or Converting) */}
                  {(item.status === 'converting' || item.status === 'uploading') && (
                    <div className="flex flex-col gap-1.5 pt-1">
                      <div
                        className="w-full bg-white/10 rounded-full h-1.5 overflow-hidden"
                        role="progressbar"
                        aria-label={`${item.status === 'uploading' ? 'Uploading' : 'Converting'} ${item.fileName}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={item.status === 'uploading' ? item.uploadProgress : item.convertProgress}
                      >
                        <div className="progress-fill h-full w-full rounded-full" style={{ transform: `translateX(${(item.status === 'uploading' ? item.uploadProgress : item.convertProgress) - 100}%)` }} />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-3 text-[11px] font-mono text-neutral-400">
                        <span>
                          {item.status === 'uploading' ? 'Uploading file to conversion engine...' : 'Transcoding media streams...'}
                        </span>
                        <span>
                          {item.speed && `Speed: ${item.speed} · `}
                          {item.eta && `ETA: ${item.eta} · `}
                          <strong className="text-[var(--accent-ink)]">
                            {item.status === 'uploading' ? `${item.uploadProgress}%` : `${item.convertProgress}%`}
                          </strong>
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Error Notification */}
                  {item.status === 'failed' && (
                    <div role="alert" className="p-2.5 rounded-xl bg-red-950/40 border border-red-500/30 flex items-start justify-between gap-2 text-xs text-red-300">
                      <div className="flex items-start gap-2 min-w-0">
                        <AlertCircle className="size-4 text-red-400 shrink-0" />
                        <span className="min-w-0 break-words">{item.error || 'Conversion encountered an error.'}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void startConversion(item.id)}
                        className="px-2.5 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-200 border border-red-500/30 text-[10px] font-bold uppercase tracking-wider shrink-0 cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
        </ul>
      )}

      {/* ─── TOAST NOTIFICATION ────────────────────────────────────────────── */}
      <div role="status" className="app-toast-region">
        {toastMessage && (
          <div className="app-toast">
            <Sparkles className="size-4 text-[var(--accent-ink)] shrink-0" />
            <span className="min-w-0 break-words">{toastMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
}

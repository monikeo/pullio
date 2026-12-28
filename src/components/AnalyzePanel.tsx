import React, { useCallback, useEffect, useState, useMemo } from 'react';
import { useAppState } from '../store/useAppStore';
import { formatDuration, cn, canEmbed } from '../lib/utils';
import {
  Download, MonitorPlay, Music, AlertCircle, CheckCircle2, ListVideo, Layers, Play, Eye,
  Sparkles, SlidersHorizontal, Image, Subtitles, Search, Zap, Loader2, X
} from 'lucide-react';

import VideoPreviewModal from './VideoPreviewModal';
import Thumb from './Thumb';
import type { Formats, PlaylistItem } from '../types';
import { getMediaErrorGuidance } from '../lib/mediaErrors';
import { pickPreferredFormat } from '../lib/formats';
import { describeQueueResult, openQueuedTransfers, queueItems, type QueueOptions } from '../lib/batch';
import { startFileDownload } from '../lib/browser';
import { useGradualList } from '../lib/useGradualList';

function formatFileSize(value?: number | string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  const bytes = Number(text);
  if (!Number.isFinite(bytes) || bytes < 0) {
    return /\b(?:bytes?|kb|kib|mb|mib|gb|gib)\b/i.test(text) ? text : null;
  }
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** unitIndex).toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function conciseQuality(quality: string): string {
  return quality.replace(/\s*·\s*(?:audio included|merge best audio|video only)$/i, '');
}

function formatHeight(format: Formats): number {
  if (format.height) return format.height;
  return Number(format.quality.match(/(?:^|\D)(\d{3,4})p\b/i)?.[1] || 0);
}

function videoOutputContainer(format: Formats, preferredContainer: string): string {
  if (['mp4', 'mkv', 'webm'].includes(preferredContainer)) return preferredContainer;
  const sourceContainer = String(format.ext || '').toLowerCase();
  return ['mp4', 'mkv', 'webm'].includes(sourceContainer) ? sourceContainer : 'mkv';
}

const PROVIDER_NAMES: Record<string, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  douyin: 'Douyin 抖音',
  facebook: 'Facebook',
  instagram: 'Instagram',
  bilibili: 'Bilibili 哔哩哔哩',
  twitter: 'X (Twitter)',
  reddit: 'Reddit',
  vimeo: 'Vimeo',
  pinterest: 'Pinterest',
  xiaohongshu: 'XiaoHongShu 小红书',
  soundcloud: 'SoundCloud',
  generic: 'Universal Web',
  unknown: 'Universal Media'
};

function formatProviderName(p: string): string {
  return PROVIDER_NAMES[p.toLowerCase()] || p.toUpperCase();
}

/** One choice in a quality list. */
function FormatOption({ selected, onSelect, title, badge, detail }: { selected: boolean; onSelect: () => void; title: string; badge?: string; detail: string }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "p-2.5 bg-white/5 rounded-[8px] border flex items-center justify-between transition-colors cursor-pointer text-left min-w-0",
        selected
          ? "border-[var(--accent)] shadow-[0_0_12px_rgba(var(--accent-rgb),0.2)] bg-[var(--accent)]/10 text-white"
          : "border-white/5 hover:border-white/10 text-neutral-300 hover:text-white"
      )}
    >
      <span className="min-w-0 pr-2">
        <span className="font-bold text-xs flex items-center gap-1.5 min-w-0">
          <span className="min-w-0 break-words">{title}</span>
          {badge && <span className="text-[10px] bg-red-500/20 text-red-300 px-1 rounded font-mono font-bold shrink-0">{badge}</span>}
        </span>
        <span className="text-[10px] text-gray-400 font-mono block break-words mt-0.5">{detail}</span>
      </span>
      <span aria-hidden="true" className={cn("size-3.5 rounded-full border flex items-center justify-center shrink-0", selected ? "border-[var(--accent)]" : "border-white/20")}>
        {selected && <span className="size-2 bg-[var(--accent)] rounded-full" />}
      </span>
    </button>
  );
}

function PanelError({ message, guidance, onDismiss }: { message: string; guidance?: string; onDismiss: () => void }) {
  return (
    <div role="alert" className="p-3 bg-red-950/40 border border-red-500/20 text-red-300 text-xs rounded-[8px] flex items-start justify-between gap-2">
      <div className="flex items-start gap-2 min-w-0 flex-1">
        <AlertCircle className="size-4 shrink-0" />
        <div className="min-w-0 break-words">
          <p>{message}</p>
          {guidance && <p className="text-[11px] text-red-200/80 mt-1 leading-relaxed">{guidance}</p>}
        </div>
      </div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss error" className="text-gray-300 hover:text-white p-1.5 -m-1 rounded cursor-pointer flex items-center justify-center shrink-0">
        <X className="size-4" />
      </button>
    </div>
  );
}

/** One playlist row. Memoized, so selecting one track does not redraw the hundreds around it. */
const TrackRow = React.memo(function TrackRow({ track, position, selected, detail, disabled, onToggle, onDownload }: {
  track: PlaylistItem; position: number; selected: boolean; detail: string; disabled: boolean;
  onToggle: (id: string) => void; onDownload: (track: PlaylistItem) => void;
}) {
  return (
    <li className={cn("track-row p-2.5 sm:p-3 bg-white/5 border rounded-[10px] flex items-center gap-2.5 sm:gap-3 hover:bg-white/[0.08] transition-colors", selected ? "border-[var(--accent)]/30 bg-white/[0.07]" : "border-white/5")}>
      <label className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 cursor-pointer">
        <input type="checkbox" checked={selected} onChange={() => onToggle(track.id)} aria-label={`Select ${track.title}`} className="size-5 cursor-pointer accent-[var(--accent)] shrink-0" />
        <span className="min-w-5 h-5 px-1 rounded-full bg-white/10 flex items-center justify-center text-[10px] font-mono font-bold text-gray-300 shrink-0">{position}</span>
        <span className="size-11 sm:size-12 rounded-[6px] overflow-hidden bg-black shrink-0 relative border border-white/5 flex items-center justify-center">
          <Thumb src={track.thumbnail} className="w-full h-full object-cover opacity-80" fallback={<Music className="size-4 text-neutral-400" />} />
          {track.duration > 0 && <span className="absolute bottom-0.5 right-0.5 bg-black/90 px-1 rounded text-[9px] font-mono text-gray-300">{formatDuration(track.duration)}</span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="font-bold text-xs sm:text-sm text-white line-clamp-2 break-words" title={track.title}>{track.title}</span>
          <span className="text-[10px] font-mono text-neutral-400 block truncate">{detail}{track.filesize ? ` · source ~${formatFileSize(track.filesize)}` : ''}</span>
        </span>
      </label>
      <button
        type="button"
        onClick={() => onDownload(track)}
        disabled={disabled}
        className="size-8 rounded-[8px] flex items-center justify-center shrink-0 btn-accent cursor-pointer disabled:opacity-50"
        aria-label={`Download ${track.title}`}
        title="Download this track"
      >
        <Download className="size-3.5" />
      </button>
    </li>
  );
});

export default function AnalyzePanel() {
  const { metadata, acceptDownloadResponse, preferences, setActiveTab } = useAppState('metadata', 'acceptDownloadResponse', 'preferences', 'setActiveTab');
  const [mode, setMode] = useState<'smart' | 'advanced'>('smart');
  const [selectedItag, setSelectedItag] = useState<string | number | null>(null);
  const [playlistDownloadType, setPlaylistDownloadType] = useState<'video' | 'audio'>('video');
  const [isQueueing, setIsQueueing] = useState(false);
  const [isQueueingPlaylist, setIsQueueingPlaylist] = useState(false);
  const [playlistQueueProgress, setPlaylistQueueProgress] = useState({ completed: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const closePreview = useCallback(() => setShowPreview(false), []);
  const [selectedTracks, setSelectedTracks] = useState<Record<string, boolean>>({});
  const [playlistQuality, setPlaylistQuality] = useState<string>('best');
  const [playlistAudioQuality, setPlaylistAudioQuality] = useState<string>('audio-320');
  const [playlistSearch, setPlaylistSearch] = useState('');
  const [selectedSubtitle, setSelectedSubtitle] = useState<string>('');
  const [subtitleFormat, setSubtitleFormat] = useState<'srt' | 'vtt'>('srt');
  const [isDownloadingSubtitle, setIsDownloadingSubtitle] = useState(false);
  const [subtitleError, setSubtitleError] = useState<string | null>(null);

  // Automatically select all playlist tracks when metadata loads
  useEffect(() => {
    if (metadata?.isPlaylist && metadata.playlistItems) {
      setSelectedTracks(Object.fromEntries(metadata.playlistItems.map(item => [item.id, true])));
    }
    setSelectedSubtitle('');
    setSubtitleError(null);
    setError(null);
    setNotice(null);
    setPlaylistSearch('');
  }, [metadata]);

  // Apply the default quality preference to single videos.
  useEffect(() => {
    if (metadata && !metadata.isPlaylist && metadata.formats?.length > 0) {
      setSelectedItag(pickPreferredFormat(metadata.formats, preferences?.defaultFormat)?.itag ?? metadata.formats[0].itag);
    }
  }, [metadata, preferences?.defaultFormat]);

  const handleSubtitleDownload = async () => {
    if (!metadata || !selectedSubtitle) return;
    const [kind, lang] = selectedSubtitle.split(/:(.*)/s);
    setIsDownloadingSubtitle(true);
    setSubtitleError(null);
    try {
      const params = new URLSearchParams({ url: metadata.url, lang, format: subtitleFormat, auto: kind === 'auto' ? '1' : '0', title: metadata.title.slice(0, 120) });
      const response = await fetch(`/api/subtitles?${params}`, { signal: AbortSignal.timeout(150_000) });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || 'The subtitle track could not be downloaded.');
      }
      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition') || '';
      const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      const fileName = encodedName ? decodeURIComponent(encodedName) : disposition.match(/filename="([^"]+)"/i)?.[1] || `subtitles.${lang}.${subtitleFormat}`;
      const objectUrl = URL.createObjectURL(blob);
      startFileDownload(objectUrl, fileName);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    } catch (err) {
      setSubtitleError(err instanceof Error && err.name === 'TimeoutError' ? 'The subtitle download timed out. Retry in a moment.' : err instanceof Error ? err.message : 'The subtitle track could not be downloaded.');
    } finally {
      setIsDownloadingSubtitle(false);
    }
  };

  // Playlist items that match the filter, with their position in the full list
  const filteredPlaylistItems = useMemo(() => {
    const items = (metadata?.playlistItems || []).map((track, index) => ({ track, position: index + 1 }));
    const q = playlistSearch.trim().toLowerCase();
    return q ? items.filter(({ track }) => track.title.toLowerCase().includes(q)) : items;
  }, [metadata?.playlistItems, playlistSearch]);

  const selectedPlaylistItems = useMemo(
    () => metadata?.playlistItems?.filter(item => selectedTracks[item.id]) || [],
    [metadata?.playlistItems, selectedTracks]
  );
  const selectedPlaylistDuration = selectedPlaylistItems.reduce((total, item) => total + (Number(item.duration) || 0), 0);
  const selectedPlaylistSize = useMemo(() => {
    const knownSizes = selectedPlaylistItems
      .map(item => Number(item.filesize))
      .filter(size => Number.isFinite(size) && size > 0);
    return {
      knownBytes: knownSizes.reduce((total, size) => total + size, 0),
      knownCount: knownSizes.length,
      unknownCount: selectedPlaylistItems.length - knownSizes.length,
    };
  }, [selectedPlaylistItems]);

  const toggleTrack = useCallback((trackId: string) => {
    setSelectedTracks(prev => ({ ...prev, [trackId]: !prev[trackId] }));
  }, []);

  const playlistOptions: QueueOptions = useMemo(() => playlistDownloadType === 'audio'
    ? { itag: playlistAudioQuality, type: 'audio', targetContainer: 'mp3' }
    : { itag: playlistQuality, type: 'video', targetContainer: ['mp4', 'mkv', 'webm'].includes(preferences.defaultContainer) ? preferences.defaultContainer : 'mkv' },
  [playlistDownloadType, playlistAudioQuality, playlistQuality, preferences.defaultContainer]);

  // One track from the list, with the quality chosen for the playlist. The list stays open for more picks.
  const downloadTrack = useCallback(async (track: PlaylistItem) => {
    setIsQueueing(true);
    setError(null);
    setNotice(null);
    const result = await queueItems([{ ...track, provider: metadata?.provider || 'generic' }], playlistOptions);
    if (result.failed.length) setError(`${track.title} could not be queued. ${result.firstError}`);
    else setNotice(result.duplicates ? `Already in your transfers: ${track.title}` : `Queued: ${track.title}`);
    setIsQueueing(false);
  }, [metadata?.provider, playlistOptions]);

  const shownPlaylistItems = useGradualList(filteredPlaylistItems);

  if (!metadata) return null;

  const selectAllTracks = () => {
    if (!metadata.playlistItems) return;
    const nextState: Record<string, boolean> = {};
    metadata.playlistItems.forEach(item => {
      nextState[item.id] = true;
    });
    setSelectedTracks(nextState);
  };

  const unselectAllTracks = () => {
    if (!metadata.playlistItems) return;
    const nextState: Record<string, boolean> = {};
    metadata.playlistItems.forEach(item => {
      nextState[item.id] = false;
    });
    setSelectedTracks(nextState);
  };

  const invertTrackSelection = () => {
    if (!metadata.playlistItems) return;
    const nextState: Record<string, boolean> = {};
    metadata.playlistItems.forEach(item => {
      nextState[item.id] = !selectedTracks[item.id];
    });
    setSelectedTracks(nextState);
  };

  const handleDownload = async (formatOverride?: string | number) => {
    const targetItag = formatOverride ?? selectedItag ?? 'best';
    const selectedFormat = metadata.formats.find(format => format.itag === targetItag);
    const isAudio = selectedFormat?.type === 'audio' || /^(?:yt:)?audio/i.test(String(targetItag));
    const isOriginalAudio = String(targetItag).toLowerCase().startsWith('yt:audio-source:');
    const preferredContainer = preferences?.defaultContainer;
    const sourceContainer = String(selectedFormat?.ext || '').toLowerCase();
    const targetContainer = isAudio
      ? (isOriginalAudio ? undefined : 'mp3')
      : ['mp4', 'mkv', 'webm'].includes(preferredContainer || '')
        ? preferredContainer
        : ['mp4', 'mkv', 'webm'].includes(sourceContainer) ? sourceContainer : 'mkv';

    setIsQueueing(true);
    setError(null);

    try {
      const res = await fetch('/api/queue', {
        method: 'POST',
        signal: AbortSignal.timeout(45_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: metadata.url,
          itag: targetItag,
          title: metadata.title,
          thumbnail: metadata.thumbnail,
          provider: metadata.provider,
          type: isAudio ? 'audio' : 'video',
          targetContainer,
          maxConcurrentDownloads: preferences.maxConcurrentDownloads,
          filenameTemplate: preferences.filenameTemplate, embedMetadata: preferences.embedMetadata,
          filenameQuality: selectedFormat?.quality || (isAudio ? String(targetItag) : 'best'),
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Failed to queue download');
      if (!data || typeof data.jobId !== 'string' || !data.jobId) {
        throw new Error('The download server returned an invalid job response. Please retry.');
      }

      acceptDownloadResponse(data);
    } catch (err: unknown) {
      setError(err instanceof Error && err.name === 'TimeoutError'
        ? 'The server took too long to queue this download. Please retry.'
        : err instanceof TypeError ? 'The server cannot be reached. Check your connection and retry.'
          : err instanceof Error ? err.message : 'The download could not be queued. Please retry.');
    } finally {
      setIsQueueing(false);
    }
  };

  const handleBatchDownload = async () => {
    if (!metadata.playlistItems) return;
    const tracksToDownload = metadata.playlistItems.filter(item => selectedTracks[item.id]);
    if (tracksToDownload.length === 0) {
      setError("Please select at least one track to download.");
      return;
    }

    setError(null);
    setNotice(null);
    setIsQueueing(true);
    setIsQueueingPlaylist(true);
    setPlaylistQueueProgress({ completed: 0, total: tracksToDownload.length });
    const result = await queueItems(
      tracksToDownload.map(track => ({ ...track, provider: metadata.provider })),
      playlistOptions,
      completed => setPlaylistQueueProgress({ completed, total: tracksToDownload.length }),
    );
    setIsQueueingPlaylist(false);
    setIsQueueing(false);
    if (result.failed.length === 0) { openQueuedTransfers(result); return; }
    // Keep only the failed tracks selected, so pressing the button again retries exactly those.
    const failedUrls = new Set(result.failed.map(item => item.url));
    setSelectedTracks(Object.fromEntries(metadata.playlistItems.map(item => [item.id, failedUrls.has(item.url)])));
    setNotice(describeQueueResult(result));
    setError(`${result.failed.length} item${result.failed.length === 1 ? '' : 's'} could not be queued and ${result.failed.length === 1 ? 'is' : 'are'} still selected. ${result.firstError}`);
  };

  const videoFormats = metadata.formats.filter(f => f.type === 'video');
  const videoOnlyFormats = metadata.formats.filter(f => f.type === 'video-only');
  const audioFormats = metadata.formats.filter(f => f.type === 'audio');
  const hasVideoStreams = videoFormats.length > 0 || videoOnlyFormats.length > 0;
  const bestVideoFormat = videoFormats[0];
  const smallerVideoFormat = videoFormats.find(format => formatHeight(format) > 0 && formatHeight(format) <= 720)
    || videoFormats[videoFormats.length - 1];
  const bestAudioFormat = metadata.formats.find(format => format.itag === 'audio-320') || audioFormats[0];

  return (
    <>
    <div className="glass-panel p-4 sm:p-6 md:p-7 w-full max-w-4xl mx-auto mt-6 relative overflow-hidden">
      <div 
        className="absolute top-0 right-0 w-32 h-32 bg-[var(--accent)]/5 blur-3xl pointer-events-none rounded-full transition-all duration-1000 transform-gpu"
        style={{ boxShadow: `0 0 80px 20px rgba(var(--accent-rgb), 0.08)` }}
      ></div>

      {metadata.isPlaylist ? (
        /* ─── PLAYLIST INTERFACE ────────────────────────────────────────────── */
        <div className="flex flex-col md:flex-row gap-5 sm:gap-6 w-full">
          {/* Left Playlist Summary Card */}
          <div className="md:w-5/12 lg:w-1/3 shrink-0 flex flex-col justify-between">
            <div>
              <div className="relative rounded-[10px] overflow-hidden aspect-video bg-black/40 border border-white/5 group mb-4">
                {metadata.thumbnail ? (
                  <Thumb src={metadata.thumbnail} className="w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform duration-700" fallback={null} />
                ) : (
                  <div className="flex items-center justify-center w-full h-full text-neutral-400">
                    <AlertCircle className="size-8 opacity-50" />
                  </div>
                )}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="size-12 bg-black/60 rounded-full flex items-center justify-center shadow-lg border border-white/10 backdrop-blur-sm">
                    <ListVideo className="size-5 text-[var(--accent-ink)] transition-colors duration-700" />
                  </div>
                </div>
                <div className="absolute bottom-2 right-2 bg-black/80 px-2 py-0.5 rounded-[4px] text-[10px] font-bold tracking-wider font-mono flex items-center gap-1 border border-white/10">
                  <Layers className="size-3 text-[var(--accent-ink)]" /> {metadata.playlistItems?.length || 0} TRACKS
                </div>
              </div>

              <div>
                <div className="flex items-center gap-2 text-xs text-[var(--accent-ink)] font-bold uppercase tracking-widest mb-1.5 transition-colors duration-700">
                  <ListVideo className="size-3.5" />
                  <span>{formatProviderName(metadata.provider)} Playlist</span>
                </div>
                <h2 className="text-base sm:text-lg font-bold leading-snug line-clamp-3 break-words text-white" title={metadata.title}>{metadata.title}</h2>
                <p className="text-gray-400 text-xs sm:text-sm mt-1 break-words">{metadata.author}</p>
                <div className="mt-3 p-3 rounded-[8px] bg-white/5 border border-white/5 space-y-1">
                  <p className="text-[11px] text-neutral-200 font-semibold">
                    Review: {selectedPlaylistItems.length} of {metadata.playlistItems?.length || 0} items · {formatDuration(selectedPlaylistDuration)} total
                  </p>
                  <p className="text-[10px] text-gray-400">
                    Estimated source size: {selectedPlaylistSize.knownCount > 0
                      ? `~${formatFileSize(selectedPlaylistSize.knownBytes) || 'unknown'} known${selectedPlaylistSize.unknownCount > 0 ? ` · ${selectedPlaylistSize.unknownCount} item${selectedPlaylistSize.unknownCount === 1 ? '' : 's'} without an estimate` : ''}`
                      : 'unavailable from playlist metadata'}
                  </p>
                  <p className="text-[10px] text-gray-400 leading-relaxed">Review the track list and unselect anything you do not want. Source estimates can differ from the selected output quality.</p>
                </div>
              </div>
            </div>

            <div className="pt-4 mt-4 border-t border-white/5 flex flex-col gap-3.5">
              <div>
                <span id="playlist-type-label" className="text-[10px] uppercase font-bold text-gray-400 tracking-wider">Target Format</span>
                <div className="grid grid-cols-2 gap-2 mt-2" role="group" aria-labelledby="playlist-type-label">
                  <button
                    type="button"
                    aria-pressed={playlistDownloadType === 'video'}
                    onClick={() => setPlaylistDownloadType('video')}
                    className={cn(
                      "py-2 text-xs font-bold border transition-all flex items-center justify-center gap-1.5 rounded-[8px] cursor-pointer",
                      playlistDownloadType === 'video' 
                        ? "border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent-ink)]" 
                        : "border-white/5 bg-white/5 text-neutral-400 hover:text-white"
                    )}
                  >
                    <MonitorPlay className="size-3.5" /> Video
                  </button>
                  <button
                    type="button"
                    aria-pressed={playlistDownloadType === 'audio'}
                    onClick={() => setPlaylistDownloadType('audio')}
                    className={cn(
                      "py-2 text-xs font-bold border transition-all flex items-center justify-center gap-1.5 rounded-[8px] cursor-pointer",
                      playlistDownloadType === 'audio' 
                        ? "border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent-ink)]" 
                        : "border-white/5 bg-white/5 text-neutral-400 hover:text-white"
                    )}
                  >
                    <Music className="size-3.5" /> Audio MP3
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="playlist-quality" className="text-[10px] uppercase font-bold text-gray-400 tracking-wider">
                  {playlistDownloadType === 'video' ? 'Select Resolution' : 'Bitrate Quality'}
                </label>
                {playlistDownloadType === 'video' ? (
                  <select
                    id="playlist-quality"
                    value={playlistQuality}
                    onChange={(e) => setPlaylistQuality(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-[8px] px-3 py-2 text-xs font-bold text-neutral-200 outline-none focus:border-[var(--accent)] cursor-pointer"
                  >
                    <option value="best">Best available · full resolution</option>
                    <option value="4320p">Up to 4320p · 8K</option>
                    <option value="2160p">Up to 2160p · 4K</option>
                    <option value="1440p">Up to 1440p · QHD</option>
                    <option value="1080p">1080p Full HD</option>
                    <option value="720p">720p HD</option>
                    <option value="480p">480p SD</option>
                    <option value="360p">360p SD</option>
                  </select>
                ) : (
                  <select
                    id="playlist-quality"
                    value={playlistAudioQuality}
                    onChange={(e) => setPlaylistAudioQuality(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-[8px] px-3 py-2 text-xs font-bold text-neutral-200 outline-none focus:border-[var(--accent)] cursor-pointer"
                  >
                    <option value="audio-320">MP3 · 320 kbps target</option>
                    <option value="audio-256">MP3 · 256 kbps target</option>
                    <option value="audio-128">MP3 · 128 kbps target</option>
                  </select>
                )}
              </div>

              {/* Side Selection Buttons */}
              <div className="flex gap-2">
                <button 
                  onClick={selectAllTracks}
                  className="flex-1 py-2 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-bold uppercase tracking-wider text-neutral-300 hover:text-white transition-colors cursor-pointer"
                >
                  Select All ({metadata.playlistItems?.length || 0})
                </button>
                <button 
                  onClick={unselectAllTracks}
                  className="flex-1 py-2 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-bold uppercase tracking-wider text-neutral-300 hover:text-white transition-colors cursor-pointer"
                >
                  Clear All
                </button>
              </div>

              <button 
                onClick={handleBatchDownload}
                disabled={isQueueing || !metadata.playlistItems?.some(item => selectedTracks[item.id])}
                className="w-full py-3.5 rounded-[8px] font-bold text-xs uppercase tracking-wider transition-all disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 flex items-center justify-center gap-2 cursor-pointer btn-accent shadow-md"
              >
                <Download className="size-4 text-[var(--accent-text)]" />
                {isQueueingPlaylist ? `Queueing ${playlistQueueProgress.completed}/${playlistQueueProgress.total}...` : `Queue Selected (${selectedPlaylistItems.length} of ${metadata.playlistItems?.length || 0})`}
              </button>
              {isQueueingPlaylist && (
                <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden" role="progressbar" aria-label="Queueing playlist downloads" aria-valuemin={0} aria-valuemax={playlistQueueProgress.total} aria-valuenow={playlistQueueProgress.completed}>
                  <div className="progress-fill h-full w-full rounded-full" style={{ transform: `translateX(${playlistQueueProgress.total ? (playlistQueueProgress.completed / playlistQueueProgress.total) * 100 - 100 : -100}%)` }} />
                </div>
              )}
            </div>
          </div>

          {/* Right Playlist Tracks Table */}
          <div className="flex-1 min-w-0 flex flex-col border-t md:border-t-0 md:border-l border-white/10 md:pl-6 pt-6 md:pt-0">
            {/* Header with Controls */}
            <div className="pb-3 border-b border-white/5 mb-3 flex flex-col gap-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs font-bold uppercase tracking-widest text-gray-400 flex items-center gap-2">
                    <Layers className="size-4 text-[var(--accent-ink)]" /> Tracks
                  </h3>
                  <span className="text-[10px] font-mono font-bold bg-[var(--accent)]/15 text-[var(--accent-ink)] px-2 py-0.5 rounded-full border border-[var(--accent)]/20">
                    {selectedPlaylistItems.length} of {metadata.playlistItems?.length || 0} selected
                  </span>
                </div>
                
                {metadata.playlistItems && metadata.playlistItems.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button 
                      onClick={selectAllTracks}
                      className="px-2.5 py-1.5 bg-[var(--accent)]/15 border border-[var(--accent)]/30 rounded-[6px] text-[10px] font-bold uppercase tracking-wider text-[var(--accent-ink)] hover:bg-[var(--accent)]/25 transition-colors cursor-pointer shadow-sm"
                    >
                      ✓ Select All
                    </button>
                    <button 
                      onClick={unselectAllTracks}
                      className="px-2.5 py-1.5 bg-white/5 border border-white/10 rounded-[6px] text-[10px] font-bold uppercase tracking-wider text-neutral-300 hover:text-white hover:bg-white/10 transition-all cursor-pointer"
                    >
                      ✕ Unselect All
                    </button>
                    <button 
                      onClick={invertTrackSelection}
                      className="px-2.5 py-1.5 bg-white/5 border border-white/10 rounded-[6px] text-[10px] font-bold uppercase tracking-wider text-neutral-300 hover:text-white hover:bg-white/10 transition-all cursor-pointer"
                      title="Invert Selection"
                    >
                      ⇄ Invert
                    </button>
                  </div>
                )}
              </div>

              {/* Filter Search */}
              <div className="relative">
                <Search className="size-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  aria-label="Filter tracks by keyword"
                  placeholder="Filter tracks by keyword..."
                  value={playlistSearch}
                  onChange={(e) => setPlaylistSearch(e.target.value)}
                  className="w-full bg-white/5 border border-white/10 rounded-[6px] pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-gray-400 outline-none focus:border-[var(--accent)]/50"
                />
              </div>
            </div>
            
            {(notice || error) && (
              <div className="mb-3 space-y-2">
                {notice && (
                  <div role="status" className="p-3 bg-white/5 border border-white/10 text-neutral-200 text-xs rounded-[8px] flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 min-w-0"><CheckCircle2 className="size-4 shrink-0 text-emerald-400" /><span className="min-w-0 break-words">{notice}</span></span>
                    <button type="button" onClick={() => setActiveTab('transfers')} className="px-2.5 py-1.5 rounded-[6px] bg-white/10 hover:bg-white/20 text-white text-xs font-bold cursor-pointer shrink-0">View transfers</button>
                  </div>
                )}
                {error && <PanelError message={error} onDismiss={() => setError(null)} />}
              </div>
            )}

            <ul className="flex flex-col gap-2 overflow-y-auto max-h-[min(420px,65dvh)] pr-1 sm:pr-2">
              {shownPlaylistItems.map(({ track, position }) => (
                <TrackRow
                  key={`${track.id}:${position}`}
                  track={track}
                  position={position}
                  selected={!!selectedTracks[track.id]}
                  detail={playlistDownloadType === 'video' ? `Video · ${playlistQuality === 'best' ? 'best quality' : `up to ${playlistQuality}`}` : `MP3 · ${playlistAudioQuality.slice(6)} kbps`}
                  disabled={isQueueing}
                  onToggle={toggleTrack}
                  onDownload={downloadTrack}
                />
              ))}
              {filteredPlaylistItems.length === 0 && <li className="py-6 text-center text-xs text-neutral-400">{playlistSearch ? 'No tracks match this filter.' : 'This playlist has no tracks to show.'}</li>}
            </ul>
          </div>
        </div>
      ) : (
        /* ─── SINGLE MEDIA INTERFACE ────────────────────────────────────────── */
        <>
          <div className="flex flex-col md:flex-row gap-5 sm:gap-6 w-full">
            {/* Left Media Thumbnail / Info Card */}
            <div className="md:w-5/12 lg:w-1/3 shrink-0">
              <button
                onClick={() => setShowPreview(true)}
                className="relative rounded-[10px] overflow-hidden aspect-video bg-black/40 border border-white/10 group w-full block cursor-pointer transition-all duration-300 hover:border-[var(--accent)]/40 shadow-lg"
              >
                <span className="sr-only">{metadata.title}</span>
                <Thumb
                  src={metadata.thumbnail}
                  className="w-full h-full object-cover opacity-70 group-hover:opacity-90 group-hover:scale-105 transition-all duration-700"
                  fallback={<span className="flex items-center justify-center w-full h-full text-neutral-400"><MonitorPlay className="size-8 opacity-50" /></span>}
                />

                {/* Hover overlay */}
                <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center">
                  <div className="flex flex-col items-center gap-2">
                    <div className="size-12 rounded-full bg-[var(--accent)]/90 flex items-center justify-center shadow-2xl">
                      <Play className="size-5 text-[var(--accent-text)] ml-0.5" />
                    </div>
                    <span className="text-white text-[9px] font-bold uppercase tracking-widest bg-black/60 px-2.5 py-0.5 rounded-full backdrop-blur-sm">
                      {canEmbed(metadata.provider) ? 'Play Preview' : 'View Info'}
                    </span>
                  </div>
                </div>

                {metadata.duration > 0 && <div className="absolute bottom-2 right-2 bg-black/80 px-2 py-0.5 rounded-[4px] text-[10px] font-bold font-mono tracking-wider border border-white/5">
                  {formatDuration(metadata.duration)}
                </div>}

                <div className="absolute top-2 left-2">
                  {canEmbed(metadata.provider) ? (
                    <div className="flex items-center gap-1 bg-green-500/20 border border-green-500/30 px-1.5 py-0.5 rounded-[4px]">
                      <Play className="size-2.5 text-green-400" />
                      <span className="text-[8px] font-bold uppercase tracking-wider text-green-400">Live Preview</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 bg-orange-500/20 border border-orange-500/30 px-1.5 py-0.5 rounded-[4px]">
                      <Eye className="size-2.5 text-orange-400" />
                      <span className="text-[8px] font-bold uppercase tracking-wider text-orange-400">Direct Link</span>
                    </div>
                  )}
                </div>
              </button>

              {/* Auxiliary Quick Actions below thumbnail */}
              <div className="mt-3.5 flex flex-col gap-2">
                {/* Download High-Res Thumbnail */}
                {metadata.thumbnail && (
                  <a
                    href={`/api/thumbnail?url=${encodeURIComponent(metadata.thumbnail)}&title=${encodeURIComponent(metadata.title)}`}
                    download
                    className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/5 text-[10px] font-bold uppercase tracking-wider text-gray-300 hover:text-white transition-all cursor-pointer"
                  >
                    <Image className="size-3.5 text-[var(--accent-ink)]" /> Download HD Thumbnail
                  </a>
                )}
                
                <button
                  onClick={() => setShowPreview(true)}
                  className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/5 text-[10px] font-bold uppercase tracking-wider text-gray-300 hover:text-white transition-all cursor-pointer"
                >
                  {canEmbed(metadata.provider) ? <Play className="size-3.5" /> : <Eye className="size-3.5" />}
                  {canEmbed(metadata.provider) ? 'Watch Preview' : 'View Details'}
                </button>
              </div>
            </div>
            
            {/* Right Options and Formats Area */}
            <div className="flex flex-col flex-1 min-w-0 gap-3.5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs text-[var(--accent-ink)] font-bold uppercase tracking-widest mb-1 transition-colors duration-700">
                    <MonitorPlay className="size-3.5" />
                    <span>{formatProviderName(metadata.provider)} Detected</span>
                  </div>
                  <h2 className="text-base sm:text-lg font-bold leading-snug line-clamp-3 break-words text-white" title={metadata.title}>{metadata.title}</h2>
                  <p className="text-gray-400 text-xs mt-0.5 break-words">{metadata.author}</p>
                </div>

                {/* Mode Selector Pill */}
                <div role="group" aria-label="Format list detail" className="flex items-center bg-black/60 p-1 rounded-[8px] border border-white/10 shrink-0 self-start gap-0.5">
                  {([['smart', 'Smart', Sparkles], ['advanced', 'Advanced', SlidersHorizontal]] as const).map(([value, label, Icon]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={mode === value}
                      onClick={() => setMode(value)}
                      className={cn(
                        "px-3 py-1.5 rounded-[6px] text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer flex items-center gap-1.5",
                        mode === value ? "accent-fill shadow" : "text-gray-400 hover:text-white"
                      )}
                    >
                      <Icon className="size-3" /> {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Subtitles: downloaded through the server as a real SRT/VTT file */}
              {metadata.subtitles && metadata.subtitles.length > 0 && (
                <div className="p-3 bg-white/5 border border-white/5 rounded-[8px] flex flex-col gap-2 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-gray-300">
                      <Subtitles className="size-4 text-[var(--accent-ink)]" />
                      <span className="font-bold text-[11px] uppercase tracking-wide">Subtitles</span>
                      <span className="text-gray-400 text-[11px]">{metadata.subtitles.length} track{metadata.subtitles.length === 1 ? '' : 's'}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="subtitle-track" className="sr-only">Subtitle language</label>
                      <select
                        id="subtitle-track"
                        value={selectedSubtitle}
                        onChange={(e) => { setSelectedSubtitle(e.target.value); setSubtitleError(null); }}
                        className="min-w-0 max-w-full sm:max-w-[14rem] bg-black/60 border border-white/10 rounded-[6px] px-2 py-1 text-[11px] text-gray-200 outline-none focus:border-[var(--accent)]"
                      >
                        <option value="">Choose a language</option>
                        {metadata.subtitles.map(sub => (
                          <option key={`${sub.auto ? 'auto' : 'sub'}:${sub.lang}`} value={`${sub.auto ? 'auto' : 'sub'}:${sub.lang}`}>{sub.name || sub.lang}</option>
                        ))}
                      </select>
                      <div className="flex items-center bg-black/60 border border-white/10 rounded-[6px] p-0.5" role="group" aria-label="Subtitle file format">
                        {(['srt', 'vtt'] as const).map((format) => (
                          <button
                            key={format}
                            type="button"
                            onClick={() => setSubtitleFormat(format)}
                            aria-pressed={subtitleFormat === format}
                            className={cn("px-2 min-h-6 rounded-[4px] text-[10px] font-bold uppercase cursor-pointer", subtitleFormat === format ? "bg-white/15 text-white" : "text-gray-400 hover:text-white")}
                          >
                            {format}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSubtitleDownload()}
                        disabled={!selectedSubtitle || isDownloadingSubtitle}
                        className="px-2.5 py-1 bg-white/10 hover:bg-white/20 rounded-[6px] text-[10px] font-bold uppercase text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                      >
                        {isDownloadingSubtitle ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
                        {isDownloadingSubtitle ? 'Preparing…' : 'Download'}
                      </button>
                    </div>
                  </div>
                  {subtitleError && <p className="text-[11px] text-red-300" role="alert">{subtitleError}</p>}
                </div>
              )}

              {/* Formats Grid */}
              <div className="flex flex-col gap-4 flex-1 pt-1">
                {/* Quick presets keep the common choices visible and explicit. */}
                <div className="p-2.5 bg-gradient-to-r from-[var(--accent)]/10 via-purple-500/10 to-indigo-500/10 border border-[var(--accent)]/25 rounded-[10px]">
                  <p className="text-[9px] text-gray-400 font-bold uppercase tracking-widest mb-2">Quick download presets</p>
                  <div className="grid grid-cols-1 gap-2">
                    {hasVideoStreams && <>
                    <button
                      onClick={() => {
                        const itag = bestVideoFormat?.itag || 'best';
                        setSelectedItag(itag);
                        void handleDownload(itag);
                      }}
                      disabled={isQueueing}
                      className="py-2.5 px-3 font-extrabold text-xs rounded-[8px] flex items-center justify-center gap-2 shadow-lg btn-accent hover:opacity-95 transition-all cursor-pointer disabled:opacity-50"
                      title="Download the highest video quality available"
                    >
                      <Zap className="size-4 fill-current shrink-0" />
                      <span className="text-left leading-snug">Best video · {bestVideoFormat ? conciseQuality(bestVideoFormat.quality) : 'best available'}</span>
                    </button>

                    <button
                      onClick={() => {
                        if (!smallerVideoFormat) return;
                        setSelectedItag(smallerVideoFormat.itag);
                        void handleDownload(smallerVideoFormat.itag);
                      }}
                      disabled={isQueueing || !smallerVideoFormat}
                      className="py-2.5 px-3 bg-white/10 hover:bg-white/15 text-white font-extrabold text-xs rounded-[8px] border border-white/10 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                      title="Choose a compact video stream at 720p or the lowest available resolution"
                    >
                      <MonitorPlay className="size-4 text-[var(--accent-ink)] shrink-0" />
                      <span className="text-left leading-snug">Smaller video · {smallerVideoFormat ? conciseQuality(smallerVideoFormat.quality) : 'unavailable'}</span>
                    </button>
                    </>}

                    {bestAudioFormat && <button
                      onClick={() => {
                        setSelectedItag(bestAudioFormat.itag);
                        void handleDownload(bestAudioFormat.itag);
                      }}
                      disabled={isQueueing}
                      className="py-2.5 px-3 bg-white/10 hover:bg-white/15 text-white font-extrabold text-xs rounded-[8px] border border-white/10 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                      title="Download audio only as MP3 when the encoder target is available"
                    >
                      <Music className="size-4 text-[var(--accent-ink)] shrink-0" />
                      <span className="text-left leading-snug">Audio only · {bestAudioFormat.quality}</span>
                    </button>}
                  </div>
                  <p className="text-[10px] text-gray-400 mt-2">{audioFormats.length === 0 ? 'This media has no sound. ' : ''}Presets start the download immediately. Use the format list below to review options first.</p>
                </div>

                {/* 1. Merged Video + Audio (High Quality) — hidden for audio-only sources */}
                {hasVideoStreams && <div>
                   <h3 className="text-xs font-bold uppercase tracking-widest text-gray-400 mb-2 flex items-center gap-2">
                     <MonitorPlay className="size-4 text-[var(--accent-ink)]" />
                     {audioFormats.length === 0 ? 'Video' : mode === 'smart' ? 'Best Quality (Video + Audio Merged)' : 'Video Streams with FFmpeg Audio Merge'}
                   </h3>
                   <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {videoFormats.length > 0 ? videoFormats.map(f => (
                        <FormatOption
                          key={f.itag}
                          selected={selectedItag === f.itag}
                          onSelect={() => setSelectedItag(f.itag)}
                          title={conciseQuality(f.quality)}
                          badge={f.fps && f.fps >= 50 ? `${f.fps}fps` : undefined}
                          detail={[
                            mode === 'advanced' && f.vcodec ? f.vcodec.split('.')[0] : '',
                            formatFileSize(f.filesize) ? `Source ~${formatFileSize(f.filesize)}` : '',
                            /no sound/i.test(f.quality) ? '' : /audio included/i.test(f.quality) ? 'Audio included' : /merge best audio/i.test(f.quality) ? 'Best audio merged' : 'Audio added when required',
                            `Output ${videoOutputContainer(f, preferences?.defaultContainer || 'mkv').toUpperCase()}`,
                          ].filter(Boolean).join(' · ')}
                        />
                      )) : <span className="text-xs text-neutral-400">None available</span>}
                   </div>
                </div>}

                {/* 2. Audio Extraction — hidden when the media has no sound */}
                {audioFormats.length > 0 && <div>
                   <h3 className="text-xs font-bold uppercase tracking-widest text-gray-400 mb-2 flex items-center gap-2">
                     <Music className="size-4 text-[var(--accent-ink)]" /> Audio streams & MP3 extraction
                   </h3>
                   <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {audioFormats.map(f => (
                        <FormatOption
                          key={f.itag}
                          selected={selectedItag === f.itag}
                          onSelect={() => setSelectedItag(f.itag)}
                          title={f.quality}
                          detail={[
                            mode === 'advanced' && f.acodec ? f.acodec.split('.')[0] : '',
                            ...(String(f.itag).startsWith('yt:audio-source:')
                              ? [`Original ${String(f.ext || f.sourceExt || 'audio').toUpperCase()}`, formatFileSize(f.filesize) ? `Source ~${formatFileSize(f.filesize)}` : '']
                              : ['MP3 output', 'size calculated after encoding']),
                          ].filter(Boolean).join(' · ')}
                        />
                      ))}
                   </div>
                </div>}

                {/* 3. Raw Video Stream (Muted) - Only in Advanced Mode or when relevant */}
                {mode === 'advanced' && videoOnlyFormats.length > 0 && (
                  <div>
                     <h3 className="text-xs font-bold uppercase tracking-widest text-gray-400 mb-2 flex items-center gap-2">
                       <Layers className="size-4 text-[var(--accent-ink)]" /> Raw Video Track (Muted Stream)
                     </h3>
                     <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {videoOnlyFormats.map(f => (
                          <FormatOption
                            key={f.itag}
                            selected={selectedItag === f.itag}
                            onSelect={() => setSelectedItag(f.itag)}
                            title={f.quality}
                            detail={['No audio', String(f.ext || 'source').toUpperCase(), formatFileSize(f.filesize) ? `Source ~${formatFileSize(f.filesize)}` : ''].filter(Boolean).join(' · ')}
                          />
                        ))}
                     </div>
                  </div>
                )}
              </div>

              {error && <PanelError message={error} guidance={getMediaErrorGuidance(error)} onDismiss={() => setError(null)} />}

              {/* Submit Download Button */}
              <div className="pt-2 border-t border-white/5">
                <button 
                  onClick={() => handleDownload()} 
                  disabled={!selectedItag || isQueueing} 
                  className="w-full py-3.5 rounded-[8px] flex items-center justify-center gap-2 font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90 uppercase tracking-widest text-xs btn-accent cursor-pointer shadow-lg"
                >
                  <Download className="size-4 text-[var(--accent-text)]" />
                  {isQueueing ? 'Queueing Download...' : selectedItag ? 'Start Download' : 'Select Quality Format'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>

    {/* Video Preview Modal */}
    {showPreview && (
      <VideoPreviewModal
        metadata={metadata}
        onClose={closePreview}
      />
    )}
    </>
  );
}

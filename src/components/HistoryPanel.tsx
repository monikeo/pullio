import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppState } from '../store/useAppStore';
import {
  History, Trash2, Download, ExternalLink, Copy, Check, Video, Music,
  Search, FileDown, ArrowRight, AudioLines
} from 'lucide-react';
import ConfirmButton from './ConfirmButton';
import ShowInFolder from './ShowInFolder';
import Thumb from './Thumb';
import type { DownloadHistoryItem } from '../types';
import { sanitizeUrl } from '../lib/security';
import { copyText, saveServerFile, startFileDownload } from '../lib/browser';
import { desktop } from '../lib/desktop';
import { useGradualList } from '../lib/useGradualList';

const ICON_BUTTON = "min-h-[36px] min-w-[36px] flex items-center justify-center rounded-[8px] bg-white/5 hover:bg-white/15 text-gray-300 hover:text-white transition-colors border border-white/10 cursor-pointer";

interface HistoryRowProps {
  item: DownloadHistoryItem;
  onEnhance: (item: DownloadHistoryItem) => void;
  onReopen: (url: string) => void;
  onDelete: (id: string) => void;
}

/** One saved download. Memoized, so typing in the search box does not redraw every row. */
const HistoryRow = memo(function HistoryRow({ item, onEnhance, onReopen, onDelete }: HistoryRowProps) {
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const sourceUrl = sanitizeUrl(item.url);
  const hasSource = /^https?:/i.test(sourceUrl);
  const TypeIcon = item.type === 'audio' ? Music : Video;
  const details = [item.format, item.fileSize, new Date(item.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })].filter(Boolean);

  const handleCopy = async () => {
    const ok = await copyText(sourceUrl);
    setMessage(ok ? null : 'Your browser did not allow copying. Open the source page and copy its address there.');
    if (!ok) return;
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <li className="history-row p-3 sm:p-3.5 bg-white/5 hover:bg-white/[0.08] border border-white/5 rounded-[10px] transition-colors">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="size-14 rounded-[8px] overflow-hidden bg-black/60 shrink-0 relative border border-white/10 flex items-center justify-center text-gray-400">
            <Thumb src={item.thumbnail} className="w-full h-full object-cover" fallback={<TypeIcon className="size-5" />} />
            <span className="absolute bottom-1 right-1 bg-black/80 px-1 rounded text-[9px] font-mono font-bold text-[var(--accent-ink)] uppercase">{item.container || item.type}</span>
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-bold text-xs sm:text-sm text-white truncate leading-snug" title={item.title}>{item.title}</h3>
            <p className="mt-1 text-[11px] font-mono text-gray-400 break-words">
              <span className="uppercase text-[var(--accent-ink)] font-bold">{item.provider}</span>{details.map((detail) => ` · ${detail}`)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0 self-end sm:self-center">
          <button type="button" onClick={() => onEnhance(item)} className={ICON_BUTTON} title="Enhance this download's audio" aria-label={`Enhance audio for ${item.title}`}><AudioLines className="size-3.5" /></button>
          {desktop
            ? <ShowInFolder id={item.jobId} name={item.title} className="px-3 py-2 rounded-[8px] font-bold btn-accent flex items-center justify-center gap-1.5 text-xs uppercase min-h-[36px] cursor-pointer" />
            : <button type="button" onClick={() => void saveServerFile(sanitizeUrl(item.downloadUrl)).then(setMessage)} className="px-3 py-2 rounded-[8px] font-bold btn-accent flex items-center justify-center gap-1.5 text-xs uppercase min-h-[36px] cursor-pointer" title="Download file again" aria-label={`Save ${item.title}`}>
              <Download className="size-3.5" /> Save
            </button>}
          {hasSource && <>
            <button type="button" onClick={() => void handleCopy()} className={ICON_BUTTON} title="Copy original URL" aria-label={copied ? 'Copied' : `Copy the link of ${item.title}`}>{copied ? <Check className="size-3.5 text-green-400" /> : <Copy className="size-3.5" />}</button>
            <button type="button" onClick={() => onReopen(sourceUrl)} className={ICON_BUTTON} title="Re-open in Downloader" aria-label={`Open ${item.title} in the downloader`}><ArrowRight className="size-3.5" /></button>
            <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className={`touch-target ${ICON_BUTTON}`} title="Open on Source Platform" aria-label={`Open ${item.title} on its website (new tab)`}><ExternalLink className="size-3.5" /></a>
          </>}
          <button type="button" onClick={() => onDelete(item.id)} className={`${ICON_BUTTON} hover:bg-red-500/20 hover:text-red-400`} title="Remove from history" aria-label={`Remove ${item.title} from history`}><Trash2 className="size-3.5" /></button>
        </div>
      </div>
      {message && <p role="alert" className="mt-2 text-xs text-amber-200">{message}</p>}
    </li>
  );
});

export default function HistoryPanel() {
  const { downloadHistory, deleteHistoryItem, clearHistory, setUrl, setActiveTab, setAudioStudioSource } = useAppState('downloadHistory', 'deleteHistoryItem', 'clearHistory', 'setUrl', 'setActiveTab', 'setAudioStudioSource');
  const [searchQuery, setSearchQuery] = useState('');

  // The downloader reads the link by itself as soon as it changes.
  const handleReopen = useCallback((url: string) => { setUrl(url); setActiveTab('downloader'); }, [setUrl, setActiveTab]);
  const handleEnhance = useCallback((item: DownloadHistoryItem) => setAudioStudioSource({ kind: 'download', id: item.jobId, name: item.title }), [setAudioStudioSource]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return downloadHistory;
    return downloadHistory.filter((item) => item.title?.toLowerCase().includes(q) || item.provider?.toLowerCase().includes(q));
  }, [downloadHistory, searchQuery]);
  const shownHistory = useGradualList(filteredHistory);

  const handleExportJSON = () => {
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(downloadHistory, null, 2)], { type: 'application/json' }));
    startFileDownload(blobUrl, `pullio_history_${Date.now()}.json`);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
  };

  return (
    <div className="glass-panel p-4 sm:p-6 md:p-8 w-full max-w-4xl mx-auto mt-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-white/10 gap-3 mb-4">
        <div className="flex items-center gap-2">
          <History className="size-5 text-[var(--accent-ink)]" />
          <h2 className="text-base font-bold text-white tracking-wide">Download History</h2>
          <span className="text-xs bg-white/10 px-2 py-0.5 rounded-full font-mono font-bold text-gray-300">
            {downloadHistory.length}
          </span>
        </div>

        {downloadHistory.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportJSON}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer border border-white/10 min-h-[36px]"
              title="Export history as JSON"
            >
              <FileDown className="size-3.5" /> Export
            </button>
            <ConfirmButton
              onConfirm={clearHistory}
              confirmLabel={`Delete all ${downloadHistory.length} items`}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-red-500/10 hover:bg-red-500/20 text-red-300 text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer border border-red-500/20 min-h-[36px]"
            >
              <Trash2 className="size-3.5" /> Clear All
            </ConfirmButton>
          </div>
        )}
      </div>

      {downloadHistory.length > 0 && (
        <div className="relative mb-4">
          <Search className="size-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            aria-label="Search downloads by title or platform"
            placeholder="Search by title or platform..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-white/5 border border-white/10 rounded-[8px] pl-9 pr-3 py-2 text-xs text-white placeholder:text-gray-400 outline-none focus:border-[var(--accent)]/50 min-h-[38px]"
          />
        </div>
      )}

      {downloadHistory.length === 0 ? (
        <div className="text-center py-16 flex flex-col items-center justify-center">
          <div className="size-14 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-gray-400 mb-4">
            <History className="size-6" />
          </div>
          <h3 className="text-base font-bold text-neutral-300">No Download History Yet</h3>
          <p className="text-xs text-gray-400 mt-1 max-w-xs">
            Finished downloads are listed here, so you can save them again or reopen their links.
          </p>
          <button
            type="button"
            onClick={() => setActiveTab('downloader')}
            className="mt-4 px-4 py-2.5 rounded-[8px] font-bold text-xs uppercase tracking-wider btn-accent min-h-[40px] cursor-pointer"
          >
            Start Downloading
          </button>
        </div>
      ) : filteredHistory.length === 0 ? (
        <p role="status" className="text-center py-10 text-gray-400 text-xs break-words">
          No history items match "{searchQuery}"
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {shownHistory.map((item) => (
            <HistoryRow key={item.id} item={item} onEnhance={handleEnhance} onReopen={handleReopen} onDelete={deleteHistoryItem} />
          ))}
        </ul>
      )}
    </div>
  );
}

import React, { useMemo, useState } from 'react';
import { Layers, Download, Trash2, Clipboard, MonitorPlay, Music, AlertCircle, Loader2 } from 'lucide-react';
import { useAppState } from '../store/useAppStore';
import { cn, detectMediaProvider } from '../lib/utils';
import { describeQueueResult, extractMediaUrls, queueLinks } from '../lib/batch';
import Dialog, { DialogCloseButton } from './Dialog';

interface BatchDownloadModalProps {
  onClose: () => void;
  initialUrls?: string[];
}

const SELECT_CLASS = "w-full bg-black/40 border border-white/10 rounded-[8px] px-3 py-2 text-xs font-bold text-neutral-200 outline-none focus:border-[var(--accent)] cursor-pointer min-h-[36px]";
const LABEL_CLASS = "text-[10px] font-mono text-gray-400 uppercase tracking-wider block mb-1";

export default function BatchDownloadModal({ onClose, initialUrls = [] }: BatchDownloadModalProps) {
  const { setActiveTab, preferences } = useAppState('setActiveTab', 'preferences');
  const [rawText, setRawText] = useState(() => initialUrls.join('\n'));
  const [formatType, setFormatType] = useState<'video' | 'audio'>('video');
  const [videoQuality, setVideoQuality] = useState('best');
  const [audioQuality, setAudioQuality] = useState('audio-320');
  const [container, setContainer] = useState('mp4');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queueProgress, setQueueProgress] = useState({ completed: 0, total: 0 });

  const parsedUrls = useMemo(() => extractMediaUrls(rawText), [rawText]);

  const handlePasteClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      setRawText((current) => current.trim() ? `${current.trim()}\n${text}` : text);
      setError(null);
    } catch {
      setError('Your browser did not allow reading the clipboard. Paste into the box instead.');
    }
  };

  const handleQueueBatch = async () => {
    if (parsedUrls.length === 0) {
      setError('Please add at least one valid video URL.');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setQueueProgress({ completed: 0, total: parsedUrls.length });
    const result = await queueLinks(
      parsedUrls,
      { itag: formatType === 'video' ? videoQuality : audioQuality, type: formatType, targetContainer: container },
      completed => setQueueProgress({ completed, total: parsedUrls.length }),
    );
    setIsSubmitting(false);
    if (result.failed.length === 0) {
      onClose();
      setActiveTab('transfers');
      return;
    }
    setRawText(result.failed.map(item => item.url).join('\n'));
    setError(`${describeQueueResult(result)} ${result.failed.length} link${result.failed.length === 1 ? '' : 's'} failed and ${result.failed.length === 1 ? 'stays' : 'stay'} in the list to retry. ${result.firstError}`);
  };

  return (
    <Dialog onClose={onClose} labelledBy="batch-title" locked={isSubmitting}>
      <div className="p-4 sm:p-7 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/5">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="size-9 rounded-[8px] bg-[var(--accent)]/15 border border-[var(--accent)]/30 flex items-center justify-center text-[var(--accent-ink)] shrink-0">
              <Layers className="size-5" />
            </div>
            <div className="min-w-0">
              <h2 id="batch-title" className="text-base sm:text-lg font-bold text-white">Multi-Video Batch Downloader</h2>
              <p className="text-xs text-gray-400">Paste video links or playlist links from supported platforms</p>
            </div>
          </div>
          <DialogCloseButton onClose={onClose} disabled={isSubmitting} />
        </div>

        <div className="p-3.5 rounded-[10px] bg-white/5 border border-white/5 flex flex-col gap-3">
          <h3 className="text-[10px] uppercase font-bold text-gray-400 tracking-wider">Batch Quality &amp; Format Customization</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <span id="batch-type-label" className={LABEL_CLASS}>Output Stream</span>
              <div role="group" aria-labelledby="batch-type-label" className="grid grid-cols-2 gap-1 bg-black/40 p-1 rounded-[8px] border border-white/5">
                {([['video', 'Video', MonitorPlay, 'mp4'], ['audio', 'Audio', Music, 'mp3']] as const).map(([value, label, Icon, defaultContainer]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={formatType === value}
                    onClick={() => { setFormatType(value); setContainer(defaultContainer); }}
                    className={cn("py-1.5 text-xs font-bold rounded-[6px] transition-colors flex items-center justify-center gap-1 cursor-pointer min-h-[36px]", formatType === value ? "accent-fill" : "text-gray-400 hover:text-white")}
                  >
                    <Icon className="size-3.5" /> {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="batch-quality" className={LABEL_CLASS}>{formatType === 'video' ? 'Max Resolution' : 'Audio Bitrate'}</label>
              {formatType === 'video' ? (
                <select id="batch-quality" value={videoQuality} onChange={(e) => setVideoQuality(e.target.value)} className={SELECT_CLASS}>
                  <option value="best">Best available · full resolution</option>
                  <option value="4320p">Up to 4320p · 8K</option>
                  <option value="2160p">Up to 2160p · 4K</option>
                  <option value="1440p">Up to 1440p · QHD</option>
                  <option value="1080p">1080p Full HD</option>
                  <option value="720p">720p HD</option>
                  <option value="480p">480p SD</option>
                  <option value="360p">360p Compact</option>
                </select>
              ) : (
                <select id="batch-quality" value={audioQuality} onChange={(e) => setAudioQuality(e.target.value)} className={SELECT_CLASS}>
                  <option value="audio-320">320 kbps target</option>
                  <option value="audio-256">256 kbps target</option>
                  <option value="audio-128">128 kbps target</option>
                </select>
              )}
            </div>

            <div>
              <label htmlFor="batch-container" className={LABEL_CLASS}>Target Container</label>
              <select id="batch-container" value={container} onChange={(e) => setContainer(e.target.value)} className={SELECT_CLASS}>
                {formatType === 'video' ? (
                  <>
                    <option value="mp4">MP4 (Universal)</option>
                    <option value="mkv">MKV (Flexible)</option>
                    <option value="webm">WEBM (Open format)</option>
                  </>
                ) : (
                  <>
                    <option value="mp3">MP3 (Universal)</option>
                    <option value="m4a">M4A (AAC)</option>
                  </>
                )}
              </select>
            </div>
          </div>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <label htmlFor="batch-urls" className="text-xs font-bold text-white">
              Media URLs <span className="text-[11px] font-mono text-gray-400">({parsedUrls.length} detected)</span>
            </label>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => void handlePasteClipboard()} disabled={isSubmitting} className="text-[11px] font-bold text-neutral-300 hover:text-white px-2.5 py-1 rounded-[6px] bg-white/5 hover:bg-white/10 border border-white/10 flex items-center gap-1 transition-colors cursor-pointer min-h-[30px] disabled:opacity-50">
                <Clipboard className="size-3 text-[var(--accent-ink)]" /> Paste Clipboard
              </button>
              {rawText && (
                <button type="button" onClick={() => { setRawText(''); setError(null); }} disabled={isSubmitting} className="text-[11px] font-bold text-red-300 hover:text-red-200 px-2 py-1 rounded-[6px] bg-red-950/20 border border-red-500/20 transition-colors cursor-pointer min-h-[30px] disabled:opacity-50">
                  Clear
                </button>
              )}
            </div>
          </div>
          <textarea
            id="batch-urls"
            data-autofocus
            rows={4}
            value={rawText}
            readOnly={isSubmitting}
            onChange={(e) => setRawText(e.target.value)}
            spellCheck={false}
            placeholder="Paste media links here (one URL per line)&#10;https://www.youtube.com/watch?v=...&#10;https://www.tiktok.com/@.../video/..."
            className="w-full bg-black/50 border border-white/10 rounded-[10px] p-3 text-xs font-mono text-white placeholder:text-gray-400 outline-none focus:border-[var(--accent)] resize-none leading-relaxed"
          />
        </div>

        {parsedUrls.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3 className="text-[10px] uppercase font-bold text-gray-400 tracking-wider">Batch Items Review ({parsedUrls.length})</h3>
            <ul className="flex flex-col gap-1.5 max-h-[220px] overflow-y-auto pr-1">
              {parsedUrls.map((itemUrl, idx) => (
                <li key={itemUrl} className="p-2 bg-white/5 border border-white/5 rounded-[8px] flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="text-[10px] font-mono font-bold text-gray-400 min-w-4 text-right">{idx + 1}.</span>
                    <span className="text-[10px] uppercase font-bold font-mono px-1.5 py-0.5 rounded-[4px] bg-[var(--accent)]/15 text-[var(--accent-ink)] border border-[var(--accent)]/30 shrink-0">{detectMediaProvider(itemUrl)}</span>
                    <span className="font-mono text-[11px] text-gray-300 truncate" title={itemUrl}>{itemUrl}</span>
                  </div>
                  <button type="button" disabled={isSubmitting} onClick={() => setRawText(parsedUrls.filter((url) => url !== itemUrl).join('\n'))} aria-label={`Remove link ${idx + 1}`} title="Remove from batch" className="size-7 flex items-center justify-center text-gray-400 hover:text-red-400 rounded transition-colors cursor-pointer shrink-0 disabled:opacity-40">
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <div role="alert" className="p-3 bg-red-950/40 border border-red-500/20 text-red-300 text-xs rounded-[8px] flex items-start gap-2">
            <AlertCircle className="size-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}
        {isSubmitting && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-[11px] text-neutral-400" role="status">
              <span>Reading playlists and queueing links</span>
              <span>{queueProgress.completed}/{queueProgress.total}</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden" role="progressbar" aria-label="Batch link processing" aria-valuemin={0} aria-valuemax={queueProgress.total} aria-valuenow={queueProgress.completed}>
              <div className="progress-fill h-full w-full rounded-full" style={{ transform: `translateX(${queueProgress.total ? (queueProgress.completed / queueProgress.total) * 100 - 100 : -100}%)` }} />
            </div>
          </div>
        )}
      </div>

      <div className="sticky bottom-0 bg-[#0A0A0A] px-4 sm:px-7 py-4 border-t border-white/5 flex flex-col sm:flex-row items-center justify-between gap-3">
        <span className="text-xs text-gray-400 text-center sm:text-left">
          {preferences.maxConcurrentDownloads === 1 ? 'One download runs at a time.' : `Up to ${preferences.maxConcurrentDownloads} downloads run at the same time.`} Change this in Settings.
        </span>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button type="button" onClick={onClose} disabled={isSubmitting} className="flex-1 sm:flex-none px-4 py-2.5 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold uppercase tracking-wider text-neutral-300 hover:text-white transition-colors cursor-pointer min-h-[40px] disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={() => void handleQueueBatch()} disabled={isSubmitting || parsedUrls.length === 0} className="flex-1 sm:flex-none px-4 sm:px-6 py-2.5 rounded-[8px] text-xs font-bold uppercase tracking-wider whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer btn-accent shadow-lg min-h-[40px]">
            {isSubmitting ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
            {isSubmitting ? `Queueing ${queueProgress.completed}/${queueProgress.total}` : `Queue All (${parsedUrls.length})`}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

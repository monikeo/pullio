import React, { useEffect, useState } from 'react';
import { Play, ExternalLink, AlertCircle, MonitorPlay } from 'lucide-react';
import Dialog, { DialogCloseButton } from './Dialog';
import Thumb from './Thumb';
import { VideoMetadata } from '../types';
import { getEmbedUrl, canEmbed, formatDuration } from '../lib/utils';
import { sanitizeUrl } from '../lib/security';

const PROVIDER_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  douyin: 'Douyin · 抖音',
  facebook: 'Facebook',
  instagram: 'Instagram',
  bilibili: 'Bilibili',
  twitter: 'X / Twitter',
  reddit: 'Reddit',
  vimeo: 'Vimeo',
  pinterest: 'Pinterest',
  xiaohongshu: 'XiaoHongShu · 小红书',
  soundcloud: 'SoundCloud',
  generic: 'the source site',
  unknown: 'the source site',
};

const TRUSTED_PLAYERS = ['www.youtube.com', 'www.youtube-nocookie.com', 'player.bilibili.com', 'player.vimeo.com'];

/** Only known video players may be embedded, whatever address the media reported. */
function trustedEmbedUrl(metadata: VideoMetadata): string | null {
  const target = canEmbed(metadata.provider) ? getEmbedUrl(metadata.provider, metadata.url) : null;
  if (!target) return null;
  try { return TRUSTED_PLAYERS.includes(new URL(target).hostname) ? target : null; } catch { return null; }
}

interface VideoPreviewModalProps {
  metadata: VideoMetadata;
  onClose: () => void;
}

export default function VideoPreviewModal({ metadata, onClose }: VideoPreviewModalProps) {
  const embedUrl = trustedEmbedUrl(metadata);
  const providerLabel = PROVIDER_LABELS[metadata.provider] || PROVIDER_LABELS.generic;
  const safeSourceUrl = sanitizeUrl(metadata.url);
  const safeThumbnail = metadata.thumbnail ? sanitizeUrl(metadata.thumbnail) : '';
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [iframeTimedOut, setIframeTimedOut] = useState(false);

  useEffect(() => {
    if (!embedUrl || iframeLoaded) return;
    const timeoutId = window.setTimeout(() => setIframeTimedOut(true), 12_000);
    return () => window.clearTimeout(timeoutId);
  }, [embedUrl, iframeLoaded]);

  return (
    <Dialog onClose={onClose} labelledBy="video-preview-title" className="preview-dialog">
      <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 bg-[#0d0d0d] border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <div className="size-6 rounded-[6px] accent-fill hidden sm:flex items-center justify-center shrink-0">
            <MonitorPlay className="size-3.5" />
          </div>
          <div className="min-w-0">
            <h2 id="video-preview-title" className="text-white font-bold text-sm truncate" title={metadata.title}>{metadata.title}</h2>
            <p className="text-[11px] text-gray-400 truncate">
              {[providerLabel, metadata.author, metadata.duration > 0 ? formatDuration(metadata.duration) : ''].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer" aria-label="Open source page (new tab)" className="touch-target flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-bold text-gray-300 hover:text-white transition-colors min-h-[36px]">
            <ExternalLink className="size-3.5" /> <span className="hidden sm:inline">Open Source</span>
          </a>
          <DialogCloseButton onClose={onClose} label="Close preview" />
        </div>
      </div>

      {embedUrl ? (
        <div className="relative bg-black aspect-video max-h-[calc(100dvh-7rem)] w-full">
          {!iframeLoaded && (
            <div role="status" className="absolute inset-0 flex flex-col items-center justify-center bg-[#0a0a0a] z-10 p-4">
              <div className="size-14 rounded-full bg-[var(--accent)]/15 border border-[var(--accent)]/20 flex items-center justify-center mb-4">
                <Play className="size-6 text-[var(--accent-ink)] ml-0.5" />
              </div>
              <div className="h-1.5 w-48 bg-white/5 rounded-full overflow-hidden"><div className="h-full w-full animate-shimmer" /></div>
              <p className="text-xs text-gray-400 mt-3 text-center">
                {iframeTimedOut ? 'The player is taking too long to load.' : 'Loading player...'}
              </p>
              {iframeTimedOut && (
                <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer" className="touch-target mt-3 rounded-lg bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 flex items-center">
                  Open source video
                </a>
              )}
            </div>
          )}
          <iframe
            src={embedUrl}
            className="w-full h-full border-0"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-forms"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            // YouTube refuses to play (error 153) when the page address is not sent with the request.
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            onLoad={() => { setIframeLoaded(true); setIframeTimedOut(false); }}
            title={metadata.title}
          />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4 text-center p-6 sm:p-10">
          {safeThumbnail && (
            <div className="size-32 rounded-[12px] overflow-hidden border border-white/15 shadow-2xl bg-black">
              <Thumb src={safeThumbnail} className="w-full h-full object-cover" fallback={null} />
            </div>
          )}
          <p className="flex items-center gap-2 px-3 py-1.5 bg-orange-500/10 border border-orange-500/20 rounded-full text-[11px] font-bold text-orange-300">
            <AlertCircle className="size-3.5 shrink-0" /> In-browser preview not supported
          </p>
          <div className="w-full max-w-md">
            <p className="text-white font-bold text-base leading-snug break-words line-clamp-4">{metadata.title}</p>
            <p className="text-gray-400 text-sm mt-1 break-words">{metadata.author}</p>
          </div>
          <p className="text-gray-400 text-xs leading-relaxed">This site does not allow its player inside other apps. Open the original link to watch it.</p>
          <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer" className="touch-target flex items-center gap-2 px-5 py-2.5 rounded-[10px] text-xs uppercase tracking-wider btn-accent shadow-lg min-h-[40px]">
            <ExternalLink className="size-3.5" /> Open on {providerLabel}
          </a>
        </div>
      )}
    </Dialog>
  );
}

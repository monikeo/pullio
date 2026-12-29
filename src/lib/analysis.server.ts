import { buildMediaFormatList } from './mediaFormats.server';
import { SubtitleTrackInfo, selectSubtitleTracks } from './subtitles.server';

/** The parts of a yt-dlp info document the API uses. The full document can be several megabytes. */
export interface MediaSummary {
  id: string; extractor: string; title: string; thumbnail: string; author: string; duration: number;
  formats: any[]; subtitles: SubtitleTrackInfo[]; chapters: number; isLive: boolean;
}

export function summarizeMedia(info: any): MediaSummary {
  const thumbnails = Array.isArray(info?.thumbnails) ? info.thumbnails : [];
  return {
    id: String(info?.id || ''),
    extractor: String(info?.extractor_key || info?.extractor || ''),
    title: info?.title || info?.description || '',
    thumbnail: info?.thumbnail || thumbnails[thumbnails.length - 1]?.url || '',
    author: info?.uploader || info?.channel || info?.creator || info?.artist || '',
    duration: Number(info?.duration) || 0,
    formats: buildMediaFormatList(info),
    subtitles: selectSubtitleTracks(info),
    chapters: Array.isArray(info?.chapters) ? info.chapters.length : 0,
    isLive: info?.is_live === true,
  };
}

/** True when the URL's own path or query names a playlist, album, set, board, or showcase. */
export function isPlaylistUrl(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname.toLowerCase();
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  const path = url.pathname.toLowerCase();
  if (on('youtube.com') || on('youtu.be')) return Boolean(url.searchParams.get('list')) || path.startsWith('/playlist');
  if (on('soundcloud.com')) return /\/sets\/[^/]+/.test(path);
  if (on('vimeo.com')) return /\/(?:showcase|album|channels)\/[^/]+\/?$/.test(path);
  if (on('bilibili.com')) return /\/(?:medialist|list|lists)(?:\/|$)|\/channel\/(?:collectiondetail|seriesdetail)/.test(path);
  if (/(^|\.)pinterest\.[a-z.]+$/.test(host)) return path.includes('/boards/');
  // Other sites: only a whole path segment counts, so a video titled "my-playlist-tips" stays a video.
  return path.split('/').some((segment) => ['playlist', 'playlists', 'album', 'albums', 'showcase'].includes(segment)) || url.searchParams.has('list');
}

/** Extra yt-dlp options a platform needs to serve its files. */
export function platformArgs(provider: string): string[] {
  // Bilibili's file servers refuse requests for a whole file at once; browsers always ask for byte ranges.
  return provider === 'bilibili' ? ['--http-chunk-size', '10M'] : [];
}

/** First JSON document in yt-dlp output; posts with several videos print one document per line. */
export function parseFirstJson(stdout: string): any {
  const text = stdout.trim();
  const end = text.indexOf('\n');
  return JSON.parse(end < 0 ? text : text.slice(0, end));
}

function aborted() { return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' }); }

interface Running<T> { promise: Promise<T>; controller: AbortController; users: number }

/**
 * Limits how many links are analyzed at once. Requests for the same link share one process, a
 * result is reused for a few minutes, and work stops when every waiting client has gone.
 */
export class AnalysisPool<T> {
  private cache = new Map<string, { value: T; expires: number }>();
  private running = new Map<string, Running<T>>();
  private waiting: Array<() => void> = [];
  private active = 0;
  private generation = 0;
  private limit: number; private maxWaiting: number; private ttlMs: number; private maxEntries: number; private clock: () => number;

  constructor(options: { limit?: number; maxWaiting?: number; ttlMs?: number; maxEntries?: number; clock?: () => number } = {}) {
    this.limit = options.limit ?? 4; this.maxWaiting = options.maxWaiting ?? 24;
    this.ttlMs = options.ttlMs ?? 3 * 60_000; this.maxEntries = options.maxEntries ?? 50; this.clock = options.clock ?? Date.now;
  }

  get activeCount() { return this.active; }

  /** Forget saved results, for example after cookies or the engine changed. */
  clear() { this.generation++; this.cache.clear(); }

  async run(key: string, task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw aborted();
    const saved = this.cache.get(key);
    if (saved && saved.expires > this.clock()) return saved.value;
    if (saved) this.cache.delete(key);

    let entry = this.running.get(key);
    if (!entry || entry.controller.signal.aborted) {
      if (this.active >= this.limit && this.waiting.length >= this.maxWaiting) {
        throw Object.assign(new Error('Many links are being checked right now. Retry in a moment.'), { status: 429 });
      }
      const controller = new AbortController();
      const created: Running<T> = { controller, users: 0, promise: this.start(key, task, controller.signal) };
      created.promise.catch(() => {});
      const forget = () => { if (this.running.get(key) === created) this.running.delete(key); };
      created.promise.then(forget, forget);
      this.running.set(key, created); entry = created;
    }
    const current = entry; current.users++;
    let onAbort: (() => void) | undefined;
    try {
      if (!signal) return await current.promise;
      return await Promise.race([current.promise, new Promise<never>((_, reject) => {
        onAbort = () => reject(aborted());
        signal.addEventListener('abort', onAbort, { once: true });
      })]);
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      if (--current.users === 0 && this.running.get(key) === current) current.controller.abort();
    }
  }

  private async start(key: string, task: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const enter = () => { signal.removeEventListener('abort', leave); resolve(); };
        const leave = () => { this.waiting = this.waiting.filter((item) => item !== enter); reject(aborted()); };
        this.waiting.push(enter);
        signal.addEventListener('abort', leave, { once: true });
      });
    } else this.active++;
    const generation = this.generation;
    try {
      const value = await task(signal);
      if (generation === this.generation && this.ttlMs > 0) {
        this.cache.set(key, { value, expires: this.clock() + this.ttlMs });
        while (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
      }
      return value;
    } finally {
      // Hand the slot straight to the next request so the limit is never exceeded.
      const next = this.waiting.shift();
      if (next) next(); else this.active--;
    }
  }
}

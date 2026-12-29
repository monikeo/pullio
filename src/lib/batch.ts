import { detectMediaProvider, extractMediaUrl } from './utils';
import { useAppStore } from '../store/useAppStore';
import type { ProviderType } from '../types';

/** Longer than the server's own limit (120 seconds for playlists), so its clear error arrives first. */
export const ANALYSIS_TIMEOUT_MS = 150_000;

export interface BatchMediaItem {
  url: string;
  title: string;
  thumbnail: string;
  provider: ProviderType;
}

function parseUrl(value: string): URL | null {
  try { return new URL(value); } catch { return null; }
}

/** Every distinct media link in pasted text, in order, without tracking parameters. */
export function extractMediaUrls(text: string): string[] {
  const links = (text.match(/https?:\/\/[^\s\u4e00-\u9fa5]+/gi) || []).map(extractMediaUrl).filter((link) => parseUrl(link));
  return [...new Set(links)];
}

/** True for links to a list of media. Looks at the address itself, never at words inside a video title. */
export function looksLikePlaylistUrl(value: string): boolean {
  const url = parseUrl(value);
  if (!url) return false;
  const path = url.pathname.toLowerCase();
  const provider = detectMediaProvider(value);
  if (url.searchParams.has('list')) return true;
  if (/\/(?:playlists?|albums?|showcase|channels|medialist|collectiondetail|seriesdetail)(?:\/|$)/.test(path)) return true;
  if (provider === 'pinterest') return path.includes('/boards/');
  if (provider === 'soundcloud') return path.includes('/sets/');
  return false;
}

/** Expand recognized playlist links so batch actions queue every item, not only the first one. */
export async function expandBatchUrl(url: string): Promise<BatchMediaItem[]> {
  const provider = detectMediaProvider(url);
  if (!looksLikePlaylistUrl(url)) {
    return [{ url, title: '', thumbnail: '', provider }];
  }

  let response: Response;
  try {
    response = await fetch('/api/analyze', {
      method: 'POST',
      signal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error('Playlist analysis timed out. Check your connection and retry.');
    }
    throw new Error('The server did not answer. Check the connection and retry.');
  }
  const metadata = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(metadata?.error || 'Could not read this playlist.');
  }
  if (!metadata || typeof metadata !== 'object') {
    throw new Error('The extractor returned an invalid playlist response. Please retry.');
  }

  if (!metadata.isPlaylist) {
    return [{ url: metadata.url || url, title: metadata.title || '', thumbnail: metadata.thumbnail || '', provider: metadata.provider || provider }];
  }

  const items = Array.isArray(metadata.playlistItems) ? metadata.playlistItems : [];
  if (items.length === 0) {
    throw new Error('This playlist did not return any downloadable items.');
  }

  return items
    .filter((item: any) => typeof item?.url === 'string' && /^https?:\/\//i.test(item.url))
    .map((item: any) => ({
      url: item.url,
      title: typeof item.title === 'string' ? item.title : '',
      thumbnail: typeof item.thumbnail === 'string' ? item.thumbnail : '',
      provider: metadata.provider || provider,
    }));
}

export interface QueueOptions {
  itag: string | number;
  type: 'video' | 'audio';
  targetContainer?: string;
}

export interface QueueResult {
  queued: number;
  duplicates: number;
  failed: BatchMediaItem[];
  /** Why the first failed item was rejected. Empty when nothing failed. */
  firstError: string;
}

/** Queue items one after another and keep going when one fails. The open tab does not change. */
export async function queueItems(items: BatchMediaItem[], options: QueueOptions, onProgress: (completed: number) => void = () => {}): Promise<QueueResult> {
  const result: QueueResult = { queued: 0, duplicates: 0, failed: [], firstError: '' };
  const { preferences, acceptDownloadResponse } = useAppStore.getState();
  for (const [index, item] of items.entries()) {
    try {
      const response = await fetch('/api/queue', {
        method: 'POST',
        signal: AbortSignal.timeout(45_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: item.url,
          itag: options.itag,
          title: item.title || `Batch ${item.provider.toUpperCase()} Item`,
          thumbnail: item.thumbnail,
          provider: item.provider,
          type: options.type,
          targetContainer: options.targetContainer,
          maxConcurrentDownloads: preferences.maxConcurrentDownloads,
          filenameTemplate: preferences.filenameTemplate,
          filenameQuality: String(options.itag),
          embedMetadata: preferences.embedMetadata,
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'The server rejected this link.');
      if (typeof data?.jobId !== 'string' || !data.jobId) throw new Error('The server did not confirm a download job.');
      acceptDownloadResponse(data, { open: false });
      if (data.duplicate) result.duplicates++; else result.queued++;
    } catch (error) {
      result.failed.push(item);
      const unreachable = !(error instanceof Error) || error.name === 'TimeoutError' || error.name === 'TypeError';
      result.firstError ||= unreachable ? 'The server did not answer. Check the connection and retry.' : error.message;
    }
    onProgress(index + 1);
  }
  return result;
}

/** Expand every link, then queue what it contains. Links that cannot be read are reported as failed. */
export async function queueLinks(urls: string[], options: QueueOptions, onProgress: (completed: number) => void = () => {}): Promise<QueueResult> {
  const total: QueueResult = { queued: 0, duplicates: 0, failed: [], firstError: '' };
  for (const [index, url] of urls.entries()) {
    try {
      const part = await queueItems(await expandBatchUrl(url), options);
      total.queued += part.queued;
      total.duplicates += part.duplicates;
      total.failed.push(...part.failed);
      total.firstError ||= part.firstError;
    } catch (error) {
      total.failed.push({ url, title: '', thumbnail: '', provider: detectMediaProvider(url) });
      total.firstError ||= error instanceof Error ? error.message : 'Could not read this link.';
    }
    onProgress(index + 1);
  }
  return total;
}

/** Show the queued transfers, and say so when some links were skipped because they are already there. */
export function openQueuedTransfers(result: QueueResult): void {
  if (result.duplicates) useAppStore.setState({ downloadNotice: describeQueueResult(result), duplicateJobId: null });
  useAppStore.getState().setActiveTab('transfers');
}

/** One sentence for the user, such as "Queued 3 downloads. 1 was already in your transfers." */
export function describeQueueResult({ queued, duplicates }: QueueResult): string {
  const parts = queued || !duplicates ? [`Queued ${queued} download${queued === 1 ? '' : 's'}.`] : [];
  if (duplicates) parts.push(`${duplicates} ${duplicates === 1 ? 'was' : 'were'} already in your transfers.`);
  return parts.join(' ');
}

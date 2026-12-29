/** Small browser helpers with fallbacks for plain-HTTP addresses and older browsers. */

/** A random UUID. `crypto.randomUUID` does not exist when Pullio is opened over plain HTTP on a network address. */
let lastWarmUp = -Infinity;
/** Ask the server to get yt-dlp ready, because a link is about to be entered. */
export function warmEngine() {
  if (performance.now() - lastWarmUp < 60_000) return;
  lastWarmUp = performance.now();
  void fetch('/api/engine/warm', { method: 'POST' }).catch(() => {});
}

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Abort when any of the signals aborts (`AbortSignal.any` is missing before Safari 17.4 and Chrome 116). */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const controller = new AbortController();
  const abort = (signal: AbortSignal) => controller.abort(signal.reason);
  for (const signal of signals) {
    if (signal.aborted) { abort(signal); break; }
    signal.addEventListener('abort', () => abort(signal), { once: true, signal: controller.signal });
  }
  return controller.signal;
}

/** Copy text. Returns false when the browser refuses, so the caller can say so. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* Permission denied: try the older method below. */ }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.appendChild(field);
  field.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { field.remove(); }
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** iPhone, iPod and iPad. iPadOS reports itself as a Mac, but Macs have no touch screen. */
export function isAppleMobile(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function startFileDownload(href: string, name = '') {
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Save a file from the server after checking that it still exists. Returns an error message, or null when it started. */
export async function saveServerFile(href: string, name = ''): Promise<string | null> {
  try {
    const response = await fetch(href, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (response.status === 404) return 'This file is no longer on the server. Files are kept for 24 hours. Download it again from its link.';
    if (!response.ok) return 'The server could not open this file. Retry in a moment.';
  } catch {
    return 'The server cannot be reached. Check your connection and retry.';
  }
  startFileDownload(href, name);
  return null;
}

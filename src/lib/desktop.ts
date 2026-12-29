import { watchLocalState } from './localState';

import type { UpdateStatus } from './updater.server';

export type { UpdateStatus };
export interface DesktopSettings { version: string; folder: string; keepRunning: boolean; autostart: boolean; autoUpdate: boolean; smartCopy: boolean; browserButton: boolean; update: UpdateStatus }

/** Set by the server when this page runs in the desktop app's window. Null in a browser. */
export const desktop: { version: string } | null = typeof window === 'undefined' ? null : (window as { __PULLIO_DESKTOP__?: { version: string } }).__PULLIO_DESKTOP__ ?? null;

export async function desktopRequest<T = void>(path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/desktop${path}`, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch { throw new Error('Pullio did not answer. Try again in a moment.'); }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || 'That did not work. Try again.');
  return data as T;
}

/** The transfer or conversion an address belongs to. */
export const fileIdOf = (address: string | undefined) => address?.match(/^\/api\/(?:files|convert\/download)\/([\w-]{1,64})$/)?.[1];

/** Show a finished file, or the download folder itself, in Explorer. Returns an error message or null. */
export async function showInFolder(id?: string): Promise<string | null> {
  try { await desktopRequest('/show', id ? { id } : {}, 60_000); return null; } catch (error) { return (error as Error).message; }
}

/**
 * The window's address has a new port at every start, and browser storage belongs to an address.
 * So the server keeps a copy of it and puts it back before the app starts.
 */
export function keepStateOnDisk() {
  if (!desktop) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (leaving = false) => {
    clearTimeout(timer); timer = undefined;
    const body = JSON.stringify(Object.fromEntries(Object.entries(localStorage)));
    // Browsers finish a request of a closing page only when it is small.
    void fetch('/api/desktop/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, keepalive: leaving && body.length < 60_000 }).catch(() => {});
  };
  watchLocalState(() => { timer ??= setTimeout(send, 250); });
  window.addEventListener('pagehide', () => { if (timer) send(true); });
}

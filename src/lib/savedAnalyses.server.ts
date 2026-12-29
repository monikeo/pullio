import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { seal, unseal } from './cookieStore.server';

/** A file for yt-dlp. Call `release` when the run has ended. */
export interface SavedAnalysis { file: string; release: () => Promise<void> }
interface Saved { file: string; expires: number; written: Promise<boolean> }

/**
 * Keeps yt-dlp's full answer about a link for a short time, so the download that usually follows
 * does not ask the site for all of it again. The files hold temporary media addresses and possibly
 * session cookies, so they stay in the private data folder and are removed as soon as they expire.
 * With a key (desktop app) they are encrypted, and readable only while a download uses them.
 */
export class SavedAnalyses {
  private saved = new Map<string, Saved>();
  private ttlMs: number; private maxEntries: number; private clock: () => number; private key?: Buffer;

  constructor(private readonly directory: string, options: { ttlMs?: number; maxEntries?: number; clock?: () => number; key?: Buffer } = {}) {
    this.key = options.key; this.ttlMs = options.ttlMs ?? 15 * 60_000; this.maxEntries = options.maxEntries ?? 50; this.clock = options.clock ?? Date.now;
  }

  /** Remove files left behind by a crash. */
  async cleanUp() {
    const names = await fs.readdir(this.directory).catch(() => [] as string[]);
    await Promise.all(names.filter((name) => /^analysis-[0-9a-f-]{36}\.(?:json|sealed)$/.test(name)).map((name) => this.remove(path.join(this.directory, name))));
  }

  save(url: string, info: any) {
    void this.forget(url);
    // A live stream's addresses change all the time, and a list has to be looked up item by item.
    if (!Array.isArray(info?.formats) || !info.formats.length || info.is_live || info._type && info._type !== 'video') return;
    // Machine-translated captions are most of the size and are never part of a download.
    const { automatic_captions: _captions, heatmap: _heatmap, ...rest } = info;
    const file = path.join(this.directory, `analysis-${crypto.randomUUID()}.${this.key ? 'sealed' : 'json'}`);
    const text = JSON.stringify(rest);
    const written = fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
      .then(() => fs.writeFile(file, this.key ? seal(this.key, text) : text, { mode: 0o600 }))
      .then(() => true, async () => { await this.remove(file); return false; });
    this.saved.set(url, { file, expires: this.clock() + this.ttlMs, written });
    while (this.saved.size > this.maxEntries) void this.forget(this.saved.keys().next().value!);
  }

  /** The file for a link, or null when there is none or it is too old. */
  async open(url: string): Promise<SavedAnalysis | null> {
    const entry = this.saved.get(url);
    if (!entry) return null;
    if (entry.expires <= this.clock() || !await entry.written) { await this.forget(url); return null; }
    if (this.saved.get(url) !== entry) return null;
    if (!this.key) return { file: entry.file, release: async () => {} };
    const file = path.join(this.directory, `analysis-${crypto.randomUUID()}.json`);
    try {
      await fs.writeFile(file, unseal(this.key, await fs.readFile(entry.file)), { encoding: 'utf8', mode: 0o600 });
    } catch { await Promise.all([this.remove(file), this.forget(url)]); return null; }
    return { file, release: () => this.remove(file) };
  }

  async forget(url: string) {
    const entry = this.saved.get(url);
    if (!entry) return;
    this.saved.delete(url);
    await entry.written; await this.remove(entry.file);
  }

  async removeExpired() {
    await Promise.all([...this.saved].filter(([, entry]) => entry.expires <= this.clock()).map(([url]) => this.forget(url)));
  }

  async clear() { await Promise.all([...this.saved.keys()].map((url) => this.forget(url))); }

  private remove(file: string) { return fs.rm(file, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import updateKeys from './updateKeys.json';

/** Set only while the update test builds its own copy of the server. A released app has no way to change these. */
declare const PULLIO_TEST_UPDATES: UpdateSource | undefined;
interface UpdateSource { keys: string[]; base: string; /** Before the first look. */ firstMs?: number; /** Nobody has used the window for this long before an update installs by itself. */ quietMs?: number }
export const updateSource = (): UpdateSource => typeof PULLIO_TEST_UPDATES === 'undefined'
  ? { keys: updateKeys, base: 'https://github.com/monikeo/pullio/releases' }
  : PULLIO_TEST_UPDATES;

/** What the signature of a release covers. The version is part of it, so an old installer cannot pose as a new one. */
export interface Release { app: 'pullio-windows-x64'; version: string; size: number; sha256: string }

export interface UpdateStatus {
  /** `off`: this build has no key, so it cannot check anything. */
  phase: 'off' | 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'failed';
  version: string;
  next?: string;
  progress?: number;
  error?: string;
}

const PURPOSE = 'Pullio update 1\n';
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const MAX_LIST_BYTES = 64 * 1024;
const MAX_INSTALLER_BYTES = 400 * 1024 * 1024;
/** A version that did not get installed is not tried again and again by itself. */
const MAX_TRIES = 2;
const HOUR = 60 * 60_000;

export const installerName = (version: string) => `Pullio_${version}_x64-setup.exe`;

export function isNewer(next: string, current: string): boolean {
  if (!VERSION.test(next) || !VERSION.test(current)) return false;
  const [a, b] = [next, current].map((version) => version.split('.').map(Number));
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}

/** The text of `update.json`. Used by the release script, which holds the private key. */
export function signRelease(release: Release, privateKey: crypto.KeyObject): string {
  const signed = Buffer.from(JSON.stringify(release));
  return JSON.stringify({ signed: signed.toString('base64'), signature: crypto.sign(null, Buffer.concat([Buffer.from(PURPOSE), signed]), privateKey).toString('base64') });
}

/** Reads `update.json`. Nothing inside is used before one of the known keys confirms the signature. */
export function readRelease(text: string, keys: string[]): Release {
  let envelope: any;
  try { envelope = JSON.parse(text); } catch { envelope = null; }
  if (typeof envelope?.signed !== 'string' || typeof envelope?.signature !== 'string') throw new Error('The update information is damaged.');
  const signed = Buffer.from(envelope.signed, 'base64'); const signature = Buffer.from(envelope.signature, 'base64');
  const genuine = keys.some((key) => crypto.verify(null, Buffer.concat([Buffer.from(PURPOSE), signed]), crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), signature));
  if (!genuine) throw new Error('The update is not signed by Pullio, so it was not used.');
  const release = JSON.parse(signed.toString('utf8')) as Release;
  if (release.app !== 'pullio-windows-x64' || !VERSION.test(release.version) || !/^[0-9a-f]{64}$/.test(release.sha256) || !Number.isInteger(release.size) || release.size < 1 || release.size > MAX_INSTALLER_BYTES) throw new Error('The update information is damaged.');
  return release;
}

async function hashOf(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Finds, downloads and checks new versions of the desktop app. Installing is up to the app itself. */
export class Updater {
  private state: Pick<UpdateStatus, 'phase' | 'next' | 'progress' | 'error'>;
  private release: Release | null = null;
  private running: Promise<void> | null = null;
  private stopping = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: { version: string; directory: string; keys: string[]; base: string; onReady: (version: string) => void; stallMs?: number }) {
    this.state = { phase: options.keys.length ? 'idle' : 'off' };
  }

  status(): UpdateStatus { return { version: this.options.version, ...this.state }; }

  /** Look once a day, or again after an hour without a connection, as long as `wanted` says so. */
  schedule(wanted: () => boolean, firstMs = 60_000) {
    // The installer that brought this version is not needed any more, and its attempts were not in vain.
    void this.tidy((version) => isNewer(version, this.options.version));
    try { if (!isNewer(JSON.parse(fs.readFileSync(this.triesFile, 'utf8')).version, this.options.version)) fs.rmSync(this.triesFile); } catch {}
    if (this.state.phase === 'off') return;
    const next = (delay: number) => {
      this.timer = setTimeout(async () => {
        if (wanted()) await this.check();
        if (!this.stopping.signal.aborted) next(this.state.phase === 'failed' ? HOUR : 24 * HOUR);
      }, delay);
      this.timer.unref();
    };
    next(firstMs);
  }

  stop() { clearTimeout(this.timer); this.stopping.abort(); }

  /** Look for a new version and download it. Never throws; the result is in `status`. */
  check(): Promise<void> {
    if (this.state.phase === 'off' || this.state.phase === 'ready') return Promise.resolve();
    return this.running ??= this.find().catch((error) => {
      const text = error?.syscall && error?.path ? 'Pullio could not save the update. Check that your disk has free space.'
        : error instanceof Error && error.message.startsWith('The update') ? error.message
        : 'Pullio could not get updates from GitHub. Check your connection and try again.';
      this.state = { phase: 'failed', error: text };
    }).finally(() => { this.running = null; });
  }

  /** The installer, checked once more right before it runs. */
  async installer(): Promise<string> {
    const file = this.release && this.file(this.release);
    if (this.state.phase !== 'ready' || !file) throw new Error('No update is ready.');
    if (!fs.existsSync(file) || await hashOf(file) !== this.release!.sha256) {
      fs.rmSync(file, { force: true }); this.state = { phase: 'idle' };
      throw new Error('The downloaded update was changed or removed. Check for updates again.');
    }
    return file;
  }

  /** False when this version was tried before without success. Then only the person can start it. */
  mayInstallAlone(): boolean { return this.state.phase === 'ready' && this.tries() < MAX_TRIES; }

  /** The app is about to run the installer. */
  countTry() {
    if (!this.release) return;
    try { fs.writeFileSync(this.triesFile, JSON.stringify({ version: this.release.version, count: this.tries() + 1 })); } catch {}
  }

  private get triesFile() { return path.join(this.options.directory, 'tries.json'); }
  private tries(): number {
    try { const tries = JSON.parse(fs.readFileSync(this.triesFile, 'utf8')); return tries.version === this.release?.version && Number.isInteger(tries.count) ? tries.count : 0; } catch { return 0; }
  }

  private file(release: Release) { return path.join(this.options.directory, installerName(release.version)); }

  private async find() {
    const { version, directory, keys, base, onReady } = this.options;
    this.state = { phase: 'checking' };
    const response = await this.get(`${base}/latest/download/update.json`, 20_000);
    if (response.status === 404) { await response.body?.cancel(); this.state = { phase: 'current' }; return; } // Nothing was released yet.
    const chunks: Buffer[] = []; let received = 0;
    for await (const chunk of this.body(response)) { received += chunk.length; if (received > MAX_LIST_BYTES) throw new Error('The update information is damaged.'); chunks.push(chunk); }
    const release = readRelease(Buffer.concat(chunks).toString('utf8'), keys);
    if (!isNewer(release.version, version)) { this.state = { phase: 'current' }; return; }

    this.release = release; const file = this.file(release);
    await fs.promises.mkdir(directory, { recursive: true }); await this.tidy((other) => other === release.version);
    if (!fs.existsSync(file) || await hashOf(file) !== release.sha256) await this.download(release, file);
    this.state = { phase: 'ready', next: release.version };
    onReady(release.version);
  }

  private async download(release: Release, file: string) {
    this.state = { phase: 'downloading', next: release.version, progress: 0 };
    // The address is built here from the signed version, never taken from the list.
    const response = await this.get(`${this.options.base}/download/v${release.version}/${installerName(release.version)}`, 30_000);
    const part = `${file}.part`; const hash = crypto.createHash('sha256'); let received = 0;
    const output = await fs.promises.open(part, 'w', 0o600);
    try {
      for await (const chunk of this.body(response)) {
        received += chunk.length;
        if (received > release.size) throw new Error('The update has the wrong size, so it was not used.');
        hash.update(chunk); await output.write(chunk);
        this.state = { ...this.state, progress: Math.floor(received / release.size * 100) };
      }
      if (received !== release.size || hash.digest('hex') !== release.sha256) throw new Error('The update did not match its signature, so it was not used.');
      await output.sync();
    } catch (error) { await output.close(); await fs.promises.rm(part, { force: true }); throw error; }
    await output.close();
    await fs.promises.rename(part, file);
  }

  /** Follows GitHub to its file server, but never from a secure address to an open one. */
  private async get(address: string, timeoutMs: number): Promise<Response> {
    const secure = address.startsWith('https:');
    for (let hop = 0; hop < 5; hop++) {
      const late = AbortSignal.timeout(timeoutMs); const controller = new AbortController(); const abort = () => controller.abort();
      late.addEventListener('abort', abort); this.stopping.signal.addEventListener('abort', abort, { once: true });
      const response = await fetch(address, { redirect: 'manual', signal: controller.signal, headers: { 'User-Agent': `Pullio/${this.options.version}`, Accept: 'application/octet-stream' } });
      late.removeEventListener('abort', abort); // From here on, `body` watches for a stalled transfer.
      if (response.status < 300 || response.status >= 400) {
        if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
        return response;
      }
      const next = new URL(response.headers.get('location') || '', address); await response.body?.cancel();
      if (secure && next.protocol !== 'https:') throw new Error('The update server sent an unsafe address.');
      address = next.href;
    }
    throw new Error('too many redirects');
  }

  private async *body(response: Response): AsyncGenerator<Buffer> {
    if (!response.ok || !response.body) throw new Error('The update could not be downloaded. Try again later.');
    const reader = response.body.getReader();
    try {
      while (true) {
        let timer: ReturnType<typeof setTimeout>;
        const stalled = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('stalled')), this.options.stallMs ?? 60_000); });
        const { done, value } = await Promise.race([reader.read(), stalled]).finally(() => clearTimeout(timer));
        if (done) return;
        yield Buffer.from(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
  }

  /** Deletes installers of all other versions, and downloads that did not finish. */
  private async tidy(keep: (version: string) => boolean) {
    for (const name of await fs.promises.readdir(this.options.directory).catch(() => [] as string[])) {
      const found = /^Pullio_([\d.]+)_x64-setup\.exe(\.part)?$/.exec(name);
      // The installer that has just started Pullio can still be open for a moment.
      if (found && (found[2] || !keep(found[1]))) await fs.promises.rm(path.join(this.options.directory, name), { force: true, maxRetries: 5, retryDelay: 1000 }).catch(() => {});
    }
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import express, { type NextFunction, type Request, type Response } from 'express';
import { mediaPageIn, sentPage, type MediaPage } from './mediaPage';
import { OFFER_PAGE, OFFER_SCRIPT, OFFER_STYLE } from './offerPage.server';
import { writeInOneStep } from './savedFiles.server';
import { sanitizeUserPreferences } from './security';
import { Updater, updateSource } from './updater.server';

/** What the desktop app hands to the server it starts. */
export interface DesktopStart {
  /** Opens the window's session. New at every start. */
  secret: string;
  /** Encrypts cookies. Kept by the app under the Windows account's own protection. */
  key: Buffer;
  /** Where files go until the person chooses a folder. */
  downloads: string;
}

interface DesktopSettings { folder: string; keepRunning: boolean; trayNoticeShown: boolean; autoUpdate: boolean; smartCopy: boolean; browserButton: boolean }
type Reply = { value?: unknown; error?: string };
/** What the small window next to the clock shows. */
interface Offer extends MediaPage { id: string; note?: string; at: number }

const SESSION_COOKIE = 'pullio_window';
const STATE_KEY = /^(?:pullio|mediagrabber)[\w.-]{0,60}$/;
const MAX_STATE_BYTES = 6 * 1024 * 1024;


/** Read and remove the desktop settings from the environment, so yt-dlp and FFmpeg never inherit them. */
export function readDesktopStart(environment: NodeJS.ProcessEnv = process.env): DesktopStart | null {
  const raw = environment.PULLIO_DESKTOP;
  delete environment.PULLIO_DESKTOP;
  if (!raw) return null;
  let value: any;
  try { value = JSON.parse(raw); } catch { value = null; }
  const hex = /^[0-9a-f]{64}$/;
  if (!hex.test(value?.secret) || !hex.test(value?.key) || typeof value?.downloads !== 'string' || !path.isAbsolute(value.downloads)) throw new Error('The desktop app sent settings this server cannot read. Install Pullio again.');
  return { secret: value.secret, key: Buffer.from(value.key, 'hex'), downloads: value.downloads };
}

function sameText(a: string, b: string): boolean {
  const [first, second] = [a, b].map((text) => crypto.createHash('sha256').update(text).digest());
  return crypto.timingSafeEqual(first, second);
}

/**
 * The connection between this server and the desktop app that started it.
 *
 * The page itself gets no access to Windows. It asks this server, which only knows a few fixed
 * requests, and those go to the app as JSON lines over a pipe that no other program can reach.
 * The same pipe tells the server to stop: when the app ends in any way, the pipe closes.
 */
export class DesktopConnection {
  readonly settings: DesktopSettings;
  private readonly session = crypto.randomBytes(32).toString('hex');
  private readonly startId = crypto.randomUUID();
  private readonly settingsFile: string;
  private readonly stateFile: string;
  private waiting = new Map<string, (reply: Reply) => void>();
  private state: Record<string, string> = {};
  private writing: Promise<void> = Promise.resolve();
  private lastActivity = '';
  private running = 0;
  private offer: Offer | null = null;
  private quietTimer?: ReturnType<typeof setTimeout>;
  private readonly updates = updateSource();
  readonly updater: Updater;

  constructor(private readonly start: DesktopStart, directory: string, private readonly options: { version: string; stop: () => void; openPages: () => number; input?: Readable; output?: Writable }) {
    this.settingsFile = path.join(directory, 'desktop.json'); this.stateFile = path.join(directory, 'window-state.json');
    const saved = this.readJson(this.settingsFile);
    this.settings = {
      folder: typeof saved.folder === 'string' && path.isAbsolute(saved.folder) ? saved.folder : path.join(start.downloads, 'Pullio'),
      keepRunning: saved.keepRunning !== false, trayNoticeShown: saved.trayNoticeShown === true, autoUpdate: saved.autoUpdate !== false,
      // Reading copied text needs a clear yes.
      smartCopy: saved.smartCopy === true,
      browserButton: saved.browserButton === true,
    };
    this.updater = new Updater({ ...this.updates, version: options.version, directory: path.join(directory, 'updates'), onReady: (version) => void this.offerUpdate(version) });
    this.state = this.cleanState(this.readJson(this.stateFile)) || {};
    const lines = readline.createInterface({ input: options.input || process.stdin });
    lines.on('line', (line) => this.receive(line));
    lines.on('close', () => { for (const answer of this.waiting.values()) answer({ error: 'Pullio is closing.' }); this.waiting.clear(); options.stop(); });
  }

  // ── To and from the app ──────────────────────────────────────────────────

  send(message: Record<string, unknown>): Promise<void> {
    return new Promise((resolve) => { (this.options.output || process.stdout).write(`${JSON.stringify(message)}\n`, () => resolve()); });
  }

  /** Tell the app that the window can open. */
  ready(port: number) {
    this.send({ type: 'ready', port, ...this.shellSettings() });
    this.updater.schedule(() => this.settings.autoUpdate, this.updates.firstMs);
  }

  /** Report running work, for the tray icon and before quitting. */
  activity(downloads: number, conversions: number) {
    const text = `${downloads}/${conversions}`;
    if (text === this.lastActivity) return;
    this.lastActivity = text; this.running = downloads + conversions; this.send({ type: 'activity', downloads, conversions });
    if (!this.running) this.updateWhenQuiet();
  }

  // ── Updates ──────────────────────────────────────────────────────────────

  /** A checked installer is ready. Automatic updates install it when Pullio quits, or while nobody uses it. */
  private async offerUpdate(version: string) {
    if (!this.settings.autoUpdate || !this.updater.mayInstallAlone()) return;
    try { this.send({ type: 'update', path: await this.updater.installer(), now: false }); } catch { return; }
    if (this.options.openPages()) this.notify(`Pullio ${version} is ready`, 'It installs when you quit Pullio. To use it now, open Settings.');
    this.updateWhenQuiet();
  }

  /** Call when the window's page closes or the last work ends. */
  updateWhenQuiet() {
    clearTimeout(this.quietTimer);
    if (this.updater.status().phase !== 'ready') return;
    this.quietTimer = setTimeout(async () => {
      if (!this.settings.autoUpdate || this.running || this.options.openPages() || !this.updater.mayInstallAlone()) return;
      try { this.send({ type: 'update', path: await this.updater.installer(), now: true, hidden: true }); } catch { /* It is looked up again tomorrow. */ }
    }, this.updates.quietMs ?? 60_000);
    this.quietTimer.unref();
  }

  /** The app quits. A waiting update can be days old, so it is only installed when it passes the check again. */
  private async quit(update: boolean) {
    clearTimeout(this.quietTimer); this.updater.stop();
    if (update) try { await this.updater.installer(); this.updater.countTry(); await this.send({ type: 'update-checked' }); } catch (error) { console.error(`The update was not installed: ${(error as Error).message}`); }
    this.options.stop();
  }

  private ask(message: Record<string, unknown>, timeoutMs: number): Promise<Reply> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (reply: Reply) => { clearTimeout(timer); this.waiting.delete(id); resolve(reply); };
      const timer = setTimeout(() => finish({ error: 'Windows did not answer. Try again.' }), timeoutMs);
      this.waiting.set(id, finish); this.send({ ...message, id });
    });
  }

  private receive(line: string) {
    let message: any;
    try { message = JSON.parse(line); } catch { return; }
    if (message?.type === 'reply') this.waiting.get(message.id)?.({ value: message.value, error: typeof message.error === 'string' ? message.error : undefined });
    else if (message?.type === 'stop') void this.quit(message.update === true);
    else if (message?.type === 'tray-notice-shown') this.update({ trayNoticeShown: true });
    else if (message?.type === 'copied' && this.settings.smartCopy) this.makeOffer(mediaPageIn(message.text));
    // Any website can try to send a link. The person decides whether Pullio listens.
    else if (message?.type === 'offer' && !this.settings.browserButton) this.notify('The browser button is off', 'To use it, turn it on in Pullio: Settings, Windows app.');
    else if (message?.type === 'offer') this.makeOffer(sentPage(message.link) || { url: '', label: 'No video on this page', choices: [], note: 'Open the page of one video first, then press the button again.' });
  }

  private shellSettings() { return { folder: this.settings.folder, keepRunning: this.settings.keepRunning, trayNotice: !this.settings.trayNoticeShown, smartCopy: this.settings.smartCopy }; }

  private update(changes: Partial<DesktopSettings>) {
    Object.assign(this.settings, changes);
    this.send({ type: 'settings', ...this.shellSettings() });
    return this.write(this.settingsFile, JSON.stringify(this.settings));
  }

  // ── Offers ───────────────────────────────────────────────────────────────

  /** Shows a link in the small window. Nothing is looked up or downloaded before a click there. */
  private makeOffer(page: MediaPage & { note?: string } | null) {
    // Some programs write the same text to the clipboard more than once.
    if (!page || this.offer?.url === page.url && Date.now() - this.offer.at < 2000) return;
    this.offer = { ...page, id: crypto.randomUUID(), at: Date.now() };
    this.send({ type: 'offer', id: this.offer.id });
    // An update must not close the window under someone's hand.
    this.updateWhenQuiet();
  }

  /** The request that downloads a link the way the person has set up Pullio. */
  private downloadOf(url: string, type: 'video' | 'audio') {
    let saved: unknown = null;
    try { saved = JSON.parse(this.state.mediagrabber_prefs || 'null'); } catch { /* The defaults are fine. */ }
    const { defaultFormat, filenameTemplate, embedMetadata, maxConcurrentDownloads } = sanitizeUserPreferences(saved);
    const quality = defaultFormat.startsWith('audio-') === (type === 'audio') ? defaultFormat : type === 'audio' ? 'audio-320' : 'best';
    return { url, type, quality, filenameQuality: quality, filenameTemplate, embedMetadata, maxConcurrentDownloads, background: true };
  }

  /** The small window added a download. The page finds it when it asks again. */
  transfersChanged() { this.send({ type: 'transfers' }); }

  // ── The window's session ─────────────────────────────────────────────────

  /** Only the app's own window has the session cookie. Browsers and other programs are refused. */
  isWindow(request: IncomingMessage): boolean {
    const cookie = (request.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`));
    return Boolean(cookie) && sameText(cookie!.slice(SESSION_COOKIE.length + 1), this.session);
  }

  /** Everything the window needs before the normal routes. Register this first. */
  gate() {
    const router = express.Router();
    router.get('/desktop/start', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (typeof req.query.key !== 'string' || !sameText(req.query.key, this.start.secret)) return res.status(403).type('text/plain').send('Open Pullio from its own window.');
      // The port changes at every start, and cookies ignore ports, so an older value is simply replaced.
      res.cookie(SESSION_COOKIE, this.session, { httpOnly: true, sameSite: 'lax', path: '/' });
      const link = typeof req.query.url === 'string' ? req.query.url : '';
      res.redirect(303, req.query.offer ? '/desktop/offer' : link ? `/?url=${encodeURIComponent(link)}` : '/');
    });
    router.use((req: Request, res: Response, next: NextFunction) => {
      if (this.isWindow(req)) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).type('text/plain').send('Open Pullio from its own window.');
    });
    return router;
  }

  /** The start page, with the window's saved settings loaded before the app's own code. */
  page(indexFile: string) {
    const router = express.Router();
    router.get(['/', '/index.html'], async (_req, res, next) => {
      try {
        const html = await fs.promises.readFile(indexFile, 'utf8');
        res.setHeader('Cache-Control', 'no-store');
        res.type('html').send(html.replace('</head>', '  <script src="/desktop/state.js"></script>\n  </head>'));
      } catch (error) { next(error); }
    });
    for (const [address, type, content] of [['', 'html', OFFER_PAGE], ['.css', 'css', OFFER_STYLE], ['.js', 'application/javascript', OFFER_SCRIPT]]) {
      router.get(`/desktop/offer${address}`, (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.type(type).send(content); });
    }
    router.get('/desktop/state.js', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      // The page's own storage starts empty, because the address has a new port each time. A reload keeps what it has.
      const info = { version: this.options.version };
      res.type('application/javascript').send(`(() => {
  window.__PULLIO_DESKTOP__ = ${JSON.stringify(info)};
  const id = ${JSON.stringify(this.startId)}, saved = ${JSON.stringify(this.state).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};
  try {
    if (sessionStorage.getItem('pullio_desktop_start') === id) return;
    localStorage.clear();
    for (const [name, value] of Object.entries(saved)) localStorage.setItem(name, value);
    sessionStorage.setItem('pullio_desktop_start', id);
  } catch {}
})();\n`);
    });
    return router;
  }

  // ── Requests from the page ───────────────────────────────────────────────

  /** `show` finds a saved file by its transfer ID, saving it again when it was moved or deleted. */
  api(show: (id: string) => Promise<string>) {
    const router = express.Router();
    const failure = (res: Response, error: unknown, status = 500) => res.status(status).json({ error: error instanceof Error ? error.message : String(error) });

    router.get('/', async (_req, res) => {
      const autostart = await this.ask({ type: 'autostart' }, 5000);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ version: this.options.version, folder: this.settings.folder, keepRunning: this.settings.keepRunning, autoUpdate: this.settings.autoUpdate, smartCopy: this.settings.smartCopy, browserButton: this.settings.browserButton, autostart: autostart.value === true, update: this.updater.status() });
    });

    router.get('/update', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(this.updater.status()); });

    router.put('/state', express.json({ limit: MAX_STATE_BYTES }), async (req, res) => {
      const state = this.cleanState(req.body);
      if (!state) return failure(res, 'These settings cannot be saved.', 400);
      this.state = state; await this.write(this.stateFile, JSON.stringify(state));
      res.status(204).end();
    });

    router.use(express.json({ limit: '16kb' }));

    router.post('/settings', async (req, res) => {
      const { keepRunning, autostart, autoUpdate, smartCopy, browserButton } = req.body || {};
      if (![keepRunning, autostart, autoUpdate, smartCopy, browserButton].every((value) => value === undefined || typeof value === 'boolean')) return failure(res, 'Choose on or off.', 400);
      if (keepRunning !== undefined) await this.update({ keepRunning });
      if (smartCopy !== undefined) await this.update({ smartCopy });
      if (browserButton !== undefined) await this.update({ browserButton });
      if (autoUpdate !== undefined) {
        await this.update({ autoUpdate });
        const { phase, next } = this.updater.status();
        if (!autoUpdate) this.send({ type: 'update', path: null, now: false });
        else if (phase === 'ready') void this.offerUpdate(next!);
        else void this.updater.check();
      }
      let current: Reply = {};
      if (autostart !== undefined) {
        current = await this.ask({ type: 'autostart', enabled: autostart }, 10_000);
        if (current.error || current.value !== autostart) return failure(res, 'Windows did not change this setting. Check Settings > Apps > Startup in Windows.', 502);
      }
      res.json({ keepRunning: this.settings.keepRunning, autoUpdate: this.settings.autoUpdate, smartCopy: this.settings.smartCopy, browserButton: this.settings.browserButton, ...(autostart === undefined ? {} : { autostart }) });
    });

    router.get('/offer', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!this.offer) return failure(res, 'There is nothing to download.', 404);
      const { id, url, label, note, choices } = this.offer;
      res.json({ id, url, label, note, downloads: Object.fromEntries(choices.map((type) => [type, this.downloadOf(url, type)])) });
    });

    router.post('/offer', (req, res) => {
      const { id, action } = req.body || {};
      if (action !== 'close' && action !== 'open') return failure(res, 'Choose what to do.', 400);
      // A newer link may already be in the window. Then the older one has nothing to say.
      if (id === (this.offer?.id ?? '')) {
        if (action === 'open' && this.offer) this.send({ type: 'open', link: this.offer.url });
        this.offer = null; this.send({ type: 'offer-close' });
      }
      res.status(204).end();
    });

    // Someone who sets the button up wants to use it.
    router.post('/bookmark', async (_req, res) => { await this.update({ browserButton: true }); this.send({ type: 'open-bookmark' }); res.status(204).end(); });

    router.post('/update/check', (_req, res) => { void this.updater.check(); res.status(202).json(this.updater.status()); });

    router.post('/update/install', async (_req, res) => {
      if (this.running) return failure(res, 'Something is still running. Wait until it has finished, then update.', 409);
      try { this.send({ type: 'update', path: await this.updater.installer(), now: true, hidden: false }); res.status(202).json(this.updater.status()); } catch (error) { failure(res, error, 409); }
    });

    // The page cannot name a folder itself. Only the Windows dialog can.
    router.post('/folder', async (_req, res) => {
      const answer = await this.ask({ type: 'choose-folder', folder: this.settings.folder }, 15 * 60_000);
      if (answer.error) return failure(res, answer.error, 502);
      if (typeof answer.value !== 'string' || !path.isAbsolute(answer.value)) return res.json({ folder: this.settings.folder, changed: false });
      const folder = path.normalize(answer.value); const probe = path.join(folder, `.pullio-${crypto.randomUUID()}.tmp`);
      try { await fs.promises.writeFile(probe, ''); await fs.promises.rm(probe, { force: true }); } catch {
        return failure(res, 'Pullio cannot write to that folder. Choose another one.', 400);
      }
      await this.update({ folder });
      res.json({ folder, changed: true });
    });

    router.post('/show', async (req, res) => {
      const id = req.body?.id;
      if (id === undefined) {
        try { await fs.promises.mkdir(this.settings.folder, { recursive: true }); } catch { return failure(res, 'Your download folder is not available. Choose another folder in Settings.', 404); }
        this.send({ type: 'open-folder', path: this.settings.folder });
        return res.status(204).end();
      }
      if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return failure(res, 'This file is not known.', 400);
      try { this.send({ type: 'show-file', path: await show(id) }); res.status(204).end(); } catch (error) { failure(res, error, 404); }
    });

    router.post('/notify', (req, res) => {
      const text = (value: unknown, length: number) => String(value ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, length);
      const title = text(req.body?.title, 80);
      if (!title) return failure(res, 'A notification needs a title.', 400);
      this.send({ type: 'notify', title, body: text(req.body?.body, 200) });
      res.status(204).end();
    });
    return router;
  }

  /** The page's own "Notify When Finished" setting. */
  wantsNotices(): boolean {
    try { return JSON.parse(this.state.mediagrabber_prefs || '{}').notifyOnComplete !== false; } catch { return true; }
  }

  notify(title: string, body: string) { this.send({ type: 'notify', title: title.slice(0, 80), body: body.slice(0, 200) }); }

  /** Resolves when all settings are on disk. */
  flush() { return this.writing; }

  // ── Files ────────────────────────────────────────────────────────────────

  private cleanState(value: unknown): Record<string, string> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const entries = Object.entries(value);
    if (entries.length > 50 || !entries.every(([name, text]) => STATE_KEY.test(name) && typeof text === 'string')) return null;
    return Object.fromEntries(entries) as Record<string, string>;
  }

  private readJson(file: string): any {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; }
  }

  private write(file: string, content: string): Promise<void> {
    this.writing = this.writing.then(() => writeInOneStep(file, content)).catch((error) => console.error(`Could not write ${path.basename(file)}: ${error?.message}`));
    return this.writing;
  }
}

/**
 * The app's folder is replaced by updates and can be read-only, but yt-dlp updates itself. So a copy
 * in the data folder is used, and a newer yt-dlp that came with an update of Pullio replaces it.
 */
export async function placeEngine(bundled: string, target: string, versionOf: (file: string) => Promise<string | null>): Promise<'kept' | 'copied'> {
  const marker = `${target}.from`;
  const stat = await fs.promises.stat(bundled); const id = `${stat.size}:${Math.round(stat.mtimeMs)}`;
  if (fs.existsSync(target)) {
    if (await fs.promises.readFile(marker, 'utf8').catch(() => '') === id) return 'kept';
    const [current, offered] = await Promise.all([versionOf(target), versionOf(bundled)]);
    if (current && (!offered || current >= offered)) { await fs.promises.writeFile(marker, id); return 'kept'; }
  }
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.copyFile(bundled, `${target}.new`); await fs.promises.rename(`${target}.new`, target);
  await fs.promises.writeFile(marker, id);
  return 'copied';
}

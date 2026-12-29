import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { abortError, spawnTool, stopProcessTree } from './processes.server';

/**
 * Starting yt-dlp takes about two seconds, and working out YouTube's player code a few more. This
 * plugin keeps the installed yt-dlp program running instead: it reads one JSON command per line,
 * runs it exactly like a normal command line, and answers with one JSON line.
 */
const PLUGIN = `import contextlib
import importlib
import io
import json
import os
import sys

import yt_dlp
from yt_dlp.extractor.common import InfoExtractor


def use_player_cache(enabled):
    # Off by default inside yt-dlp and not a public option, so its absence must not matter.
    with contextlib.suppress(Exception):
        solver = importlib.import_module('yt_dlp.extractor.youtube.jsc._builtin.ejs').EJSBaseJCP
        solver._ENABLE_PREPROCESSED_PLAYER_CACHE = enabled


def run(args):
    out, err, code = io.StringIO(), io.StringIO(), 1
    sys.argv[1:] = args
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            code = yt_dlp._real_main() or 0
        except SystemExit as error:
            code = error.code if isinstance(error.code, int) else 0 if error.code is None else 1
        except yt_dlp.utils.DownloadError:
            pass
        except Exception as error:
            print(f'ERROR: {error}', file=err)
    return {'code': code, 'stdout': out.getvalue(), 'stderr': err.getvalue()[-32000:]}


class PullioWorkerIE(InfoExtractor):
    _VALID_URL = r'pullio-worker:$'

    def _real_extract(self, url):
        commands = os.fdopen(os.dup(0), 'r', encoding='utf-8')
        answers = os.fdopen(os.dup(1), 'w', encoding='utf-8')
        # Programs that yt-dlp starts must neither read commands nor write into the answers.
        with open(os.devnull, 'rb') as nothing:
            os.dup2(nothing.fileno(), 0)
        os.dup2(2, 1)

        def send(message):
            answers.write(json.dumps(message) + '\\n')
            answers.flush()

        send({'ready': callable(getattr(yt_dlp, '_real_main', None))})
        for line in commands:
            command = json.loads(line)
            use_player_cache(command['playerCache'])
            send(run(command['args']))
        os._exit(0)
`;

export interface EngineAnswer { stdout: string; stderr: string }

/** The worker itself failed, which says nothing about the link. A normal run can still answer. */
export class EngineWorkerError extends Error { name = 'EngineWorkerError'; }

interface Running { child: ChildProcess; ready: Promise<void>; next: (limits: { maxBytes: number }) => Promise<any>; used: number }

/** YouTube needs its player code to list every quality. These warnings mean that did not work. */
const CHALLENGE_TROUBLE = /challenge solving failed|\[jsc[^\]]*\][^\n]*(?:error|fail)|formats may be missing/i;

/**
 * One yt-dlp process that answers links without starting again. It takes one link at a time:
 * others use a normal run meanwhile. It closes when nobody needs it, and any trouble with it
 * leads back to normal runs.
 */
export class EngineWorker {
  private running: Running | null = null;
  private busy = false;
  private paused = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private failures = 0;
  private offUntil = 0;
  private playerCache = true;
  private readonly options: Required<EngineWorkerOptions>;

  constructor(options: EngineWorkerOptions) {
    this.options = { idleMs: 5 * 60_000, startMs: 20_000, maxLinks: 100, enabled: true, ...options };
  }

  get isRunning() { return this.running !== null; }
  private get usable() { return this.options.enabled && !this.paused && Date.now() >= this.offUntil; }

  /** Start in advance, so the first link does not wait for it. */
  warm() {
    if (!this.usable || this.busy || this.running) return;
    try { this.start().ready.catch(() => {}); } catch { return; }
    this.scheduleClose();
  }

  /** Resolves to null when a normal run should be used. Rejects like `runTool` when yt-dlp reports an error. */
  async run(args: string[], limits: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<EngineAnswer | null> {
    if (!this.usable || this.busy) return null;
    if (limits.signal?.aborted) throw abortError();
    this.busy = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    let timer: NodeJS.Timeout | undefined; let onAbort: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The request to the platform timed out.')), limits.timeoutMs);
      onAbort = () => reject(abortError());
      limits.signal?.addEventListener('abort', onAbort, { once: true });
    });
    stopped.catch(() => {});
    let finished = false;
    try {
      const worker = this.running || this.start();
      await Promise.race([worker.ready, stopped]);
      const answer = worker.next(limits); answer.catch(() => {});
      // Warnings are the only sign of trouble with the player code, so the worker keeps them.
      const command = ['--cache-dir', this.options.cacheDirectory, ...args.filter((arg) => arg !== '--no-warnings')];
      worker.child.stdin!.write(`${JSON.stringify({ args: command, playerCache: this.playerCache })}\n`);
      const { code, stdout, stderr } = await Promise.race([answer, stopped]);
      finished = true; this.failures = 0;
      if (++worker.used >= this.options.maxLinks) void this.stop();
      if (this.playerCache && CHALLENGE_TROUBLE.test(stderr)) {
        // The cache is internal to yt-dlp. If it ever misbehaves, do without it from now on.
        this.playerCache = false;
        await fs.promises.rm(this.options.cacheDirectory, { recursive: true, force: true }).catch(() => {});
        throw new EngineWorkerError('The saved YouTube player code did not work.');
      }
      if (code !== 0) throw Object.assign(new Error(`The tool exited with code ${code}.`), { stderr, code });
      return { stdout, stderr };
    } catch (error) {
      // Stopping is the only way to end a link that is still being checked.
      if (!finished) await this.stop();
      if (error instanceof EngineWorkerError && !finished && ++this.failures >= 3) { this.failures = 0; this.offUntil = Date.now() + 10 * 60_000; }
      throw error;
    } finally {
      clearTimeout(timer); limits.signal?.removeEventListener('abort', onAbort!);
      this.busy = false; this.scheduleClose();
    }
  }

  /** Stop the worker and keep it from starting until the returned function is called, for example while yt-dlp is replaced. */
  async pause(): Promise<() => void> {
    this.paused = true;
    await this.stop();
    return () => { this.paused = false; };
  }

  async stop(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const worker = this.running; this.running = null;
    if (worker) await stopProcessTree(worker.child, 3000);
  }

  private scheduleClose() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.busy) void this.stop(); }, this.options.idleMs);
    this.idleTimer.unref();
  }

  private start(): Running {
    const { executable, directory, cacheDirectory } = this.options;
    const plugin = path.join(directory, 'pullio', 'yt_dlp_plugins', 'extractor');
    let child: ChildProcess;
    try {
      fs.mkdirSync(plugin, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(plugin, 'pullio_worker.py'), PLUGIN, { mode: 0o600 });
      child = spawnTool(executable, ['--quiet', '--simulate', '--no-warnings', '--plugin-dirs', directory, 'pullio-worker:'], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      throw new EngineWorkerError(`The worker could not be prepared. ${(error as Error).message}`);
    }
    void removeOldPlayers(cacheDirectory);

    let waiting: { resolve: (value: any) => void; reject: (error: Error) => void; maxBytes: number } | null = null;
    let ended: Error | null = null; let parts: string[] = []; let size = 0; let stderr = '';
    const fail = (error: Error) => { ended ||= error; waiting?.reject(ended); waiting = null; if (this.running?.child === child) this.running = null; };
    const next = ({ maxBytes }: { maxBytes: number }) => new Promise<any>((resolve, reject) => { if (ended) reject(ended); else waiting = { resolve, reject, maxBytes }; });
    const decoder = new StringDecoder('utf8');
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (waiting && size > waiting.maxBytes * 1.25) { waiting.reject(new Error('The platform returned more data than Pullio can read for one link.')); waiting = null; return; }
      let text = decoder.write(chunk); let end: number;
      while ((end = text.indexOf('\n')) >= 0) {
        const line = parts.join('') + text.slice(0, end); parts = []; size = 0; text = text.slice(end + 1);
        // yt-dlp can print a line of its own before the plugin takes over.
        if (!line.startsWith('{')) continue;
        const current = waiting; waiting = null;
        try { current?.resolve(JSON.parse(line)); } catch { current?.reject(new EngineWorkerError('The worker gave an unreadable answer.')); }
      }
      if (text) parts.push(text);
    });
    child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.stdin!.on('error', () => {});
    child.once('error', (error) => fail(new EngineWorkerError(error.message)));
    child.once('close', (code) => fail(new EngineWorkerError(`The worker ended with code ${code}. ${stderr.trim().split(/\r?\n/).pop() || ''}`)));

    const startTimer = setTimeout(() => fail(new EngineWorkerError('The worker did not start in time.')), this.options.startMs);
    const ready = next({ maxBytes: 64 * 1024 }).then((message) => { if (!message?.ready) throw new EngineWorkerError('This yt-dlp version cannot be kept running.'); }).finally(() => clearTimeout(startTimer));
    ready.catch(() => { if (this.running?.child === child) this.running = null; void stopProcessTree(child, 3000); });
    this.running = { child, ready, next, used: 0 };
    return this.running;
  }
}

interface EngineWorkerOptions {
  executable: string;
  /** Folder for the plugin, private to this server. */
  directory: string;
  cacheDirectory: string;
  enabled?: boolean; idleMs?: number; startMs?: number; maxLinks?: number;
}

/** YouTube changes its player every few days, and each one takes a few megabytes. */
async function removeOldPlayers(directory: string, now = Date.now()) {
  const names = await fs.promises.readdir(directory, { recursive: true }).catch(() => [] as string[]);
  await Promise.all(names.map(async (name) => {
    const file = path.join(directory, name);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat?.isFile() && now - stat.mtimeMs > 7 * 24 * 60 * 60_000) await fs.promises.rm(file, { force: true }).catch(() => {});
  }));
}

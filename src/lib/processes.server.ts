import { ChildProcess, SpawnOptions, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every yt-dlp and FFmpeg process starts here, so shutdown can stop all of them.
const liveChildren = new Set<ChildProcess>();

const TEMP_PREFIX = 'pullio-engine-';
let tempRoot = '';

/** The packaged yt-dlp unpacks about 30 MB at every start and leaves it behind when it is stopped. */
function createToolTemp(): string {
  // The process ID in the name lets a later start recognize folders whose server is gone.
  if (!tempRoot || !fs.existsSync(tempRoot)) tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${TEMP_PREFIX}${process.pid}-`));
  const directory = path.join(tempRoot, crypto.randomUUID());
  fs.mkdirSync(directory, { mode: 0o700 });
  return directory;
}

/** Remove temporary folders of servers that crashed or were killed. */
export async function removeStaleToolFolders(): Promise<void> {
  const names = await fs.promises.readdir(os.tmpdir()).catch(() => [] as string[]);
  await Promise.all(names.map(async (name) => {
    const owner = Number(name.match(new RegExp(`^${TEMP_PREFIX}(\\d+)-`))?.[1]);
    if (!owner || owner === process.pid) return;
    try { process.kill(owner, 0); return; } catch (error: any) { if (error?.code === 'EPERM') return; }
    await fs.promises.rm(path.join(os.tmpdir(), name), { recursive: true, force: true }).catch(() => {});
  }));
}

/** Remove this server's own temporary folder at exit. */
export function removeToolFolder() {
  if (tempRoot) { try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {} }
}

/**
 * Spawn a media tool. On POSIX it leads its own process group so its helpers can be stopped with it.
 * yt-dlp also gets a temporary folder of its own that is deleted however the run ends.
 */
export function spawnTool(file: string, args: string[], { ownTemp = /^yt-dlp/i.test(path.basename(file)), ...options }: SpawnOptions & { ownTemp?: boolean } = {}): ChildProcess {
  let temp = '';
  if (ownTemp) { try { temp = createToolTemp(); } catch {} }
  const environment = temp ? { env: { ...process.env, ...options.env, TEMP: temp, TMP: temp, TMPDIR: temp } } : {};
  const child = spawn(file, args, { windowsHide: true, detached: process.platform !== 'win32', ...options, ...environment });
  liveChildren.add(child);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true; liveChildren.delete(child);
    // Windows can hold the unpacked libraries for a moment after the process ends.
    if (temp) void fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  };
  child.once('close', finish);
  child.once('error', finish);
  return child;
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals) {
  try { process.kill(-child.pid!, signal); } catch { try { child.kill(signal); } catch {} }
}

/**
 * Stop a process and everything it started. The Windows yt-dlp.exe is a launcher that runs the
 * real downloader as a second process, so killing only the launcher leaves the download running.
 */
export function stopProcessTree(child: ChildProcess | undefined, graceMs = 5000): Promise<void> {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      if (process.platform === 'win32') { try { child.kill('SIGKILL'); } catch {} } else signalGroup(child, 'SIGKILL');
      finish();
    }, graceMs);
    child.once('close', finish);
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => { if (child.exitCode !== null) finish(); });
    } else signalGroup(child, 'SIGTERM');
  });
}

export function liveProcessCount() { return liveChildren.size; }

export async function stopAllProcesses(): Promise<void> {
  await Promise.all([...liveChildren].map((child) => stopProcessTree(child, 3000)));
}

/** Run a tool to completion and collect its output. Timeouts and aborts stop the whole process tree. */
export function runTool(file: string, args: string[], options: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(abortError()); return; }
    const child = spawnTool(file, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = []; let size = 0; let stderr = ''; let failure: Error | null = null;
    const stop = (error: Error) => { if (!failure) { failure = error; void stopProcessTree(child); } };
    const onAbort = () => stop(abortError());
    const timer = setTimeout(() => stop(new Error('The request to the platform timed out.')), options.timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanUp = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort); };
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxBytes) { chunks.length = 0; stop(new Error('The platform returned more data than Pullio can read for one link.')); } else if (!failure) chunks.push(chunk);
    });
    child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-32_000); });
    child.once('error', (error) => { cleanUp(); reject(failure || error); });
    child.once('close', (code) => {
      cleanUp();
      if (failure) reject(failure);
      else if (code !== 0) reject(Object.assign(new Error(`The tool exited with code ${code}.`), { stderr, code }));
      else resolve({ stdout: Buffer.concat(chunks).toString('utf8'), stderr });
    });
  });
}

export function abortError() { return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' }); }
export function isAbortError(error: unknown): boolean { return (error as Error)?.name === 'AbortError'; }

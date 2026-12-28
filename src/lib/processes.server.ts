import { ChildProcess, SpawnOptions, execFile, spawn } from 'node:child_process';

// Every yt-dlp and FFmpeg process starts here, so shutdown can stop all of them.
const liveChildren = new Set<ChildProcess>();

/** Spawn a media tool. On POSIX it leads its own process group so its helpers can be stopped with it. */
export function spawnTool(file: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  const child = spawn(file, args, { windowsHide: true, detached: process.platform !== 'win32', ...options });
  liveChildren.add(child);
  const forget = () => liveChildren.delete(child);
  child.once('close', forget);
  child.once('error', forget);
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

function abortError() { return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' }); }
export function isAbortError(error: unknown): boolean { return (error as Error)?.name === 'AbortError'; }

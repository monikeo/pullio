import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DEMO = { video: 'https://demo.pullio.invalid/video', audio: 'https://demo.pullio.invalid/audio', playlist: 'https://demo.pullio.invalid/playlist' };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** A real Pullio server on temporary storage. */
export class PullioServer {
  port = 0;
  readonly storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-e2e-'));
  private child: ChildProcess | null = null;
  private log = '';

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start() {
    if (!fs.existsSync(path.join(ROOT, 'dist/client/index.html'))) throw new Error('Run "npm run build" before the browser tests.');
    this.port ||= await freePort();
    this.child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: 'test', PULLIO_ENABLE_DEMOS: '1', PULLIO_ENGINE_WORKER: '0', HOST: '127.0.0.1', PORT: String(this.port), PULLIO_STORAGE_DIR: this.storage, PULLIO_COOKIES_FILE: path.join(this.storage, 'cookies.txt') },
    });
    for (const stream of [this.child.stdout, this.child.stderr]) stream!.on('data', (data) => { this.log = (this.log + data).slice(-4000); });
    await expect.poll(async () => {
      if (this.child?.exitCode !== null) throw new Error(`The server stopped: ${this.log}`);
      return fetch(`${this.url}/api/health`).then((response) => response.ok, () => false);
    }, { timeout: 30_000, intervals: [100] }).toBe(true);
  }

  /** Stops at once, like a crash or a power cut. */
  async stop() {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const closed = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await closed;
  }

  async dispose() {
    await this.stop();
    fs.rmSync(this.storage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

interface MediaFiles { wav: string; mp4: string; text: string }

export const test = base.extend<{ app: Page }, { server: PullioServer; media: MediaFiles }>({
  server: [async ({}, use) => {
    const server = new PullioServer();
    await server.start();
    await use(server);
    await server.dispose();
  }, { scope: 'worker' }],

  // Short generated files, so the tests need no downloads.
  media: [async ({}, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-media-'));
    const files = { wav: path.join(dir, 'ទឹក tone.wav'), mp4: path.join(dir, 'clip.mp4'), text: path.join(dir, 'notes.txt') };
    execFileSync(ffmpeg as unknown as string, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', files.wav]);
    execFileSync(ffmpeg as unknown as string, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', '-pix_fmt', 'yuv420p', '-shortest', files.mp4]);
    fs.writeFileSync(files.text, 'not media');
    await use(files);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }, { scope: 'worker' }],

  /** The open app. Fails the test when the page throws or breaks its own security policy. */
  app: async ({ page, server }, use) => {
    const problems: string[] = [];
    // WebKit reports every request that a page change cancels as "access control checks".
    page.on('pageerror', (error) => { if (!/due to access control checks/.test(error.message)) problems.push(String(error)); });
    page.on('console', (message) => { if (/content security policy/i.test(message.text())) problems.push(message.text()); });
    await page.route((url) => url.origin !== server.url && /^https?:$/.test(url.protocol), (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' }));
    // The server is shared by the tests of one worker, so each test starts without transfers.
    const { jobs } = await (await fetch(`${server.url}/api/jobs`)).json() as { jobs: { jobId: string }[] };
    await Promise.all(jobs.map((job) => fetch(`${server.url}/api/jobs/${job.jobId}`, { method: 'DELETE' })));
    await page.goto(server.url);
    await use(page);
    expect(problems).toEqual([]);
  },
});

export { expect };

export const linkField = (page: Page) => page.getByRole('textbox', { name: 'Video, audio or playlist link' });
/** Phones show shorter names ("Download", "Convert"), and a counter can come first ("2 active Transfers"). */
export async function openTab(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0)); // The phone tab bar slides away while scrolling down.
  await page.getByRole('navigation').getByRole('button', { name: name.slice(0, 7) }).first().click();
}
/** Downloads run one after another. Set in the app, because the page sends its own setting when it opens. */
export async function runOneAtATime(page: Page) {
  await openTab(page, 'Settings');
  await page.getByLabel('Maximum Concurrent Downloads').selectOption('1');
  await expect(page.getByText('Queue limit set to 1')).toBeVisible();
}
export const transferCard = (page: Page, title: string | RegExp) => page.locator('.transfer-card').filter({ hasText: title });

/** Paste text the way a person does: several lines stay several lines. */
export const pasteLinks = (page: Page, text: string) => linkField(page).evaluate((field, value) => {
  const data = new DataTransfer();
  data.setData('text/plain', value);
  // Firefox ignores clipboard data given to the ClipboardEvent constructor.
  field.dispatchEvent(Object.defineProperty(new Event('paste', { bubbles: true, cancelable: true }), 'clipboardData', { value: data }));
}, text);

/** Queue a demo download through the API and return its ID. */
export async function queueDemo(server: PullioServer, title: string, url = `${DEMO.video}?t=${encodeURIComponent(title)}`): Promise<string> {
  const response = await fetch(`${server.url}/api/queue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, itag: '720p', title, provider: 'generic', type: 'video', targetContainer: 'mp4' }) });
  const data = await response.json() as { jobId?: string; error?: string };
  if (!data.jobId) throw new Error(data.error || 'not queued');
  return data.jobId;
}

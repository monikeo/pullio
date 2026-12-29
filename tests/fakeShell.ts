import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

/** Plays the part of the Windows app: starts the server, talks over the same pipe, and answers its questions. */
export class FakeShell {
  port = 0; cookie = ''; secret = ''; log = '';
  ready: any = null;
  messages: any[] = []; activities: string[] = []; noise: string[] = [];
  autostart = false; refuseAutostart = false; nextFolder: string | null = null;
  /** Without a key, the server never asks GitHub for updates during a test. */
  updates: object = { keys: [], base: 'http://127.0.0.1:1' };
  readonly data: string;
  private readonly key = crypto.randomBytes(32).toString('hex');
  private child: ChildProcess | null = null;

  constructor(private readonly directory: string, private readonly environment: NodeJS.ProcessEnv = {}) { this.data = path.join(directory, 'data'); }

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start(command: string[] = ['--import', 'tsx', '--import', `data:text/javascript,globalThis.PULLIO_TEST_UPDATES=${encodeURIComponent(JSON.stringify(this.updates))}`, 'server.ts'], cwd = process.cwd(), program = process.execPath) {
    this.secret = crypto.randomBytes(32).toString('hex'); this.cookie = ''; this.ready = null;
    fs.mkdirSync(this.data, { recursive: true });
    const child = this.child = spawn(program, command, {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: 'test', PULLIO_ENABLE_DEMOS: '1', PULLIO_ENGINE_WORKER: '0', PULLIO_STORAGE_DIR: this.data, ...this.environment,
        PULLIO_DESKTOP: JSON.stringify({ secret: this.secret, key: this.key, downloads: path.join(this.directory, 'Downloads') }) },
    });
    child.stderr!.on('data', (data) => { this.log = (this.log + data).slice(-100_000); });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The server did not get ready: ${this.log}`)), 45_000);
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`The server stopped with ${code}: ${this.log}`)); });
      readline.createInterface({ input: child.stdout! }).on('line', (line) => {
        let message: any; try { message = JSON.parse(line); } catch { this.noise.push(line); return; }
        if (message.type === 'ready') { clearTimeout(timer); this.ready = message; this.port = message.port; resolve(); }
        else if (message.type === 'activity') this.activities.push(`${message.downloads}/${message.conversions}`);
        else if (message.type === 'autostart') {
          if (typeof message.enabled === 'boolean' && !this.refuseAutostart) this.autostart = message.enabled;
          this.send({ type: 'reply', id: message.id, value: this.autostart });
        } else if (message.type === 'choose-folder') { this.send({ type: 'reply', id: message.id, value: this.nextFolder }); this.nextFolder = null; }
        else this.messages.push(message);
      });
    });
  }

  send(message: Record<string, unknown>) { this.child!.stdin!.write(`${JSON.stringify(message)}\n`); }

  /** What the window does first. */
  async open() {
    const response = await fetch(`${this.url}/desktop/start?key=${this.secret}`, { redirect: 'manual' });
    this.cookie = response.headers.get('set-cookie')?.split(';')[0] || '';
  }

  request(address: string, init: RequestInit = {}) { return fetch(this.url + address, { ...init, headers: { Cookie: this.cookie, ...init.headers } }); }

  /**
   * Both sides have handled everything sent before. Answers to requests and messages take different ways,
   * so either can be first. The settings ask the app about starting with Windows, which goes through the pipe and back.
   */
  async settled() { for (let round = 0; round < 2; round++) await (await this.request('/api/desktop')).text(); }

  private exited() { const child = this.child!; return child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise<number | null>((resolve) => child.once('exit', resolve)); }
  async stop() { const exited = this.exited(); this.send({ type: 'stop' }); return exited; }
  /** Closes the pipe, as Windows does when the app ends in any way. */
  async disconnect() { const exited = this.exited(); this.child!.stdin!.end(); return exited; }
  async dispose() { if (this.child && this.child.exitCode === null) { const exited = this.exited(); this.child.kill(); await exited; } }
}

/** What the tests of the installed Windows app share. They change the computer they run on, so they only run on a test machine. */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { WebSocket } from 'ws';

if (process.env.CI !== 'true') throw new Error('This installs and removes Pullio. It only runs on a test machine (CI=true).');
export const root = path.resolve(import.meta.dirname, '..', '..');
export const version: string = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
export const installerOf = (number: string) => path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis', `Pullio_${number}_x64-setup.exe`);
/** Pictures, logs and the report. */
export const results = path.resolve(process.argv[2]); fs.mkdirSync(results, { recursive: true });
const local = process.env.LOCALAPPDATA!;
export const program = path.join(local, 'Pullio'); export const exe = path.join(program, 'Pullio.exe');
export const data = path.join(local, 'io.github.monikeo.pullio'); export const folder = path.join(os.homedir(), 'Downloads', 'Pullio');
const DEBUG_PORT = 9333;


export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 20_000): Promise<NonNullable<T>> {
  let last: unknown;
  for (const end = Date.now() + timeoutMs; Date.now() < end;) { try { const value = await check(); if (value) return value; } catch (error) { last = error; } await sleep(100); }
  throw new Error(`${what} did not happen within ${timeoutMs / 1000} s${last ? ` (${last})` : ''}`);
}
export const same = (actual: unknown, expected: unknown, what: string) => { if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); };
export const powershell = (script: string) => {
  try { return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue'; ${script}`, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (error: any) { throw new Error(`PowerShell: ${String(error.stderr || error.code || 'failed').trim().slice(0, 300)} (${script.slice(-160)})`); }
};
export const registry = (key: string, name = '') => { try { return execFileSync('reg.exe', ['query', key, ...(name ? ['/v', name] : ['/ve'])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
export const files = (place = folder) => fs.existsSync(place) ? fs.readdirSync(place) : [];

interface Row { ProcessId: number; ParentProcessId: number; Name: string; Cpu: number; Memory: number }
/** Pullio and everything it started, with processor time in ms and private memory in bytes. */
export function tree(): Row[] {
  const rows: Row[] = JSON.parse(powershell(`$m=@{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $m[[int]$_.IDProcess]=[long]$_.WorkingSetPrivate }
    Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;Name=$_.Name;Cpu=($_.KernelModeTime+$_.UserModeTime)/10000;Memory=$m[[int]$_.ProcessId]} } | ConvertTo-Json -Compress`));
  const found = rows.filter((row) => row.Name === 'Pullio.exe');
  for (const row of found) found.push(...rows.filter((child) => child.ParentProcessId === row.ProcessId && !found.includes(child)));
  return found;
}
export const running = (...names: string[]) => powershell(`(Get-Process ${names.join(',')} -ErrorAction SilentlyContinue | Measure-Object).Count`);
export const megabytes = (rows: Row[]) => Math.round(rows.reduce((sum, row) => sum + (row.Memory || 0), 0) / 1024 / 1024);
/** Windows also lists invisible helper windows of the app, so the real one is found by its title. */
const FIND_WINDOW = `Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public static class PullioWindow {
  delegate bool Each(IntPtr window, IntPtr extra);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
  struct Box { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Box box);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static string Offer(int id, int right, int bottom) {
    string found = "none";
    EnumWindows((window, extra) => {
      uint owner; GetWindowThreadProcessId(window, out owner); var text = new StringBuilder(99); GetWindowText(window, text, 99);
      if (owner != id || text.ToString() != "Download with Pullio" || !IsWindowVisible(window)) return true;
      Box box; GetWindowRect(window, out box); uint front; GetWindowThreadProcessId(GetForegroundWindow(), out front);
      found = (right - box.Right) + " " + (bottom - box.Bottom) + ((GetWindowLong(window, -20) & 8) != 0 ? " on top" : "") + (front == id ? " in front" : "");
      return false;
    }, IntPtr.Zero);
    return found;
  }
  public static string Find(int id, bool close) {
    string found = "none";
    EnumWindows((window, extra) => {
      uint owner; GetWindowThreadProcessId(window, out owner); var text = new StringBuilder(99); GetWindowText(window, text, 99);
      if (owner != id || text.ToString() != "Pullio") return true;
      found = IsWindowVisible(window) ? "visible" : "hidden"; if (close) PostMessage(window, 16, IntPtr.Zero, IntPtr.Zero);
      return found != "visible";
    }, IntPtr.Zero);
    return found;
  }
}'; `;
export const windowState = () => powershell(`${FIND_WINDOW}[PullioWindow]::Find((Get-Process Pullio).Id, $false)`) as 'visible' | 'hidden' | 'none';
/** The small window: its distance from the right and the bottom of the screen, and whether it took the keyboard ("in front"). */
export const offerState = () => powershell(`${FIND_WINDOW}Add-Type -AssemblyName System.Windows.Forms; $a=[Windows.Forms.Screen]::PrimaryScreen.WorkingArea; [PullioWindow]::Offer((Get-Process Pullio).Id, $a.Right, $a.Bottom)`);
/** Copies text like another program, or like a password manager. With `times`, again and again: this fails when Pullio gets in the way. */
export const copy = (text: string, isPrivate = false, times = 1) => powershell(`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; foreach ($i in 1..${times}) { $d=New-Object Windows.Forms.DataObject; $d.SetText('${text}'); ${isPrivate ? "$d.SetData('ExcludeClipboardContentFromMonitorProcessing', (New-Object IO.MemoryStream(,[byte[]](1,0,0,0)))); " : ''}[Windows.Forms.Clipboard]::SetDataObject($d, $true); if ($i -lt ${times}) { Start-Sleep -Milliseconds 400 } }`);
/** Opens the window, or leaves it open. */
export const showWindow = async () => { launch(); await until('the window', () => windowState() === 'visible'); };
/** Like a click on the X. */
export const closeWindow = () => same(powershell(`${FIND_WINDOW}[PullioWindow]::Find((Get-Process Pullio).Id, $true)`), 'visible', 'the window to close');

export function picture(name: string) {
  powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${path.join(results, `${name}.png`)}')`);
}

// Lets the test see the page. The runner works as administrator, where WebView2 only accepts this setting from the computer's policies.
execFileSync('reg.exe', ['add', 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments', '/v', 'Pullio.exe', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${DEBUG_PORT}`, '/f'], { stdio: 'ignore' });

let browser: Browser | null = null;
export function launch(...args: string[]) {
  const output = fs.openSync(path.join(results, 'app-output.log'), 'a');
  spawn(exe, args, { detached: true, stdio: ['ignore', output, output] }).unref(); fs.closeSync(output);
}
async function pageAt(address: RegExp) {
  if (!browser?.isConnected()) browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG_PORT}`, { timeout: 2000 });
  return browser.contexts().flatMap((context) => context.pages()).find((item) => address.test(item.url()));
}
/** The page in the app's window, once Pullio shows. */
export async function page(timeoutMs = 45_000): Promise<Page> {
  return until('the window', async () => {
    const found = await pageAt(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    await found?.getByRole('navigation').getByRole('button').first().waitFor({ timeout: 1500 });
    return found ?? null;
  }, timeoutMs);
}
/** The page in the small window, once it shows this text. */
export async function offerPage(text: string, timeoutMs = 20_000): Promise<Page> {
  return until(`the small window with "${text}"`, async () => {
    const found = await pageAt(/\/desktop\/offer$/);
    await found?.getByRole('dialog').filter({ hasText: text }).waitFor({ timeout: 1000 });
    return found ?? null;
  }, timeoutMs);
}
export const disconnect = async () => { await browser?.close().catch(() => {}); browser = null; };
export const openTab = async (win: Page, name: string) => { await win.evaluate(() => window.scrollTo(0, 0)); await win.getByRole('navigation').getByRole('button', { name }).first().click(); };
/** Runs code in the page without Playwright, which would take over the page's downloads. */
export async function evaluate(expression: string): Promise<unknown> {
  const targets: any[] = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
  const target = targets.find((item) => item.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(item.url)); if (!target) throw new Error('no page');
  const socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  try {
    return await new Promise((resolve, reject) => {
      socket.on('message', (raw) => { const message = JSON.parse(String(raw)); if (message.id === 1) message.result?.exceptionDetails ? reject(new Error(JSON.stringify(message.result.exceptionDetails).slice(0, 300))) : resolve(message.result?.result?.value); });
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
    });
  } finally { socket.close(); }
}
export const quit = async () => { await disconnect(); execFileSync(exe, ['--quit'], { timeout: 20_000 }); await until('quitting', () => running('Pullio', 'pullio-core') === '0', 20_000); };

const report: string[] = []; let failed = 0;
export async function check(name: string, work: () => Promise<string | void>) {
  const start = Date.now();
  try { const note = await work(); report.push(`| PASS | ${name} | ${note || ''} |`); console.log(`PASS ${name} (${((Date.now() - start) / 1000).toFixed(1)} s) ${note || ''}`); } catch (error) {
    failed++; const text = String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 500);
    report.push(`| FAIL | ${name} | ${text.replaceAll('|', '/')} |`); console.log(`FAIL ${name}: ${text}`); if (failed === 1) await explain();
    try { picture(`failed-${path.basename(process.argv[1], '.ts')}-${failed}`); } catch {}
  }
}

export const install = (file = installerOf(version)) => { const start = Date.now(); execFileSync(file, ['/S'], { timeout: 120_000 }); return ((Date.now() - start) / 1000).toFixed(1); };
export const folderSize = (directory: string) => (fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).reduce((sum, entry) => sum + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0) / 1024 / 1024).toFixed(0);

/** Everything that can explain why the window did not come. */
export async function explain() {
  const print = (title: string, text: string) => console.log(`--- ${title}\n${text}`);
  try { print('processes', tree().map((row) => `${row.ProcessId} ${row.Name}`).join('\n') || 'none'); } catch (error) { print('processes', String(error)); }
  try { print('page addresses', JSON.stringify(((await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json()) as any[]).map((item) => [item.type, String(item.url).replace(/key=\w+/, 'key=…')]))); } catch (error) { print('page addresses', String(error)); }
  for (const file of [path.join(data, 'pullio.log'), path.join(results, 'app-output.log')]) try { print(path.basename(file), fs.readFileSync(file, 'utf8').slice(-4000)); } catch { print(path.basename(file), 'missing'); }
}
export const failures = () => failed;

/** Writes the report and ends the test. */
export async function finish(title: string): Promise<never> {
  await disconnect();
  const name = title.toLowerCase().replaceAll(' ', '-');
  try { fs.copyFileSync(path.join(data, 'pullio.log'), path.join(results, `${name}.log`)); } catch {}
  const table = `### ${title}\n\n| Result | Check | Notes |\n| :--- | :--- | :--- |\n${report.join('\n')}\n`;
  fs.writeFileSync(path.join(results, `${name}.md`), table); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
  console.log(`${report.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
}

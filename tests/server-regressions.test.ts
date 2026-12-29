import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { WebSocket } from 'ws';
import { AnalysisPool, isPlaylistUrl, parseFirstJson, platformArgs, summarizeMedia } from '../src/lib/analysis.server';
import { getAudioEncoderArgs } from '../src/lib/audioEnhancement';
import { VideoChip, buildConversionArgs, conversionErrorMessage, conversionPlans, parseMediaProbe, parseMediaTracks } from '../src/lib/conversion.server';
import { CookieLeases } from '../src/lib/cookieLease.server';
import { CookieStore } from '../src/lib/cookieStore.server';
import { DownloadJournal } from '../src/lib/downloadJournal.server';
import { describeEngineFailure } from '../src/lib/downloadWorker.server';
import { EgressProxy, needsEgressProxy } from '../src/lib/egressProxy.server';
import { MediaEngine } from '../src/lib/engine.server';
import { EngineWorker, EngineWorkerError } from '../src/lib/engineWorker.server';
import { classifyMediaError, withoutServerDetails } from '../src/lib/mediaErrors.server';
import { buildMediaFormatList, detectMediaFile, preferMp4Audio, shortQuality } from '../src/lib/mediaFormats.server';
import { isPrivateAddress } from '../src/lib/netSafety.server';
import { removeStaleToolFolders, removeToolFolder, runTool, spawnTool, stopProcessTree } from '../src/lib/processes.server';
import { SavedAnalyses } from '../src/lib/savedAnalyses.server';
import { contentSecurityPolicy } from '../src/lib/staticFiles.server';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const temporary = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `pullio-${name}-`));

test('playlist links are recognized by their address, not by words in a title', () => {
  for (const url of ['https://www.youtube.com/watch?v=a&list=PL1', 'https://www.youtube.com/playlist?list=PL1', 'https://soundcloud.com/artist/sets/album-one',
    'https://vimeo.com/showcase/123', 'https://www.bilibili.com/list/123?sid=4', 'https://example.com/playlist/7']) assert.equal(isPlaylistUrl(url), true, url);
  for (const url of ['https://example.com/watch/my-playlist-tips', 'https://www.tiktok.com/@album.studio/video/1', 'https://vimeo.com/channels/staffpicks/76979871',
    'https://www.youtube.com/watch?v=abc', 'https://soundcloud.com/artist/new-album-teaser', 'not a url']) assert.equal(isPlaylistUrl(url), false, url);
});

test('an engine that dies without a reason gets a clear message, not its last log line', () => {
  const silent = classifyMediaError(describeEngineFailure("WARNING: something small\nInput #0, lavfi, from 'color':")).message;
  assert.match(silent, /^The download engine stopped before it finished/);
  assert.match(classifyMediaError(describeEngineFailure('WARNING: x\nERROR: [generic] Odd problem')).message, /Odd problem/);
  assert.equal(classifyMediaError(describeEngineFailure('[PYI-1:ERROR] fwrite: No space left on device')).category, 'DISK_FULL');
});

test('a saved analysis is used for a while, then removed with everything private in it', async (t) => {
  const directory = temporary('analyses'); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let now = 0; const analyses = new SavedAnalyses(directory, { ttlMs: 1000, maxEntries: 2, clock: () => now });
  const info = { id: 'a', formats: [{ url: 'https://media.example.com/1' }], automatic_captions: { km: [] } }; const files = () => fs.readdirSync(directory);
  analyses.save('one', info); const file = (await analyses.open('one'))?.file;
  assert.deepEqual(JSON.parse(fs.readFileSync(file!, 'utf8')), { id: 'a', formats: info.formats });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file!).mode & 0o077, 0, 'only the server account can read it');
  for (const skipped of [{ ...info, is_live: true }, { ...info, formats: [] }, { ...info, _type: 'playlist' }, null]) analyses.save('other', skipped);
  assert.equal(await analyses.open('other'), null); assert.equal(await analyses.open('missing'), null);
  now = 1000; assert.equal(await analyses.open('one'), null); assert.deepEqual(files(), []);
  for (const url of ['one', 'two', 'three']) analyses.save(url, info);
  await sleep(100); assert.equal(await analyses.open('one'), null); assert.equal(files().length, 2);
  now = 5000; await analyses.removeExpired(); assert.deepEqual(files(), []);
  analyses.save('one', info); await analyses.clear(); assert.deepEqual(files(), []);
  analyses.save('one', info); await analyses.open('one'); fs.writeFileSync(path.join(directory, 'cookies.txt'), 'keep');
  await new SavedAnalyses(directory).cleanUp(); assert.deepEqual(files(), ['cookies.txt'], 'a restart removes only its own files');
});

test('the ready yt-dlp answers like a normal run, and leads back to one when it fails', { timeout: 120_000 }, async (t) => {
  const executable = path.resolve('node_modules/youtube-dl-exec/bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const directory = temporary('worker'); const workers: EngineWorker[] = [];
  const site = http.createServer((req, res) => {
    if (req.url === '/slow.mp4') return;
    if (req.url !== '/clip.mp4') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '1000', 'Set-Cookie': 'visit=2; Max-Age=3600' }).end(req.method === 'HEAD' ? undefined : Buffer.alloc(1000));
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await Promise.all(workers.map((worker) => worker.stop())); site.closeAllConnections(); site.close(); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const make = (options = {}) => { const worker = new EngineWorker({ executable, directory: path.join(directory, 'plugin'), cacheDirectory: path.join(directory, 'cache'), ...options }); workers.push(worker); return worker; };
  const base = `http://127.0.0.1:${(site.address() as net.AddressInfo).port}`; const limits = { timeoutMs: 60_000, maxBytes: 1024 * 1024 };
  const args = (name: string, ...more: string[]) => ['--dump-json', '--no-playlist', '--no-warnings', '--retries', '0', ...more, '--', `${base}/${name}`];

  const worker = make(); const cookies = path.join(directory, 'run-cookies.txt'); fs.writeFileSync(cookies, '# Netscape HTTP Cookie File\n');
  worker.warm(); assert.ok(worker.isRunning);
  const [answer, second] = await Promise.all([worker.run(args('clip.mp4', '--cookies', cookies), limits), worker.run(args('clip.mp4'), limits)]);
  assert.equal(second, null, 'a second link at the same time uses a normal run');
  const normal = await runTool(executable, args('clip.mp4'), limits);
  const facts = (output: string) => { const info = parseFirstJson(output); return { keys: Object.keys(info).filter((key) => key !== 'cookies').sort(), id: info.id, title: info.title, extractor: info.extractor, formats: info.formats.map((format: any) => [format.format_id, format.url, format.ext]) }; };
  assert.deepEqual(facts(answer!.stdout), facts(normal.stdout)); assert.match(fs.readFileSync(cookies, 'utf8'), /visit\t2/, 'refreshed cookies are kept');
  await assert.rejects(worker.run(args('gone.mp4'), limits), (error: any) => error.code === 1 && /HTTP Error 404/.test(error.stderr));
  assert.ok(worker.isRunning, 'a link that does not exist is no reason to stop');

  const cancel = new AbortController(); setTimeout(() => cancel.abort(), 500);
  await assert.rejects(worker.run(args('slow.mp4'), { ...limits, signal: cancel.signal }), { name: 'AbortError' }); assert.equal(worker.isRunning, false);
  await assert.rejects(worker.run(args('slow.mp4'), { ...limits, timeoutMs: 2500 }), /timed out/); assert.equal(worker.isRunning, false);
  const interrupted = worker.run(args('slow.mp4'), limits); setTimeout(() => void worker.stop(), 2500);
  await assert.rejects(interrupted, EngineWorkerError);
  const resume = await worker.pause(); assert.equal(await worker.run(args('clip.mp4'), limits), null, 'it stays closed while yt-dlp is replaced'); resume();

  const short = make({ idleMs: 200 }); assert.ok(await short.run(args('clip.mp4'), limits)); await sleep(1500); assert.equal(short.isRunning, false, 'it closes when nobody needs it');
  const broken = make({ executable: path.join(directory, 'missing') });
  for (let index = 0; index < 3; index++) await assert.rejects(broken.run(args('clip.mp4'), limits), EngineWorkerError);
  assert.equal(await broken.run(args('clip.mp4'), limits), null, 'after three failures it is left alone for a while');
  assert.equal(await make({ enabled: false }).run(args('clip.mp4'), limits), null);
});

test('an engine update still works when GitHub limits version lookups', async () => {
  const update = async (latest: string | null) => {
    let version = '2026.10.26'; const updates: string[] = [];
    const engine = new MediaEngine(process.execPath, null, {
      findLatestRelease: async () => latest,
      run: async (_file: string, args: string[]) => {
        if (args[0] === '--version') return { stdout: `${version}\n`, stderr: '', code: 0 };
        updates.push(args[1]);
        if (args[1] === 'stable') return { stdout: '', stderr: 'ERROR: Unable to obtain version info (HTTP Error 403: rate limit exceeded); Please try again later', code: 100 };
        version = args[1].split('@')[1];
        return { stdout: `Updated yt-dlp to stable@${version}`, stderr: '', code: 0 };
      },
    });
    return { result: await engine.update(), updates };
  };
  const newer = await update('2026.12.12');
  assert.deepEqual(newer.updates, ['stable', 'stable@2026.12.12']);
  assert.equal(newer.result?.ok, true); assert.equal(newer.result?.message, 'Updated yt-dlp from 2026.10.26 to 2026.12.12.');
  const same = await update('2026.10.26');
  assert.deepEqual(same.updates, ['stable']); assert.match(same.result?.message || '', /already the latest/);
  const unknown = await update(null);
  assert.equal(unknown.result?.ok, false); assert.match(unknown.result?.message || '', /GitHub is limiting update checks/);
});

test('a downloads folder that cannot be written is explained', () => {
  const error = classifyMediaError('ERROR: Unable to create directory [WinError 183] Cannot create a file when that file already exists: C:\\data\\downloads', 'youtube');
  assert.match(error.message, /cannot write to its downloads folder/);
  // A full disk also fails while writing and keeps its own message.
  assert.equal(classifyMediaError('ERROR: unable to write data: [Errno 28] No space left on device', 'youtube').category, 'DISK_FULL');
});

test('a server with an old Python, or none, is told what to install', () => {
  for (const stderr of ['ImportError: You are using an unsupported version of Python. Only Python versions 3.11 and above are supported by yt-dlp', "/usr/bin/env: ‘python3’: No such file or directory", 'env: python3: No such file or directory']) {
    const error = classifyMediaError(Object.assign(new Error('The tool exited with code 1.'), { stderr, code: 1 }), 'youtube');
    assert.equal(error.category, 'ENGINE_MISSING'); assert.match(error.message, /Python 3\.11 or newer/);
  }
});

test('MP4 downloads prefer sound that phones and Windows can play', () => {
  assert.equal(preferMp4Audio('yt1+bestaudio/yt1'), 'yt1+bestaudio[ext=m4a]/yt1+bestaudio/yt1');
  assert.equal(preferMp4Audio('bestvideo*+bestaudio/best'), 'bestvideo*+bestaudio[ext=m4a]/bestvideo*+bestaudio/best');
  assert.equal(preferMp4Audio('bestvideo[ext=mp4]+bestaudio[ext=m4a]/best'), 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best');
});

test('file names get a short quality, and streams are named after their real type', () => {
  for (const [label, short] of [['240p · 320×240 · 15 fps · avc1 ·', '240p'], ['MP3 · 320 kbps target', '320 kbps'], ['130 kbps · mp4a · M4A', '130 kbps'], ['1080p Full HD', '1080p Full HD'], ['audio-320', 'audio-320'], ['', ''], [undefined, '']] as const) assert.equal(shortQuality(label), short);
  const start = (hex: string) => Buffer.from(hex, 'hex');
  assert.deepEqual(detectMediaFile(start('1a45dfa3010000'), true), { extension: 'webm', mime: 'audio/webm' });
  assert.deepEqual(detectMediaFile(start('00000018667479706d703432'), true), { extension: 'm4a', mime: 'audio/mp4' });
  assert.deepEqual(detectMediaFile(start('00000018667479706d703432'), false), { extension: 'mp4', mime: 'video/mp4' });
  assert.equal(detectMediaFile(start('4944330300'), true).mime, 'audio/mpeg'); assert.equal(detectMediaFile(start('4f67675300'), true).extension, 'ogg');
  assert.equal(detectMediaFile(Buffer.alloc(0), false).extension, 'mp4');
});

test('posts with several videos use the first JSON document', () => {
  assert.deepEqual(parseFirstJson('{"id":1}\n{"id":2}\n'), { id: 1 });
  assert.equal(summarizeMedia({ id: 1, title: 'A', formats: [] }).title, 'A');
});

test('analysis pool limits, shares, caches, and cancels work', async () => {
  let running = 0; let peak = 0; let started = 0;
  const pool = new AnalysisPool<string>({ limit: 2, maxWaiting: 2, ttlMs: 1000 });
  const task = async (signal: AbortSignal) => {
    started++; running++; peak = Math.max(peak, running);
    await new Promise<void>((resolve) => { const timer = setTimeout(resolve, 40); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }); });
    running--; if (signal.aborted) throw new Error('stopped'); return 'done';
  };
  const all = ['a', 'a', 'b', 'c', 'd'].map((key) => pool.run(key, task));
  await assert.rejects(pool.run('e', task), (error: any) => error.status === 429);
  assert.deepEqual(await Promise.all(all), ['done', 'done', 'done', 'done', 'done']);
  assert.equal(peak, 2); assert.equal(started, 4, 'identical links share one run'); assert.equal(pool.activeCount, 0);
  await pool.run('a', task); assert.equal(started, 4, 'recent results are reused');
  pool.clear(); await pool.run('a', task); assert.equal(started, 5, 'clearing forgets results');
  // Work continues while someone still waits for it, and stops with the last client.
  const first = new AbortController(); const second = new AbortController(); let stopped = false;
  const slow = (signal: AbortSignal) => new Promise<string>((resolve) => { signal.addEventListener('abort', () => { stopped = true; resolve('x'); }); });
  const waits = [pool.run('slow', slow, first.signal), pool.run('slow', slow, second.signal)].map((run) => run.catch((error) => error.name));
  first.abort(); await sleep(5); assert.equal(stopped, false);
  second.abort(); assert.deepEqual(await Promise.all(waits), ['AbortError', 'AbortError']); assert.equal(stopped, true);
  await sleep(5); assert.equal(pool.activeCount, 0);
});

test('silent media offers video only, and asking for its sound explains why it failed', () => {
  const formats = ['a', 'b'].map((id, index) => ({ format_id: id, ext: 'mp4', vcodec: 'avc1', acodec: 'none', width: 720, height: 1280 - index * 200, tbr: 500 - index * 100 }));
  const silent = buildMediaFormatList({ formats });
  assert.equal(silent.length, 2);
  for (const format of silent) { assert.match(format.quality, /no sound/); assert.match(format.itag, /^yt:video:/); }
  const withSound = buildMediaFormatList({ formats: [...formats, { format_id: 'c', ext: 'm4a', vcodec: 'none', acodec: 'mp4a', abr: 128 }] });
  assert.ok(withSound.some((format) => format.type === 'audio')); assert.ok(withSound.some((format) => /merge best audio/.test(format.quality)));
  // Facebook does not report codecs for some streams, so sound stays possible there.
  assert.ok(buildMediaFormatList({ formats: [...formats, { format_id: 'sd', ext: 'mp4', video_ext: 'mp4' }] }).some((format) => format.type === 'audio'));
  assert.match(classifyMediaError('ERROR: Postprocessing: WARNING: unable to obtain file audio codec with ffprobe').message, /no sound/);
  assert.deepEqual(platformArgs('bilibili'), ['--http-chunk-size', '10M']); assert.deepEqual(platformArgs('youtube'), []);
});

test('error messages ignore numbers in links and never show server paths', () => {
  const id = classifyMediaError('ERROR: [generic] 4290403: Unable to download webpage: HTTP Error 404: Not Found (https://example.com/v/403429)');
  assert.equal(id.category, 'NOT_FOUND');
  assert.equal(classifyMediaError('ERROR: [vimeo] 1: Unable to download: HTTP Error 429: Too Many', 'vimeo').category, 'RATE_LIMIT');
  const raw = Object.assign(new Error('Command failed: C:\\Users\\me\\app\\node_modules\\bin\\yt-dlp.exe --cookies C:\\Users\\me\\cookies.txt https://x.example/a'), { stderr: 'ERROR: odd failure at C:\\Users\\me\\app\\x.py' });
  const shown = classifyMediaError(raw).message;
  assert.doesNotMatch(shown, /Users|cookies|yt-dlp\.exe/);
  assert.doesNotMatch(withoutServerDetails('failed: /home/me/app/downloads/a.part'), /home/);
  assert.equal(classifyMediaError({ stderr: 'ERROR: unable to write data: [Errno 28] No space left on device' }).category, 'DISK_FULL');
  assert.equal(classifyMediaError(Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' })).category, 'ENGINE_MISSING');
});

test('additional private IPv6 ranges are refused', () => {
  for (const address of ['fec0::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '64:ff9b:1::a00:1']) assert.equal(isPrivateAddress(address), true, address);
  assert.equal(isPrivateAddress('2001:4860:4860::8888'), false);
});

test('content security policy is strict in production only', () => {
  const production = contentSecurityPolicy({ development: false, host: 'media.example.com' });
  assert.match(production, /script-src 'self'(;|$)/); assert.doesNotMatch(production, /unsafe-eval/);
  assert.match(production, /connect-src 'self' ws:\/\/media\.example\.com wss:\/\/media\.example\.com blob:/);
  assert.doesNotMatch(contentSecurityPolicy({ development: false, host: "x; script-src *" }), /script-src \*/);
  assert.match(contentSecurityPolicy({ development: true }), /unsafe-eval/);
});

test('the queue journal reads the newest state when it writes', async (t) => {
  const directory = temporary('journal'); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const journal = new DownloadJournal(path.join(directory, 'queue.json')); let reads = 0; const jobs: any[] = [];
  for (let index = 0; index < 100; index++) { jobs.push({ jobId: String(index) }); journal.save(() => { reads++; return { version: 1, maxConcurrentDownloads: 2, jobs }; }); }
  await journal.flush();
  assert.equal(reads, 1, '100 changes are written once');
  assert.equal(((await journal.load()) as any).jobs.length, 100);
});

test('each engine run gets a private cookie copy that is merged back safely', async (t) => {
  const directory = temporary('lease'); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'cookies.txt'); const line = (value: string) => `.example.com\tTRUE\t/\tFALSE\t0\tsid\t${value}\n`;
  const leases = new CookieLeases(new CookieStore(file), path.join(directory, 'private'));
  assert.deepEqual((await leases.lease()).args, [], 'no file, no option');
  fs.writeFileSync(file, line('one'));
  const [good, late, failed] = [await leases.lease(), await leases.lease(), await leases.lease()];
  assert.notEqual(good.args[1], late.args[1]);
  fs.writeFileSync(failed.args[1], ''); await failed.release(false);
  assert.equal(fs.readFileSync(file, 'utf8'), line('one'), 'a stopped run cannot damage the saved file');
  fs.writeFileSync(good.args[1], line('refreshed')); await good.release(true);
  assert.equal(fs.readFileSync(file, 'utf8'), line('refreshed'));
  fs.writeFileSync(late.args[1], line('older')); await late.release(true);
  assert.equal(fs.readFileSync(file, 'utf8'), line('refreshed'), 'a file that changed meanwhile wins');
  const removed = await leases.lease(); fs.rmSync(file); fs.writeFileSync(removed.args[1], line('back')); await removed.release(true);
  assert.equal(fs.existsSync(file), false, 'cookies removed in Settings stay removed');
  assert.deepEqual(fs.readdirSync(path.join(directory, 'private')), []);
});

test('files a tool unpacks are removed even when it is stopped', async () => {
  const child = spawnTool(process.execPath, ['-e', "const f=require('os').tmpdir();require('fs').writeFileSync(f+'/unpacked.dll','x');console.log(f);setInterval(()=>{},1000)"], { ownTemp: true });
  const folder = await new Promise<string>((resolve) => child.stdout!.once('data', (chunk) => resolve(String(chunk).trim())));
  assert.match(folder, /pullio-engine-/); assert.equal(fs.existsSync(path.join(folder, 'unpacked.dll')), true);
  await stopProcessTree(child);
  for (let index = 0; index < 60 && fs.existsSync(folder); index++) await sleep(50);
  assert.equal(fs.existsSync(folder), false);
  // A folder whose server no longer runs is removed at the next start; a running server's folder stays.
  const stale = path.join(os.tmpdir(), 'pullio-engine-999999999-test'); fs.mkdirSync(stale, { recursive: true });
  await removeStaleToolFolders();
  assert.equal(fs.existsSync(stale), false); assert.equal(fs.existsSync(path.dirname(folder)), true);
  removeToolFolder(); assert.equal(fs.existsSync(path.dirname(folder)), false);
});

test('stopping a tool also stops the processes it started', async () => {
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)";
  const child = spawnTool(process.execPath, ['-e', script]);
  const grandchild = await new Promise<number>((resolve) => child.stdout!.once('data', (chunk) => resolve(Number(String(chunk)))));
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.equal(alive(grandchild), true);
  await stopProcessTree(child);
  for (let index = 0; index < 40 && alive(grandchild); index++) await sleep(50);
  assert.equal(alive(grandchild), false);
  const controller = new AbortController(); setTimeout(() => controller.abort(), 100);
  await assert.rejects(runTool(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 10_000, maxBytes: 1000, signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(runTool(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 100, maxBytes: 1000 }), /timed out/);
  await assert.rejects(runTool(process.execPath, ['-e', 'console.log("x".repeat(5000))'], { timeoutMs: 10_000, maxBytes: 1000 }), /more data/);
});

test('the egress proxy blocks redirects and DNS answers that lead to private addresses', async (t) => {
  let hits = 0;
  const internal = http.createServer((_req, res) => { hits++; res.end('internal'); });
  await new Promise<void>((resolve) => internal.listen(0, '127.0.0.1', resolve));
  const port = (internal.address() as net.AddressInfo).port;
  const proxy = new EgressProxy(); const address = new URL(await proxy.start());
  t.after(() => { proxy.stop(); internal.close(); });
  const request = (target: string) => new Promise<number>((resolve, reject) => http.get({ host: address.hostname, port: address.port, path: target }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject));
  const connect = (target: string) => new Promise<number>((resolve, reject) => { const req = http.request({ host: address.hostname, port: address.port, method: 'CONNECT', path: target }); req.on('connect', (res, socket) => { socket.destroy(); resolve(res.statusCode!); }); req.on('error', reject); req.end(); });
  assert.equal(await request(`http://127.0.0.1:${port}/`), 403);
  assert.equal(await connect(`127.0.0.1:${port}`), 403);
  assert.equal(await connect(`[::1]:${port}`), 403);
  assert.equal(await connect('localhost:443'), 403);
  // A public name whose DNS answer is loopback is checked when the connection opens.
  const rebinding = new EgressProxy((_host, _options, callback) => (callback as any)(Object.assign(new Error('private'), { code: 'EPRIVATEADDR' })));
  const second = new URL(await rebinding.start()); t.after(() => rebinding.stop());
  assert.equal(await new Promise<number>((resolve, reject) => http.get({ host: second.hostname, port: second.port, path: `http://media.example.com:${port}/` }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject)), 403);
  assert.equal(hits, 0);
  // Allowed connections work in both modes.
  const open = new EgressProxy((_host, options, callback) => ((options as any).all ? (callback as any)(null, [{ address: '127.0.0.1', family: 4 }]) : (callback as any)(null, '127.0.0.1', 4)));
  const third = new URL(await open.start()); t.after(() => open.stop());
  assert.equal(await new Promise<number>((resolve, reject) => http.get({ host: third.hostname, port: third.port, path: `http://media.example.com:${port}/` }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject)), 200);
  assert.equal(hits, 1);
  assert.equal(needsEgressProxy('127.0.0.1', {}), false); assert.equal(needsEgressProxy('0.0.0.0', {}), true); assert.equal(needsEgressProxy('0.0.0.0', { HTTPS_PROXY: 'http://proxy:1' }), false);
});

test('conversion settings give files that play everywhere', (t) => {
  assert.deepEqual(parseMediaProbe('Duration: 00:01:02.50, start\n  Stream #0:0: Video: mjpeg (attached pic)\n  Stream #0:1: Audio: aac (LC), 48000 Hz, mono, fltp'), { duration: 62.5, hasAudio: true, hasVideo: false, channels: 1 });
  assert.equal(parseMediaProbe('Stream #0:0: Audio: ac3, 48000 Hz, 5.1(side), fltp').channels, 6);
  assert.match(conversionErrorMessage('x: Invalid data found', { duration: 0, hasAudio: false, hasVideo: false, channels: 2 }, 'mp4'), /could not be read/);
  const directory = temporary('convert'); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const run = (args: string[]) => execFileSync(ffmpeg!, ['-y', '-nostdin', '-v', 'error', ...args], { windowsHide: true });
  const describe = (file: string) => { try { execFileSync(ffmpeg!, ['-hide_banner', '-i', file], { stdio: 'pipe', windowsHide: true }); return ''; } catch (error: any) { return String(error.stderr); } };
  const odd = path.join(directory, 'odd.mkv'); const mono = path.join(directory, 'mono.wav'); const portrait = path.join(directory, 'portrait.mkv');
  run(['-f', 'lavfi', '-i', 'testsrc2=s=322x182:d=0.4:r=10', '-vf', 'crop=321:181:0:0:exact=1,format=yuv444p10le', '-c:v', 'ffv1', odd]);
  run(['-f', 'lavfi', '-i', 'testsrc2=s=720x1280:d=0.2:r=10', '-c:v', 'ffv1', portrait]);
  run(['-f', 'lavfi', '-i', 'sine=f=440:d=0.5:r=22050', '-ac', '1', mono]);
  for (const format of ['mp4', 'mov', 'mkv']) {
    const output = path.join(directory, `out.${format}`); run(['-i', odd, ...buildConversionArgs({ targetFormat: format }, { channels: 2 }), output]);
    assert.match(describe(output), /yuv420p[(,].*320x180/, format);
  }
  const small = path.join(directory, 'small.mp4'); run(['-i', portrait, ...buildConversionArgs({ targetFormat: 'mp4', videoResolution: '360p' }, { channels: 2 }), small]);
  assert.match(describe(small), /360x640/, 'the short side of a portrait video is capped');
  for (const [format, bitrate] of [['ogg', '320k'], ['ogg', '128k'], ['opus', '320k'], ['mp3', '320k'], ['m4a', '320k']]) {
    const output = path.join(directory, `mono-${bitrate}.${format}`); run(['-i', mono, ...buildConversionArgs({ targetFormat: format, audioBitrate: bitrate }, { channels: 1 }), output]);
    assert.match(describe(output), /Audio:/, `${format} ${bitrate}`);
  }
  run(['-i', mono, ...getAudioEncoderArgs('ogg', '320k'), path.join(directory, 'studio.ogg')]);
});

test('videos that already fit are copied, and others use the graphics chip or the processor', (t) => {
  const describeInput = (video: string, { container = 'mov,mp4,m4a,3gp,3g2,mj2', kbps = 3000, audio = 'aac (LC)', extra = '' } = {}) => ({ channels: 2, tracks: parseMediaTracks(
    `Input #0, ${container}, from 'a, from b.mp4':\n  Duration: 00:01:00.00, start: 0.000000, bitrate: ${kbps} kb/s\n  Stream #0:0[0x1](und): Video: ${video} [SAR 1:1 DAR 16:9], 2900 kb/s, 29.97 fps, 30 tbr\n${extra}  Stream #0:1[0x2](und): Audio: ${audio} (mp4a / 0x6134706D), 48000 Hz, stereo, fltp\n  Stream #0:2: Video: mjpeg, yuvj420p(pc), 600x600 (attached pic)\n`) });
  const web = 'h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080';
  assert.deepEqual(describeInput(web).tracks, { container: 'mov,mp4,m4a,3gp,3g2,mj2', kbps: 3000, audioCodecs: ['aac'], video: { codec: 'h264', width: 1920, height: 1080, fps: 29.97, plain: true } });
  const ways = (probe: ReturnType<typeof describeInput>, job: { targetFormat?: string; videoResolution?: string; videoMode?: 'fast' | 'small' } = {}, chip: string | null = null) => conversionPlans({ targetFormat: 'mkv', videoResolution: 'original', ...job }, probe, chip).map((plan) => plan.method).join(' ');

  assert.equal(ways(describeInput(web)), 'copy processor');
  assert.equal(ways(describeInput(web, { kbps: 16_000 })), 'processor', 'a large recording still becomes smaller');
  assert.equal(ways(describeInput(web, { kbps: 16_000 }), { videoMode: 'fast' }), 'copy processor');
  assert.equal(ways(describeInput(web), { videoResolution: '720p' }), 'processor');
  assert.equal(ways(describeInput(web), { videoResolution: '1080p' }), 'copy processor');
  assert.equal(ways(describeInput(web), { targetFormat: 'avi' }), 'processor');
  assert.equal(ways(describeInput(web, { container: 'avi' })), 'processor');
  assert.equal(ways(describeInput(web, { extra: '      displaymatrix: rotation of -90.00 degrees\n' })), 'processor', 'rotated phone videos are turned upright');
  for (const video of ['hevc (Main) (hvc1 / 0x31637668), yuv420p(tv), 1920x1080', 'h264 (High 10), yuv420p10le(progressive), 1920x1080', 'h264 (High), yuv420p(tv, top first), 1920x1080']) assert.equal(ways(describeInput(video)), 'processor', video);
  assert.equal(ways(describeInput('vp9 (Profile 0), yuv420p(tv), 1920x1080', { container: 'matroska,webm', audio: 'opus' }), { targetFormat: 'webm' }), 'copy processor');
  const [mixed] = conversionPlans({ targetFormat: 'mp4' }, describeInput(web, { audio: 'opus' }));
  assert.deepEqual(mixed.output, ['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'], 'only the sound is encoded');
  assert.deepEqual(conversionPlans({ targetFormat: 'mp3' }, describeInput(web)).map((plan) => plan.output), [buildConversionArgs({ targetFormat: 'mp3' }, { channels: 2 })]);

  const hevc = describeInput('hevc (Main) (hvc1 / 0x31637668), yuv420p(tv), 1920x1080');
  assert.equal(ways(hevc, { videoMode: 'fast' }, 'h264_qsv'), 'chip chip processor');
  const shrunk = (video: string, videoResolution: string) => conversionPlans({ targetFormat: 'mp4', videoMode: 'fast', videoResolution }, describeInput(video), 'h264_qsv')[0].output.join(' ');
  assert.match(shrunk('hevc (Main), yuv420p(tv), 1920x1080', '720p'), /^-vf scale_qsv=w=1280:h=720:mode=hq -c:v h264_qsv/);
  assert.match(shrunk('hevc (Main), yuv420p(tv), 720x1280', '480p'), /scale_qsv=w=480:h=854:/, 'the short side of a portrait video is capped');
  assert.doesNotMatch(shrunk('hevc (Main), yuv420p(tv), 1280x720', '1080p'), /scale_qsv/, 'never made larger');
  assert.match(shrunk('hevc (Main 10), yuv420p10le(tv), 1920x1080', '720p'), /^-vf scale=/, '10-bit video is prepared by the processor');
  assert.equal(ways(hevc, { videoMode: 'fast' }, 'h264_nvenc'), 'chip processor');
  assert.equal(ways(hevc, { videoMode: 'fast' }), 'processor');
  assert.equal(ways(hevc, { videoMode: 'small' }, 'h264_qsv'), 'processor');
  assert.deepEqual(conversionPlans({ targetFormat: 'mp4' }, hevc)[0].output, buildConversionArgs({ targetFormat: 'mp4' }, hevc), 'the usual settings stay the default');

  // A real copy keeps every frame and both tracks.
  const directory = temporary('copy'); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const read = (args: string[]) => { try { execFileSync(ffmpeg!, ['-y', '-nostdin', '-hide_banner', ...args], { stdio: 'pipe', windowsHide: true }); return ''; } catch (error: any) { return String(error.stderr); } };
  const source = path.join(directory, 'source.mp4'); const output = path.join(directory, 'copy.mkv');
  read(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=1', '-f', 'lavfi', '-i', 'sine=d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source]);
  const probe = { channels: 1, tracks: parseMediaTracks(read(['-i', source])) };
  const [copy] = conversionPlans({ targetFormat: 'mkv', videoMode: 'fast' }, probe); assert.equal(copy.method, 'copy');
  assert.equal(read([...copy.input, '-i', source, ...copy.output, output]), '');
  const frames = (file: string) => execFileSync(ffmpeg!, ['-v', 'error', '-i', file, '-map', '0:v', '-f', 'framemd5', '-'], { encoding: 'utf8', windowsHide: true }).split('\n').filter((line) => line.startsWith('0,')).map((line) => line.split(',').pop());
  assert.equal(frames(output).length, 25); assert.deepEqual(frames(output), frames(source));
  assert.match(read(['-i', output]), /Audio: aac/);
});

test('the graphics chip is found by a real test encode, once', async () => {
  let now = 0; const tried: string[] = []; let working = 'h264_nvenc';
  const chip = new VideoChip(async (args) => { const encoder = args[args.indexOf('-c:v') + 1]; tried.push(encoder); if (encoder === 'h264_qsv') throw new Error('no such device'); return encoder === working; }, () => now);
  assert.deepEqual(await Promise.all([chip.encoder(), chip.encoder()]), ['h264_nvenc', 'h264_nvenc']);
  assert.deepEqual(tried, ['h264_qsv', 'h264_nvenc']);
  now = 1e9; await chip.encoder(); assert.equal(tried.length, 2, 'a found chip is not tested again');

  working = 'none'; tried.length = 0; now = 0;
  const without = new VideoChip(async (args) => { tried.push(args[args.indexOf('-c:v') + 1]); return tried.length > 3 && working === 'h264_amf'; }, () => now);
  assert.equal(await without.encoder(), null); assert.equal(await without.encoder(), null); assert.equal(tried.length, 3);
  now = 11 * 60_000; working = 'h264_amf'; assert.equal(await without.encoder(), 'h264_qsv', 'a busy computer gets another chance');
});

test('finished downloads can be zipped and edited when the storage folder has a second spelling', { timeout: 90_000 }, async (t) => {
  // For example a linked folder, or on Windows other capital letters or a short name such as RUNNER~1.
  const real = temporary('storage'); const link = `${real}-link`; fs.symlinkSync(real, link, 'junction');
  const children: ReturnType<typeof spawn>[] = [];
  t.after(async () => {
    await Promise.all(children.map((child) => child.exitCode === null && new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.kill(); })));
    fs.unlinkSync(link); fs.rmSync(real, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const spellings = [path.join(link, 'one'), ...(process.platform === 'win32' ? [path.join(real, 'two').toUpperCase()] : [])];
  await Promise.all(spellings.map(async (storage) => {
    fs.mkdirSync(storage.replace(/one$|TWO$/, (name) => name.toLowerCase()), { recursive: true });
    const port = await new Promise<number>((resolve) => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as net.AddressInfo; probe.close(() => resolve(free)); }); });
    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], { stdio: 'ignore', windowsHide: true, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', PULLIO_ENABLE_DEMOS: '1', PULLIO_STORAGE_DIR: storage, PULLIO_COOKIES_FILE: path.join(storage, 'cookies.txt') } });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    const post = async (route: string, body: unknown) => { const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: response.status, data: await response.json() as any }; };
    const until = async (check: () => Promise<boolean>) => { for (let index = 0; index < 400; index++) { if (await check().catch(() => false)) return; await sleep(100); } assert.fail(`timed out with storage in ${storage}`); };
    await until(async () => (await fetch(`${base}/api/health`)).ok);

    const { data: { jobId } } = await post('/api/queue', { url: 'https://demo.pullio.invalid/video', itag: 'best', type: 'video', title: 'Demo' });
    await until(async () => ['completed', 'failed'].includes((await (await fetch(`${base}/api/jobs/${jobId}`)).json()).status));
    const archive = await post('/api/downloads/archive', { jobIds: [jobId] });
    assert.equal(archive.data.error, undefined, storage);
    const zip = Buffer.from(await (await fetch(new URL(archive.data.downloadUrl, base))).arrayBuffer());
    assert.equal(zip.subarray(0, 2).toString(), 'PK');
    const studio = await post('/api/audio/prepare', { source: { kind: 'download', id: jobId } });
    assert.equal(studio.data.error, undefined, storage);
  }));
});

test('server survives bad WebSocket frames, answers unknown API routes, and keeps file names', { timeout: 90_000 }, async (t) => {
  const storage = temporary('regression');
  const port = await new Promise<number>((resolve) => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as net.AddressInfo; probe.close(() => resolve(free)); }); });
  const environment = { ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'production', PULLIO_STORAGE_DIR: storage, PULLIO_COOKIES_FILE: path.join(storage, 'cookies.txt') };
  const start = () => spawn(process.execPath, ['--import', 'tsx', 'server.ts'], { env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const child = start(); let logs = ''; child.stdout.on('data', (chunk) => { logs += chunk; }); child.stderr.on('data', (chunk) => { logs += chunk; });
  t.after(async () => { if (child.exitCode === null) await new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.kill(); }); fs.rmSync(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const base = `http://127.0.0.1:${port}`; let ready = false;
  for (let index = 0; index < 400 && !ready; index++) { ready = await fetch(`${base}/api/health`).then((response) => response.ok, () => false); if (!ready) await sleep(100); }
  assert.ok(ready, logs);

  const open = () => new Promise<WebSocket>((resolve, reject) => { const socket = new WebSocket(`ws://127.0.0.1:${port}`); socket.once('open', () => resolve(socket)); socket.once('error', reject); });
  const noisy = await open(); noisy.on('error', () => {}); const closed = new Promise((resolve) => noisy.once('close', resolve));
  noisy.send('{broken'); noisy.send('null'); noisy.send('x'.repeat(100_000)); await closed;
  assert.equal((await fetch(`${base}/api/health`)).status, 200, 'an oversized frame must not end the server');
  const socket = await open(); const answer = new Promise<any>((resolve) => socket.once('message', (data) => resolve(JSON.parse(String(data)))));
  socket.send(JSON.stringify({ type: 'subscribe-convert', jobId: 'lost-in-restart' }));
  assert.deepEqual(await answer, { type: 'convert-missing', jobId: 'lost-in-restart' }); socket.close();

  const missing = await fetch(`${base}/api/unknown`); assert.equal(missing.status, 404); assert.match((await missing.json()).error, /does not exist/);
  for (const secret of ['/server.cjs', '/server.cjs.map', '/package.json', '/cookies.txt']) assert.equal((await fetch(base + secret)).status, 404, secret);
  const malformed = await fetch(`${base}/api/queue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(malformed.status, 400); assert.equal((await malformed.json()).error, 'The request body is not valid JSON.');
  const page = await fetch(`${base}/api/health`); assert.equal(page.headers.get('x-powered-by'), null); assert.doesNotMatch(page.headers.get('content-security-policy')!, /unsafe-eval/);

  const form = new FormData(); form.append('files', new Blob(['not audio'.repeat(100)]), 'ភាសាខ្មែរ 歌曲.wav');
  const upload = await (await fetch(`${base}/api/convert/upload`, { method: 'POST', body: form })).json();
  assert.equal(upload.files[0].originalName, 'ភាសាខ្មែរ 歌曲.wav');
  const started = await (await fetch(`${base}/api/convert/process`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [{ uploadId: upload.files[0].uploadId, targetFormat: 'mp3' }] }) })).json();
  let job: any; for (let index = 0; index < 100; index++) { job = (await (await fetch(`${base}/api/convert/status/${started.jobs[0].jobId}`)).json()).job; if (job.status === 'failed') break; await sleep(100); }
  assert.equal(job.status, 'failed'); assert.doesNotMatch(job.error, /uploads|code \d/);

  const second = start(); let output = ''; second.stderr.on('data', (chunk) => { output += chunk; });
  assert.equal(await new Promise((resolve) => second.once('exit', resolve)), 1);
  assert.match(output, /already in use/); assert.doesNotMatch(output, /\n\s+at /);
});

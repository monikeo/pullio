import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Updater, installerName, isNewer, readRelease, signRelease, type Release } from '../src/lib/updater.server';
import updateKeys from '../src/lib/updateKeys.json';
import { FakeShell } from './fakeShell';

const pair = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); return { privateKey, key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }; };
const ours = pair(); const stranger = pair();
const installer = crypto.randomBytes(300_000);
const release = (changes: Partial<Release> = {}): Release => ({ app: 'pullio-windows-x64', version: '1.3.0', size: installer.length, sha256: crypto.createHash('sha256').update(installer).digest('hex'), ...changes });

/** Stands in for GitHub Releases. */
async function releases(t: TestContext) {
  const site = { list: null as string | null, file: installer as Buffer, stall: false, requests: [] as string[], base: '' };
  const server = http.createServer((req, res) => {
    site.requests.push(req.url!);
    if (req.url === '/latest/download/update.json') { if (site.list === null) return void res.writeHead(404).end(); res.writeHead(302, { Location: '/files/update.json' }).end(); }
    else if (req.url === '/files/update.json') res.end(site.list);
    else if (req.url === `/download/v1.3.0/${installerName('1.3.0')}`) { if (site.stall) { res.writeHead(200); res.write(site.file.subarray(0, 1000)); } else res.end(site.file); }
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  site.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return site;
}
function updater(t: TestContext, base: string, options: { version?: string; keys?: string[]; stallMs?: number } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-updates-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const ready: string[] = [];
  const make = () => new Updater({ version: '1.2.0', keys: [ours.key], directory, base, onReady: (version) => ready.push(version), ...options });
  return { directory, ready, make, it: make() };
}
const until = async <T>(check: () => T | Promise<T>, what: string, timeoutMs = 20_000): Promise<NonNullable<T>> => {
  for (const end = Date.now() + timeoutMs; Date.now() < end;) { const value = await check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error(`Timed out: ${what}`);
};

test('only a higher version counts as new', () => {
  for (const [next, current] of [['1.2.1', '1.2.0'], ['1.10.0', '1.9.9'], ['2.0.0', '1.99.99']]) assert.equal(isNewer(next, current), true, next);
  for (const [next, current] of [['1.2.0', '1.2.0'], ['1.1.9', '1.2.0'], ['1.9.0', '1.10.0'], ['2.0.0-beta', '1.0.0'], ['../../2.0.0', '1.0.0'], ['', '1.0.0']]) assert.equal(isNewer(next, current), false, next);
});

test('the app has a usable key built in, and never a private one', () => {
  assert.ok(updateKeys.length >= 1);
  for (const key of updateKeys) assert.equal(crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519');
  assert.throws(() => readRelease(signRelease(release(), ours.privateKey), updateKeys), /not signed by Pullio/);
});

test('update information counts only with a signature from a known key', () => {
  const good = signRelease(release(), ours.privateKey);
  assert.deepEqual(readRelease(good, [stranger.key, ours.key]), release());
  const unsigned = /not signed by Pullio/;
  assert.throws(() => readRelease(good, []), unsigned); assert.throws(() => readRelease(good, [stranger.key]), unsigned);
  const { signed, signature } = JSON.parse(good);
  assert.throws(() => readRelease(JSON.stringify({ signed: Buffer.from(JSON.stringify(release({ version: '9.0.0' }))).toString('base64'), signature }), [ours.key]), unsigned);
  assert.throws(() => readRelease(JSON.stringify({ signed, signature: '' }), [ours.key]), unsigned);
  // The same key signing something else must not count as an update.
  assert.throws(() => readRelease(JSON.stringify({ signed, signature: crypto.sign(null, Buffer.from(signed, 'base64'), ours.privateKey).toString('base64') }), [ours.key]), unsigned);
  for (const text of ['', 'null', '[]', '{}', '<html>', '{"signed":1,"signature":2}']) assert.throws(() => readRelease(text, [ours.key]), /damaged/, text);
  for (const changes of [{ version: '1.3' }, { version: '..\\..\\1' }, { sha256: 'x' }, { size: 0 }, { size: 1e12 }, { app: 'another-app' as any }]) assert.throws(() => readRelease(signRelease(release(changes), ours.privateKey), [ours.key]), /damaged/, JSON.stringify(changes));
});

test('a new version is downloaded, checked, kept for later and tidied up afterwards', async (t) => {
  const site = await releases(t); const { directory, ready, make, it } = updater(t, site.base);
  await it.check(); assert.equal(it.status().phase, 'current', 'nothing was released yet');
  site.list = signRelease(release(), ours.privateKey);
  await Promise.all([it.check(), it.check()]);
  assert.deepEqual(it.status(), { version: '1.2.0', phase: 'ready', next: '1.3.0' }); assert.deepEqual(ready, ['1.3.0']);
  assert.deepEqual(fs.readFileSync(await it.installer()), installer); assert.deepEqual(fs.readdirSync(directory), [installerName('1.3.0')]);

  const downloads = () => site.requests.filter((url) => url.startsWith('/download/')).length;
  const later = make(); await later.check(); assert.equal(later.status().phase, 'ready'); assert.equal(downloads(), 1, 'the file is not downloaded again');
  assert.equal(later.mayInstallAlone(), true); later.countTry(); assert.equal(later.mayInstallAlone(), true); later.countTry(); assert.equal(later.mayInstallAlone(), false, 'an update that fails is not tried forever');

  const again = make(); again.schedule(() => false); await again.check(); assert.equal(again.mayInstallAlone(), false, 'also after a restart'); again.stop();
  const updated = new Updater({ version: '1.3.0', keys: [], directory, base: site.base, onReady: () => {} });
  updated.schedule(() => true); await until(() => !fs.readdirSync(directory).length, 'the used installer and the count of attempts are deleted'); updated.stop();
});

test('an installer that was changed anywhere is never used', async (t) => {
  const site = await releases(t); const { directory, ready, it } = updater(t, site.base, { stallMs: 300 });
  site.list = signRelease(release(), ours.privateKey);
  const changed = Buffer.from(installer); changed[150_000] ^= 1;
  for (const [file, message] of [[changed, /did not match its signature/], [installer.subarray(0, -1), /did not match its signature/], [Buffer.concat([installer, installer]), /wrong size/]] as const) {
    site.file = file; await it.check();
    assert.equal(it.status().phase, 'failed'); assert.match(it.status().error!, message); assert.deepEqual(fs.readdirSync(directory), []); await assert.rejects(it.installer());
  }
  site.stall = true; await it.check(); assert.match(it.status().error!, /could not get updates/); assert.deepEqual(fs.readdirSync(directory), []); site.stall = false;
  assert.deepEqual(ready, []);

  site.file = installer; await it.check(); const file = await it.installer(); fs.writeFileSync(file, changed);
  await assert.rejects(it.installer(), /changed or removed/); assert.equal(fs.existsSync(file), false); assert.equal(it.status().phase, 'idle');
});

test('old, foreign and unreachable updates change nothing, and a build without a key asks nobody', async (t) => {
  const site = await releases(t);
  site.list = signRelease(release(), ours.privateKey);
  const newer = updater(t, site.base, { version: '1.4.0' }).it; await newer.check(); assert.equal(newer.status().phase, 'current', 'an old release cannot bring back an old version');
  site.list = signRelease(release(), stranger.privateKey);
  const { it, directory } = updater(t, site.base); await it.check(); assert.match(it.status().error!, /not signed by Pullio/);
  site.list = 'x'.repeat(100_000); await it.check(); assert.match(it.status().error!, /damaged/); assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal(site.requests.some((url) => url.startsWith('/download/')), false, 'no installer was requested');
  const offline = updater(t, 'http://127.0.0.1:1').it; await offline.check(); assert.match(offline.status().error!, /Check your connection/);
  const count = site.requests.length; const off = updater(t, site.base, { keys: [] }).it; await off.check(); assert.equal(off.status().phase, 'off'); assert.equal(site.requests.length, count);
});

test('a secure address never leads to an open one', async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string) => { asked.push(address); return new Response(null, { status: 302, headers: { location: 'http://files.example.com/update.json' } }); });
  const { it } = updater(t, 'https://updates.example.com'); await it.check();
  assert.match(it.status().error!, /unsafe address/); assert.deepEqual(asked, ['https://updates.example.com/latest/download/update.json']);
});

test('the app gets an update only after its checks, and again right before it installs', async (t) => {
  const site = await releases(t); site.list = signRelease(release({ version: '99.0.0' }), ours.privateKey);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-update-app-')); const shell = new FakeShell(directory);
  t.after(async () => { await shell.dispose(); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  shell.updates = { keys: [ours.key], base: site.base, firstMs: 3_600_000, quietMs: 100 };
  const start = async () => { shell.messages.length = 0; await shell.start(); await shell.open(); };
  const updates = () => shell.messages.filter((message) => message.type.startsWith('update'));
  const post = (address: string, body: object = {}) => shell.request(`/api/desktop${address}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const status = async () => (await shell.request('/api/desktop/update')).json();
  const file = path.join(shell.data, 'pullio-data', 'updates', installerName('99.0.0'));

  await start();
  assert.equal((await fetch(`${shell.url}/api/desktop/update/check`, { method: 'POST' })).status, 403, 'only the window can ask');
  assert.equal((await post('/settings', { autoUpdate: false })).status, 200); await shell.settled(); shell.messages.length = 0;
  assert.equal((await post('/update/install')).status, 409, 'nothing is ready');
  assert.equal((await post('/update/check')).status, 202);
  await until(async () => (await status()).phase === 'failed', 'the wrong address'); // 99.0.0 has no file on the stand-in yet.
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, installer);
  await post('/update/check'); await until(async () => (await status()).phase === 'ready', 'the update');
  await new Promise((resolve) => setTimeout(resolve, 400)); assert.deepEqual(updates(), [], 'without automatic updates, only the person starts it');
  assert.equal((await post('/update/install')).status, 202); await shell.settled();
  assert.deepEqual(updates(), [{ type: 'update', path: file, now: true, hidden: false }]);

  await post('/settings', { autoUpdate: true });
  await until(() => updates().some((message) => message.now === true && message.hidden === true), 'the update while nobody uses Pullio');
  assert.ok(updates().some((message) => message.now === false && message.path === file), 'it also waits for the next time Pullio quits');
  shell.send({ type: 'stop', update: true }); await until(() => updates().at(-1)?.type === 'update-checked', 'the last check'); await shell.stop();

  await start(); await post('/update/check'); await until(async () => (await status()).phase === 'ready', 'the update after a restart');
  const changed = Buffer.from(installer); changed[1] ^= 1; fs.writeFileSync(file, changed);
  shell.send({ type: 'stop', update: true }); await shell.stop();
  assert.equal(updates().some((message) => message.type === 'update-checked'), false, 'a changed installer is not confirmed');
});

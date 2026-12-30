import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { CookieStore, seal, unseal } from '../src/lib/cookieStore.server';
import { placeEngine, readDesktopStart } from '../src/lib/desktop.server';
import { SavedAnalyses } from '../src/lib/savedAnalyses.server';
import { SavedFiles, isCloudFolder, safeFileName, saveErrorMessage } from '../src/lib/savedFiles.server';
import { FakeShell } from './fakeShell';

const newFolder = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `pullio-${name}-`));
const remove = (directory: string) => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const temporary = (t: TestContext, name: string) => { const directory = newFolder(name); t.after(() => remove(directory)); return directory; };
/**
 * A stand-in for the app, in its own folder. The server stops before its folder is deleted. The other way around,
 * a server that is still writing makes the deletion fail. Then nothing stops it, and the test run never ends.
 */
const newShell = (t: TestContext, name: string) => {
  const directory = newFolder(name); const shell = new FakeShell(directory);
  t.after(async () => { await shell.dispose(); remove(directory); });
  return { directory, shell };
};
const until = async <T>(check: () => T | Promise<T>, what: string, timeoutMs = 30_000): Promise<NonNullable<T>> => {
  for (const end = Date.now() + timeoutMs; Date.now() < end;) { const value = await check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error(`Timed out: ${what}`);
};

test('desktop cookies are encrypted, and only the same key reads them', (t) => {
  const file = path.join(temporary(t, 'sealed'), 'data', 'cookies.sealed'); const key = crypto.randomBytes(32); const warnings: string[] = [];
  const store = new CookieStore(file, key, (message) => warnings.push(message)); const text = '.example.com\tTRUE\t/\tFALSE\t0\tsid\tsecret-value\n';
  assert.equal(store.read(), ''); assert.equal(store.stamp(), null);
  store.write(text);
  assert.equal(store.read(), text); assert.ok(store.stamp()!.size > 0);
  assert.equal(fs.readFileSync(file).includes('secret-value'), false, 'the file does not show the cookie');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['cookies.sealed'], 'no plain copy is left');
  const other = new CookieStore(file, crypto.randomBytes(32), (message) => warnings.push(message));
  assert.equal(other.read(), ''); other.read();
  assert.equal(warnings.length, 1); assert.doesNotMatch(warnings[0], /secret-value/);
  const changed = seal(key, text); changed[changed.length - 1] ^= 1;
  assert.throws(() => unseal(key, changed)); assert.throws(() => unseal(key, Buffer.from('plain text')));
  store.remove(); assert.equal(store.read(), '');
  const plain = new CookieStore(path.join(path.dirname(file), 'cookies.txt')); plain.write(text);
  assert.equal(fs.readFileSync(plain.file, 'utf8'), text, 'the web version keeps its readable file');
});

test('with a key, a saved analysis is readable only while a download uses it', async (t) => {
  const directory = temporary(t, 'sealed-analysis'); const analyses = new SavedAnalyses(directory, { key: crypto.randomBytes(32) });
  const info = { id: 'a', formats: [{ url: 'https://media.example.com/1', cookies: 'sid=secret-value' }] };
  analyses.save('one', info); const opened = (await analyses.open('one'))!;
  assert.deepEqual(JSON.parse(fs.readFileSync(opened.file, 'utf8')), info);
  await opened.release();
  const [left, ...more] = fs.readdirSync(directory);
  assert.match(left, /\.sealed$/); assert.deepEqual(more, []);
  assert.equal(fs.readFileSync(path.join(directory, left)).includes('secret-value'), false);
  await new SavedAnalyses(directory).cleanUp(); assert.deepEqual(fs.readdirSync(directory), []);
});

test('finished files get a free name in the chosen folder and are found again later', async (t) => {
  const directory = temporary(t, 'saved'); const folder = path.join(directory, 'My ទឹក folder'); const journal = path.join(directory, 'saved.json'); const source = path.join(directory, 'source.mp4');
  fs.writeFileSync(source, 'video'); const saved = new SavedFiles(journal);
  const first = await saved.save('one', source, folder, 'Clip: part 1/2.mp4'); const second = await saved.save('two', source, folder, 'Clip: part 1/2.mp4');
  assert.equal(path.dirname(first), folder); assert.equal(path.extname(first), '.mp4'); assert.notEqual(first, second); assert.match(second, / \(2\)\.mp4$/);
  fs.rmSync(source); assert.equal(fs.readFileSync(first, 'utf8'), 'video', 'removing the working copy keeps the saved file');
  await saved.flush(); const later = new SavedFiles(journal);
  assert.equal(later.find('one'), first); fs.rmSync(first); assert.equal(later.find('one'), null); assert.equal(later.find('unknown'), null);
  await assert.rejects(later.save('three', source, folder, 'gone.mp4'));
  fs.writeFileSync(path.join(directory, 'file'), ''); fs.writeFileSync(source, 'video');
  await assert.rejects(later.save('four', source, path.join(directory, 'file', 'folder'), 'a.mp4'), (error) => { assert.match(saveErrorMessage(error), /download folder/); return true; });
  const cloud = path.join(directory, 'OneDrive - Work'); await later.save('five', source, cloud, 'a.mp4');
  assert.equal(fs.statSync(source).nlink, 1, 'a cloud folder gets a real copy');
});

test('file names work on every system, and cloud folders are recognized', () => {
  assert.equal(safeFileName('../../evil:name?.mp3'), 'evil_name_.mp3'); assert.equal(safeFileName('CON.mp4'), '_CON.mp4'); assert.equal(safeFileName('name. . '), 'name'); assert.equal(safeFileName('...'), 'media');
  assert.equal(safeFileName(`${'ក'.repeat(400)}.webm`).length, 200); assert.ok(safeFileName(`${'a'.repeat(400)}.webm`, 60).endsWith('a.webm'));
  const root = path.resolve('/people/me');
  assert.equal(isCloudFolder(path.join(root, 'Cloud', 'Videos'), { OneDrive: path.join(root, 'Cloud') }), true);
  assert.equal(isCloudFolder(path.join(root, 'Dropbox', 'Videos'), {}), true);
  for (const name of ['Downloads', 'boxing', 'my onedrive']) assert.equal(isCloudFolder(path.join(root, name), { OneDrive: path.join(root, 'Cloud') }), false, name);
});

test('the desktop app brings yt-dlp, but never replaces a newer one', async (t) => {
  const directory = temporary(t, 'engine'); const bundled = path.join(directory, 'app', 'yt-dlp.exe'); const target = path.join(directory, 'data', 'yt-dlp.exe'); let asked = 0;
  const versionOf = async (file: string) => { asked++; return fs.readFileSync(file, 'utf8'); };
  const ship = (version: string, time: number) => { fs.mkdirSync(path.dirname(bundled), { recursive: true }); fs.writeFileSync(bundled, version); fs.utimesSync(bundled, time, time); };
  ship('2026.01.01', 1000); assert.equal(await placeEngine(bundled, target, versionOf), 'copied'); assert.equal(await placeEngine(bundled, target, versionOf), 'kept');
  assert.equal(asked, 0, 'a normal start does not run yt-dlp');
  fs.writeFileSync(target, '2026.05.05'); ship('2026.03.03', 2000); assert.equal(await placeEngine(bundled, target, versionOf), 'kept');
  assert.equal(await placeEngine(bundled, target, versionOf), 'kept'); assert.equal(asked, 2, 'the comparison happens once for each app version');
  ship('2026.06.06', 3000); assert.equal(await placeEngine(bundled, target, versionOf), 'copied'); assert.equal(fs.readFileSync(target, 'utf8'), '2026.06.06');
});

test('start settings are checked and removed from the environment', () => {
  const good = { secret: 'a'.repeat(64), key: 'b'.repeat(64), downloads: path.resolve('/downloads') };
  const environment: NodeJS.ProcessEnv = { PULLIO_DESKTOP: JSON.stringify(good) };
  assert.equal(readDesktopStart(environment)?.secret, good.secret); assert.equal('PULLIO_DESKTOP' in environment, false); assert.equal(readDesktopStart(environment), null);
  for (const bad of ['no json', '{}', JSON.stringify({ ...good, key: 'short' }), JSON.stringify({ ...good, downloads: 'relative' })]) assert.throws(() => readDesktopStart({ PULLIO_DESKTOP: bad }), /Install Pullio again/);
});

test('only the window that has the start key reaches anything', { timeout: 60_000 }, async (t) => {
  const { shell } = newShell(t, 'gate'); await shell.start();
  assert.notEqual(shell.port, 3000);
  for (const address of ['/', '/index.html', '/api/health', '/api/cookies', '/api/desktop', '/desktop/state.js', '/manifest.json', '/desktop/start', '/desktop/start?key=wrong', `/desktop/start?key=${shell.secret}x`]) {
    const response = await fetch(shell.url + address, { redirect: 'manual' });
    assert.equal(response.status, 403, address); assert.doesNotMatch(await response.text(), /<script|pullio_window/);
  }
  assert.equal((await fetch(`${shell.url}/api/health`, { headers: { Cookie: 'pullio_window=wrong' } })).status, 403);
  const connect = (headers: Record<string, string>) => new Promise<string>((resolve) => {
    const socket = new WebSocket(shell.url.replace('http', 'ws'), { headers: { Origin: shell.url, ...headers } });
    socket.once('open', () => { socket.close(); resolve('open'); }); socket.once('error', (error) => resolve(error.message));
  });
  assert.match(await connect({}), /403/);

  const link = 'https://example.com/watch?v=1&t=2';
  const opened = await fetch(`${shell.url}/desktop/start?key=${shell.secret}&url=${encodeURIComponent(link)}`, { redirect: 'manual' });
  assert.equal(opened.status, 303); assert.equal(opened.headers.get('location'), `/?url=${encodeURIComponent(link)}`);
  assert.match(opened.headers.get('set-cookie')!, /HttpOnly/); assert.match(opened.headers.get('set-cookie')!, /SameSite=Lax/);
  await shell.open();
  assert.equal((await shell.request('/api/health')).status, 200); assert.equal(await connect({ Cookie: shell.cookie }), 'open');
  assert.match(await connect({ Cookie: shell.cookie, Origin: 'https://evil.example' }), /403/);
  const page = await shell.request('/'); const html = await page.text();
  assert.ok(html.indexOf('/desktop/state.js') > 0 && html.indexOf('/desktop/state.js') < html.indexOf('</head>')); assert.match(page.headers.get('content-security-policy')!, /script-src 'self'/);
  assert.equal((await shell.request('/api/desktop/settings', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' })).status, 403);
  assert.doesNotMatch(shell.log, new RegExp(shell.secret), 'the key is never logged');
});

test('settings, folders and notifications go through the app, and survive a restart', { timeout: 90_000 }, async (t) => {
  const { directory, shell } = newShell(t, 'settings'); await shell.start(); await shell.open();
  const post = (address: string, body: unknown = {}) => shell.request(`/api/desktop${address}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const read = async () => (await shell.request('/api/desktop')).json();
  assert.deepEqual(await read(), { version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version, folder: path.join(directory, 'Downloads', 'Pullio'), keepRunning: true, autoUpdate: true, smartCopy: false, browserButton: false, autostart: false, update: { version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version, phase: 'off' } });

  assert.equal((await post('/settings', { keepRunning: false, autostart: true, autoUpdate: false, smartCopy: true, browserButton: true })).status, 200); assert.equal(shell.autostart, true);
  assert.equal(shell.ready.smartCopy, false, 'copied text is never read before someone asks for it'); assert.equal(shell.messages.filter((message) => message.type === 'settings').at(-1).smartCopy, true);
  for (const bad of [{ keepRunning: 'yes' }, { smartCopy: 1 }, { browserButton: 'on' }]) assert.equal((await post('/settings', bad)).status, 400);
  shell.refuseAutostart = true; const refused = await post('/settings', { autostart: false }); assert.equal(refused.status, 502); assert.match((await refused.json()).error, /Windows did not change/);

  assert.deepEqual(await (await post('/folder')).json(), { folder: path.join(directory, 'Downloads', 'Pullio'), changed: false }, 'closing the dialog changes nothing');
  const chosen = path.join(directory, 'Chosen'); fs.mkdirSync(chosen);
  shell.nextFolder = chosen; assert.deepEqual(await (await post('/folder', { folder: 'C:/Windows' })).json(), { folder: chosen, changed: true }, 'only the dialog decides');
  shell.nextFolder = path.join(directory, 'missing'); assert.equal((await post('/folder')).status, 400); assert.deepEqual(fs.readdirSync(chosen), []);

  assert.equal((await post('/notify', { title: 'Ready\nnow', body: 'x'.repeat(500) })).status, 204);
  const notice = await until(() => shell.messages.find((message) => message.type === 'notify'), 'notification'); assert.equal(notice.title, 'Ready now'); assert.equal(notice.body.length, 200);
  assert.equal((await post('/notify')).status, 400);
  assert.equal((await post('/show')).status, 204); assert.equal((await until(() => shell.messages.find((message) => message.type === 'open-folder'), 'folder')).path, chosen);
  assert.equal((await post('/show', { id: '../x' })).status, 400); assert.equal((await post('/show', { id: 'unknown' })).status, 404);

  const state = { mediagrabber_prefs: '{"defaultFormat":"audio","x":"</script>\u2028"}', 'pullio.audio-studio.preset.v1': '{}' };
  const put = (body: unknown) => shell.request('/api/desktop/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await put(state)).status, 204); for (const bad of [{ other: 'x' }, { pullio_a: 1 }, []]) assert.equal((await put(bad)).status, 400);
  assert.equal((await put({ pullio_big: 'x'.repeat(3 * 1024 * 1024) })).status, 204, 'a long history fits'); await put(state);
  shell.send({ type: 'tray-notice-shown' });

  await shell.stop(); await shell.start(); await shell.open();
  assert.deepEqual({ ...await read(), version: '', update: null }, { version: '', folder: chosen, keepRunning: false, autoUpdate: false, smartCopy: true, browserButton: true, autostart: true, update: null });
  assert.deepEqual([shell.ready.keepRunning, shell.ready.trayNotice, shell.ready.folder, shell.ready.smartCopy], [false, false, chosen, true]);
  const script = await (await shell.request('/desktop/state.js')).text(); const stored: Record<string, string> = {};
  const storage = { getItem: () => null, clear() {}, setItem: (name: string, value: string) => { stored[name] = value; } }; const window: Record<string, unknown> = {};
  new Function('window', 'localStorage', 'sessionStorage', script)(window, storage, { ...storage, setItem() {} });
  assert.deepEqual(stored, state); assert.ok(window.__PULLIO_DESKTOP__);
});

test('a copied video link is offered, and nothing happens before a click', { timeout: 90_000 }, async (t) => {
  const { shell } = newShell(t, 'offer'); await shell.start(); await shell.open();
  const post = (address: string, body: unknown = {}) => shell.request(`/api/desktop${address}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const offers = () => shell.messages.filter((message) => message.type === 'offer'); const read = async () => (await shell.request('/api/desktop/offer')).json();
  const copy = async (text: unknown) => { shell.send({ type: 'copied', text }); await shell.settled(); };
  const link = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

  await copy(link); assert.equal(offers().length, 0, 'off until someone turns it on'); assert.equal((await shell.request('/api/desktop/offer')).status, 404);
  await post('/settings', { smartCopy: true });
  await copy('correct horse battery staple'); await copy('https://www.youtube.com/@channel'); await copy({ a: 1 }); assert.equal(offers().length, 0);
  await copy(link); await copy(link); assert.equal(offers().length, 1, 'the same link twice in a moment is one offer');

  const start = await fetch(`${shell.url}/desktop/start?key=${shell.secret}&offer=1`, { redirect: 'manual' }); assert.equal(start.headers.get('location'), '/desktop/offer');
  for (const address of ['/desktop/offer', '/desktop/offer.js', '/desktop/offer.css', '/api/desktop/offer']) {
    assert.equal((await fetch(shell.url + address)).status, 403, `${address} without the window's session`); assert.equal((await shell.request(address)).status, 200, address);
  }
  new Function(await (await shell.request('/desktop/offer.js')).text());

  const first = await read(); assert.equal(first.label, 'YouTube video'); assert.equal(first.url, link);
  assert.deepEqual(first.downloads.video, { url: link, type: 'video', quality: 'best', filenameQuality: 'best', filenameTemplate: '{title} - {platform}', embedMetadata: true, maxConcurrentDownloads: 2, background: true });
  assert.equal(first.downloads.audio.quality, 'audio-320');
  const preferences = async (value: object) => shell.request('/api/desktop/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mediagrabber_prefs: JSON.stringify(value) }) });
  await preferences({ defaultFormat: '720p', filenameTemplate: '{title}', embedMetadata: false, maxConcurrentDownloads: 3 });
  const { video, audio } = (await read()).downloads; assert.deepEqual([video.quality, video.filenameTemplate, video.embedMetadata, video.maxConcurrentDownloads, audio.quality], ['720p', '{title}', false, 3, 'audio-320']);
  await preferences({ defaultFormat: 'audio-128' }); const other = (await read()).downloads; assert.deepEqual([other.video.quality, other.audio.quality], ['best', 'audio-128']);

  await copy('https://www.youtube.com/playlist?list=PLabc'); const list = await read(); assert.deepEqual(list.downloads, {}); assert.notEqual(list.id, first.id);
  shell.messages.length = 0;
  assert.equal((await fetch(`${shell.url}/api/desktop/offer`, { method: 'POST' })).status, 403, 'only the window can answer');
  assert.equal((await post('/offer', { id: first.id, action: 'close' })).status, 204); assert.equal((await read()).id, list.id, 'an older window cannot close a newer offer');
  assert.equal((await post('/offer', { id: list.id, action: 'format' })).status, 400);
  await post('/offer', { id: list.id, action: 'open' }); await until(() => shell.messages.some((message) => message.type === 'offer-close'), 'closing');
  assert.deepEqual(shell.messages.map((message) => message.type), ['open', 'offer-close']); assert.equal(shell.messages[0].link, 'https://www.youtube.com/playlist?list=PLabc');

  // The button in the browser has its own switch.
  const press = (address: string) => shell.send({ type: 'offer', link: address }); const isOn = async () => (await (await shell.request('/api/desktop')).json()).browserButton;
  press(link); await until(() => shell.messages.some((message) => message.type === 'notify' && /button is off/.test(message.title)), 'a notice that the button is off');
  await shell.settled(); assert.equal(offers().length, 0, 'off until someone turns it on'); assert.equal((await shell.request('/api/desktop/offer')).status, 404); assert.equal(await isOn(), false);
  assert.equal((await post('/bookmark')).status, 204); await until(() => shell.messages.some((message) => message.type === 'open-bookmark'), 'the steps for the button'); assert.equal(await isOn(), true, 'setting it up turns it on');
  await post('/settings', { smartCopy: false }); press('https://www.youtube.com/'); await until(() => offers().length === 1, 'an answer for a start page');
  const empty = await read(); assert.match(empty.note, /page of one video/); assert.deepEqual(empty.downloads, {});
  press('https://demo.pullio.invalid/video'); await until(() => offers().length === 2, 'the sent page');
  assert.deepEqual((await (await shell.request('/api/jobs')).json()).jobs, [], 'nothing is downloaded yet');
  const added = await shell.request('/api/queue/direct', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify((await read()).downloads.video) });
  assert.equal(added.status, 200); await until(() => shell.messages.some((message) => message.type === 'transfers'), 'news for the page');
  await post('/settings', { browserButton: false }); press(link); await shell.settled(); assert.equal(offers().length, 2, 'turned off again');
});

test('a finished download is saved to the folder, shown there, and saved again when it is gone', { timeout: 90_000 }, async (t) => {
  const { directory, shell } = newShell(t, 'download'); await shell.start(); await shell.open();
  const post = (address: string, body: unknown) => shell.request(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('/api/cookies', { cookies: 'sid=secret-value', domain: '.example.com' })).status, 200);
  const { jobId } = await (await post('/api/queue', { url: 'https://demo.pullio.invalid/video', itag: '720p', title: 'Desktop clip', provider: 'generic', type: 'video', targetContainer: 'mp4' })).json();
  const folder = path.join(directory, 'Downloads', 'Pullio');
  const name = await until(() => fs.existsSync(folder) && fs.readdirSync(folder)[0], 'saved file', 60_000);
  assert.equal((await until(() => shell.messages.find((message) => message.type === 'notify'), 'notice without a window')).body, name);
  assert.match(name, /^Desktop clip.*\.mp4$/); const file = path.join(folder, name); const size = fs.statSync(file).size; assert.ok(size > 1000);
  const shown = async () => { shell.messages.length = 0; assert.equal((await post('/api/desktop/show', { id: jobId })).status, 204); return (await until(() => shell.messages.find((message) => message.type === 'show-file'), 'shown file')).path; };
  await until(async () => (await (await shell.request(`/api/jobs/${jobId}`)).json()).status === 'completed', 'completed');
  assert.equal(await shown(), file); fs.rmSync(file); assert.equal(await shown(), file); assert.equal(fs.statSync(file).size, size, 'the working copy was used');
  assert.ok(shell.activities.includes('1/0') && shell.activities.at(-1) === '0/0', `activity was ${shell.activities}`);

  // Removing the transfer keeps the person's file. Then it can still be shown, until they delete it too.
  assert.equal((await shell.request(`/api/jobs/${jobId}`, { method: 'DELETE' })).status, 200); assert.equal(await shown(), file);
  fs.rmSync(file); const gone = await post('/api/desktop/show', { id: jobId }); assert.equal(gone.status, 404); assert.match((await gone.json()).error, /Download it again/);

  // The app disappears without a goodbye: the server stops by itself and leaves no readable cookie behind.
  assert.equal(await shell.disconnect(), 0);
  const names = fs.readdirSync(shell.data, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  assert.ok(names.some((entry) => entry.endsWith('cookies.sealed')));
  for (const entry of names.filter((item) => !/\.exe$/.test(item))) assert.equal(fs.readFileSync(entry).includes('secret-value'), false, entry);
  assert.deepEqual(shell.noise, [], 'only messages for the app reach its pipe');
});

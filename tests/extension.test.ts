import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildExtension, packExtension } from '../scripts/build-extension';
import { SITES } from '../extension/sites';
import { offerLink } from '../extension/shared';
import { detectProviderFromUrl } from '../src/lib/providers';

test('both versions of the extension ask for little, and only Firefox gets YouTube', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-extension-')); t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const browser of ['chrome', 'firefox'] as const) {
    const target = await buildExtension(browser, path.join(folder, browser)); const read = (file: string) => fs.readFileSync(path.join(target, file), 'utf8');
    const manifest = JSON.parse(read('manifest.json')); const code = read('button.js') + read('menu.js'); const [script] = manifest.content_scripts;
    assert.equal(manifest.manifest_version, 3); assert.deepEqual(manifest.permissions, ['storage']);
    for (const key of ['host_permissions', 'optional_permissions', 'optional_host_permissions', 'background', 'web_accessible_resources', 'externally_connectable']) assert.equal(key in manifest, false, key);
    assert.ok(manifest.description.length <= 132, 'the longest description that Chrome accepts');
    assert.equal(manifest.content_scripts.length, 1); assert.notEqual(script.all_frames, true); for (const address of script.matches) assert.match(address, /^https:\/\/\*\.[a-z]+\.[a-z]+\/\*$/);
    for (const [size, file] of Object.entries<string>(manifest.icons)) assert.equal(fs.readFileSync(path.join(target, file)).readUInt32BE(16), Number(size), file);
    assert.doesNotMatch(code, /\beval\(|new Function|\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|innerHTML|import\(/, 'nothing is loaded or sent'); assert.doesNotMatch(read('menu.html'), /https?:/);

    const everything = fs.readdirSync(target).filter((file) => /\.\w+$/.test(file)).map(read).join('\n');
    if (browser === 'chrome') assert.doesNotMatch(everything, /youtu/i, 'YouTube in the version for Chrome and Edge'); else assert.ok(script.matches.includes('https://*.youtube.com/*'));
    assert.equal(manifest.browser_specific_settings?.gecko.data_collection_permissions.required[0], browser === 'chrome' ? undefined : 'browsingActivity');

    // The table at the end of a ZIP file has one entry for each file, which starts like this.
    const zip = fs.readFileSync(await packExtension(browser, target)); const START = 'PK\x01\x02'; const listed: string[] = [];
    for (let at = zip.indexOf(START); at >= 0; at = zip.indexOf(START, at + 4)) listed.push(zip.toString('utf8', at + 46, at + 46 + zip.readUInt16LE(at + 28)));
    assert.deepEqual(listed.sort(), ['button.js', 'icons/128.png', 'icons/16.png', 'icons/32.png', 'icons/48.png', 'manifest.json', 'menu.css', 'menu.html', 'menu.js']);
  }
});

test('the websites of the extension have the same names as in the app', () => {
  for (const [key, site] of Object.entries(SITES)) for (const match of site.matches) assert.equal(detectProviderFromUrl(match.replace('*.', 'www.').replace('*', '')), key, match);
  const link = new URL(offerLink('https://x.com/a/status/1?b=c&d=e#f')); assert.equal(link.host, 'offer'); assert.equal(link.searchParams.get('url'), 'https://x.com/a/status/1?b=c&d=e#f');
});

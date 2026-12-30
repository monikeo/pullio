/**
 * Builds the browser extension: `extension/dist/chrome` for Chrome and Edge, and `extension/dist/firefox`.
 *
 *   npm run extension
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { SITES } from '../extension/sites';

export type Browser = 'chrome' | 'firefox';
const VERSION = '1.0.0';
const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../extension');
const ICONS = Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${size}.png`]));

const sitesOf = (browser: Browser) => Object.entries(SITES).filter(([, site]) => browser === 'firefox' || !site.firefoxOnly);

const manifestOf = (browser: Browser) => ({
  manifest_version: 3,
  name: 'Pullio',
  version: VERSION,
  description: 'Adds a button to video pages that sends the link to the Pullio app for Windows. Also copies links without tracking.',
  icons: ICONS,
  action: { default_title: 'Pullio', default_popup: 'menu.html', default_icon: ICONS },
  permissions: ['storage'],
  content_scripts: [{ matches: sitesOf(browser).flatMap(([, site]) => site.matches), js: ['button.js'] }],
  ...(browser === 'chrome' ? { minimum_chrome_version: '120' } : {
    browser_specific_settings: {
      gecko: {
        id: 'pullio@monikeo.github.io',
        strict_min_version: '140.0',
        // A click gives the page's address to Pullio, which is outside the browser. Mozilla counts that.
        data_collection_permissions: { required: ['browsingActivity'] },
      },
    },
  }),
});

export async function buildExtension(browser: Browser, target = path.join(SOURCE, 'dist', browser)): Promise<string> {
  fs.rmSync(target, { recursive: true, force: true });
  // The button's script shares the page with others, so it keeps its names to itself.
  for (const [name, format] of [['button', 'iife'], ['menu', 'esm']] as const) await build({
    entryPoints: [path.join(SOURCE, `${name}.ts`)], outdir: target, bundle: true, format, target: browser === 'chrome' ? 'chrome120' : 'firefox140', charset: 'utf8', logLevel: 'warning',
    define: { __SITES__: JSON.stringify(Object.fromEntries(sitesOf(browser).map(([key, { name, mixed }]) => [key, { name, mixed }]))) },
    dropLabels: browser === 'chrome' ? ['YOUTUBE'] : [],
  });
  for (const file of ['menu.html', 'menu.css', 'icons']) fs.cpSync(path.join(SOURCE, file), path.join(target, file), { recursive: true });
  fs.writeFileSync(path.join(target, 'manifest.json'), `${JSON.stringify(manifestOf(browser), null, 2)}\n`);
  return target;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const browser of ['chrome', 'firefox'] as const) console.log(await buildExtension(browser));
}

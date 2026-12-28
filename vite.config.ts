import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';
import zlib from 'zlib';

const COMPRESSIBLE = /\.(js|css|html|svg|json)$/;

/**
 * After the client build: stamp the service worker with this build's ID and file list, so every
 * release replaces the old cache by itself, and store Brotli and gzip copies of text files, so the
 * server never spends time compressing them.
 */
function finishClientBuild(): Plugin {
  let outDir = '';
  return {
    name: 'pullio-finish-client-build',
    apply: 'build',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    closeBundle() {
      const assetsDir = path.join(outDir, 'assets');
      if (!fs.existsSync(assetsDir)) return;
      const files = (fs.readdirSync(outDir, { recursive: true }) as string[]).map((name) => name.split(path.sep).join('/'))
        .filter((name) => fs.statSync(path.join(outDir, name)).isFile() && !/\.(br|gz)$/.test(name)).sort();
      const hash = crypto.createHash('sha256');
      for (const name of files) hash.update(name).update(fs.readFileSync(path.join(outDir, name)));
      const assets = files.filter((name) => /^assets\/.+\.(js|css)$/.test(name)).map((name) => `/${name}`);
      const worker = path.join(outDir, 'sw.js');
      const source = fs.readFileSync(worker, 'utf8');
      const stamped = source.replace("'__BUILD_ID__'", JSON.stringify(hash.digest('hex').slice(0, 12))).replace('[/* __BUILD_ASSETS__ */]', JSON.stringify(assets));
      if (stamped.includes('__BUILD_')) throw new Error('public/sw.js no longer contains the build placeholders.');
      fs.writeFileSync(worker, stamped);
      for (const name of files) {
        const file = path.join(outDir, name);
        const content = fs.readFileSync(file);
        if (!COMPRESSIBLE.test(name) || content.length < 1024) continue;
        fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(content, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: content.length } }));
        fs.writeFileSync(`${file}.gz`, zlib.gzipSync(content, { level: 9 }));
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), finishClientBuild()],
    // The server bundle lives in dist/, so the public files get a folder of their own.
    build: { outDir: 'dist/client', emptyOutDir: true },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/pullio-data/**', '**/downloads/**', '**/uploads/**', '**/converted/**', '**/cookies*.txt'] },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify: file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {
        ignored: [
          '**/cookies.txt',
          '**/cookies*.txt',
          '**/*.txt',
          '**/downloads/**',
          '**/downloads/*',
          '**/uploads/**',
          '**/converted/**',
          '**/pullio-data/**',
          '**/dist/**',
          '**/*.part',
          '**/*.ytdl',
          '**/*.ytdl*',
          '**/scratch/**',
          '**/*.log',
          '**/public/manifest.json',
          '**/public/sw.js'
        ]
      },
    },
  };
});

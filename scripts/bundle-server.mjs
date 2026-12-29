import path from 'node:path';
import { build } from 'esbuild';

/**
 * The server with its packages in one file, so the Windows app needs no node_modules folder.
 * `testUpdates` is only for the update test. Without it, the finished file has no way to use other keys.
 */
export async function bundleServer(outfile, testUpdates) {
  await build({
    entryPoints: [path.resolve(import.meta.dirname, '..', 'server.ts')], outfile,
    bundle: true, platform: 'node', target: 'node22', format: 'cjs', minifySyntax: true, legalComments: 'none',
    external: ['vite', 'bufferutil', 'utf-8-validate'], logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"', PULLIO_TEST_UPDATES: testUpdates ? JSON.stringify(testUpdates) : 'undefined' },
  });
}

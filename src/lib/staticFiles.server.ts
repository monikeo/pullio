import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

interface StaticFile { file: string; brotli?: string; gzip?: string }

/**
 * Serves the built client from an index made at startup. Only files listed there can be requested,
 * so no request path ever reaches the file system. Text assets are compressed once during the build.
 */
export function createClientHandler(root: string) {
  const files = new Map<string, StaticFile>();
  const scan = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (entry.isFile() && !/\.(br|gz|map)$/.test(entry.name)) files.set(`/${path.relative(root, file).split(path.sep).join('/')}`, { file });
    }
  };
  if (fs.existsSync(root)) scan(root);
  for (const item of files.values()) {
    if (fs.existsSync(`${item.file}.br`)) item.brotli = `${item.file}.br`;
    if (fs.existsSync(`${item.file}.gz`)) item.gzip = `${item.file}.gz`;
  }

  const send = (req: Request, res: Response, next: NextFunction, name: string, item: StaticFile) => {
    let file = item.file;
    if (item.brotli || item.gzip) {
      res.vary('Accept-Encoding');
      const encoding = req.acceptsEncodings([...(item.brotli ? ['br'] : []), ...(item.gzip ? ['gzip'] : [])]);
      if (encoding === 'br') { file = item.brotli!; res.setHeader('Content-Encoding', 'br'); }
      else if (encoding === 'gzip') { file = item.gzip!; res.setHeader('Content-Encoding', 'gzip'); }
    }
    res.type(path.extname(name));
    // Hashed names never change content; everything else must be checked again so updates arrive at once.
    res.setHeader('Cache-Control', name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    // The root is trusted; "allow" keeps installs inside a dot-folder working.
    res.sendFile(file, { cacheControl: false, dotfiles: 'allow' }, (error) => { if (error && !res.headersSent) next(error); });
  };

  return {
    ready: files.has('/index.html'),
    /** Serve an exact built file. */
    files(req: Request, res: Response, next: NextFunction) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const name = req.path === '/' ? '/index.html' : req.path;
      const item = files.get(name);
      if (!item) return next();
      send(req, res, next, name, item);
    },
    /** Serve the app for page navigations; anything else that is missing is a real 404. */
    fallback(req: Request, res: Response, next: NextFunction) {
      const index = files.get('/index.html');
      const isNavigation = (req.method === 'GET' || req.method === 'HEAD') && !path.extname(req.path) && Boolean(req.accepts('html'));
      if (isNavigation && index) return send(req, res, next, '/index.html', index);
      if (isNavigation) return res.status(503).type('text/plain').send('The web app has not been built yet. Run "npm run build", then start the server again.');
      res.status(404).type('text/plain').send('Not found');
    },
  };
}

/** Content-Security-Policy. Development needs inline scripts and eval for Vite's hot reload. */
export function contentSecurityPolicy(options: { development: boolean; host?: string }): string {
  // Older Safari versions do not match WebSockets with 'self', so name this host explicitly.
  const host = options.host && /^[a-z0-9.:[\]-]{1,255}$/i.test(options.host) ? ` ws://${options.host} wss://${options.host}` : '';
  return [
    "default-src 'self'",
    options.development ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    options.development ? "connect-src 'self' ws: wss: http: https: blob:" : `connect-src 'self'${host} blob:`,
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://player.bilibili.com https://player.vimeo.com",
    "frame-ancestors 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

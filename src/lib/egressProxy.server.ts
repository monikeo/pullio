import http from 'node:http';
import net, { isIP } from 'node:net';
import { isValidMediaUrl, publicOnlyLookup } from './netSafety.server';

/**
 * A small forward proxy on loopback for yt-dlp and FFmpeg. They follow redirects and look up host
 * names on their own, so a public page could send them to an internal address after Pullio's first
 * check. Every connection made through this proxy is checked at the moment it is opened.
 */
export class EgressProxy {
  private server: http.Server | null = null;
  private sockets = new Set<net.Socket>();
  constructor(private lookup: net.LookupFunction = publicOnlyLookup) {}

  get url(): string | null {
    const address = this.server?.address();
    return address && typeof address === 'object' ? `http://127.0.0.1:${address.port}` : null;
  }

  async start(): Promise<string> {
    const server = http.createServer((req, res) => this.forward(req, res));
    server.on('connect', (req, socket, head) => this.tunnel(req, socket as net.Socket, head));
    server.on('connection', (socket) => { this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket)); });
    server.on('clientError', (_error, socket) => socket.destroy());
    server.requestTimeout = 0;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    server.unref();
    this.server = server;
    return this.url!;
  }

  stop() { for (const socket of this.sockets) socket.destroy(); this.server?.close(); this.server = null; }

  private tunnel(req: http.IncomingMessage, client: net.Socket, head: Buffer) {
    const refuse = (status: string) => { if (client.writable) client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
    client.on('error', () => {});
    let target: URL;
    try { target = new URL(`http://${req.url}`); } catch { return refuse('400 Bad Request'); }
    if (!isValidMediaUrl(target.href).valid) return refuse('403 Forbidden');
    const host = target.hostname.replace(/^\[|\]$/g, '');
    const port = Number(req.url!.match(/:(\d+)$/)?.[1]) || 443;
    const upstream = net.connect({ host, port, ...(isIP(host) ? {} : { lookup: this.lookup }) });
    upstream.setTimeout(60_000, () => { if (upstream.connecting) upstream.destroy(); else upstream.setTimeout(0); });
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client); client.pipe(upstream);
    });
    upstream.once('error', (error: NodeJS.ErrnoException) => { if (upstream.connecting || !upstream.bytesRead) refuse(error.code === 'EPRIVATEADDR' ? '403 Forbidden' : '502 Bad Gateway'); client.destroySoon(); });
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroySoon());
  }

  private forward(req: http.IncomingMessage, res: http.ServerResponse) {
    const refuse = (status: number) => { if (!res.headersSent) res.writeHead(status, { Connection: 'close' }); res.end(); };
    if (!/^http:\/\//i.test(req.url || '') || !isValidMediaUrl(req.url).valid) return refuse(403);
    const headers = { ...req.headers }; delete headers['proxy-connection']; delete headers['proxy-authorization'];
    const upstream = http.request(req.url!, { method: req.method, headers, lookup: this.lookup, agent: false }, (response) => {
      res.writeHead(response.statusCode || 502, response.headers); response.pipe(res);
      response.once('error', () => res.destroy());
    });
    upstream.once('error', (error: NodeJS.ErrnoException) => refuse(error.code === 'EPRIVATEADDR' ? 403 : 502));
    res.once('close', () => upstream.destroy());
    req.pipe(upstream);
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Shared servers route tool traffic through the checked proxy. A server that only this computer can
 * reach does not: there the person choosing the links already has access to the local network, and
 * forcing a proxy would override their own VPN or system proxy settings.
 */
export function needsEgressProxy(bindHost: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (LOOPBACK_HOSTS.has(bindHost.toLowerCase())) return false;
  return !['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].some((name) => env[name]);
}

import express from "express";
import path from "path";
import fs from "fs";
import http from "http";
import os from "os";
import { WebSocketServer, WebSocket } from "ws";
import crypto from "crypto";
import https from "https";
import type { ChildProcess } from "child_process";
import ffmpegPath from "ffmpeg-static";
import multer from "multer";
import { AudioEnhancementSettings, AudioExportFormat, buildAudioEnhancementFilters, buildAudioCleanupFilters, getAudioEncoderArgs, validateAudioEnhancement, validateAudioExport } from "./src/lib/audioEnhancement";
import { AudioEditSettings, resolveAudioEdit, validateAudioEdit } from './src/lib/audioEditing';
import { readAudioWaveform } from './src/lib/audioWaveform.server';
import { ZipFile } from 'yazl';
import { DownloadRecord, downloadIdentity, isDemoMediaUrl, publicDownloadRecord } from './src/lib/downloads';
import { DownloadJournal, StallWatchdog } from './src/lib/downloadJournal.server';
import { runDownloadWorker } from './src/lib/downloadWorker.server';
import { detectProviderFromUrl, providerFromExtractor } from './src/lib/providers';
import { assertPublicMediaUrl, isValidMediaUrl, publicOnlyLookup } from './src/lib/netSafety.server';
import { createApiRequestGuard, isAllowedUpgrade } from './src/lib/requestGuard.server';
import { MediaEngine } from './src/lib/engine.server';
import { EngineWorker, EngineWorkerError } from './src/lib/engineWorker.server';
import { downloadSubtitle, isValidSubtitleLanguage } from './src/lib/subtitles.server';
import { classifyMediaError, withoutServerDetails } from './src/lib/mediaErrors.server';
import { extractMediaUrlFromText, normalizeMediaUrl } from './src/lib/mediaUrls';
import { AnalysisPool, MediaSummary, isPlaylistUrl, parseFirstJson, platformArgs, summarizeMedia } from './src/lib/analysis.server';
import { detectMediaFile, preferMp4Audio, shortQuality } from './src/lib/mediaFormats.server';
import { AUDIO_TARGETS, ConversionPlan, MediaProbe, MediaTracks, VideoChip, VideoMode, conversionErrorMessage, conversionPlans, lowerPriority, parseMediaProbe, parseMediaTracks, usesH264 } from './src/lib/conversion.server';
import { CookieLeases } from './src/lib/cookieLease.server';
import { CookieStore } from './src/lib/cookieStore.server';
import { DesktopConnection, placeEngine, readDesktopStart } from './src/lib/desktop.server';
import { SavedFiles, saveErrorMessage } from './src/lib/savedFiles.server';
import { SavedAnalyses, SavedAnalysis } from './src/lib/savedAnalyses.server';
import { EgressProxy, needsEgressProxy } from './src/lib/egressProxy.server';
import { isAbortError, removeStaleToolFolders, removeToolFolder, runTool, spawnTool, stopAllProcesses, stopProcessTree } from './src/lib/processes.server';
import { contentSecurityPolicy, createClientHandler } from './src/lib/staticFiles.server';

// The desktop app starts this same server for one window. Null for the web version.
const desktopStart = readDesktopStart();
// There, the standard output carries messages to the app, so the log goes to the error output.
if (desktopStart) globalThis.console = new console.Console(process.stderr, process.stderr);
// Optional settings from .env; variables that are already set keep their value.
else try { process.loadEnvFile(path.join(process.cwd(), '.env')); } catch {}

const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version || '0.0.0'; } catch { return '0.0.0'; }
})();

// Path to static ffmpeg binary directory
const FFMPEG_DIR = ffmpegPath ? path.dirname(ffmpegPath) : "";

const STORAGE_ROOT = path.resolve(process.env.PULLIO_STORAGE_DIR || process.cwd());

// Path to the bundled yt-dlp binary shipped with youtube-dl-exec. The desktop app brings its own.
const BUNDLED_YT_DLP = process.env.PULLIO_YT_DLP ? path.resolve(process.env.PULLIO_YT_DLP) : '';
const YT_DLP_NAME = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
const YT_DLP_PATH = BUNDLED_YT_DLP
  ? path.join(STORAGE_ROOT, 'pullio-data', 'engine', YT_DLP_NAME)
  : path.join(process.cwd(), "node_modules", "youtube-dl-exec", "bin", YT_DLP_NAME);

const mediaEngine = new MediaEngine(YT_DLP_PATH, ffmpegPath || null);

// Optional Netscape cookies file for content accessible to the account that owns the session.
const COOKIES_FILE = desktopStart ? path.join(STORAGE_ROOT, 'pullio-data', 'cookies.sealed') : path.resolve(process.env.PULLIO_COOKIES_FILE || path.join(process.cwd(), "cookies.txt"));
const cookieStore = new CookieStore(COOKIES_FILE, desktopStart?.key ?? null, (message) => log.warn("AUTH", message));

/** Resolve short links (fb.watch, v.douyin.com, xhslink.com, pin.it, b23.tv, vt.tiktok.com, etc.) by following HTTP redirects */
function isShortMediaLink(value: string): boolean {
  try {
    const { hostname, pathname } = new URL(value);
    const host = hostname.toLowerCase();
    const shortHosts = ["fb.watch", "v.douyin.com", "xhslink.com", "pin.it", "b23.tv", "vt.tiktok.com", "vm.tiktok.com", "t.co", "bit.ly", "redd.it"];
    if (shortHosts.some(domain => host === domain || host.endsWith(`.${domain}`))) return true;
    // Share links on full domains also redirect to the canonical post.
    if ((host === "facebook.com" || host.endsWith(".facebook.com")) && /^\/share\//i.test(pathname)) return true;
    if ((host === "tiktok.com" || host.endsWith(".tiktok.com")) && /^\/t\//i.test(pathname)) return true;
    if ((host === "reddit.com" || host.endsWith(".reddit.com")) && /\/s\//i.test(pathname)) return true;
    return false;
  } catch {
    return false;
  }
}

async function resolveShortMediaUrl(targetUrl: string): Promise<string> {
  if (!targetUrl || !isShortMediaLink(targetUrl)) return targetUrl;
  let currentUrl = targetUrl;

  try {
    // Resolve one redirect at a time so every destination is checked before
    // the server makes a request to it, and stop at the first non-short-link host.
    for (let redirectCount = 0; redirectCount < 6; redirectCount++) {
      if (redirectCount > 0 && !isShortMediaLink(currentUrl)) return currentUrl;
      await assertPublicMediaUrl(currentUrl);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      let res: Response;
      try {
        res = await fetch(currentUrl, {
          method: "GET",
          redirect: "manual",
          headers: {
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1"
          },
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }

      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        const nextUrl = new URL(location, currentUrl).toString();
        const nextCheck = isValidMediaUrl(nextUrl);
        if (!nextCheck.valid) throw new Error(nextCheck.error || "Invalid short-link destination");
        currentUrl = nextUrl;
        continue;
      }

      await res.body?.cancel();
      return currentUrl;
    }
    throw new Error("Short link redirected too many times");
  } catch (error) {
    throw new Error(`Could not safely resolve the short link: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Turn user input (possibly mobile share text) into a validated, normalized media URL.
 * Short links are resolved hop by hop and the final host is DNS-checked so that a public
 * name pointing at a private address cannot make the server fetch internal resources.
 */
async function prepareMediaUrl(rawInput: unknown): Promise<{ url: string; demo: boolean }> {
  if (typeof rawInput !== 'string' || !rawInput.trim()) throw Object.assign(new Error('URL is required'), { status: 400 });
  let url = extractMediaUrlFromText(rawInput);
  if (isDemoUrl(url)) return { url, demo: true };
  const initial = isValidMediaUrl(url);
  if (!initial.valid) throw Object.assign(new Error(initial.error), { status: 400 });
  url = normalizeMediaUrl(await resolveShortMediaUrl(url));
  try {
    await assertPublicMediaUrl(url);
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { status: 400 });
  }
  return { url, demo: false };
}

// Structured logger with timestamps and levels (debug-log skill)
const log = {
  info: (tag: string, msg: string, data?: any) => {
    const d = data !== undefined ? ` | Data: ${typeof data === 'object' ? JSON.stringify(data) : data}` : '';
    console.log(`[${new Date().toISOString()}] [INFO] [${tag}] ${msg}${d}`);
  },
  warn: (tag: string, msg: string, data?: any) => {
    const d = data !== undefined ? ` | Data: ${typeof data === 'object' ? JSON.stringify(data) : data}` : '';
    console.warn(`[${new Date().toISOString()}] [WARN] [${tag}] ${msg}${d}`);
  },
  error: (tag: string, msg: string, err?: any) => {
    const e = err ? ` | Error: ${err.message || err}` : '';
    console.error(`[${new Date().toISOString()}] [ERROR] [${tag}] ${msg}${e}`);
  },
  debug: (tag: string, msg: string, data?: any) => {
    if (process.env.DEBUG) {
      const d = data !== undefined ? ` | Data: ${typeof data === 'object' ? JSON.stringify(data) : data}` : '';
      console.log(`[${new Date().toISOString()}] [DEBUG] [${tag}] ${msg}${d}`);
    }
  }
};

/** Strips non-ASCII / non-latin1 characters and converts Chinese full-width punctuation to standard ASCII */
function sanitizeCookieContent(raw: string): string {
  if (!raw) return "";
  return raw
    // Replace full-width semicolon (；) with standard semicolon (;)
    .replace(/\uff1b/g, ';')
    // Replace full-width colon (：) with standard colon (:)
    .replace(/\uff1a/g, ':')
    // Replace full-width equals (＝) with standard equals (=)
    .replace(/\uff1d/g, '=')
    // Replace full-width comma (，) with standard comma (,)
    .replace(/\uff0c/g, ',')
    // Replace full-width spaces and non-breaking spaces with standard space
    .replace(/[\u3000\u00a0]/g, ' ')
    // Replace curly quotes with standard double quotes
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
}

let lastSanitizedMtime = 0;

/** Sanitizes on-disk cookies.txt to guarantee pure Latin-1 / ASCII compliance and eliminate UnicodeEncodeError */
function sanitizeExistingCookiesFile(): void {
  try {
    const stats = cookieStore.stamp();
    if (!stats || stats.mtimeMs === lastSanitizedMtime && lastSanitizedMtime > 0) return;

    const raw = cookieStore.read();
    const sanitized = sanitizeCookieContent(raw);
    const lines = sanitized.split(/[\r\n]+/);
    const cleanLines = lines.map(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return trimmed;
      const parts = trimmed.split("\t");
      if (parts.length >= 7) {
        // parts[5] is name, parts[6] is value
        parts[5] = parts[5].replace(/[^\x20-\x7E]/g, '');
        parts[6] = parts[6].replace(/[^\x20-\x7E]/g, '');
        return parts.join("\t");
      }
      return trimmed.replace(/[^\x20-\x7E]/g, '');
    }).filter(Boolean);

    const result = cleanLines.join("\n") + "\n";
    const normalizedRaw = raw.replace(/\r\n/g, "\n").trim();
    const normalizedResult = result.trim();

    if (normalizedResult !== normalizedRaw) {
      cookieStore.write(result);
      lastSanitizedMtime = cookieStore.stamp()?.mtimeMs ?? 0;
      log.info("AUTH", "Auto-sanitized existing cookies.txt for ASCII Latin-1 compliance");
    } else {
      lastSanitizedMtime = stats.mtimeMs;
    }
  } catch (err: any) {
    log.warn("AUTH", "Failed to sanitize cookies.txt", err.message);
  }
}

/** Parses raw cookie string (from browser DevTools or extension) into standard Netscape cookie format */
function parseRawCookieStringToNetscape(cookieStr: string, defaultDomain = ".bilibili.com"): string {
  const sanitized = sanitizeCookieContent(cookieStr.trim());

  if (sanitized.includes("\t") || sanitized.startsWith("# Netscape")) {
    const lines = sanitized.split(/[\r\n]+/);
    const cleanLines = lines.map(line => {
      const trimmedLine = line.trim();
      if (!trimmedLine || trimmedLine.startsWith("#")) return trimmedLine;
      const parts = trimmedLine.split("\t");
      if (parts.length >= 7) {
        parts[5] = parts[5].replace(/[^\x20-\x7E]/g, '');
        parts[6] = parts[6].replace(/[^\x20-\x7E]/g, '');
        return parts.join("\t");
      }
      return trimmedLine.replace(/[^\x20-\x7E]/g, '');
    }).filter(Boolean);
    return cleanLines.join("\n") + "\n";
  }

  const expiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600; // 1 year
  const lines = [
    "# Netscape HTTP Cookie File",
    "# http://curl.haxx.se/rfc/cookie_spec.html",
    "# Generated by Pullio Cookie Manager for platform authentication",
  ];

  const pairs = sanitized.split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean);
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx > 0) {
      let name = pair.slice(0, eqIdx).trim();
      let value = pair.slice(eqIdx + 1).trim();
      // Strip any non-ASCII characters to prevent Python Latin-1 UnicodeEncodeError
      name = name.replace(/[^\x20-\x7E]/g, '');
      value = value.replace(/[^\x20-\x7E]/g, '');
      if (name && value) {
        lines.push(`${defaultDomain}\tTRUE\t/\tFALSE\t${expiry}\t${name}\t${value}`);
      }
    }
  }

  return lines.join("\n") + "\n";
}

const COOKIE_FILE_HEADER = "# Netscape HTTP Cookie File\n# Managed by Pullio. Treat this file like a password.\n";
const COOKIE_DOMAIN_PATTERN = /^\.?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** Domain of a Netscape cookie line (HttpOnly cookies are written as `#HttpOnly_<domain>`), or null for comments. */
function cookieLineDomain(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const body = trimmed.startsWith("#HttpOnly_") ? trimmed.slice("#HttpOnly_".length) : trimmed;
  if (body.startsWith("#")) return null;
  const parts = body.split("\t");
  if (parts.length < 7 || !parts[0]) return null;
  return parts[0].replace(/^\./, "").toLowerCase();
}

function cookieLines(content: string): string[] {
  return content.split(/\r?\n/).map(line => line.trim()).filter(line => cookieLineDomain(line) !== null);
}

/** Merge new cookies into the existing file, replacing only the domains present in the new content. */
function mergeCookieContent(existing: string, incoming: string): string {
  const incomingLines = cookieLines(incoming);
  const replacedDomains = new Set(incomingLines.map(line => cookieLineDomain(line)!));
  const kept = cookieLines(existing).filter(line => !replacedDomains.has(cookieLineDomain(line)!));
  return COOKIE_FILE_HEADER + [...kept, ...incomingLines].join("\n") + "\n";
}

/** Remove every cookie for a site (the domain and its subdomains). Returns the number removed. */
function removeCookieDomain(domain: string): number {
  const target = domain.replace(/^\./, "").toLowerCase();
  const lines = cookieLines(cookieStore.read());
  const kept = lines.filter(line => { const d = cookieLineDomain(line)!; return d !== target && !d.endsWith(`.${target}`); });
  if (!kept.length) cookieStore.remove();
  else cookieStore.write(COOKIE_FILE_HEADER + kept.join("\n") + "\n");
  return lines.length - kept.length;
}

/** Return status and summary of active cookies.txt configuration */
function getCookiesSummary() {
  const stats = cookieStore.stamp();
  if (!stats) {
    return { configured: false, size: 0, domains: [] as string[], cookieCount: 0, updatedAt: null as number | null };
  }
  try {
    const lines = cookieLines(cookieStore.read());
    const domainSet = new Set<string>(lines.map(line => cookieLineDomain(line)!));
    return {
      configured: lines.length > 0,
      size: stats.size,
      updatedAt: stats.mtimeMs,
      cookieCount: lines.length,
      domains: Array.from(domainSet).sort(),
    };
  } catch {
    return { configured: false, size: 0, domains: [] as string[], cookieCount: 0, updatedAt: null as number | null };
  }
}

/** Settings for one yt-dlp run. Call `release` when the process has finished. */
interface EngineRun { args: string[]; release: (succeeded: boolean) => Promise<void> }

/** Use yt-dlp's native extractor defaults and a supported JS runtime for YouTube challenges. */
async function prepareEngineRun(url: string): Promise<EngineRun> {
  const args = platformArgs(detectProviderFromUrl(url));
  const nodeMajorVersion = Number(process.versions.node.split(".")[0]);

  // yt-dlp requires Node 22+ for its YouTube EJS challenge solver. Pass the
  // exact Node executable running this server instead of relying on PATH.
  if (nodeMajorVersion >= 22) {
    args.push("--js-runtimes", `node:${process.execPath}`);
  }

  if (egressProxy.url) args.push("--proxy", egressProxy.url);

  sanitizeExistingCookiesFile();
  const cookies = await cookieLeases.lease();
  return { args: [...args, ...cookies.args], release: cookies.release };
}

const egressProxy = new EgressProxy();
const NETWORK_FAILURE = /econnreset|econnrefused|ehostunreach|enetunreach|eai_again|etimedout|socket hang up|network is unreachable|timed out|getaddrinfo failed|10054|10060/i;
const analysisPool = new AnalysisPool<MediaSummary>();
const playlistPool = new AnalysisPool<{ playlist: any } | { single: MediaSummary }>({ limit: 2, maxWaiting: 12 });

/** Run yt-dlp in a read-only mode and return its first JSON document, retrying network failures over IPv4 once. */
async function readEngineJson(url: string, args: string[], limits: { timeoutMs: number; maxBytes: number }, signal: AbortSignal, retry = 0, useWorker = true): Promise<any> {
  await mediaEngine.waitForIdle();
  const run = await prepareEngineRun(url);
  let succeeded = false;
  try {
    const engineArgs = [
      ...args, "--no-warnings", "--retries", "3", "--fragment-retries", "3", "--socket-timeout", "30",
      ...(retry > 0 ? ["--force-ipv4"] : []), ...run.args, "--", url,
    ];
    const answer = useWorker ? await engineWorker.run(engineArgs, { ...limits, signal }) : null;
    const { stdout } = answer || await runTool(YT_DLP_PATH, engineArgs, { ...limits, signal });
    succeeded = true;
    return parseFirstJson(stdout);
  } catch (err: any) {
    if (err instanceof EngineWorkerError) {
      log.warn("YT-DLP", `The ready yt-dlp process could not be used, so a normal run takes over. ${err.message}`);
      await run.release(false);
      return readEngineJson(url, args, limits, signal, retry, false);
    }
    if (retry < 1 && !isAbortError(err) && NETWORK_FAILURE.test(String(err?.stderr || ''))) {
      log.warn("YT-DLP", `Analysis attempt ${retry + 1} failed for ${new URL(url).hostname}. Retrying over IPv4...`);
      await run.release(false);
      return readEngineJson(url, args, limits, signal, retry + 1, useWorker);
    }
    throw err;
  } finally {
    await run.release(succeeded);
  }
}

/** Metadata and formats for one video. Repeated requests within a few minutes reuse the result. */
function analyzeMedia(url: string, signal?: AbortSignal): Promise<MediaSummary> {
  return analysisPool.run(url, async (running) => {
    const info = await readEngineJson(url, ["--dump-json", "--no-playlist", "--playlist-items", "1"], { timeoutMs: 90_000, maxBytes: 15 * 1024 * 1024 }, running);
    savedAnalyses.save(url, info);
    return summarizeMedia(info);
  }, signal);
}

function forgetAnalyses() { analysisPool.clear(); playlistPool.clear(); return savedAnalyses.clear(); }

/** Aborts when the client goes away before its answer is ready. */
function clientSignal(res: express.Response): AbortSignal {
  const controller = new AbortController();
  // It can be gone already, because the link was checked first.
  if (res.destroyed) controller.abort();
  res.once('close', () => { if (!res.writableEnded) controller.abort(); });
  return controller.signal;
}

/** Get the yt-dlp format selection argument based on selected quality and media type */
function isAudioFormatToken(itag: string | number): boolean {
  const value = String(itag).toLowerCase();
  if (value.startsWith("yt:")) {
    return value.startsWith("yt:audio:") || value.startsWith("yt:audio-source:");
  }
  return /^(?:audio(?:-|$)|bestaudio(?:$|\/))/.test(value) || value.includes("mp3");
}

function getYtDlpFormatArg(itag: string | number, type: 'video' | 'audio'): string {
  const itagStr = String(itag).toLowerCase().trim();

  // These opaque IDs are generated from yt-dlp's own format list. Limit the
  // alphabet before handing a format ID back to yt-dlp's format parser.
  const streamMatch = String(itag).match(/^yt:(video|merge|raw|audio|audio-source):([A-Za-z0-9_.-]{1,128})$/);
  if (streamMatch) {
    const [, streamType, formatId] = streamMatch;
    if (streamType === "merge") return `${formatId}+bestaudio/${formatId}`;
    return formatId;
  }

  // Audio extraction: always select best audio source for transcoding
  if (type === 'audio' || itagStr.startsWith('audio') || itagStr.includes('mp3')) {
    return 'bestaudio/best';
  }

  if (itagStr === 'bestaudio') return 'bestaudio/best';
  if (itagStr === 'best') {
    return 'bestvideo*+bestaudio/best';
  }

  // Explicit Facebook / social platform quality identifiers (HD vs SD)
  if (itagStr === 'hd' || itagStr.startsWith('hd-')) {
    const isVideoOnly = itagStr.includes('video-only') || itagStr.includes('muted');
    if (isVideoOnly) {
      return 'hd[vcodec!=none]/bestvideo[height>=720]/bestvideo[width>=720]/best[height>=720]/best';
    }
    return 'hd/bestvideo[height>=720]+bestaudio/bestvideo[width>=720]+bestaudio/best[height>=720]/best[width>=720]/best';
  }
  if (itagStr === 'sd' || itagStr.startsWith('sd-')) {
    const isVideoOnly = itagStr.includes('video-only') || itagStr.includes('muted');
    if (isVideoOnly) {
      return 'sd[vcodec!=none]/bestvideo[height<=576]/bestvideo[width<=576]/best[height<=576]/best';
    }
    return 'sd/bestvideo[height<=576]+bestaudio/bestvideo[width<=576]+bestaudio/best[height<=576]/best[width<=576]/best';
  }

  const heightMatch = itagStr.match(/(\d+)/);
  if (heightMatch) {
    const res = parseInt(heightMatch[1], 10);
    const isVideoOnly = itagStr.includes('video-only') || itagStr.includes('muted');

    if (isVideoOnly) {
      return [
        `bestvideo[height<=${res}][aspect_ratio>=1][ext=mp4]`,
        `bestvideo[width<=${res}][aspect_ratio<1][ext=mp4]`,
        `bestvideo[height<=${res}][aspect_ratio>=1]`,
        `bestvideo[width<=${res}][aspect_ratio<1]`,
        `bestvideo[height<=${res}]`,
        `bestvideo[width<=${res}]`,
        `best[height<=${res}]`,
        `best[width<=${res}]`
      ].join('/');
    }

    // Cap landscape streams by height and portrait streams by width.
    return [
      `bestvideo[height<=${res}][aspect_ratio>=1][ext=mp4]+bestaudio[ext=m4a]`,
      `bestvideo[width<=${res}][aspect_ratio<1][ext=mp4]+bestaudio[ext=m4a]`,
      `bestvideo[height<=${res}][aspect_ratio>=1]+bestaudio`,
      `bestvideo[width<=${res}][aspect_ratio<1]+bestaudio`,
      `bestvideo[height<=${res}]+bestaudio`,
      `bestvideo[width<=${res}]+bestaudio`,
      `best[height<=${res}]`,
      `best[width<=${res}]`
    ].join('/');
  }

  if (itagStr.includes('video-only') || itagStr.includes('muted')) {
    return 'bestvideo/best';
  }

  return 'bestvideo+bestaudio/best';
}

/** Fetch a playlist's entries, or the details of the video when the link turns out to be a single one. */
function analyzePlaylist(url: string, signal?: AbortSignal): Promise<{ playlist: any } | { single: MediaSummary }> {
  const parsed = new URL(url);
  const list = parsed.searchParams.get('list');
  const target = list && detectProviderFromUrl(url) === 'youtube' ? `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}` : url;
  return playlistPool.run(target, async (running) => {
    const info = await readEngineJson(target, ["--dump-single-json", "--flat-playlist", "--yes-playlist"], { timeoutMs: 120_000, maxBytes: 30 * 1024 * 1024 }, running);
    if (Array.isArray(info?.entries)) {
      if (!info.entries.length) throw new Error('This playlist is empty, private, or no longer available.');
      return { playlist: info };
    }
    return { single: summarizeMedia(info) };
  }, signal);
}

/** Remove every file of the given jobs (finished, partial, or failed downloads) in one pass. */
async function cleanJobFiles(jobIds: string[]) {
  const wanted = new Set(jobIds);
  const names = await fs.promises.readdir(DOWNLOADS_DIR).catch(() => [] as string[]);
  await Promise.all(names.map(async (name) => {
    const file = path.join(DOWNLOADS_DIR, name);
    if (!wanted.has(name.split('.', 1)[0]) || archiveInputs.has(file)) return;
    await fs.promises.rm(file, { force: true, maxRetries: 3, retryDelay: 100 }).catch((err) => log.warn("STORAGE", `Could not remove files for job ${name.split('.', 1)[0]}`, err.message));
  }));
}

function serveMockPlaylist(res: any, provider: string, url: string, activeTrack?: any, playlistId?: string) {
  let title = "Media Playlist Showcase";
  let author = "Flux Curated";
  let thumbnail = "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&q=80&w=400";
  
  if (provider === "youtube") {
    title = "Curated Music Playlist";
    author = "Lofi Vibes";
    thumbnail = "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?auto=format&fit=crop&q=80&w=400";
  } else if (provider === "instagram") {
    title = "Summer Travel Highlights";
    author = "@globe_trotter";
    thumbnail = "https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&q=80&w=400";
  }

  const listId = playlistId || "playlist";
  const playlistItems = [];

  // If a single video was successfully extracted from the URL, place it as the first track!
  if (activeTrack) {
    playlistItems.push(activeTrack);
  }

  // Add highly premium organic mock tracks to populate the list
  playlistItems.push(
    {
      id: `pl-${listId}-1`,
      title: activeTrack ? `Sunrise Serenade (Curated B-Side)` : `Track 1: Ambient Sunrise Serenade`,
      thumbnail: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?auto=format&fit=crop&q=80&w=200",
      duration: 195,
      url: 'https://demo.pullio.invalid/video?item=1'
    },
    {
      id: `pl-${listId}-2`,
      title: `Track 2: Midnight City Drives`,
      thumbnail: "https://images.unsplash.com/photo-1519501025264-65ba15a82390?auto=format&fit=crop&q=80&w=200",
      duration: 242,
      url: 'https://demo.pullio.invalid/audio?item=2'
    },
    {
      id: `pl-${listId}-3`,
      title: `Track 3: Neon Rain Chillout`,
      thumbnail: "https://images.unsplash.com/photo-1515621061946-eff1c2a352bd?auto=format&fit=crop&q=80&w=200",
      duration: 178,
      url: 'https://demo.pullio.invalid/audio?item=3'
    }
  );

  return res.json({
    provider,
    url,
    title: activeTrack ? `Playlist: ${activeTrack.title} & Mix` : title,
    thumbnail: activeTrack ? activeTrack.thumbnail : thumbnail,
    author: activeTrack ? `Mix Curated for ${activeTrack.title}` : author,
    formats: [
      { itag: "1080p", quality: "1080p Full HD", type: "video" },
      { itag: "1080p-video-only", quality: "1080p Full HD (Video Only)", type: "video-only" },
      { itag: "720p", quality: "720p HD", type: "video" },
      { itag: "720p-video-only", quality: "720p HD (Video Only)", type: "video-only" },
      { itag: "480p", quality: "480p SD", type: "video" },
      { itag: "480p-video-only", quality: "480p SD (Video Only)", type: "video-only" },
      { itag: "360p", quality: "360p SD", type: "video" },
      { itag: "360p-video-only", quality: "360p SD (Video Only)", type: "video-only" },
      { itag: "audio-320", quality: "320kbps MP3", type: "audio" },
      { itag: "audio-128", quality: "128kbps MP3", type: "audio" }
    ],
    isPlaylist: true,
    playlistItems,
  });
}

function serveMockSingleVideo(res: any, provider: string, url: string) {
  let title = `Sample ${provider.toUpperCase()} Video`;
  let author = `${provider.toUpperCase()} Creator`;
  let thumbnail = "https://images.unsplash.com/photo-1611162617474-5b21e879e113?auto=format&fit=crop&q=80&w=400";
  let duration = 145;
  
  if (provider === "tiktok") {
    title = "Aesthetic Culinary & Kitchen Organization ASMR";
    author = "@minimal_lifestyle";
    thumbnail = "https://images.unsplash.com/photo-1556910103-1c02745aae4d?auto=format&fit=crop&q=80&w=400";
    duration = 58;
  } else if (provider === "instagram") {
    title = "Cinematic Drone Footage over Swiss Alps";
    author = "@aerial_beauty";
    thumbnail = "https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&q=80&w=400";
    duration = 42;
  } else if (provider === "facebook") {
    title = "Satisfying Kinetic Woodworking Stream";
    author = "Crafty Hands";
    thumbnail = "https://images.unsplash.com/photo-1534224039826-c7a0dea0e66a?auto=format&fit=crop&q=80&w=400";
    duration = 360;
  } else if (provider === "bilibili") {
    title = "Synthwave Neon Cityscape Animation Loop 4K";
    author = "Bili_Otaku_Mixer";
    thumbnail = "https://images.unsplash.com/photo-1578632767115-351597cf2477?auto=format&fit=crop&q=80&w=400";
    duration = 180;
  } else if (provider === "douyin") {
    title = "Chongqing Cyberpunk Hongyadong Night View 4K (重庆洪崖洞夜景)";
    author = "@travel_china_douyin";
    thumbnail = "https://images.unsplash.com/photo-1544644181-1484b3fdfc62?auto=format&fit=crop&q=80&w=400";
    duration = 35;
  } else if (provider === "xiaohongshu") {
    title = "Tokyo Minimalist Coffee Walk & Cafe Vlog (东京探店Vlog)";
    author = "@tokyo_daily_notes";
    thumbnail = "https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&q=80&w=400";
    duration = 48;
  } else if (provider === "pinterest") {
    title = "Aesthetic Interior Design & Scandinavian Living Inspiration";
    author = "Nordic Living Studio";
    thumbnail = "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&q=80&w=400";
    duration = 25;
  } else if (provider === "vimeo") {
    title = "Cinematic 35mm Film Showcase — The North Sea Odyssey";
    author = "Kasper Film Works";
    thumbnail = "https://images.unsplash.com/photo-1492691527719-9d1e07e534b4?auto=format&fit=crop&q=80&w=400";
    duration = 210;
  }

  return res.json({
    provider,
    url,
    title,
    thumbnail,
    author,
    duration,
    formats: [
      { itag: "1080p", quality: "1080p Full HD", type: "video" },
      { itag: "1080p-video-only", quality: "1080p Full HD (Video Only)", type: "video-only" },
      { itag: "720p", quality: "720p HD", type: "video" },
      { itag: "720p-video-only", quality: "720p HD (Video Only)", type: "video-only" },
      { itag: "360p", quality: "360p SD", type: "video" },
      { itag: "360p-video-only", quality: "360p SD (Video Only)", type: "video-only" },
      { itag: "audio", quality: "320kbps MP3", type: "audio" }
    ],
    isPlaylist: false,
  });
}

// The desktop app is reachable from this computer only, on a free port that Windows picks at every start.
const PORT = desktopStart ? 0 : Number(process.env.PORT) || 3000;
const HOST = desktopStart ? "127.0.0.1" : process.env.HOST || (process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1");
// Paths of stored files are compared as text, so a linked folder is resolved once, here.
function storageFolder(name: string): string {
  const folder = path.join(STORAGE_ROOT, name);
  fs.mkdirSync(folder, { recursive: true });
  return fs.realpathSync(folder);
}
const DOWNLOADS_DIR = storageFolder("downloads");
const UPLOADS_DIR = storageFolder("uploads");
const CONVERTED_DIR = storageFolder("converted");

const cookieLeases = new CookieLeases(cookieStore, path.join(STORAGE_ROOT, 'pullio-data'));
const savedAnalyses = new SavedAnalyses(path.join(STORAGE_ROOT, 'pullio-data'), { key: desktopStart?.key });
const savedFiles = desktopStart ? new SavedFiles(path.join(STORAGE_ROOT, 'pullio-data', 'saved-files.json')) : null;
let stopServer: () => void = () => process.exit(0);
let openPages = () => 0;
const desktop = desktopStart ? new DesktopConnection(desktopStart, path.join(STORAGE_ROOT, 'pullio-data'), { version: APP_VERSION, stop: () => stopServer(), openPages: () => openPages() }) : null;
const engineWorker = new EngineWorker({
  executable: YT_DLP_PATH, directory: path.join(STORAGE_ROOT, 'pullio-data', 'engine-plugin'), cacheDirectory: path.join(STORAGE_ROOT, 'pullio-data', 'engine-cache'),
  enabled: process.env.PULLIO_ENGINE_WORKER !== '0',
});


// Allowed media extensions whitelist and dangerous extension blacklist
const ALLOWED_UPLOAD_EXTS = new Set([
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm4v', '3gp', 'ts', 'gif',
  'mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma', 'aiff'
]);

const DANGEROUS_UPLOAD_EXTS = new Set([
  // `.com` is absent on purpose: names like "song-site.com.mp3" are common, and the last extension decides the type.
  'exe', 'bat', 'cmd', 'sh', 'php', 'js', 'vbs', 'ps1', 'jar', 'pif', 'scr', 'html', 'htm', 'svg', 'dll', 'msi', 'reg'
]);

function isPermittedUploadFile(originalName: string): boolean {
  if (!originalName || originalName.includes('\0')) return false;
  const parts = originalName.toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return false;
  // Inspect every extension segment to prevent double-extension evasion
  for (const part of parts.slice(1)) {
    if (DANGEROUS_UPLOAD_EXTS.has(part)) return false;
  }
  const primaryExt = parts[parts.length - 1];
  return ALLOWED_UPLOAD_EXTS.has(primaryExt);
}

function isValidJobId(jobId: string): boolean {
  return typeof jobId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(jobId);
}

function isValidUploadId(uploadId: string): boolean {
  return typeof uploadId === 'string' && /^[a-f0-9]{32}$/i.test(uploadId);
}

// Configure Multer for File Uploads
const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const uniqueId = crypto.randomUUID().replace(/-/g, '');
    const sanitized = file.originalname.replace(/[^a-zA-Z0-9.-]/g, "_").slice(0, 100);
    cb(null, `${uniqueId}_${sanitized}`);
  },
});

const mediaUpload = multer({
  storage: uploadStorage,
  // Browsers send file names as UTF-8; the default would garble Khmer, Chinese, and accented names.
  defParamCharset: 'utf8',
  limits: {
    fileSize: 1024 * 1024 * 1024, // 1GB
    files: 20,
  },
  fileFilter: (_req, file, cb) => {
    if (isPermittedUploadFile(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error("File rejected: only valid audio and video media files are permitted by security policy."));
    }
  },
});

export interface ConversionJob {
  jobId: string;
  uploadId: string;
  inputPath: string;
  originalName: string;
  originalSize: number;
  targetFormat: string;
  qualityPreset?: string;
  videoResolution?: string;
  audioBitrate?: string;
  videoMode?: VideoMode;
  /** How the file was made: tracks copied as they are, or encoded by the graphics chip or the processor. */
  method?: ConversionPlan['method'];
  studioPurpose?: 'preview' | 'cleanup-preview' | 'enhancement';
  enhancementSettings?: AudioEnhancementSettings;
  audioEdit?: AudioEditSettings;
  exportQuality?: string;
  status: 'queued' | 'converting' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  speed?: string;
  eta?: string;
  error?: string;
  outputPath?: string;
  outputFileName?: string;
  outputFileSize?: string;
  outputBytes?: number;
  duration?: number;
  createdAt: number;
}

const conversionJobs = new Map<string, ConversionJob>();
const studioWaveforms = new WeakMap<ConversionJob, ReturnType<typeof readAudioWaveform>>();
const uploadedFiles = new Map<string, { path: string; originalName: string; size: number }>();
const activeConversionProcesses = new Map<string, ChildProcess>();
const lastConvertBroadcastTime = new Map<string, number>();

function broadcastConvertUpdate(jobId: string, force = false) {
  const job = conversionJobs.get(jobId);
  if (!job) return;

  const now = Date.now();
  const lastTime = lastConvertBroadcastTime.get(jobId) || 0;
  if (!force && job.status !== 'completed' && job.status !== 'failed' && (now - lastTime < 150)) {
    return;
  }
  lastConvertBroadcastTime.set(jobId, now);
  if (force) reportActivity();

  // Only clients that subscribed to this job receive it, and server file paths are never sent.
  const payload = JSON.stringify({ type: "convert-progress", job: publicConversionJob(job) });
  const subscribers = wsSubscriptions.get(jobId);
  if (subscribers) {
    subscribers.forEach((ws) => {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(payload); } catch {}
      }
    });
  }
}

function publicConversionJob(job: ConversionJob) {
  const { inputPath, outputPath, ...rest } = job;
  return { ...rest, downloadUrl: `/api/convert/download/${job.jobId}` };
}

/** Read an input's duration and tracks. FFmpeg exits with an error here because no output is requested. */
async function probeMedia(filePath: string): Promise<MediaProbe & { tracks: MediaTracks }> {
  const output = await runTool(ffmpegPath || "ffmpeg", ["-hide_banner", "-protocol_whitelist", "file,pipe", "-i", filePath], { timeoutMs: 20_000, maxBytes: 1024 * 1024 })
    .then((result) => result.stderr, (error) => String(error?.stderr || ''));
  return { ...parseMediaProbe(output), tracks: parseMediaTracks(output) };
}

const videoChip = new VideoChip((args) => runTool(ffmpegPath || "ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", ...args], { timeoutMs: 15_000, maxBytes: 1024 * 1024 }).then(() => true));

/** Run FFmpeg once for a job, passing on its progress. A failure is part of the result. */
function runConversionProcess(job: ConversionJob, args: string[], totalDuration: number, background: boolean): Promise<{ code: number | null; stderr: string; stalled: boolean; startError?: Error }> {
  const child = spawnTool(ffmpegPath || "ffmpeg", args);
  if (background) lowerPriority(child);
  activeConversionProcesses.set(job.jobId, child);
  let stderr = ""; let stalled = false;
  // Long conversions are allowed as long as FFmpeg keeps reporting progress; a stuck process is stopped.
  const watchdog = new StallWatchdog(() => CONVERSION_STALL_MS, () => {
    stalled = true;
    try { child.kill("SIGKILL"); } catch {}
  }, 5000);
  child.stderr!.on("data", (chunk) => {
    watchdog.activity();
    const line = chunk.toString();
    stderr = (stderr + line).slice(-32_000);
    const time = line.match(/time=(\d+):(\d+):(\d+\.?\d*)/);
    if (!time) return;
    if (totalDuration > 0) {
      const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
      job.progress = Math.round(Math.min(99, Math.max(1, (seconds / totalDuration) * 100)) * 10) / 10;
      const speed = line.match(/speed=\s*([0-9.]+x)/)?.[1];
      if (speed) {
        job.speed = speed;
        if (parseFloat(speed) > 0) {
          const left = Math.max(0, Math.ceil((totalDuration - seconds) / parseFloat(speed)));
          job.eta = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
        }
      }
    } else job.progress = Math.min(95, job.progress + 2);
    broadcastConvertUpdate(job.jobId);
  });
  return new Promise((resolve) => {
    const finish = (code: number | null, startError?: Error) => {
      watchdog.stop();
      if (activeConversionProcesses.get(job.jobId) === child) activeConversionProcesses.delete(job.jobId);
      resolve({ code, stderr, stalled, startError });
    };
    child.once("close", (code) => finish(code));
    child.once("error", (error) => finish(null, error));
  });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

const MAX_CONCURRENT_CONVERSIONS = 2;
const CONVERSION_STALL_MS = 5 * 60_000;
let activeConversionsCount = 0;
const pendingConversionQueue: string[] = [];
const pendingConversionJobIds = new Set<string>();

function enqueueConversionJob(jobId: string) {
  if (pendingConversionJobIds.has(jobId) || activeConversionProcesses.has(jobId)) return;
  pendingConversionQueue.push(jobId);
  pendingConversionJobIds.add(jobId);
  tryProcessNextConversion();
}

function tryProcessNextConversion() {
  if (activeConversionsCount >= MAX_CONCURRENT_CONVERSIONS || pendingConversionQueue.length === 0) return;
  const jobId = pendingConversionQueue.shift();
  if (jobId) pendingConversionJobIds.delete(jobId);
  if (jobId) {
    activeConversionsCount++;
    processConversionJob(jobId).finally(() => {
      activeConversionsCount--;
      tryProcessNextConversion();
    });
  }
}

async function processConversionJob(jobId: string) {
  const job = conversionJobs.get(jobId);
  if (!job) return;

  job.status = "converting";
  job.progress = 0;
  job.speed = "Starting...";
  job.eta = "Calculating...";
  broadcastConvertUpdate(jobId, true);

  try {
    if (!fs.existsSync(job.inputPath)) {
      throw new Error("The uploaded file has expired. Add it again to convert it.");
    }

    const probe = await probeMedia(job.inputPath);
    const sourceDuration = probe.duration;
    if (conversionJobs.get(jobId) !== job || shuttingDown) return;
    const totalDuration = job.studioPurpose === 'enhancement'
      ? resolveAudioEdit(job.audioEdit || validateAudioEdit(undefined), sourceDuration, job.enhancementSettings?.speed || 1).duration
      : sourceDuration;
    job.duration = totalDuration;

    const baseName = path.parse(job.originalName).name.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 100) || 'audio';
    const targetExt = job.targetFormat.toLowerCase();
    const suffix = job.studioPurpose === 'enhancement' ? 'enhanced' : job.studioPurpose === 'cleanup-preview' ? 'cleaned_preview' : job.studioPurpose === 'preview' ? 'preview' : 'converted';
    const outputFileName = `${baseName}_${suffix}.${targetExt}`;
    const outputPath = path.join(CONVERTED_DIR, `${jobId}_${outputFileName}`);
    job.outputPath = outputPath;
    job.outputFileName = outputFileName;

    let plans: ConversionPlan[];
    if (job.studioPurpose) {
      const output = ['-map', '0:a:0', '-vn', '-map_metadata', '-1'];
      if (job.enhancementSettings) {
        const filters = job.studioPurpose === 'cleanup-preview'
          ? buildAudioCleanupFilters(job.enhancementSettings)
          : buildAudioEnhancementFilters(job.enhancementSettings, job.audioEdit, sourceDuration);
        if (filters.length) output.push('-af', filters.join(','));
      }
      if (job.studioPurpose === 'preview' || job.studioPurpose === 'cleanup-preview') output.push('-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2');
      else output.push(...getAudioEncoderArgs(targetExt as AudioExportFormat, job.exportQuality!));
      plans = [{ method: 'processor', input: [], output }];
    } else {
      plans = conversionPlans(job, probe);
      // Looking for a graphics chip takes about a second once, so only do it when it can be used.
      if (job.videoMode === 'fast' && usesH264(targetExt) && plans[0].method !== 'copy') plans = conversionPlans(job, probe, await videoChip.encoder());
    }
    if (conversionJobs.get(jobId) !== job || shuttingDown) return;

    log.info("CONVERT", `Starting conversion job ${jobId} -> ${targetExt}`);
    // Audio jobs are short and use one core; only long video encodes should give way to other apps.
    const background = !job.studioPurpose && !AUDIO_TARGETS.includes(targetExt);
    for (const [index, plan] of plans.entries()) {
      job.method = plan.method;
      const result = await runConversionProcess(job, ["-y", "-nostdin", "-hide_banner", ...plan.input, "-protocol_whitelist", "file,pipe", "-i", job.inputPath, ...plan.output, outputPath], totalDuration, background);
      if (conversionJobs.get(jobId) !== job) {
        await fs.promises.rm(outputPath, { force: true }).catch(() => {});
        return;
      }
      const size = result.code === 0 ? await fs.promises.stat(outputPath).then((stats) => stats.size, () => 0) : 0;
      if (size > 0) {
        job.status = "completed";
        job.progress = 100;
        job.speed = "0x";
        job.eta = "00:00";
        job.outputFileSize = formatBytes(size);
        job.outputBytes = size;
        // Previews of the audio studio are not results.
        if (!job.studioPurpose || job.studioPurpose === 'enhancement') await saveToFolder(jobId, outputPath, job.outputFileName || `converted.${targetExt}`);
        broadcastConvertUpdate(jobId, true);
        log.info("CONVERT", `Conversion job ${jobId} completed (${plan.method}). Size: ${job.outputFileSize}`);
        return;
      }
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      const reason = result.startError?.message || result.stderr.trim().split(/\r?\n/).slice(-3).join(' | ');
      if (index < plans.length - 1 && !shuttingDown && !result.startError && !/no space left on device/i.test(result.stderr)) {
        log.warn("CONVERT", `Conversion job ${jobId} did not work with "${plan.method}"; trying the next way. ${reason}`);
        job.progress = 0; job.speed = "Starting..."; job.eta = "Calculating...";
        broadcastConvertUpdate(jobId, true);
        continue;
      }
      job.status = "failed";
      job.error = result.startError
        ? 'FFmpeg could not be started on the server. Run "npm install" in the Pullio folder, then restart it.'
        : result.stalled
        ? 'Conversion stopped because FFmpeg made no progress for several minutes. Retry the file.'
        : /matches no streams|does not contain any stream/i.test(result.stderr)
        ? 'This source does not contain a decodable audio track.'
        : job.studioPurpose && !/no space left on device/i.test(result.stderr) ? 'Audio processing failed. Check that the source has a supported audio track and try again.'
        : conversionErrorMessage(result.stderr, probe, targetExt);
      broadcastConvertUpdate(jobId, true);
      log.error("CONVERT", `Conversion job ${jobId} failed with code ${result.code}: ${reason}`);
      return;
    }

  } catch (err: any) {
    activeConversionProcesses.delete(jobId);
    if (conversionJobs.get(jobId) !== job) return;
    job.status = "failed";
    job.error = err.message || "Conversion failed";
    broadcastConvertUpdate(jobId, true);
    log.error("CONVERT", `Unexpected conversion error for job ${jobId}: ${err.message}`);
  }
}


type DownloadJob = DownloadRecord;

const DEFAULT_FILENAME_TEMPLATE = "{title} - {platform}";
const FILENAME_TEMPLATE_TOKENS = new Set(["title", "platform", "date", "quality", "ext"]);

function validateFilenameTemplate(value: unknown): string | null {
  if (value === undefined) return DEFAULT_FILENAME_TEMPLATE;
  if (typeof value !== "string" || value.trim().length < 1 || value.length > 120) return null;
  const template = value.trim();
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(template)) return null;
  const withoutTokens = template.replace(/\{([^{}]+)\}/g, (_match, token: string) => {
    if (!FILENAME_TEMPLATE_TOKENS.has(token)) return "\u0000";
    return "";
  });
  return /[{}\u0000]/.test(withoutTokens) ? null : template;
}

function makeDownloadFileName(job: DownloadJob, extension: string): string {
  const qualityText = String(job.itag);
  const inferredQuality = job.type === "audio"
    ? (qualityText.match(/(?:audio-)?(\d{2,3})/)?.[1] ? `${qualityText.match(/(?:audio-)?(\d{2,3})/)?.[1]}kbps` : "audio")
    : (qualityText.match(/(\d{3,4})p/i)?.[0] || "best");
  const values: Record<string, string> = {
    title: job.title,
    platform: job.provider,
    date: new Date().toISOString().slice(0, 10),
    quality: shortQuality(job.filenameQuality) || inferredQuality,
    ext: extension.replace(/^\./, "").toLowerCase(),
  };
  const expanded = job.filenameTemplate.replace(/\{(title|platform|date|quality|ext)\}/g, (_match, token: string) => values[token]);
  let safeName = expanded
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .replace(/^\.+/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 150)
    .trim();
  if (!safeName || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safeName)) safeName = `_${safeName || "download"}`;
  const safeExtension = extension.replace(/^\./, "").toLowerCase();
  return job.filenameTemplate.includes("{ext}") ? safeName : `${safeName}.${safeExtension}`;
}

const jobQueue = new Map<string, DownloadJob>();
const downloadJournal = new DownloadJournal(path.join(STORAGE_ROOT, 'pullio-data', 'download-queue.json'));
let lastQueueSave = 0;
let shuttingDown = false;
const archiveInputs = new Map<string, number>();
const isDemoUrl = (url: string) => isDemoMediaUrl(url, process.env.PULLIO_ENABLE_DEMOS === '1' && process.env.NODE_ENV !== 'production');

function persistDownloadQueue(force = false) {
  // Progress alone is saved every few seconds; status changes are saved at once.
  if (!force && Date.now() - lastQueueSave < 5000) return;
  lastQueueSave = Date.now();
  downloadJournal.save(() => ({ version: 1, maxConcurrentDownloads, jobs: [...jobQueue.values()] }));
}

async function recoverDownloadQueue() {
  const saved = await downloadJournal.load() as any;
  if (!saved || saved.version !== 1 || !Array.isArray(saved.jobs)) return;
  if (Number.isInteger(saved.maxConcurrentDownloads) && saved.maxConcurrentDownloads >= 1 && saved.maxConcurrentDownloads <= 4) maxConcurrentDownloads = saved.maxConcurrentDownloads;
  const restored: DownloadJob[] = [];
  for (const raw of saved.jobs.slice(0, 500)) {
    if (!raw || !/^[a-f0-9-]{36}$/i.test(raw.jobId) || typeof raw.url !== 'string' || raw.url.length > 8000 || !isValidMediaUrl(raw.url).valid || !['video', 'audio'].includes(raw.type) || !['queued', 'downloading', 'paused', 'completed', 'failed'].includes(raw.status)) continue;
    if (!(typeof raw.itag === 'string' && raw.itag.length > 0 && raw.itag.length <= 256) && !(typeof raw.itag === 'number' && Number.isFinite(raw.itag))) continue;
    const status = raw.status === 'downloading' ? 'queued' : raw.status;
    const text = (value: unknown, fallback: string, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, '').slice(0, max) : fallback;
    const job: DownloadJob = {
      jobId: raw.jobId, url: raw.url, itag: raw.itag, type: raw.type, status, stage: status,
      provider: text(raw.provider, 'generic', 30), title: text(raw.title, 'Recovered download'), thumbnail: text(raw.thumbnail, '', 2000),
      targetContainer: ['mp4', 'mkv', 'webm', 'mp3', 'm4a'].includes(raw.targetContainer) ? raw.targetContainer : raw.type === 'audio' ? 'mp3' : 'mkv',
      filenameTemplate: validateFilenameTemplate(raw.filenameTemplate) || DEFAULT_FILENAME_TEMPLATE, filenameQuality: text(raw.filenameQuality, '', 32),
      embedMetadata: raw.embedMetadata !== false,
      progress: Math.max(0, Math.min(100, Number(raw.progress) || 0)), speed: status === 'paused' ? 'Paused' : '0 MB/s', eta: status === 'queued' ? 'Recovering queue…' : '--:--',
      fileSize: text(raw.fileSize, 'Unknown', 32), bytesDownloaded: text(raw.bytesDownloaded, '0 MB', 32), downloadedBytes: Number.isFinite(raw.downloadedBytes) ? Math.max(0, raw.downloadedBytes) : 0,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(), updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
      queuePosition: Number.isInteger(raw.queuePosition) ? raw.queuePosition : undefined,
      outputFileName: text(raw.outputFileName, '', 180), mimeType: text(raw.mimeType, 'application/octet-stream', 100),
      error: raw.status === 'failed' ? text(raw.error, 'Download interrupted') : undefined,
      recoveryMessage: status === 'queued' ? 'Recovered after server restart. Continuing available partial files.' : status === 'paused' ? 'Recovered paused download.' : undefined,
    };
    if (typeof raw.fileName === 'string' && path.basename(raw.fileName) === raw.fileName && raw.fileName.startsWith(`${job.jobId}.`)) {
      const candidate = path.join(DOWNLOADS_DIR, raw.fileName);
      if (fs.existsSync(candidate)) {
        const resolved = fs.realpathSync(candidate);
        if (resolved.startsWith(`${fs.realpathSync(DOWNLOADS_DIR)}${path.sep}`) && fs.statSync(resolved).isFile()) {
          job.fileName = raw.fileName; job.filePath = resolved;
        }
      }
    }
    if (status === 'completed' && (!job.filePath || !fs.existsSync(job.filePath))) {
      job.status = 'failed'; job.stage = 'failed'; job.error = 'The saved file has expired or was removed. Retry to download it again.';
    }
    if (status === 'completed') job.progress = 100;
    if (jobQueue.has(job.jobId)) continue;
    jobQueue.set(job.jobId, job); restored.push(job);
  }
  restored.filter(job => job.status === 'queued').sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0) || a.createdAt - b.createdAt).forEach(job => {
    pendingDownloadQueue.push(job.jobId); pendingDownloadJobIds.add(job.jobId);
  });
  refreshPendingDownloadQueuePositions();
}

function duplicateDownload(candidate: DownloadJob, allowDuplicate: unknown): DownloadJob | undefined {
  if (allowDuplicate === true) return;
  const identity = downloadIdentity(candidate);
  return [...jobQueue.values()].find(job => job.status !== 'failed' && downloadIdentity(job) === identity && (job.status !== 'completed' || Boolean(job.filePath && fs.existsSync(job.filePath))));
}

function stopDownloadProcess(jobId: string): Promise<void> {
  return stopProcessTree(activeChildProcesses.get(jobId));
}

function resolveAudioStudioSource(value: unknown): { path: string; originalName: string; size: number; uploadId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Choose an audio source first.');
  const { kind, id } = value as { kind?: unknown; id?: unknown };
  if (typeof id !== 'string' || !['download', 'conversion', 'upload'].includes(String(kind))) throw new Error('Invalid audio source reference.');
  let source: { path: string; originalName: string; size: number; uploadId: string } | undefined;
  let root: string;
  if (kind === 'upload') {
    if (!isValidUploadId(id)) throw new Error('Invalid upload ID.');
    const upload = uploadedFiles.get(id);
    if (upload) source = { ...upload, uploadId: id };
    root = UPLOADS_DIR;
  } else if (kind === 'download') {
    if (!isValidJobId(id)) throw new Error('Invalid download ID.');
    const job = jobQueue.get(id);
    if (job?.status === 'completed' && job.filePath) {
      source = { path: job.filePath, originalName: job.outputFileName || `${job.title}${path.extname(job.filePath)}`, size: 0, uploadId: '' };
    }
    root = DOWNLOADS_DIR;
  } else {
    if (!isValidJobId(id)) throw new Error('Invalid conversion ID.');
    const job = conversionJobs.get(id);
    if (job?.status === 'completed' && job.outputPath) {
      source = { path: job.outputPath, originalName: job.outputFileName || `audio.${job.targetFormat}`, size: 0, uploadId: '' };
    }
    root = CONVERTED_DIR;
  }
  if (!source || !fs.existsSync(source.path)) throw new Error('The source is unavailable or has expired. Upload it again or download it again.');
  const resolved = path.resolve(source.path);
  if (!resolved.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error('Invalid source file.');
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || stat.size === 0) throw new Error('The source file is empty or unavailable.');
  return { ...source, path: resolved, originalName: path.basename(source.originalName), size: stat.size };
}

const wsSubscriptions = new Map<string, Set<WebSocket>>();
const activeChildProcesses = new Map<string, ChildProcess>();
const lastBroadcastTime = new Map<string, number>();

/** Throttled WebSocket broadcaster to eliminate event-loop saturation and UI lag */
function broadcastJobUpdate(jobId: string, force = false) {
  const job = jobQueue.get(jobId);
  if (!job) return;
  job.updatedAt = Date.now();
  persistDownloadQueue(force);
  if (force) reportActivity();

  const now = Date.now();
  const lastTime = lastBroadcastTime.get(jobId) || 0;
  // Throttle updates to at most once per 150ms per job, unless status change or terminal state
  if (!force && job.status !== 'completed' && job.status !== 'failed' && (now - lastTime < 150)) {
    return;
  }
  lastBroadcastTime.set(jobId, now);

  const subscribers = wsSubscriptions.get(jobId);
  if (subscribers) {
    const payload = JSON.stringify({
      type: "progress",
      job: publicDownloadRecord(job),
    });
    subscribers.forEach((ws) => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(payload);
        } catch (err) {
          log.warn("WS", `Broadcast send error for job ${jobId}`, err);
        }
      }
    });
  }
}

interface ExtWebSocket extends WebSocket {
  isAlive?: boolean;
}

/** Text for a response when something unexpected failed. Details stay in the server log. */
function publicErrorMessage(error: unknown, fallback: string): string {
  const text = withoutServerDetails(String((error as Error)?.message || '')).split(/\r?\n/)[0].slice(0, 300);
  return (error as NodeJS.ErrnoException)?.code || !text ? fallback : text;
}

/** Desktop app only: put a finished file into the chosen folder. A problem there never fails the job. */
async function saveToFolder(id: string, source: string, name: string): Promise<void> {
  if (!savedFiles || !desktop) return;
  try {
    const file = await savedFiles.save(id, source, desktop.settings.folder, name);
    // The page announces its own files. Without a window, someone else has to.
    if (!openPages() && desktop.wantsNotices()) desktop.notify('Your file is ready', path.basename(file));
  } catch (error) {
    log.error("DESKTOP", `Could not save ${id} to the download folder`, error);
    desktop.notify('File not saved', saveErrorMessage(error));
  }
}

/** Desktop app only: the saved file of a transfer or conversion, saved again when it is no longer there. */
async function savedFileOf(id: string): Promise<string> {
  const saved = savedFiles!.find(id);
  if (saved) return saved;
  const download = jobQueue.get(id); const conversion = conversionJobs.get(id);
  const source = download?.status === 'completed' ? download.filePath : conversion?.status === 'completed' ? conversion.outputPath : undefined;
  if (!source || !await touchFile(source)) throw new Error('This file is no longer in your folder. Download it again from its link.');
  const name = download ? download.outputFileName || makeDownloadFileName(download, path.extname(source)) : conversion!.outputFileName || path.basename(source);
  try { return await savedFiles!.save(id, source, desktop!.settings.folder, name); } catch (error) { throw new Error(saveErrorMessage(error)); }
}

/** Desktop app only: running work, for the tray icon and the question before quitting. */
function reportActivity() {
  if (!desktop) return;
  let conversions = 0;
  for (const job of conversionJobs.values()) if (job.status === 'queued' || job.status === 'converting') conversions++;
  desktop.activity(activeDownloadsCount + pendingDownloadQueue.length, conversions);
}

const MIN_FREE_BYTES = 200 * 1024 * 1024;
const MAX_WAITING_CONVERSIONS = 200;
const MAX_SOCKETS = 200;

async function startServer() {
  await Promise.all([
    recoverDownloadQueue(), cookieLeases.cleanUp(), savedAnalyses.cleanUp(), removeStaleToolFolders(),
    BUNDLED_YT_DLP ? placeEngine(BUNDLED_YT_DLP, YT_DLP_PATH, (file) => new MediaEngine(file, null).getYtDlpVersion()) : undefined,
  ]);
  if (needsEgressProxy(HOST)) await egressProxy.start();
  const app = express();
  app.disable('x-powered-by');
  // Plain key=value queries are all this API needs; nested objects would only add attack surface.
  app.set('query parser', 'simple');
  const server = http.createServer(app);
  // The default five minutes would cut off large uploads on slow connections.
  server.requestTimeout = 2 * 60 * 60_000;
  const isDevelopment = process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test';

  // Initialize WebSocket Server
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  openPages = () => wss.clients.size;
  wss.on('error', (error) => log.warn("WS", "WebSocket server error", error.message));
  const guardOptions = { bindHost: HOST, allowedHosts: desktop ? undefined : process.env.PULLIO_ALLOWED_HOSTS };

  server.on("upgrade", (request, socket, head) => {
    // Vite's own HMR socket uses a separate port; every upgrade here is the progress channel.
    socket.on('error', () => {});
    const refusal = !isAllowedUpgrade(request, guardOptions) || desktop && !desktop.isWindow(request) ? '403 Forbidden' : wss.clients.size >= MAX_SOCKETS ? '503 Service Unavailable' : '';
    if (refusal) {
      socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  // WebSocket Heartbeat Sweep to reap ghost connections and avoid memory leaks
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((client: any) => {
      if (client.isAlive === false) {
        log.info("WS", "Reaping inactive zombie WebSocket connection");
        return client.terminate();
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {}
    });
  }, 30000);

  wss.on("close", () => {
    clearInterval(heartbeatInterval);
  });

  wss.on("connection", (ws: ExtWebSocket) => {
    ws.isAlive = true;
    // Without a listener, an oversized or malformed frame would end the whole server process.
    ws.on("error", (error) => log.debug("WS", "Closed a connection after an error", error.message));
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    const subscribedJobs = new Set<string>();

    ws.on("message", (messageStr) => {
      try {
        const data = JSON.parse(messageStr.toString());
        if ((data.type === "subscribe" || data.type === "subscribe-convert") && isValidJobId(data.jobId)) {
          const jobId = data.jobId;
          if (!subscribedJobs.has(jobId) && subscribedJobs.size >= 2000) return;
          subscribedJobs.add(jobId);

          if (!wsSubscriptions.has(jobId)) {
            wsSubscriptions.set(jobId, new Set());
          }
          wsSubscriptions.get(jobId)!.add(ws);

          // Immediately send current download job status if known
          const job = jobQueue.get(jobId);
          if (job && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "progress", job: publicDownloadRecord(job) }));
            } catch {}
          }

          // Immediately send current conversion job status if known
          const convJob = conversionJobs.get(jobId);
          if (convJob && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "convert-progress", job: publicConversionJob(convJob) }));
            } catch {}
          } else if (data.type === "subscribe-convert" && ws.readyState === WebSocket.OPEN) {
            // Conversions do not survive a restart; tell the page instead of letting it wait forever.
            try { ws.send(JSON.stringify({ type: "convert-missing", jobId })); } catch {}
          }
        }
      } catch (err) {
        log.debug("WS", "Ignored malformed WS message", (err as Error)?.message);
      }
    });

    ws.on("close", () => {
      subscribedJobs.forEach((jobId) => {
        const set = wsSubscriptions.get(jobId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) {
            wsSubscriptions.delete(jobId);
          }
        }
      });
      subscribedJobs.clear();
      desktop?.updateWhenQuiet();
    });
  });

  // ─── SECURITY HEADERS & CONTENT SECURITY POLICY ─────────────────────────
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
    res.setHeader("Content-Security-Policy", contentSecurityPolicy({ development: isDevelopment, host: req.headers.host }));
    next();
  });

  const clientRoot = isDevelopment ? path.join(process.cwd(), "public") : path.join(process.cwd(), "dist", "client");
  if (desktop) app.use(desktop.gate(), desktop.page(path.join(clientRoot, 'index.html')));

  // Explicit route for Service Worker with no-cache headers to ensure timely updates
  app.get("/sw.js", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.sendFile(path.join(clientRoot, "sw.js"), { cacheControl: false, dotfiles: 'allow' });
  });

  // Block DNS-rebinding hosts and cross-site requests from other websites open in the browser.
  app.use("/api", createApiRequestGuard(guardOptions));
  if (desktop) app.use('/api/desktop', desktop.api(savedFileOf));
  app.use(express.json({ limit: "2mb" }));
  const archiveTickets = new Map<string, { ids: string[]; expires: number }>();
  let activeArchives = 0;

  const archiveFiles = (ids: string[]) => ids.map(id => {
    const job = jobQueue.get(id);
    if (!job || job.status !== 'completed' || !job.filePath || !fs.existsSync(job.filePath)) throw new Error('One or more files are unavailable. Refresh Transfers and retry.');
    const resolved = fs.realpathSync(job.filePath);
    if (!resolved.startsWith(`${fs.realpathSync(DOWNLOADS_DIR)}${path.sep}`)) throw new Error('Invalid download file.');
    return { path: resolved, name: path.basename((job.outputFileName || makeDownloadFileName(job, path.extname(resolved))).replace(/\\/g, '/')).replace(/[<>:"|?*\u0000-\u001f]/g, '_'), size: fs.statSync(resolved).size };
  });

  app.post('/api/downloads/archive', (req, res) => {
    for (const [ticket, data] of archiveTickets) if (data.expires < Date.now()) archiveTickets.delete(ticket);
    const ids = req.body?.jobIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500 || !ids.every(id => typeof id === 'string' && isValidJobId(id))) return res.status(400).json({ error: 'Choose 1–500 completed downloads.' });
    if (archiveTickets.size >= 20) return res.status(429).json({ error: 'Too many ZIP requests. Wait a moment and retry.' });
    if (activeArchives >= 4) return res.status(429).json({ error: 'Other ZIP downloads are running. Retry in a moment.' });
    try {
      const unique = [...new Set<string>(ids)]; archiveFiles(unique);
      const ticket = crypto.randomUUID();
      archiveTickets.set(ticket, { ids: unique, expires: Date.now() + 5 * 60_000 });
      res.json({ downloadUrl: `/api/downloads/archive/${ticket}`, count: unique.length });
    } catch (error) { res.status(409).json({ error: (error as Error).message }); }
  });

  app.get('/api/downloads/archive/:ticket', (req, res) => {
    const ticket = archiveTickets.get(req.params.ticket);
    if (!ticket || ticket.expires < Date.now()) return res.status(404).json({ error: 'This ZIP request expired. Create it again from Transfers.' });
    if (activeArchives >= 4) return res.status(429).json({ error: 'Other ZIP downloads are running. Retry in a moment.' });
    let cleanup: (() => void) | undefined;
    try {
      const files = archiveFiles(ticket.ids);
      if (req.method === 'HEAD') return res.type('application/zip').setHeader('Cache-Control', 'no-store').end();
      archiveTickets.delete(req.params.ticket); activeArchives++;
      const zip = new ZipFile(); const readers = new Set<fs.ReadStream>(); let finished = false;
      const release = () => {
        if (finished) return; finished = true; activeArchives--;
        for (const file of files) { const count = (archiveInputs.get(file.path) || 1) - 1; if (count) archiveInputs.set(file.path, count); else archiveInputs.delete(file.path); }
        for (const reader of readers) reader.destroy();
        (zip.outputStream as any).destroy();
      };
      cleanup = release;
      for (const file of files) {
        archiveInputs.set(file.path, (archiveInputs.get(file.path) || 0) + 1);
        try { fs.utimesSync(file.path, new Date(), new Date()); } catch {}
      }
      res.once('finish', release); res.once('close', release);
      zip.on('error', () => { if (!res.headersSent) res.status(500).json({ error: 'Could not read a ZIP input file.' }); else res.destroy(); release(); });
      zip.outputStream.on('error', () => { res.destroy(); release(); });
      const names = new Set<string>();
      for (const file of files) {
        const extension = path.extname(file.name); const base = path.basename(file.name, extension).replace(/^\.+$/, '') || 'download';
        let name = `${base}${extension}`; let index = 2;
        while (names.has(name.toLowerCase())) name = `${base} (${index++})${extension}`;
        names.add(name.toLowerCase());
        zip.addReadStreamLazy(name, { size: file.size, compress: false }, (callback) => {
          if (finished) { callback(new Error('ZIP download was closed.'), undefined as any); return; }
          const reader = fs.createReadStream(file.path); readers.add(reader); reader.once('close', () => readers.delete(reader)); callback(null, reader);
        });
      }
      res.attachment(`Pullio-downloads-${new Date().toISOString().slice(0, 10)}.zip`); res.type('application/zip'); res.setHeader('Cache-Control', 'no-store');
      zip.outputStream.pipe(res); zip.end();
    } catch (error) { cleanup?.(); if (res.headersSent) res.destroy(); else res.status(409).json({ error: (error as Error).message }); }
  });

  app.get('/api/jobs', async (_req, res) => {
    const available = new Set(await fs.promises.readdir(DOWNLOADS_DIR).catch(() => [] as string[]));
    for (const job of jobQueue.values()) {
      if (job.status === 'completed' && (!job.filePath || !available.has(path.basename(job.filePath)))) {
        job.status = 'failed'; job.stage = 'failed'; job.error = 'The saved file has expired or was removed. Retry to download it again.';
        job.filePath = undefined; job.fileName = undefined; broadcastJobUpdate(job.jobId, true);
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ jobs: [...jobQueue.values()].map(publicDownloadRecord), persistenceError: downloadJournal.error || downloadJournal.recoveryWarning, maxConcurrentDownloads });
  });

  app.delete('/api/jobs', async (req, res) => {
    const ids = req.body?.jobIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(id => typeof id === 'string' && isValidJobId(id))) return res.status(400).json({ error: 'Choose 1–500 finished transfers to clear.' });
    const unique = [...new Set<string>(ids)];
    if (unique.some(id => { const job = jobQueue.get(id); return job && !['completed', 'failed'].includes(job.status); })) return res.status(409).json({ error: 'A selected transfer is still active. Refresh Transfers and try again.' });
    for (const id of unique) { jobQueue.delete(id); lastBroadcastTime.delete(id); wsSubscriptions.delete(id); }
    persistDownloadQueue(true); await Promise.all([downloadJournal.flush(), cleanJobFiles(unique)]);
    res.json({ removedIds: unique });
  });

  app.post("/api/queue/config", async (req, res) => {
    const requestedLimit = req.body?.maxConcurrentDownloads;
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 4) {
      return res.status(400).json({ error: "maxConcurrentDownloads must be an integer from 1 to 4." });
    }
    setMaxConcurrentDownloads(requestedLimit);
    await downloadJournal.flush();
    return res.json({ maxConcurrentDownloads, activeDownloads: activeDownloadsCount });
  });

  const client = createClientHandler(isDevelopment ? '' : clientRoot);
  // Development serves the PWA files (manifest, icons, offline page) straight from public/.
  if (isDevelopment) app.use(express.static(clientRoot));
  else app.use((req, res, next) => client.files(req, res, next));

  // Silently absorb YouTube analytics pings — long opaque hash paths with no dot/extension
  // that YouTube's player JS sends to the parent-frame origin (localhost:3000)
  app.use((req, res, next) => {
    const p = req.path;
    if (
      p.length > 80 &&
      !p.includes(".") &&
      !p.startsWith("/api/") &&
      !p.startsWith("/src/") &&
      !p.startsWith("/@") &&
      !p.startsWith("/node_modules/")
    ) {
      return res.status(204).end();
    }
    next();
  });

  // API Routes
  app.get("/api/health", (_req, res) => {
    // Kept cheap for load balancers and uptime checks: no child processes are awaited here.
    const ytDlp = fs.existsSync(YT_DLP_PATH);
    const ffmpeg = Boolean(ffmpegPath && fs.existsSync(ffmpegPath));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: ytDlp && ffmpeg ? "ok" : "degraded",
      timestamp: Date.now(),
      uptime: process.uptime(),
      ffmpeg,
      ytDlp,
      version: APP_VERSION,
      queue: { active: activeDownloadsCount, waiting: pendingDownloadQueue.length, limit: maxConcurrentDownloads, conversions: activeConversionsCount },
    });
  });

  // Engine status: versions of the bundled yt-dlp/FFmpeg, free disk space, and update state.
  app.get("/api/engine", async (_req, res) => {
    const engine = await mediaEngine.status();
    let disk: { freeBytes: number; totalBytes: number } | null = null;
    try {
      const stats = await fs.promises.statfs(STORAGE_ROOT);
      disk = { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize };
    } catch {}
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...engine,
      ytDlp: { available: engine.ytDlp.available, version: engine.ytDlp.version, ageDays: MediaEngine.versionAgeDays(engine.ytDlp.version) },
      app: APP_VERSION,
      platform: `${os.platform()} ${os.arch()}`,
      disk,
      activeDownloads: activeChildProcesses.size,
    });
  });

  // The interface calls this when someone is about to enter a link, so yt-dlp is ready by then.
  app.post("/api/engine/warm", (_req, res) => { engineWorker.warm(); res.status(204).end(); });

  // Update yt-dlp in place. Platforms change often; an outdated extractor is the usual cause of failures.
  app.post("/api/engine/update", async (_req, res) => {
    if (activeChildProcesses.size > 0 || activeSubtitleJobs > 0) {
      return res.status(409).json({ error: "Pause or finish active downloads before updating the engine." });
    }
    try {
      const result = await mediaEngine.update(() => engineWorker.pause());
      forgetAnalyses();
      log.info("ENGINE", result?.message || "Engine update finished");
      res.status(result?.ok ? 200 : 502).json({ ...result, ...(result?.ok ? {} : { error: result?.message }) });
    } catch (error) {
      res.status(500).json({ error: publicErrorMessage(error, "Engine update failed.") });
    } finally {
      tryProcessNextJob();
    }
  });

  // Download one subtitle track as SRT or WebVTT.
  let activeSubtitleJobs = 0;
  app.get("/api/subtitles", async (req, res) => {
    const lang = req.query.lang;
    const format = req.query.format === 'vtt' ? 'vtt' : 'srt';
    const auto = req.query.auto === '1' || req.query.auto === 'true';
    if (!isValidSubtitleLanguage(lang)) return res.status(400).json({ error: "Choose a valid subtitle language." });
    if (activeSubtitleJobs >= 2) return res.status(429).json({ error: "Another subtitle download is running. Retry in a moment." });
    if (mediaEngine.isUpdating) return res.status(503).json({ error: "The download engine is updating. Retry in a moment." });
    activeSubtitleJobs++;
    const workDirectory = path.join(CONVERTED_DIR, `subtitle-${crypto.randomUUID()}`);
    const signal = clientSignal(res);
    let provider = 'generic';
    try {
      const { url } = await prepareMediaUrl(req.query.url);
      provider = detectProviderFromUrl(url);
      const run = await prepareEngineRun(url);
      let file: string; let succeeded = false;
      try {
        file = await downloadSubtitle({
          executable: YT_DLP_PATH, ffmpegDirectory: FFMPEG_DIR, runtimeArgs: run.args,
          url, lang, auto, format, workDirectory, signal,
        });
        succeeded = true;
      } finally { await run.release(succeeded); }
      const rawTitle = typeof req.query.title === 'string' ? req.query.title : 'subtitles';
      const baseName = rawTitle.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 120).trim() || 'subtitles';
      res.setHeader('Cache-Control', 'no-store');
      res.download(file, `${baseName}.${lang}${path.extname(file)}`, () => {
        void fs.promises.rm(workDirectory, { recursive: true, force: true });
      });
    } catch (error: any) {
      void fs.promises.rm(workDirectory, { recursive: true, force: true });
      if (res.headersSent || res.destroyed) return;
      const message = error?.status === 400 || !error?.stderr && !error?.code ? publicErrorMessage(error, 'Subtitle download failed.') : classifyMediaError(error, provider).message;
      res.status(error?.status === 400 ? 400 : 502).json({ error: message });
    } finally {
      activeSubtitleJobs--;
    }
  });

  app.post("/api/analyze", async (req, res) => {
    const signal = clientSignal(res);
    try {
      const prepared = await prepareMediaUrl(req.body?.url);
      let url = prepared.url;
      const isMockUrl = prepared.demo;
      let resolvedSingle: MediaSummary | null = null;

      // Hostname-based provider detection; generic sites are refined from yt-dlp's extractor below.
      let provider: string = detectProviderFromUrl(url);
      if (provider === "generic") provider = "unknown";

      if (isPlaylistUrl(url)) {
        if (isMockUrl) {
          return serveMockPlaylist(res, provider, url);
        }

        try {
          const result = await analyzePlaylist(url, signal);
          if ('playlist' in result) {
          const info = result.playlist;
          if (provider === "unknown") provider = providerFromExtractor(info.extractor_key || info.extractor);
          const entries = info.entries.filter(Boolean);
          const playlistItems = entries.map((entry: any, index: number) => {
            const entryId = entry.id || entry.url;
            let videoUrl = entry.url || "";
            if (!videoUrl || !videoUrl.startsWith("http")) {
              if (provider === "youtube" || !provider || provider === "unknown") {
                videoUrl = `https://www.youtube.com/watch?v=${entryId}`;
              } else if (provider === "bilibili") {
                videoUrl = `https://www.bilibili.com/video/${entryId}`;
              } else if (provider === "vimeo") {
                videoUrl = `https://vimeo.com/${entryId}`;
              } else if (provider === "pinterest") {
                videoUrl = `https://www.pinterest.com/pin/${entryId}/`;
              } else {
                videoUrl = `https://${provider}.com/watch?v=${entryId}`;
              }
            }

            let thumbnail = "";
            if (entry.thumbnails && Array.isArray(entry.thumbnails) && entry.thumbnails.length > 0) {
              thumbnail = entry.thumbnails[entry.thumbnails.length - 1].url || entry.thumbnails[0].url;
            } else if (entry.thumbnail) {
              thumbnail = entry.thumbnail;
            } else if (entryId && (provider === "youtube" || !provider)) {
              thumbnail = `https://img.youtube.com/vi/${entryId}/hqdefault.jpg`;
            }

            const fileSizeBytes = Number(entry.filesize || entry.filesize_approx);
            return {
              id: entryId || `track-${index}-${crypto.randomUUID().slice(0, 4)}`,
              title: entry.title || `Track ${index + 1}`,
              thumbnail,
              duration: entry.duration || 0,
              ...(Number.isFinite(fileSizeBytes) && fileSizeBytes > 0 ? { filesize: fileSizeBytes } : {}),
              url: videoUrl
            };
          });

          let thumbnail = info.thumbnail || "";
          if (!thumbnail && playlistItems.length > 0) {
            thumbnail = playlistItems[0].thumbnail;
          }

          return res.json({
            provider,
            url,
            title: info.title || "Media Playlist",
            thumbnail,
            author: info.uploader || info.channel || "Unknown Curator",
            duration: playlistItems.reduce((acc: number, item: any) => acc + item.duration, 0),
            formats: [
              { itag: "1080p", quality: "1080p Full HD", type: "video" },
              { itag: "1080p-video-only", quality: "1080p Full HD (Video Only)", type: "video-only" },
              { itag: "720p", quality: "720p HD", type: "video" },
              { itag: "720p-video-only", quality: "720p HD (Video Only)", type: "video-only" },
              { itag: "480p", quality: "480p SD", type: "video" },
              { itag: "480p-video-only", quality: "480p SD (Video Only)", type: "video-only" },
              { itag: "360p", quality: "360p SD", type: "video" },
              { itag: "360p-video-only", quality: "360p SD (Video Only)", type: "video-only" },
              { itag: "audio-320", quality: "320kbps MP3", type: "audio" },
              { itag: "audio-128", quality: "128kbps MP3", type: "audio" }
            ],
            isPlaylist: true,
            playlistItems,
          });
          }
          // The link looked like a playlist but names one video, which is already analyzed.
          resolvedSingle = result.single;
        } catch (err: any) {
          if (isAbortError(err) || err?.status === 429) throw err;
          // A video inside an unavailable or private playlist can still be downloaded on its own.
          const videoId = provider === "youtube" ? new URL(url).searchParams.get('v') || '' : '';
          if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
            const classified = classifyMediaError(err, provider);
            log.warn("ANALYZE", `Playlist extraction failed for ${provider}: [${classified.category}] ${classified.message}`);
            return res.status(400).json({ provider, error: classified.message, category: classified.category, retryable: classified.retryable });
          }
          url = `https://www.youtube.com/watch?v=${videoId}`;
        }
      }

      // Single Media Handler (Supports all media sites via yt-dlp)
      if (isMockUrl) {
        return serveMockSingleVideo(res, provider, url);
      }

      try {
        const info = resolvedSingle || await analyzeMedia(url, signal);

        // Infer provider from extractor if not yet known
        if (provider === "unknown") provider = providerFromExtractor(info.extractor);

        return res.json({
          provider,
          url,
          title: info.title || "Untitled Media",
          thumbnail: info.thumbnail || (provider === "youtube" ? `https://img.youtube.com/vi/${info.id}/maxresdefault.jpg` : ""),
          author: info.author || "Unknown Creator",
          duration: info.duration,
          formats: info.formats,
          // Tracks are downloaded through /api/subtitles so the user gets a real SRT/VTT file.
          subtitles: info.subtitles,
          chapters: info.chapters,
          isLive: info.isLive,
          isPlaylist: false,
        });
      } catch (err: any) {
        if (isAbortError(err) || err?.status === 429) throw err;
        const classified = classifyMediaError(err, provider);
        log.warn("ANALYZE", `Real media extraction failed for ${provider}: [${classified.category}] ${classified.message}`);
        return res.status(400).json({
          provider,
          error: classified.message,
          category: classified.category,
          retryable: classified.retryable,
          suggestedFallback: classified.suggestedFallback
        });
      }
    } catch (err: any) {
      if (isAbortError(err) || res.destroyed) return;
      const status = err?.status === 400 || err?.status === 429 ? err.status : 500;
      if (status === 500) log.error("ANALYZE", "Analysis error", err);
      res.status(status).json({ error: publicErrorMessage(err, "The link could not be checked. Retry in a moment.") });
    }
  });

  // Asynchronous Download Queue Enqueuer Endpoint
  app.post("/api/queue", async (req, res) => {
    try {
      let { url, itag, title, thumbnail, provider, type, targetContainer, filenameQuality, filenameTemplate: requestedFilenameTemplate, maxConcurrentDownloads: requestedLimit } = req.body;
      if (!url || !itag) {
        return res.status(400).json({ error: "URL and itag are required" });
      }
      if ((typeof itag !== 'string' || !itag.length || itag.length > 256) && !(typeof itag === 'number' && Number.isFinite(itag))) return res.status(400).json({ error: 'Choose a valid media format.' });
      if ([title, thumbnail, provider].some(value => value !== undefined && typeof value !== 'string')) return res.status(400).json({ error: 'Invalid media details.' });
      title = title?.slice(0, 300); thumbnail = thumbnail?.slice(0, 2000); provider = provider?.slice(0, 30);
      if (type !== undefined && type !== 'video' && type !== 'audio') {
        return res.status(400).json({ error: "Type must be video or audio." });
      }
      const filenameTemplate = validateFilenameTemplate(requestedFilenameTemplate);
      if (!filenameTemplate) return res.status(400).json({ error: "Filename template must use supported tokens, be 1–120 characters, and contain no file path characters." });
      if (requestedLimit !== undefined) {
        requestedLimit = Number(requestedLimit);
        if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 4) {
          return res.status(400).json({ error: "maxConcurrentDownloads must be an integer from 1 to 4." });
        }
        setMaxConcurrentDownloads(requestedLimit);
      }

      ({ url } = await prepareMediaUrl(url));
      if (!provider || provider === 'unknown' || provider === 'generic') {
        const detected = detectProviderFromUrl(url);
        if (detected !== 'generic' && detected !== 'unknown') provider = detected;
      }

      const jobId = crypto.randomUUID();
      const isAudio = type === "video" ? false : type === "audio" || isAudioFormatToken(itag);
      const allowedContainers = isAudio ? new Set(['mp3', 'm4a']) : new Set(['mp4', 'mkv', 'webm']);
      if (targetContainer !== undefined && !allowedContainers.has(String(targetContainer).toLowerCase())) {
        return res.status(400).json({ error: "Unsupported output container for this media type." });
      }
      targetContainer = targetContainer ? String(targetContainer).toLowerCase() : (isAudio ? 'mp3' : 'mkv');
      const ext = targetContainer;
      const fileName = `${jobId}.${ext}`;
      const filePath = path.join(DOWNLOADS_DIR, fileName);

      const newJob: DownloadJob = {
        jobId,
        stage: 'queued', createdAt: Date.now(), updatedAt: Date.now(),
        url,
        itag,
        targetContainer,
        provider: provider || "unknown",
        progress: 0,
        speed: "0 MB/s",
        eta: "Starting...",
        status: "queued",
        fileSize: "0 MB",
        bytesDownloaded: "0 MB",
        title: title || "Media Download",
        thumbnail: thumbnail || "",
        type: isAudio ? "audio" : "video",
        filenameTemplate,
        filenameQuality: typeof filenameQuality === "string" ? filenameQuality.slice(0, 32) : undefined,
        embedMetadata: req.body.embedMetadata !== false,
        filePath,
        fileName,
        mimeType: isAudio
          ? (targetContainer === 'm4a' ? "audio/mp4" : "audio/mpeg")
          : targetContainer === 'mkv' ? "video/x-matroska" : `video/${targetContainer}`,
      };

      const duplicate = duplicateDownload(newJob, req.body.allowDuplicate);
      if (duplicate) return res.json({ jobId: duplicate.jobId, duplicate: true, job: publicDownloadRecord(duplicate), status: duplicate.status, queuePosition: duplicate.queuePosition });
      if (jobQueue.size >= 500) return res.status(429).json({ error: 'The queue is full. Clear finished downloads before adding more.' });
      jobQueue.set(jobId, newJob);

      // Trigger background download worker via concurrency limiter
      enqueueDownloadJob(jobId);

      persistDownloadQueue(true); await downloadJournal.flush();
      return res.json({ jobId, status: newJob.status, queuePosition: newJob.queuePosition, job: publicDownloadRecord(newJob) });
    } catch (err: any) {
      if (err?.status !== 400) log.error("QUEUE", "Queueing error", err);
      res.status(err?.status === 400 ? 400 : 500).json({ error: publicErrorMessage(err, "The download could not be queued. Retry in a moment.") });
    }
  });

  // 1-Click Direct Download Endpoint: Analyzes & enqueues best quality automatically
  app.post("/api/queue/direct", async (req, res) => {
    try {
      let { url, quality = '1080p', type = 'video', filenameTemplate: requestedFilenameTemplate, maxConcurrentDownloads: requestedLimit } = req.body;
      if (!['video', 'audio'].includes(type) || typeof quality !== 'string' || quality.length > 256) return res.status(400).json({ error: 'Choose a valid media type and quality.' });
      if (!url) {
        return res.status(400).json({ error: "URL is required" });
      }
      const filenameTemplate = validateFilenameTemplate(requestedFilenameTemplate);
      if (!filenameTemplate) return res.status(400).json({ error: "Filename template must use supported tokens, be 1–120 characters, and contain no file path characters." });
      if (requestedLimit !== undefined) {
        requestedLimit = Number(requestedLimit);
        if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 4) {
          return res.status(400).json({ error: "maxConcurrentDownloads must be an integer from 1 to 4." });
        }
        setMaxConcurrentDownloads(requestedLimit);
      }

      const prepared = await prepareMediaUrl(url);
      url = prepared.url;
      const isMock = prepared.demo;

      let provider: string = detectProviderFromUrl(url);

      let title = "Direct Media Download";
      let thumbnail = "";
      let duration = 0;
      let matchedItag = type === 'audio'
        ? (['audio-128', 'audio-192', 'audio-256', 'audio-320'].includes(String(quality)) ? String(quality) : 'audio-320')
        : quality;

      if (!isMock) {
        try {
          // The desktop app's small window can close at once. Its download goes on.
          const info = await analyzeMedia(url, req.body.background === true ? undefined : clientSignal(res));
          if (provider === "generic") provider = providerFromExtractor(info.extractor);
          title = info.title || "Direct Media Download";
          duration = info.duration;
          thumbnail = info.thumbnail;

          // Select smart best format
          if (type === 'audio') {
            matchedItag = ['audio-128', 'audio-192', 'audio-256', 'audio-320'].includes(String(quality))
              ? String(quality)
              : 'audio-320';
          } else {
            // Use yt-dlp's top available stream for "best"; otherwise honor the requested height.
            const availableFormats = info.formats.filter((f: any) => f.type === 'video');
            const targetHeight = parseInt(quality, 10);
            const chosen = Number.isFinite(targetHeight)
              ? availableFormats.find((f: any) => (f.resRank || 0) <= targetHeight) || availableFormats[availableFormats.length - 1]
              : availableFormats[0];
            matchedItag = chosen ? chosen.itag : 'best';
          }
        } catch (err: any) {
          if (isAbortError(err)) return;
          if (err?.status === 429) throw err;
          log.warn("DIRECT_QUEUE", `Direct metadata analysis failed for ${url}: ${err.message}. Falling back to universal adaptive stream.`);
          matchedItag = type === 'audio' ? 'bestaudio' : 'best';
        }
      }

      const jobId = crypto.randomUUID();
      const isAudio = type === 'audio' || (type !== 'video' && isAudioFormatToken(matchedItag));
      const ext = isAudio ? "mp3" : "mp4";
      const fileName = `${jobId}.${ext}`;
      const filePath = path.join(DOWNLOADS_DIR, fileName);

      const newJob: DownloadJob = {
        jobId,
        stage: 'queued', createdAt: Date.now(), updatedAt: Date.now(), targetContainer: ext,
        url,
        itag: matchedItag,
        provider,
        progress: 0,
        speed: "0 MB/s",
        eta: "Starting...",
        status: "queued",
        fileSize: "0 MB",
        bytesDownloaded: "0 MB",
        title,
        thumbnail,
        type: isAudio ? "audio" : "video",
        filenameTemplate,
        filenameQuality: String(quality).slice(0, 32),
        embedMetadata: req.body.embedMetadata !== false,
        filePath,
        fileName,
        mimeType: isAudio ? "audio/mpeg" : "video/mp4",
      };

      const duplicate = duplicateDownload(newJob, req.body.allowDuplicate);
      if (duplicate) return res.json({ jobId: duplicate.jobId, duplicate: true, job: publicDownloadRecord(duplicate), status: duplicate.status, queuePosition: duplicate.queuePosition, title: duplicate.title });
      if (jobQueue.size >= 500) return res.status(429).json({ error: 'The queue is full. Clear finished downloads before adding more.' });
      jobQueue.set(jobId, newJob);
      enqueueDownloadJob(jobId);
      if (req.body.background === true) desktop?.transfersChanged();
      persistDownloadQueue(true); await downloadJournal.flush();

      return res.json({
        success: true,
        jobId,
        title,
        thumbnail,
        provider,
        duration,
        format: { itag: matchedItag, quality: `${matchedItag} ${ext.toUpperCase()}`, type: isAudio ? 'audio' : 'video' },
        status: newJob.status,
        queuePosition: newJob.queuePosition,
        job: publicDownloadRecord(newJob)
      });
    } catch (err: any) {
      const status = err?.status === 400 || err?.status === 429 ? err.status : 500;
      if (status === 500) log.error("DIRECT_QUEUE", "Direct queue error", err);
      const message = publicErrorMessage(err, "The download could not be queued. Retry in a moment.");
      if (!res.destroyed) res.status(status).json({ error: message });
      else if (req.body.background === true) desktop?.notify('Download not started', message);
    }
  });

  // Direct In-Browser Media Stream Pipe (Zero Server-Disk Retention Stream)
  let activeStreams = 0;
  app.get("/api/stream", async (req, res) => {
    const itag = typeof req.query.itag === 'string' && req.query.itag.length <= 256 ? req.query.itag : "best";
    const type = req.query.type === 'audio' ? 'audio' : 'video';
    if (typeof req.query.url !== 'string' || !req.query.url) return res.status(400).json({ error: "Target URL is required" });
    if (activeStreams >= 3) return res.status(429).json({ error: "Too many live streams are running. Retry in a moment." });
    activeStreams++;
    let released = false;
    const release = () => { if (!released) { released = true; activeStreams--; } };
    res.once('close', release);
    try {
      const { url: targetUrl } = await prepareMediaUrl(req.query.url);
      if (res.writableEnded || res.destroyed) return release();

      const isAudio = type === 'audio' || isAudioFormatToken(itag);
      // Streaming to stdout cannot merge separate video and audio tracks, so prefer single-file formats.
      const formatArg = isAudio ? 'bestaudio[ext=m4a]/bestaudio/best' : (/^yt:(video|raw):/.test(itag) ? getYtDlpFormatArg(itag, 'video') : 'best[vcodec!=none][acodec!=none]/best');
      const run = await prepareEngineRun(targetUrl);
      if (res.writableEnded || res.destroyed) { await run.release(false); return release(); }
      const args = ["--no-playlist", "--playlist-items", "1", "--no-warnings", "--no-part", ...run.args, "-f", formatArg, "-o", "-", "--", targetUrl];
      const child = spawnTool(YT_DLP_PATH, args);
      let stderr = '';
      let sentBytes = 0;
      // yt-dlp writes progress to stderr when streaming; it must be drained or the pipe fills and stalls.
      child.stderr!.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-8000); });
      child.stdout!.once('data', (start: Buffer) => {
        if (res.headersSent) return;
        // The site decides the file type, so name the file after what actually arrives.
        const { extension, mime } = detectMediaFile(start, isAudio);
        res.status(200);
        res.header("Content-Disposition", `attachment; filename="stream_${Date.now()}.${extension}"`);
        res.header("Content-Type", mime);
        res.header("Cache-Control", "no-store");
      });
      child.stdout!.on('data', (chunk: Buffer) => { sentBytes += chunk.length; });
      // End the response ourselves so a failure before the first byte can still return an error.
      child.stdout!.pipe(res, { end: false });
      res.once('close', () => void stopProcessTree(child));
      child.on("error", (err) => {
        log.error("STREAM", "Stream child error", err);
        void run.release(false);
        if (!res.headersSent) res.status(500).json({ error: classifyMediaError(err).message });
      });
      child.on("close", (code) => {
        void run.release(code === 0);
        if (res.destroyed) return;
        // Cut the connection on a failure midway, so the browser reports a broken download instead of saving half a file.
        if (sentBytes > 0 || res.headersSent) { if (code === 0) res.end(); else res.destroy(); return; }
        const classified = code === 0 ? { message: 'The source returned no media data.', category: 'UNKNOWN' }
          : !isAudio && /requested format is not available/i.test(stderr)
            ? { message: 'This media has no single file with both picture and sound, so it cannot be streamed directly. Add it to the downloads instead, and Pullio joins the two parts.', category: 'FORMAT_UNAVAILABLE' }
            : classifyMediaError(stderr, detectProviderFromUrl(targetUrl));
        res.status(502).json({ error: classified.message, category: classified.category });
      });
    } catch (err: any) {
      release();
      if (err?.status !== 400) log.error("STREAM", "Stream error", err);
      if (!res.headersSent) res.status(err?.status === 400 ? 400 : 500).json({ error: publicErrorMessage(err, "The stream could not be started. Retry in a moment.") });
    }
  });

  // Serve completed downloaded files
  app.get(["/api/files/:jobId", "/api/download/:jobId"], async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).send("Invalid job ID format.");
    }

    const job = jobQueue.get(jobId);
    if (!job || job.status !== "completed" || !job.filePath || !await touchFile(job.filePath)) {
      return res.status(404).send("File not found or still downloading.");
    }

    const actualExt = job.filePath ? path.extname(job.filePath).replace('.', '').toLowerCase() : (job.type === "audio" ? "mp3" : "mp4");
    res.attachment(job.outputFileName || makeDownloadFileName(job, actualExt));
    res.header("Content-Type", job.mimeType || "application/octet-stream");
    res.header("X-Content-Type-Options", "nosniff");
    res.setHeader('Cache-Control', 'no-store');
    sendMediaFile(res, job.filePath);
  });

  // Serve high-resolution thumbnail proxy download with SSRF and size safeguards
  let activeThumbnails = 0;
  app.get("/api/thumbnail", (req, res) => {
    const targetUrl = req.query.url as string;
    const title = (req.query.title as string) || "thumbnail";
    if (!targetUrl || !targetUrl.startsWith("http")) {
      return res.status(400).send("Valid thumbnail URL required");
    }

    const check = isValidMediaUrl(targetUrl);
    if (!check.valid) {
      return res.status(400).send(check.error);
    }

    if (activeThumbnails >= 6) return res.status(429).send("Other images are being saved. Retry in a moment.");
    activeThumbnails++;
    res.once('close', () => { activeThumbnails--; });

    // Sanitize title to prevent HTTP header CRLF injection
    const safeTitle = String(title).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);

    try {
      const parsed = new URL(targetUrl);
      const client = parsed.protocol === 'https:' ? https : http;
      const maxBytes = 10 * 1024 * 1024;

      // publicOnlyLookup refuses hosts that resolve to private addresses (DNS-based SSRF).
      const proxyReq = client.get(targetUrl, { lookup: publicOnlyLookup, headers: { 'User-Agent': 'Mozilla/5.0 Pullio thumbnail fetcher', Accept: 'image/*' } }, (imgRes) => {
        const contentType = String(imgRes.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const contentLength = parseInt(String(imgRes.headers['content-length'] || '0'), 10);
        const reject = (status: number, message: string) => { imgRes.resume(); if (!res.headersSent) res.status(status).send(message); };
        if (imgRes.statusCode !== 200) return reject(502, "Failed to retrieve remote thumbnail");
        if (!/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(contentType)) return reject(400, "Remote resource is not an image");
        if (contentLength > maxBytes) return reject(400, "Thumbnail image exceeds maximum size limit (10MB)");

        const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp' }[contentType] || 'jpg';
        res.header("Content-Disposition", `attachment; filename="${safeTitle || 'thumbnail'}_thumb.${extension}"`);
        res.header("Content-Type", contentType);
        res.header("X-Content-Type-Options", "nosniff");
        res.header("Cache-Control", "no-store");

        let received = 0;
        imgRes.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > maxBytes) { imgRes.destroy(); res.destroy(); }
        });
        imgRes.pipe(res);
      });

      proxyReq.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EPRIVATEADDR') {
          if (!res.headersSent) res.status(400).send("Access to private or local network hosts is restricted.");
          return;
        }
        log.error("THUMB", "Thumbnail proxy fetch error", err);
        if (!res.headersSent) res.status(502).send("Failed to retrieve thumbnail");
      });
      res.once('close', () => proxyReq.destroy());

      proxyReq.setTimeout(10000, () => {
        proxyReq.destroy();
        if (!res.headersSent) res.status(504).send("Thumbnail fetch timed out");
      });
    } catch {
      res.status(400).send("Invalid thumbnail request");
    }
  });

  // Get job status via HTTP polling fallback
  app.get("/api/jobs/:jobId", (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).json({ error: "Invalid job ID format" });
    }
    const job = jobQueue.get(jobId);
    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }
    return res.json(publicDownloadRecord(job));
  });

  app.post("/api/jobs/:jobId/pause", async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(400).json({ error: "Invalid job ID format" });
    const job = jobQueue.get(jobId);
    if (!job) return res.status(404).json({ error: "Job not found" });
    if (job.status !== 'queued' && job.status !== 'downloading') {
      return res.status(409).json({ error: 'Only active or queued downloads can be paused.' });
    }

    removePendingDownloadJob(jobId);
    job.status = "paused";
    job.stage = 'paused';
    job.queuePosition = undefined;
    job.speed = "Paused";
    job.eta = "Waiting to resume";
    broadcastJobUpdate(jobId, true);
    await stopDownloadProcess(jobId);
    await activeDownloadWorkers.get(jobId);
    persistDownloadQueue(true); await downloadJournal.flush();
    return res.json({ jobId, status: job.status, job: publicDownloadRecord(job), queue: getPendingDownloadQueueSnapshot() });
  });

  app.post("/api/jobs/:jobId/resume", async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(400).json({ error: "Invalid job ID format" });
    const job = jobQueue.get(jobId);
    if (!job) return res.status(404).json({ error: "Job not found" });
    if (job.status !== "paused") return res.status(409).json({ error: "This job is not paused." });
    if (activeChildProcesses.has(jobId) || activeDownloadSlots.has(jobId)) return res.status(409).json({ error: 'This download is still pausing. Retry in a moment.' });

    job.status = "queued";
    job.stage = 'queued'; job.error = undefined;
    job.speed = "0 MB/s";
    job.eta = "Waiting in queue";
    enqueueDownloadJob(jobId);
    broadcastJobUpdate(jobId, true);
    persistDownloadQueue(true); await downloadJournal.flush();
    return res.json({ jobId, status: job.status, job: publicDownloadRecord(job), queuePosition: job.queuePosition, queue: getPendingDownloadQueueSnapshot() });
  });

  app.post("/api/jobs/:jobId/reorder", async (req, res) => {
    const { jobId } = req.params;
    const direction = req.body?.direction;
    if (!isValidJobId(jobId)) return res.status(400).json({ error: "Invalid job ID format" });
    if (direction !== "up" && direction !== "down") {
      return res.status(400).json({ error: "Direction must be up or down." });
    }
    const job = jobQueue.get(jobId);
    if (!job) return res.status(404).json({ error: "Job not found" });
    if (job.status !== "queued" || !pendingDownloadJobIds.has(jobId)) {
      return res.status(409).json({ error: "Only jobs waiting in the queue can be reordered." });
    }

    const currentIndex = pendingDownloadQueue.indexOf(jobId);
    const targetIndex = currentIndex + (direction === "up" ? -1 : 1);
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= pendingDownloadQueue.length) {
      return res.status(409).json({ error: "This job is already at the end of the waiting queue." });
    }

    [pendingDownloadQueue[currentIndex], pendingDownloadQueue[targetIndex]] = [pendingDownloadQueue[targetIndex], pendingDownloadQueue[currentIndex]];
    refreshPendingDownloadQueuePositions();
    await downloadJournal.flush();
    return res.json({ jobId, queuePosition: job.queuePosition, queue: getPendingDownloadQueueSnapshot() });
  });

  // Re-enqueue/retry a failed job with adaptive recovery
  app.post("/api/jobs/:jobId/retry", async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).json({ error: "Invalid job ID format" });
    }

    const job = jobQueue.get(jobId);
    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }
    if (job.status !== 'failed') {
      return res.status(409).json({ error: 'Only failed downloads can be retried. Resume paused downloads or create another copy of completed files.' });
    }

    job.status = "queued";
    job.stage = 'queued';
    job.speed = "0 MB/s";
    job.eta = "Re-queueing...";
    job.error = undefined;
    job.retryCount = (job.retryCount || 0) + 1;

    enqueueDownloadJob(jobId);
    broadcastJobUpdate(jobId, true);
    log.info("QUEUE", `Manual retry triggered for job ${jobId} (Attempt ${job.retryCount + 1})`);
    persistDownloadQueue(true); await downloadJournal.flush();

    return res.json({ jobId, status: job.status, job: publicDownloadRecord(job), queuePosition: job.queuePosition, message: "Job re-queued successfully" });
  });

  // Cancel running job or clear from server memory
  app.delete("/api/jobs/:jobId", async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).json({ error: "Invalid job ID format" });
    }

    removePendingDownloadJob(jobId);
    jobQueue.delete(jobId);
    await stopDownloadProcess(jobId);
    await activeDownloadWorkers.get(jobId);
    lastBroadcastTime.delete(jobId);
    wsSubscriptions.delete(jobId);
    persistDownloadQueue(true); await Promise.all([downloadJournal.flush(), cleanJobFiles([jobId])]);

    return res.json({ success: true, message: "Job cancelled and purged from server" });
  });

  // Batch URLs analyzer endpoint
  app.post("/api/analyze-batch", async (req, res) => {
    const signal = clientSignal(res);
    try {
      const { urls } = req.body;
      if (!Array.isArray(urls) || urls.length === 0) {
        return res.status(400).json({ error: "urls array is required" });
      }
      const items = urls.slice(0, 8);
      const results: any[] = new Array(items.length);
      // Analyze up to three links at a time; one failing link never fails the whole batch.
      let next = 0;
      const worker = async () => {
        while (next < items.length && !signal.aborted) {
          const index = next++;
          const rawItem = items[index];
          try {
            const { url: itemUrl } = await prepareMediaUrl(rawItem);
            const info = await analyzeMedia(itemUrl, signal);
            const detected = detectProviderFromUrl(itemUrl);
            results[index] = {
              url: itemUrl,
              valid: true,
              provider: detected === 'generic' ? providerFromExtractor(info.extractor) : detected,
              title: info.title || "Untitled Media",
              thumbnail: info.thumbnail,
              author: info.author || "Creator",
              duration: info.duration
            };
          } catch (err: any) {
            if (isAbortError(err)) return;
            const classified = err?.status ? { message: err.message } : classifyMediaError(err);
            results[index] = { url: typeof rawItem === 'string' ? rawItem.slice(0, 2000) : '', error: classified.message, valid: false };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
      if (signal.aborted) return;
      return res.json({ items: results });
    } catch (err: any) {
      res.status(500).json({ error: publicErrorMessage(err, "The links could not be checked. Retry in a moment.") });
    }
  });

  // ─── COOKIE & AUTHENTICATION ENDPOINTS (Bilibili, YouTube, etc.) ────
  app.get("/api/cookies", (_req, res) => {
    return res.json(getCookiesSummary());
  });

  app.post("/api/cookies", (req, res) => {
    try {
      const { cookies, domain } = req.body || {};
      if (!cookies || typeof cookies !== "string" || !cookies.trim()) {
        return res.status(400).json({ error: "Cookie string or Netscape content is required" });
      }
      if (cookies.length > 1024 * 1024) return res.status(413).json({ error: "Cookie content is larger than 1 MB." });
      const targetDomain = domain === undefined || domain === '' ? ".bilibili.com" : domain;
      if (typeof targetDomain !== "string" || !COOKIE_DOMAIN_PATTERN.test(targetDomain)) {
        return res.status(400).json({ error: "Choose a valid cookie domain, such as .youtube.com." });
      }

      const formatted = parseRawCookieStringToNetscape(cookies.trim(), targetDomain.startsWith('.') ? targetDomain : `.${targetDomain}`);
      if (!cookieLines(formatted).length) {
        return res.status(400).json({ error: "No cookies were found. Paste Netscape cookies.txt content or name=value pairs." });
      }
      // Merge so saving one platform's session keeps the others.
      cookieStore.write(mergeCookieContent(cookieStore.read(), formatted));
      lastSanitizedMtime = 0;
      forgetAnalyses();
      log.info("AUTH", "Saved cookies.txt for platform authentication");

      return res.json({
        success: true,
        message: "Cookies configured successfully",
        ...getCookiesSummary(),
      });
    } catch (err: any) {
      log.error("AUTH", "Failed to save cookies", err);
      return res.status(500).json({ error: "The cookies could not be saved. Check that the server can write to its cookies file." });
    }
  });

  app.delete("/api/cookies", (req, res) => {
    forgetAnalyses();
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain : '';
      if (domain) {
        if (!COOKIE_DOMAIN_PATTERN.test(domain)) return res.status(400).json({ error: "Choose a valid cookie domain." });
        const removed = removeCookieDomain(domain);
        log.info("AUTH", `Removed ${removed} cookies for ${domain}`);
        return res.json({ success: true, message: `Removed cookies for ${domain.replace(/^\./, '')}`, removed, ...getCookiesSummary() });
      }
      cookieStore.remove();
      log.info("AUTH", "Cleared cookies.txt");
      return res.json({ success: true, message: "Cookies cleared", ...getCookiesSummary() });
    } catch (err: any) {
      log.error("AUTH", "Failed to clear cookies", err);
      return res.status(500).json({ error: "The cookies could not be removed. Check that the server can write to its cookies file." });
    }
  });

  // ─── CONVERTER API ENDPOINTS ─────────────────────────────────────────

  // File upload for single or batch media files
  app.post("/api/convert/upload", async (req, res) => {
    // Refuse early when the files would fill the disk, which would also break downloads and the saved queue.
    const free = await fs.promises.statfs(UPLOADS_DIR).then((stats) => stats.bavail * stats.bsize, () => Infinity);
    if ((Number(req.headers['content-length']) || 0) + MIN_FREE_BYTES > free) {
      res.setHeader('Connection', 'close');
      return res.status(507).json({ error: "The server does not have enough free disk space for this upload." });
    }
    mediaUpload.array("files", 20)(req, res, (err: any) => {
      if (err) {
        const partialFiles = Array.isArray((req as any).files) ? (req as any).files as Express.Multer.File[] : [];
        partialFiles.forEach((file) => {
          try { fs.unlinkSync(file.path); } catch {}
        });
        log.warn("UPLOAD", `Upload rejected: ${err.message}`);
        if (res.destroyed || res.headersSent) return;
        const message = err.code === 'LIMIT_FILE_SIZE' ? 'Each file can be up to 1 GB.' : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Upload up to 20 files at a time.'
          : err.code === 'ENOSPC' ? 'The server ran out of disk space.' : publicErrorMessage(err.code ? null : err, "The upload did not finish. Try again.");
        return res.status(err.code === 'ENOSPC' ? 507 : 400).json({ error: message });
      }

      try {
        const files = req.files as Express.Multer.File[];
        if (!files || files.length === 0) {
          return res.status(400).json({ error: "No files uploaded" });
        }

        const results = files.map((file) => {
          const uploadId = path.basename(file.filename).split("_")[0];
          const ext = path.extname(file.originalname).slice(1).toLowerCase();
          const isAudio = file.mimetype.startsWith("audio/") || ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus'].includes(ext);
          const isVideo = file.mimetype.startsWith("video/") || ['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'gif'].includes(ext);

          uploadedFiles.set(uploadId, {
            path: file.path,
            originalName: file.originalname,
            size: file.size,
          });

          return {
            uploadId,
            originalName: file.originalname,
            size: file.size,
            sizeFormatted: formatBytes(file.size),
            ext,
            mediaType: isAudio ? "audio" : isVideo ? "video" : "unknown",
            mimeType: file.mimetype,
          };
        });

        return res.json({ success: true, files: results });
      } catch (err: any) {
        log.error("CONVERT", "Upload error", err);
        res.status(500).json({ error: publicErrorMessage(err, "The upload did not finish. Try again.") });
      }
    });
  });

  // Studio jobs use trusted server file references and the existing bounded conversion queue.
  app.post(['/api/audio/prepare', '/api/audio/cleanup-preview', '/api/audio/enhance'], (req, res) => {
    try {
      const isPreview = req.path !== '/api/audio/enhance';
      const isCleanupPreview = req.path === '/api/audio/cleanup-preview';
      const { source, jobId: requestedJobId, settings, format, quality, edit } = req.body || {};
      const jobId = requestedJobId || crypto.randomUUID();
      if (!isValidJobId(jobId)) return res.status(400).json({ error: 'Invalid audio job ID.' });
      if (conversionJobs.has(jobId)) return res.status(409).json({ error: 'This audio job already exists.' });
      const waitingStudioJobs = Array.from(conversionJobs.values()).filter((job) => job.studioPurpose && ['queued', 'converting'].includes(job.status));
      if (waitingStudioJobs.length >= 20) return res.status(429).json({ error: 'The audio queue is full. Wait for a job to finish and retry.' });
      const options = isPreview ? { format: 'wav' as const, quality: '16bit' } : validateAudioExport(format, quality);
      const enhancementSettings = isPreview && !isCleanupPreview ? undefined : validateAudioEnhancement(settings);
      const audioEdit = isPreview ? undefined : validateAudioEdit(edit);
      const fileInfo = resolveAudioStudioSource(source);
      const job: ConversionJob = {
        jobId, uploadId: '', inputPath: fileInfo.path,
        originalName: fileInfo.originalName, originalSize: fileInfo.size,
        targetFormat: options.format, exportQuality: options.quality,
        studioPurpose: isCleanupPreview ? 'cleanup-preview' : isPreview ? 'preview' : 'enhancement', enhancementSettings, audioEdit,
        status: 'queued', progress: 0, createdAt: Date.now(), eta: 'Waiting in queue',
      };
      conversionJobs.set(jobId, job);
      enqueueConversionJob(jobId);
      res.status(202).json({ jobId, status: job.status });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Could not start audio processing.' });
    }
  });

  app.get('/api/audio/waveform/:jobId', async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(400).json({ error: 'Invalid audio job ID.' });
    const job = conversionJobs.get(jobId);
    if (!job || job.studioPurpose !== 'preview' || job.status !== 'completed' || !job.outputPath) return res.status(404).json({ error: 'Prepare the source again to load its waveform.' });
    res.setHeader('Cache-Control', 'no-store');
    try {
      let waveform = studioWaveforms.get(job);
      if (!waveform) {
        waveform = readAudioWaveform(job.outputPath);
        studioWaveforms.set(job, waveform);
      }
      const data = await waveform;
      if (conversionJobs.get(jobId) !== job) return res.status(404).json({ error: 'This preview has expired.' });
      res.json(data);
    } catch {
      studioWaveforms.delete(job);
      res.status(422).json({ error: 'Waveform unavailable. You can still trim using the time controls.' });
    }
  });

  app.get('/api/audio/preview/:jobId', async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(400).json({ error: 'Invalid audio job ID.' });
    const job = conversionJobs.get(jobId);
    if (!job || !['preview', 'cleanup-preview'].includes(job.studioPurpose || '') || job.status !== 'completed' || !job.outputPath || !await touchFile(job.outputPath)) {
      return res.status(404).json({ error: 'Audio preview is unavailable. Prepare the source again.' });
    }
    // Keep the source too, so an export still works after a long editing session.
    void touchFile(job.inputPath);
    res.type('audio/wav');
    res.setHeader('Cache-Control', 'no-store');
    sendMediaFile(res, job.outputPath);
  });

  // Start conversion for batch or single items
  app.post("/api/convert/process", (req, res) => {
    try {
      const { items } = req.body;
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "Items array is required" });
      }
      if (items.length > 20) {
        return res.status(400).json({ error: "A conversion request can contain at most 20 files." });
      }
      if (pendingConversionQueue.length + items.length > MAX_WAITING_CONVERSIONS) {
        return res.status(429).json({ error: "Too many conversions are waiting. Let some finish, then try again." });
      }

      const allowedFormats = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'gif', 'mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus']);
      const allowedBitrates = new Set(['320k', '256k', '192k', '128k']);
      const allowedResolutions = new Set(['original', '4320p', '2160p', '1440p', '1080p', '720p', '480p', '360p']);
      const allowedPresets = new Set([...allowedBitrates, ...allowedResolutions, 'lossless']);
      const resolvedItems: Array<{
        item: any;
        fileInfo: { path: string; originalName: string; size: number };
        jobId: string;
        targetFormat: string;
      }> = [];
      const requestedJobIds = new Set<string>();

      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return res.status(400).json({ error: "Each conversion item must be an object." });
        }
        const uploadId = item.uploadId;
        if (!isValidUploadId(uploadId)) {
          return res.status(400).json({ error: "A valid upload ID is required for every conversion item." });
        }

        const targetFormat = typeof item.targetFormat === 'string' ? item.targetFormat.toLowerCase() : '';
        if (!allowedFormats.has(targetFormat)) {
          return res.status(400).json({ error: `Unsupported output format: ${targetFormat || 'empty'}.` });
        }
        if (item.audioBitrate !== undefined && !allowedBitrates.has(item.audioBitrate)) {
          return res.status(400).json({ error: "Unsupported audio bitrate." });
        }
        if (item.qualityPreset !== undefined && !allowedPresets.has(item.qualityPreset)) {
          return res.status(400).json({ error: "Unsupported conversion quality preset." });
        }
        if (item.videoResolution !== undefined && !allowedResolutions.has(item.videoResolution)) {
          return res.status(400).json({ error: "Unsupported video resolution." });
        }
        if (item.videoMode !== undefined && item.videoMode !== 'fast' && item.videoMode !== 'small') {
          return res.status(400).json({ error: "Unsupported video mode." });
        }

        let fileInfo = uploadedFiles.get(uploadId);

        // Fallback: search uploads folder if not found in memory
        if (!fileInfo) {
          try {
            const uFiles = fs.readdirSync(UPLOADS_DIR);
            const found = uFiles.find((f) => f.startsWith(`${uploadId}_`));
            if (found) {
              const p = path.resolve(UPLOADS_DIR, found);
              if (!p.startsWith(`${path.resolve(UPLOADS_DIR)}${path.sep}`)) {
                return res.status(400).json({ error: "Invalid uploaded file path." });
              }
              const stats = fs.statSync(p);
              fileInfo = {
                path: p,
                originalName: found.replace(`${uploadId}_`, ""),
                size: stats.size,
              };
              uploadedFiles.set(uploadId, fileInfo);
            }
          } catch {}
        }

        if (!fileInfo) {
          return res.status(404).json({ error: "One or more uploaded files could not be found. Upload the files again and retry." });
        }
        const uploadsRoot = `${path.resolve(UPLOADS_DIR)}${path.sep}`;
        const inputPath = path.resolve(fileInfo.path);
        if (!inputPath.startsWith(uploadsRoot) || !fs.existsSync(inputPath)) {
          return res.status(400).json({ error: "Invalid uploaded file path." });
        }
        fileInfo.path = inputPath;

        const jobId = item.jobId || crypto.randomUUID();
        if (!isValidJobId(jobId)) {
          return res.status(400).json({ error: "Invalid conversion job ID." });
        }
        const existingJob = conversionJobs.get(jobId);
        if (requestedJobIds.has(jobId) || (existingJob && existingJob.status !== 'failed')) {
          return res.status(409).json({ error: "A conversion job with this ID already exists." });
        }
        requestedJobIds.add(jobId);
        resolvedItems.push({ item, fileInfo, jobId, targetFormat });
      }

      const createdJobs: any[] = [];
      for (const { item, fileInfo, jobId, targetFormat } of resolvedItems) {
        const previousJob = conversionJobs.get(jobId);
        if (previousJob?.outputPath && fs.existsSync(previousJob.outputPath)) {
          try { fs.unlinkSync(previousJob.outputPath); } catch {}
        }

        const convJob: ConversionJob = {
          jobId,
          uploadId: item.uploadId,
          inputPath: fileInfo.path,
          originalName: fileInfo.originalName,
          originalSize: fileInfo.size,
          targetFormat,
          qualityPreset: item.qualityPreset || item.audioBitrate || "320k",
          videoResolution: item.videoResolution || "original",
          videoMode: item.videoMode || "small",
          audioBitrate: allowedBitrates.has(item.audioBitrate)
            ? item.audioBitrate
            : allowedBitrates.has(item.qualityPreset) ? item.qualityPreset : "320k",
          status: "queued",
          progress: 0,
          speed: "0x",
          eta: "Queueing...",
          createdAt: Date.now(),
        };

        conversionJobs.set(jobId, convJob);
        enqueueConversionJob(jobId);

        createdJobs.push({
          jobId,
          uploadId: item.uploadId,
          originalName: convJob.originalName,
          targetFormat: convJob.targetFormat,
          status: "queued",
          fileIndex: createdJobs.length,
        });
      }

      if (createdJobs.length === 0) {
        return res.status(404).json({ error: "Could not find uploaded files on server to process" });
      }

      return res.json({ success: true, jobs: createdJobs });
    } catch (err: any) {
      log.error("CONVERT", "Process error", err);
      res.status(500).json({ error: publicErrorMessage(err, "The conversion could not be started. Try again.") });
    }
  });

  // Query conversion job status
  app.get("/api/convert/status/:jobId", (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).json({ error: "Invalid job ID format" });
    }

    const job = conversionJobs.get(jobId);
    if (!job) {
      return res.status(404).json({ error: "Conversion job not found" });
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, job: publicConversionJob(job) });
  });

  // Download converted file
  app.get("/api/convert/download/:jobId", async (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).send("Invalid job ID format");
    }

    const job = conversionJobs.get(jobId);
    if (!job || job.status !== "completed" || !job.outputPath || !await touchFile(job.outputPath)) {
      return res.status(404).send("Converted file not found or still processing");
    }

    const ext = job.targetFormat.toLowerCase();
    const mimeTypes: Record<string, string> = {
      mp4: "video/mp4",
      mkv: "video/x-matroska",
      webm: "video/webm",
      mov: "video/quicktime",
      avi: "video/x-msvideo",
      flv: "video/x-flv",
      wmv: "video/x-ms-wmv",
      gif: "image/gif",
      mp3: "audio/mpeg",
      wav: "audio/wav",
      flac: "audio/flac",
      aac: "audio/aac",
      m4a: "audio/mp4",
      ogg: "audio/ogg",
      opus: "audio/opus",
    };

    res.attachment(job.outputFileName || `${jobId}.${ext}`);
    res.header("Content-Type", mimeTypes[ext] || "application/octet-stream");
    res.header("X-Content-Type-Options", "nosniff");
    res.setHeader('Cache-Control', 'no-store');
    sendMediaFile(res, job.outputPath);
  });

  // Cancel conversion job or delete files
  app.delete("/api/convert/:jobId", (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      return res.status(400).json({ error: "Invalid job ID format" });
    }

    const job = conversionJobs.get(jobId);
    const requestedUploadId = typeof req.query.uploadId === 'string' ? req.query.uploadId : '';
    const uploadId = isValidUploadId(requestedUploadId) ? requestedUploadId : job?.uploadId;
    const outputPath = job?.outputPath;
    if (job) job.status = "cancelled";

    pendingConversionJobIds.delete(jobId);
    for (let index = pendingConversionQueue.length - 1; index >= 0; index--) {
      if (pendingConversionQueue[index] === jobId) pendingConversionQueue.splice(index, 1);
    }

    const child = activeConversionProcesses.get(jobId);
    conversionJobs.delete(jobId);
    const cleanupFiles = () => {
      if (outputPath && fs.existsSync(outputPath)) {
        try { fs.unlinkSync(outputPath); } catch {}
      }
      if (!uploadId || Array.from(conversionJobs.values()).some((activeJob) => activeJob.uploadId === uploadId)) return;
      const uploaded = uploadedFiles.get(uploadId);
      if (!uploaded) return;
      uploadedFiles.delete(uploadId);
      const uploadsRoot = `${path.resolve(UPLOADS_DIR)}${path.sep}`;
      const inputPath = path.resolve(uploaded.path);
      if (inputPath.startsWith(uploadsRoot) && fs.existsSync(inputPath)) {
        try { fs.unlinkSync(inputPath); } catch {}
      }
    };

    if (child) {
      void stopProcessTree(child).then(cleanupFiles);
    } else {
      cleanupFiles();
    }

    return res.json({ success: true, message: "Conversion job cancelled and removed" });
  });

  app.use("/api", (_req, res) => { res.status(404).json({ error: "This API address does not exist." }); });

  // Vite middleware for development
  if (isDevelopment) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        watch: {
          ignored: [
            '**/cookies.txt',
            '**/cookies*.txt',
            '**/*.txt',
            '**/downloads/**',
            '**/downloads/*',
            '**/uploads/**',
            '**/converted/**',
            '**/pullio-data/**',
            '**/scratch/**',
            '**/*.log'
          ]
        }
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    if (!client.ready) log.warn("CLIENT", 'dist/client is missing. Run "npm run build" to serve the web app.');
    app.use((req, res, next) => client.fallback(req, res, next));
  }

  // Last error handler: details go to the log, never to the response.
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) log.error("HTTP", `${req.method} request failed`, err);
    const message = err?.type === 'entity.parse.failed' ? 'The request body is not valid JSON.'
      : err?.type === 'entity.too.large' ? 'The request is too large.'
      : status < 500 ? 'The request is not valid.' : 'Something went wrong on the server. Try again.';
    if (req.path.startsWith('/api')) res.status(status).json({ error: message });
    else res.status(status).type('text/plain').send(message);
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Stop the other program, or set PORT to a free port.`);
    else if (error.code === 'EACCES') console.error(`Pullio is not allowed to use port ${PORT}. Set PORT to a number above 1024.`);
    else console.error(`The server could not start: ${error.message}`);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    const { port } = server.address() as { port: number };
    console.log(`Server running on http://${HOST}:${port}`);
    desktop?.ready(port); reportActivity();
    tryProcessNextJob();
  });
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Never hang on exit: the queue is saved first, and everything after that has a time limit.
    setTimeout(() => process.exit(0), 10_000).unref();
    persistDownloadQueue(true); await downloadJournal.flush();
    pendingConversionQueue.length = 0;
    await stopAllProcesses();
    await Promise.allSettled(activeDownloadWorkers.values());
    await Promise.all([downloadJournal.flush(), savedAnalyses.clear(), savedFiles?.flush(), desktop?.flush()]);
    egressProxy.stop(); server.close(); wss.close(); removeToolFolder(); process.exit(0);
  };
  stopServer = () => void shutdown();
  // SIGHUP also covers closing the console window on Windows.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => void shutdown());
}

/** Mark a file as recently used so the cleanup keeps it. False when it no longer exists. */
async function touchFile(file: string): Promise<boolean> {
  try { const now = new Date(); await fs.promises.utimes(file, now, now); return true; } catch { return fs.promises.access(file).then(() => true, () => false); }
}

/** Send a stored media file with range support, so audio can be scrubbed and downloads resumed. */
function sendMediaFile(res: express.Response, file: string) {
  res.sendFile(file, { dotfiles: 'allow' }, (error) => {
    if (error && !res.headersSent) { res.removeHeader('Content-Disposition'); res.status(404).type('text/plain').send("The file is no longer available."); }
  });
}

// Shared job failure helper — safe to call from inside callbacks
function failJob(jobId: string, reason: string) {
  const job = jobQueue.get(jobId);
  if (!job || job.status === "completed" || job.status === "failed" || job.status === 'paused') return;
  job.status = "failed";
  job.stage = 'failed';
  job.queuePosition = undefined;
  job.error = reason;
  activeChildProcesses.delete(jobId);
  broadcastJobUpdate(jobId, true);
  // The page announces this itself. Without a window, someone else has to.
  if (!openPages() && desktop?.wantsNotices()) desktop.notify('Download failed', `${job.title || 'A transfer'}: ${reason}`);
  log.warn("QUEUE", `Job ${jobId} failed: ${reason}`);
}

// Concurrency queue to prevent YouTube bot detection from concurrent requests
let maxConcurrentDownloads = 2;
let activeDownloadsCount = 0;
const pendingDownloadQueue: string[] = [];
const pendingDownloadJobIds = new Set<string>();
const activeDownloadSlots = new Set<string>();
const activeDownloadWorkers = new Map<string, Promise<void>>();

function setMaxConcurrentDownloads(limit: number) {
  maxConcurrentDownloads = limit;
  persistDownloadQueue(true);
  log.info("QUEUE", `Maximum concurrent downloads set to ${limit}`);
  tryProcessNextJob();
}

function getPendingDownloadQueueSnapshot() {
  return pendingDownloadQueue.map((jobId, index) => ({ jobId, queuePosition: index + 1 }));
}

const movedJobs = new Set<string>();
let positionTimer: ReturnType<typeof setTimeout> | undefined;

/** Renumber the waiting jobs at once, but tell clients only about changes and only once per burst. */
function refreshPendingDownloadQueuePositions() {
  pendingDownloadQueue.forEach((jobId, index) => {
    const job = jobQueue.get(jobId);
    if (!job || job.status !== "queued" || job.queuePosition === index + 1) return;
    job.queuePosition = index + 1;
    movedJobs.add(jobId);
  });
  if (!movedJobs.size || positionTimer) return;
  positionTimer = setTimeout(() => {
    positionTimer = undefined;
    const changed = [...movedJobs]; movedJobs.clear();
    for (const jobId of changed) if (jobQueue.get(jobId)?.status === 'queued') broadcastJobUpdate(jobId, true);
  }, 50);
}

function removePendingDownloadJob(jobId: string) {
  const index = pendingDownloadQueue.indexOf(jobId);
  if (index >= 0) pendingDownloadQueue.splice(index, 1);
  pendingDownloadJobIds.delete(jobId);
  if (index >= 0) refreshPendingDownloadQueuePositions();
}

function enqueueDownloadJob(jobId: string) {
  if (activeDownloadSlots.has(jobId) || pendingDownloadJobIds.has(jobId)) return;
  const job = jobQueue.get(jobId);
  if (!job || job.status === "paused") return;
  pendingDownloadQueue.push(jobId);
  pendingDownloadJobIds.add(jobId);
  refreshPendingDownloadQueuePositions();
  tryProcessNextJob();
}

function tryProcessNextJob() {
  // Hold queued jobs while the engine binary is being replaced; the update handler restarts the queue.
  if (shuttingDown || mediaEngine.isUpdating) return;
  while (activeDownloadsCount < maxConcurrentDownloads && pendingDownloadQueue.length > 0) {
    const jobId = pendingDownloadQueue.shift();
    if (!jobId) continue;
    pendingDownloadJobIds.delete(jobId);
    if (jobQueue.get(jobId)?.status !== 'queued') continue;
    if (activeDownloadSlots.has(jobId)) continue;
    activeDownloadSlots.add(jobId);
    activeDownloadsCount++;
    refreshPendingDownloadQueuePositions();
    const worker = processDownloadJob(jobId).catch((err) => {
      log.error("QUEUE", `Unhandled worker error for job ${jobId}`, err);
      failJob(jobId, `Worker exception: ${err?.message || 'Unknown error'}`);
      releaseDownloadSlot(jobId);
    }).finally(() => { if (activeDownloadWorkers.get(jobId) === worker) activeDownloadWorkers.delete(jobId); });
    activeDownloadWorkers.set(jobId, worker);
  }
}

function releaseDownloadSlot(jobId: string) {
  if (!activeDownloadSlots.delete(jobId)) return;
  activeDownloadsCount = Math.max(0, activeDownloadsCount - 1);
  tryProcessNextJob();
}

/** Titles the clients use before the real one is known (batch links, direct downloads, recovery). */
function isPlaceholderTitle(title: string | undefined): boolean {
  const value = String(title || '').trim();
  return !value || /^(?:Batch \w+ Item|Media Download|Direct Media Download|Recovered download|Downloaded media)$/i.test(value);
}

// Download workers preserve partial files and report explicit processing stages.
async function processDownloadJob(jobId: string) {
  const job = jobQueue.get(jobId);
  if (!job || job.status !== 'queued') { releaseDownloadSlot(jobId); return; }
  job.status = 'downloading'; job.queuePosition = undefined;
  let run: EngineRun = { args: [], release: async () => {} };
  let saved: SavedAnalysis | null = null;
  try {
    const demo = isDemoUrl(job.url);
    if (!demo) run = await prepareEngineRun(job.url);
    if (jobQueue.get(jobId) !== job || job.status !== 'downloading' || shuttingDown) return;
    const download = (infoFile: string | null) => runDownloadWorker(job, {
      infoFile,
      directory: DOWNLOADS_DIR, executable: YT_DLP_PATH, format: job.type === 'video' && job.targetContainer === 'mp4' ? preferMp4Audio(getYtDlpFormatArg(job.itag, job.type)) : getYtDlpFormatArg(job.itag, job.type),
      runtimeArgs: run.args, ffmpeg: ffmpegPath || '', ffmpegDirectory: FFMPEG_DIR,
      demo, processes: activeChildProcesses,
      current: () => jobQueue.get(jobId) === job && job.status === 'downloading' && !shuttingDown,
      update: (force) => broadcastJobUpdate(jobId, force),
      stop: () => stopDownloadProcess(jobId),
      metadata: (meta) => {
        // Links queued without analysis carry placeholder titles; use the real ones for the
        // transfer card, history, and the saved file name.
        const title = typeof meta.title === 'string' ? meta.title.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 300) : '';
        const thumbnail = typeof meta.thumbnail === 'string' && /^https?:\/\//i.test(meta.thumbnail) ? meta.thumbnail.slice(0, 2000) : '';
        let changed = false;
        if (title && isPlaceholderTitle(job.title)) { job.title = title; changed = true; }
        if (thumbnail && !job.thumbnail) { job.thumbnail = thumbnail; changed = true; }
        if (changed) broadcastJobUpdate(jobId, true);
      },
      complete: (filePath, size) => {
        const extension = path.extname(filePath).toLowerCase();
        const mime: Record<string, string> = {
          '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.mov': 'video/quicktime',
          '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/opus',
          '.flac': 'audio/flac', '.aac': 'audio/aac', '.wav': 'audio/wav',
        };
        job.filePath = filePath; job.fileName = path.basename(filePath);
        job.outputFileName = makeDownloadFileName(job, extension);
        job.mimeType = mime[extension] || 'application/octet-stream';
        job.status = 'completed'; job.stage = 'completed'; job.progress = 100; job.stageProgress = 100;
        job.downloadedBytes = size; job.totalBytes = size;
        job.fileSize = formatBytes(job.downloadedBytes); job.bytesDownloaded = job.fileSize;
        job.speed = '0 MB/s'; job.eta = '00:00'; job.error = undefined; job.recoveryMessage = undefined;
        void saveToFolder(jobId, filePath, job.outputFileName).then(() => broadcastJobUpdate(jobId, true));
      },
    });
    saved = demo ? null : await savedAnalyses.open(job.url);
    if (jobQueue.get(jobId) !== job || job.status !== 'downloading' || shuttingDown) return;
    try {
      await download(saved?.file ?? null);
    } catch (error) {
      // The site can refuse addresses it gave out earlier. Look the link up again before calling it a failure.
      if (!saved || jobQueue.get(jobId) !== job || job.status !== 'downloading' || shuttingDown) throw error;
      log.warn("QUEUE", `Job ${jobId} could not use the saved analysis; looking the link up again. ${String((error as Error)?.message || '').trim().split(/\r?\n/).pop()?.slice(0, 200)}`);
      await savedAnalyses.forget(job.url);
      await run.release(false); run = await prepareEngineRun(job.url);
      if (jobQueue.get(jobId) !== job || job.status !== 'downloading' || shuttingDown) return;
      await download(null);
    }
  } catch (error) {
    if (jobQueue.get(jobId) !== job || job.status !== 'downloading' || shuttingDown) return;
    const reason = error instanceof Error ? error.message : 'The download could not finish.';
    const classified = classifyMediaError(reason, job.provider);
    // Cover-art/metadata embedding is optional: if it is what failed, keep the media and retry without it.
    if (job.embedMetadata !== false && /EmbedThumbnail|thumbnail|FFmpegMetadata|Postprocessing:/i.test(reason) && !/HTTP Error 4\d\d|Unable to download (video|webpage)/i.test(reason)) {
      job.embedMetadata = false;
      job.status = 'queued'; job.stage = 'queued'; job.eta = 'Retrying without cover art…';
      log.warn("QUEUE", `Job ${jobId} failed while embedding metadata; retrying without it.`);
      broadcastJobUpdate(jobId, true);
      setTimeout(() => { if (jobQueue.get(jobId) === job && job.status === 'queued') enqueueDownloadJob(jobId); }, 300);
      return;
    }
    // Some mirrors only reveal DRM once the download starts. Let yt-dlp choose another stream at the
    // same resolution (its height-capped selectors skip DRM formats) instead of failing the job.
    if (/DRM protected/i.test(reason) && String(job.itag).startsWith('yt:')) {
      const height = String(job.filenameQuality || '').match(/^(\d{3,4})p\b/)?.[1];
      job.itag = job.type === 'audio' ? 'bestaudio' : height ? `${height}p` : 'best';
      job.status = 'queued'; job.stage = 'queued'; job.eta = 'Trying another stream…';
      log.warn("QUEUE", `Job ${jobId} hit a DRM-protected stream; retrying with ${job.itag}.`);
      broadcastJobUpdate(jobId, true);
      setTimeout(() => { if (jobQueue.get(jobId) === job && job.status === 'queued') enqueueDownloadJob(jobId); }, 300);
      return;
    }
    if ((job.retryCount || 0) < 1 && classified.retryable) {
      job.retryCount = (job.retryCount || 0) + 1;
      job.status = 'queued'; job.stage = 'queued'; job.eta = 'Retrying the requested format…';
      broadcastJobUpdate(jobId, true);
      setTimeout(() => { if (jobQueue.get(jobId) === job && job.status === 'queued') enqueueDownloadJob(jobId); }, 800);
    } else failJob(jobId, reason.startsWith('This download stopped') ? reason : classified.message);
  } finally {
    await Promise.all([saved?.release(), run.release((job.status as string) === 'completed')]);
    releaseDownloadSlot(jobId);
    reportActivity();
  }
}

// Automatic 1-minute Storage Cleanup Worker
let sweeping = false;
const sweepTimer = setInterval(async () => {
  if (sweeping || shuttingDown) return;
  sweeping = true;
  try {
    await savedAnalyses.removeExpired();
    const now = Date.now();
    const expiryMs = 15 * 60 * 1000; // 15 minutes
    const activeConversions = Array.from(conversionJobs.values()).filter(
      (job) => job.status === 'queued' || job.status === 'converting'
    );
    const activeInputPaths = new Set(activeConversions.map((job) => path.resolve(job.inputPath)));

    // Clean downloads directory (each file is handled on its own so one failure cannot stop the sweep)
    for (const file of await fs.promises.readdir(DOWNLOADS_DIR).catch(() => [] as string[])) { try {
      const filePath = path.join(DOWNLOADS_DIR, file);
      const stats = await fs.promises.stat(filePath);
      if (activeInputPaths.has(path.resolve(filePath))) continue;
      if (!stats.isFile() || archiveInputs.has(filePath)) continue;
      const fileJobId = file.split('.')[0];
      const owner = jobQueue.get(fileJobId);
      if (owner && ['downloading', 'queued', 'paused'].includes(owner.status)) continue;
      if (now - stats.mtimeMs > 24 * 60 * 60_000) {
        await fs.promises.unlink(filePath);
        // The desktop app's own copy is in the person's folder and stays there; only the working copy goes.
        if (owner?.status === 'completed' && savedFiles?.find(owner.jobId)) {
          jobQueue.delete(owner.jobId); lastBroadcastTime.delete(owner.jobId); wsSubscriptions.delete(owner.jobId); persistDownloadQueue(true);
        } else if (owner?.status === 'completed') {
          owner.status = 'failed'; owner.stage = 'failed'; owner.error = 'The saved file expired after 24 hours. Retry to download it again.';
          owner.filePath = undefined; owner.fileName = undefined; broadcastJobUpdate(owner.jobId, true);
        }
      }
    } catch {} }

    // Clean uploads and converted directories
    const activeConversionIds = new Set(activeConversions.map((job) => job.jobId));
    const activeUploadIds = new Set(activeConversions.map((job) => job.uploadId));
    for (const targetDir of [UPLOADS_DIR, CONVERTED_DIR]) {
      for (const file of await fs.promises.readdir(targetDir).catch(() => [] as string[])) { try {
        const filePath = path.join(targetDir, file);
        const stats = await fs.promises.stat(filePath);
        if (now - stats.mtimeMs <= expiryMs) continue;
        // Leftover subtitle work folders (normally removed right after the download).
        if (stats.isDirectory()) {
          if (targetDir === CONVERTED_DIR && /^subtitle-[0-9a-f-]{36}$/.test(file)) await fs.promises.rm(filePath, { recursive: true, force: true });
          continue;
        }
        if (!stats.isFile() || activeInputPaths.has(path.resolve(filePath))) continue;

        const fileId = file.split("_")[0];
        if (targetDir === UPLOADS_DIR && activeUploadIds.has(fileId)) continue;
        if (targetDir === CONVERTED_DIR && activeConversionIds.has(fileId)) continue;

        await fs.promises.unlink(filePath).catch(() => {});
        if (targetDir === UPLOADS_DIR) {
          uploadedFiles.delete(fileId);
        } else {
          conversionJobs.delete(fileId);
          lastConvertBroadcastTime.delete(fileId);
        }
      } catch {} }
    }

    // Forget finished conversion records whose output no longer exists (failed jobs never had one).
    for (const [jobId, job] of conversionJobs) {
      if (['queued', 'converting'].includes(job.status)) continue;
      if (now - job.createdAt > expiryMs && (!job.outputPath || !fs.existsSync(job.outputPath))) {
        conversionJobs.delete(jobId);
        lastConvertBroadcastTime.delete(jobId);
      }
    }
  } catch (err) {
    console.error("Cleanup daemon encountered an error:", err);
  } finally {
    sweeping = false;
  }
}, 60 * 1000);
sweepTimer.unref();

startServer().catch((error) => {
  console.error(`Pullio could not start: ${error?.message || error}`);
  process.exit(1);
});

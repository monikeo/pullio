# Pullio — Universal Media Downloader & Transcoder Engine

A high-performance, self-hosted media extraction and transcoding platform built with TypeScript, Express, React 19, and Vite. Powered by native `yt-dlp` execution and bundled static `FFmpeg` binaries, Pullio allows seamless extraction, stream muxing, and batch conversion across all major video and social platforms without third-party web scraper subscriptions.

---

## Key Highlights

- **Audio Studio**: Choose **Enhance audio** on a local converter item, completed download, converted file, or history entry. Clean continuous noise with adaptive wavelet denoising, remove 50/60 Hz electrical hum, quiet pauses, repair clicks, and tame sibilance. Combine these with voice EQ, bass, clarity, and 0.5–2× speed with optional pitch preservation. Compare the original, then export MP3, WAV, FLAC, M4A, or OGG. Enhanced outputs remain in the converter queue. Server FFmpeg handles exports and cleanup previews using the original source and the existing two-worker conversion limit; closing the studio cancels unfinished processing.

- **Multi-Platform Support**: Built-in extractors and cascade bypass configurations for **YouTube** (Videos, Shorts, Playlists), **TikTok**, **Douyin (抖音)**, **Facebook** (Watch, Reels, Shares), **Instagram** (Reels, Posts, Stories), **Bilibili (哔哩哔哩)**, **Vimeo**, **Pinterest**, **XiaoHongShu (小红书)**, **X (Twitter)**, and **SoundCloud**.
- **Resilient Extraction**: Analysis retries once over IPv4 after network failures; transient download errors retry automatically; mirrored and DRM-protected streams are filtered out; and if a stream turns out to be protected at download time, Pullio retries another stream at the same resolution. Errors name the actual cause (sign-in needed, fresh cookies, rate limit, region lock, DRM) with the fix. Pullio does not bypass CAPTCHAs or platform verification.
- **True Resolution & Aspect-Ratio Preservation**: Intelligent dimension matching that preserves Full HD vertical portrait videos (1080x1920 Instagram Reels & YouTube Shorts) without unintended downscaling, alongside full 4K (2160p), 2K (1440p), 1080p60, 720p, 480p, and 360p stream muxing.
- **FFmpeg Transcoding & Studio Audio**: Direct extraction and transcoding to MP3 with precision bitrate targeting (320kbps Studio Master, 256kbps High Quality, 128kbps Standard), plus lossless container remuxing to standard MP4 containers.
- **Local Media Transcoder Suite**: Standalone conversion studio to convert local videos and audio files between MP4, MKV, WebM, MOV, AVI, FLV, WMV, GIF, MP3, WAV, FLAC, AAC, M4A, OGG, and OPUS with custom bitrate presets and CRF controls. H.264 videos that are already compact are copied into MP4, MOV, or MKV without encoding, so they keep their full quality. For these three formats, **Fast** encodes with an Intel, NVIDIA, or AMD graphics chip when there is one; the file can be larger. **Smaller file** (the default) uses the processor. When one way fails, Pullio continues with the next one by itself.
- **Real-Time WebSocket Pipeline**: Zero-polling progress updates broadcast via WebSocket with throttled event emitters (150ms) to ensure smooth 60fps UI rendering during multi-gigabyte transfers.
- **Zero-Disk In-Browser Streaming**: Direct HTTP stream pipe endpoint (`GET /api/stream`) that streams single-file media directly to the client without intermediate server disk writes. Up to three streams run at once, and a failure before the first byte returns a JSON error instead of an empty file.
- **One-Click Engine Updates**: **Settings → Download Engine** shows the bundled yt-dlp and FFmpeg versions, how old the yt-dlp release is, and free storage. **Check for update** runs yt-dlp's self-updater against the official stable channel. Updating waits until active downloads are paused or finished, and queued jobs hold until it completes. An outdated extractor is the most common cause of failed downloads.
- **Subtitles as Real Files**: Analysis lists creator-provided subtitles plus original-language auto captions (not the 100+ machine translations). Download any track as **SRT** or **WebVTT**; the server fetches it through yt-dlp, so signed caption URLs and your cookies are handled.
- **Embedded Tags, Chapters & Cover Art**: Downloads include title, artist, date, and source URL tags; videos keep chapter markers; MP3, M4A, MP4, and MKV files also get cover art. If embedding fails on an unusual source, the download is retried without it. Toggle this in Settings.
- **Faster Segmented Downloads**: HLS/DASH sources fetch four fragments in parallel.
- **Completion Notifications**: Optional system notifications when a download or conversion finishes (or fails) while Pullio is in the background. The tab title also shows live progress, e.g. `(2) 45% · Pullio`.
- **Hardened Security & Cookie Management**: API requests from other websites and DNS-rebinding host names are refused (see [Security model](#security-model)). URL checks resolve DNS and reject any host that points at loopback, private, link-local, or cloud-metadata addresses, including IPv4-mapped IPv6 forms. Cookies are sanitized to Latin-1 and **merged per site**, so saving YouTube cookies no longer erases your Bilibili session; remove a single site's cookies from Settings.

---

## Supported Platforms Matrix

| Platform | Features Supported | Resolution & Audio Tiers | Notes / Authentication |
| :--- | :--- | :--- | :--- |
| **YouTube** | Videos, Shorts, Playlists, Livestream VoDs | 4K (2160p60), 2K (1440p), 1080p60, 720p, 480p, 360p, 320k MP3 | Uses native multi-client extraction. Node 22+ runtime passed for signature deciphering. |
| **Instagram** | Reels, Posts, Stories, Carousel items | 1080p Vertical (1080x1920), 720p, Square 1:1, MP3 | Some public reels work without sign-in. Others, and all private posts and stories, need your Instagram cookies (`.instagram.com`, including `sessionid`) because Instagram answers guests with empty responses. |
| **Facebook** | Watch videos, Reels, Mobile shares (`fb.watch`) | HD (1080p/720p), SD (480p/360p), MP3 Audio | Public videos work without sign-in; HD and SD are offered separately. Follows `fb.watch` and `/share/` redirects. |
| **TikTok** | Watermark-free videos, Audio tracks | 1080p, 720p, 540p, MP3 | Automatic shortlink (`vt.tiktok.com`) redirect resolution. |
| **Douyin (抖音)** | Video posts, Notes, User shares | Full HD 1080p, 720p, MP3 | Handles `modal_id` links and desktop/mobile shares. **Needs fresh `.douyin.com` cookies** (no login required); exported cookies expire, so re-export when Douyin asks again. |
| **Bilibili (哔哩哔哩)** | BV / av videos, Bangumi clips | 1080p, 720p, 480p, 360p, MP3 | Supports Netscape session cookies (`SESSDATA`) to bypass HTTP 412 verification. |
| **XiaoHongShu (小红书)**| Video notes, shortlink shares | 1080p, 720p MP4, MP3 | Use the app's **Share → Copy link** (it carries the `xsec_token` access token, which Pullio preserves). Many notes also need `.xiaohongshu.com` cookies. Image notes cannot be downloaded as video. |
| **Pinterest** | Video pins, Board items | Original 1080p/720p MP4, MP3 | Direct MP4 stream extraction from pin metadata. |
| **Vimeo** | Public and unlisted videos | 4K, 1080p, 720p, MP3 | **Needs your Vimeo cookies** (`.vimeo.com`): yt-dlp's Vimeo page client only works signed in, and the public player serves DRM-protected streams. DRM-protected streams are never offered. |
| **Reddit** | Video posts | Source resolutions, MP3 | **Needs your Reddit cookies** (`.reddit.com`): Reddit requires account authentication for media requests. |
| **X (Twitter)** | Video tweets, Space recordings | 1080p, 720p, 480p, MP3 | Multi-tier syndication API fallback. |
| **SoundCloud** | Tracks, Sets, Playlists | 320kbps MP3, 256kbps, 128kbps | Audio-first extraction pipeline. |

---

## System Requirements

### Downloader reliability

- Real media URLs always use the downloader. Words such as `demo` or parameters such as `track=` never select a sample file. Optional development demos require `PULLIO_ENABLE_DEMOS=1` and an exact `https://demo.pullio.invalid/video`, `/audio`, or `/playlist` URL. Production ignores this flag.
- Transfers fail after **3 minutes without meaningful progress**, rather than after a fixed total duration. Byte progress, processing stages, and output file changes keep the worker alive. Merging/conversion gets at least 10 minutes of inactivity allowance. Configure the transfer threshold with `PULLIO_DOWNLOAD_STALL_MS` (1,000–1,800,000 ms).
- The queue is saved atomically to `pullio-data/download-queue.json`; refresh reloads the server queue and reconnects progress updates. Restart recovers active downloads into the queue, keeps their order, and leaves paused jobs paused. Up to 500 jobs are retained. Clear finished transfers to make room.
- **Pause** stops an active worker and its child processes while keeping partial downloads. **Resume** continues with yt-dlp's partial/fragment support and the same requested format. A source that does not support resuming may restart the transfer; interrupted merging/conversion may run again. Cancelling removes the job and its files.
- Matching media, format, type, and output container reuse an existing queued, paused, active, or available completed job. Tracking variants of recognized platform URLs are normalized. Choose **Download another copy** when a separate job is intentional. Different media parts, qualities, and containers stay separate.
- **Save all as ZIP** packages completed downloads. Select individual ready files to save a specific batch instead. ZIPs stream from server disk with unique filenames and ZIP64 support, avoiding whole-archive buffers in browser memory. Requests expire after 5 minutes; at most 4 ZIP streams run at once.
- Transfer cards show reading details, video/audio download, merging, conversion, and file preparation. Stream percentages reset for each stream; processing stages use an indeterminate indicator until the file is ready.

Downloaded files remain for **24 hours since their last access**; paused/queued/active files are protected from expiry. Uploads and converted outputs retain their existing 15-minute expiry. Set `PULLIO_STORAGE_DIR` to a persistent volume in hosted/container deployments. Recovery needs both the journal and media files; ephemeral storage cannot survive a new container. A corrupt journal is preserved separately and reported instead of silently pretending the old queue was recovered. Downloads created before this update have no saved queue to restore. Restart the server after upgrading.

### Audio studio notes

The studio uses native Web Audio for live tone/speed preview and existing server FFmpeg for cleanup and export; no browser FFmpeg download is needed. Noise reduction uses adaptive wavelet profiling (`afwtdn`) plus rumble filtering. Hum removal targets the selected 50/60 Hz frequency and its first four harmonics. Quiet pauses uses a noise gate; click repair uses `adeclick`; sibilance control uses `deesser`. Higher strength can soften speech, and aggressive gating can cut quiet words.

Cleanup controls debounce for 700 ms, then render a WAV preview through the same cleanup filters used by export. The player retains its position across processed/original comparison. Pending settings are labeled clearly, stale jobs are cancelled, and export waits for the current cleanup preview. Tone and speed remain live in Web Audio. Voice focus is an equalizer, not AI vocal separation. Clarity cannot restore lost source detail. Browser and FFmpeg dynamics can differ slightly, and lossless export does not upgrade the source recording.

The studio separates **Clean up**, **Tone & level**, **Trim & fades**, and **Export** into keyboard-accessible tabs. The player and export action stay visible while settings scroll; short landscape screens use a scrolling dialog. Save and recall one personal settings preset on the current device. Loudness leveling uses FFmpeg `loudnorm` at −16, −14, or −23 LUFS before tone processing; output gain adjusts −12 to +12 dB with peak limiting. Later EQ and gain can change the final loudness, so the chosen LUFS value is a leveling target rather than a delivery compliance guarantee.

In **Trim & fades**, drag the waveform edges, use arrow keys (Shift for larger steps), enter start/end times in seconds, or set either edge from the playhead. The sampled waveform overview loads through bounded server reads, with time controls available if the waveform fails. Fade in/out times refer to the exported duration after playback speed; fades shrink proportionally if the selection becomes too short. The exported clip uses the same source selection and linear fade envelope as the preview. Cleanup still processes the original recording before trimming so its adaptive behavior matches the cleanup preview. Tone, peak protection, and fades follow speed processing.

Enable **Loop comparison** for a 5/10/15-second section at the playhead, the whole clip, or a custom source interval. The loop stays within the trim selection and follows subsequent trim changes. Compare original keeps the same source position and bypasses enhancements and fades; original playback uses 1× speed. Looping affects preview only and never repeats or shortens the export. File-specific trim, fade, and loop settings are excluded from reusable enhancement presets.

MP3 supports 128/192/320 kbps, M4A and raw AAC/ADTS 128/256 kbps, OGG 192/320 kbps, Opus 128/192 kbps, WAV 16-bit/44.1 kHz or 24-bit/48 kHz, and FLAC lossless compression. The studio accepts server file IDs rather than arbitrary paths or remote media URLs. Temporary files expire after 15 minutes of inactivity; an open studio keeps its preview and source alive. Restart the server after updating Audio Studio backend code.

Phones and portrait tablets use bottom navigation that hides during deliberate downward scrolling and returns on upward scrolling, focus, or reaching the page ends. Resizing or completing link analysis reveals navigation again. Footer platform and tool sections collapse on phones and stay expanded on larger screens. Motion respects the operating system’s reduced-motion preference.

- **Node.js**: `v22.0.0` or higher (Node 22+ required for yt-dlp internal JavaScript execution and challenge solving).
- **Operating System**: Windows 10/11, Linux, or macOS (Apple Silicon / Intel).
- **Python 3.11 or newer as `python3`** (Linux and macOS only): yt-dlp runs with it and refuses older versions. Debian 12, Ubuntu 24.04 and newer include it. Debian 11, Ubuntu 22.04 and the `python3` that comes with macOS are too old, so install a newer one there. On Windows the engine needs no Python, but `npm install` still looks for one; without Python, set `YOUTUBE_DL_SKIP_PYTHON_CHECK=1` first.
- **Disk Space**: 500 MB for repository dependencies and bundled binaries. Temporary scratch space recommended for active downloads.
- **Memory**: Minimum 1 GB RAM (2 GB+ recommended for concurrent FFmpeg transcoding jobs).

> **Note on Binaries:** Both `yt-dlp` (via `youtube-dl-exec`) and `ffmpeg` (via `ffmpeg-static`) are installed automatically during `npm install`. You do not need to manually configure system path variables for FFmpeg.

---

## Quick Start

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/your-username/video-downloader.git
cd video-downloader
npm install
```

### 2. Run the Development Server

```bash
npm run dev
```

The application will start on `http://localhost:3000`.

### 3. Build & Run for Production

```bash
# Build the client bundle and bundle the server using esbuild
npm run build

# Start the optimized Node.js production server
npm start
```

`dist/server.cjs` is always built in production mode: it serves the compiled `dist/client` bundle and never starts the Vite dev server, even when `NODE_ENV` is unset. Only `dist/client` is reachable from a browser. The build also writes compressed copies (`.br`, `.gz`) of its text files, so the server does not compress anything while it runs. Media, ZIP files, and streams are never compressed.

Settings can also be placed in a `.env` file in the project folder (see `.env.example`). Real environment variables win over the file.

### 4. Run the Checks

```bash
npm run lint
```

```bash
npm test
```

`npm test` runs the audio studio suite and the server suites (URL/SSRF validation, cross-site and DNS-rebinding guards, cookie merging, link recognition, subtitle selection, quality preferences, process clean-up, conversion settings, error messages, both versions of the browser extension, and an end-to-end API check on temporary storage). Use `npm run test:audio` or `npm run test:server` to run one suite.

The browser tests use the real app with sample media, and the browser extension on stand-in pages. They never contact a media site. They need a build and a Playwright browser:

```bash
npx playwright install chromium
```

```bash
npm run build
```

```bash
npm run test:e2e
```

Every pull request runs all of this on Windows, Linux, and macOS through GitHub Actions (`.github/workflows/checks.yml`): lint, the build, the unit tests, and the browser tests in Chromium, Firefox, WebKit, and an iPhone profile. When a browser test fails, its recording can be downloaded from the run's page.

---

## Windows App

The same Pullio in its own window, for 64-bit Windows 10 (version 1803 or later) and Windows 11. The installer is one `.exe`, needs no administrator rights, and brings Node, yt-dlp, and FFmpeg with it. Download it from the [latest release](https://github.com/monikeo/pullio/releases/latest). The installer has no publisher certificate yet, so Windows can show a warning when you open it.

- **Files**: Finished downloads and conversions are saved to `Downloads\Pullio`. Choose another folder in **Settings → Windows app**. **Show in folder** opens the file's place.
- **Runs in the background**: Closing the window keeps downloads going; Pullio stays next to the clock. Turn this off, or start Pullio with Windows, in the same settings.
- **Smart copy**: Turn it on in **Settings → Windows app**. Then copy the link of a video, post, or track in any browser, and a small window next to the clock offers **Video**, **Audio**, or **Open in Pullio**. It goes away by itself. This works for the [supported platforms](#supported-platforms-matrix), while Pullio is running.
- **Browser button**: **Set it up** in the same settings turns it on and shows how to add Pullio to your bookmarks bar. One click there sends the page you are on to the same small window. It works on any website and also starts Pullio. The browser asks for permission the first time. Turn it off there at any time; Pullio then ignores the button and only says that it is off.
- **Links**: Other programs can use `pullio://open?url=<encoded link>` to open a link in Pullio, or `pullio://offer?url=<encoded link>` for the small window while the browser button is on. Neither downloads anything without a click.
- **Fast conversions** are the default in the app. The web version keeps **Smaller file**.
- **Your data** is in `%LOCALAPPDATA%\io.github.monikeo.pullio`. Uninstalling keeps downloaded files.

### Updates

Pullio looks for a new release on GitHub once a day, or when you choose **Check for updates**. It downloads the installer and installs it when you quit, or while no window is open and nothing is running. **Restart and update** installs it at once. Turn off **Update automatically** to decide each time. The only thing sent is a normal request to GitHub with Pullio's version number.

An update must carry a signature from a key that is built into the installed app (`src/lib/updateKeys.json`). The signature covers the version, size, and SHA-256 checksum, and the file is checked again right before it runs. Older versions, changed files, and files signed by anyone else are refused, even if they are on the official release page.

### Browser extension

Puts a **Download** button at the right edge of a page with one video, post, or track. A click sends the page's address to Pullio's small window, as long as **Browser button** is on in **Settings → Windows app**. The extension is not in a store, so you load it yourself:

**Edge and Chrome** (120 or later)

1. Download [pullio-extension-edge-chrome.zip](https://github.com/monikeo/pullio/releases/latest/download/pullio-extension-edge-chrome.zip) and unpack it into a folder that you keep. The browser reads the extension from there every time it starts.
2. Open `edge://extensions` or `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and pick that folder.

**Firefox** (140 or later)

1. Download [pullio-extension-firefox.zip](https://github.com/monikeo/pullio/releases/latest/download/pullio-extension-firefox.zip).
2. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and pick the ZIP file. Firefox removes the extension when it closes, because it only keeps extensions that Mozilla has signed.

The extension does not update itself. For a new version, replace the files in the folder and choose **Reload** on the extensions page.

- **Websites**: TikTok, Facebook, Instagram, X, Reddit, Vimeo, SoundCloud, Bilibili, Pinterest (`pinterest.com` only), Douyin, and XiaoHongShu. YouTube is only in the Firefox version, because Chrome's store removes extensions that help download from it. In Edge and Chrome, use the bookmark there. On Instagram, X, Reddit, Pinterest, and XiaoHongShu, the button waits until the page has a video.
- **Small x**: Hides the button on that website.
- **Pullio icon in the toolbar**: Sends the page, copies its link without tracking parts, and shows the button again. While Smart copy is on, Pullio offers a link copied here like any other.
- **Privacy**: The extension sends nothing over the internet. [What it reads and saves](extension/PRIVACY.md).

`npm run extension` builds both versions and their ZIP files in `extension/dist`.

### Build and release

```bash
npm run desktop
```

This needs 64-bit Windows, Rust, Microsoft's C++ build tools, and the GitHub command line tool. It stops unless Node is signed by the OpenJS Foundation, FFmpeg has its known checksum, and GitHub confirms that yt-dlp comes from its locked release. Pushing a branch that starts with `feat/desktop` or `release/` does the same on GitHub (`.github/workflows/desktop.yml`), then installs the app on a clean machine, uses it, updates it, and removes it.

To publish version 1.2.3, set it with `npm version 1.2.3 --no-git-tag-version`, push it as `release/1.2.3`, download the installer from the finished run, and sign it on your own computer:

```bash
npx tsx scripts/sign-release.ts <path to Pullio_1.2.3_x64-setup.exe> <private key file>
```

Attach the installer, the new `update.json`, and the two ZIP files of the browser extension from the same run to the GitHub release `v1.2.3`. Never put the private key in the repository or on GitHub, and keep a backup: without it, installed copies cannot be updated.

---

## Architecture & Workflow

```
[ User Browser / PWA ]
         │
         ├── REST API (JSON) ──> Express Server (port 3000)
         └── WebSockets ───────> WS Server (Job Progress: 150ms throttle)
                                       │
                         ┌─────────────┴─────────────┐
                         ▼                           ▼
                 [ Media Downloader ]       [ File Converter ]
                         │                           │
                   yt-dlp Worker               FFmpeg Worker
                         │                           │
          ┌──────────────┴──────────────┐            │
          ▼                             ▼            ▼
   [ Stream Dump ]              [ Stream Muxing / Remuxing ]
   - Cascade Bypass (Tier 1/2)   - video-only + audio streams
   - Cookies File Injection      - Transcode to MP3 / MP4
   - Header & UA Rotation        - Codec conversion (x264/AAC)
          │                             │
          └──────────────┬──────────────┘
                         ▼
             downloads/ & converted/
                         │
                         ▼
              Client Download Stream
```

1. **URL Resolution**: Input links pass through regex extraction, parameter de-tracking (stripping `utm_*`, `igsh`, `si`, `spm_id_from`), and HTTP redirect resolution for shortlinks (`fb.watch`, `vt.tiktok.com`, `b23.tv`, `pin.it`).
2. **Metadata & Stream Probing**: `yt-dlp` dumps available formats. The format builder filters non-media storyboard tracks (`mhtml`), assesses aspect ratios for vertical versus horizontal orientation, and presents deduplicated resolution options.
3. **Queue & Concurrency Limiting**: Two downloads run at the same time by default (1–4 in Settings) to prevent IP bans or bot blocks. Up to 4 links and 2 playlists are analyzed at once; more wait their turn, and very long waiting lists answer `429`. Requests for the same link share one analysis, and its result is reused for 3 minutes. Closing the page stops work nobody is waiting for.
   - **Ready yt-dlp:** one yt-dlp process stays open for the next link, starting when the link field is used and closing after 5 idle minutes. It needs about 50–70 MB. It also keeps YouTube's prepared player code in `pullio-data/engine-cache`. If it fails, or is busy with another link, a normal yt-dlp run does the work.
   - **Reused analysis:** a download that starts within 15 minutes of its analysis uses the saved result instead of looking the link up again. If the site refuses it, Pullio looks the link up again. Saved results are private files in `pullio-data/`, and changing cookies removes them.
4. **Muxing & Container Normalization**: When separate video and audio streams are selected, FFmpeg muxes the output directly into standard MP4 (`--merge-output-format mp4`). MP4 files get AAC sound whenever the site offers it, because several players cannot play Opus inside MP4. Audio extraction triggers FFmpeg with exact bitrate targeting (`-b:a 320k`).
5. **Real-Time Client Telemetry**: Background worker standard output is parsed for download percentage, transfer speed, and ETA, broadcast to subscribed clients via WebSocket.

---

## API Reference

### Media Downloader Endpoints

#### `POST /api/analyze`
Extracts metadata, thumbnails, author details, subtitles, and available streams for a given URL.

**Request Body:**
```json
{
  "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
}
```

**Response:**
```json
{
  "provider": "youtube",
  "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  "title": "Big Buck Bunny 60fps 4K - Official Blender Foundation",
  "thumbnail": "https://i.ytimg.com/vi/aqz-KE-bpKQ/maxresdefault.jpg",
  "author": "Blender",
  "duration": 634,
  "formats": [
    { "itag": "2160p", "quality": "2160p 4K Ultra HD 60fps MP4", "type": "video", "fps": 60, "ext": "mp4" },
    { "itag": "1080p", "quality": "1080p Full HD 60fps MP4", "type": "video", "fps": 60, "ext": "mp4" },
    { "itag": "720p", "quality": "720p HD 60fps MP4", "type": "video", "fps": 60, "ext": "mp4" },
    { "itag": "audio-320", "quality": "320kbps MP3 (Studio Master)", "type": "audio", "ext": "mp3" }
  ],
  "isPlaylist": false
}
```

#### `POST /api/queue`
Enqueues a specific format for download.

**Request Body:**
```json
{
  "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  "itag": "1080p",
  "title": "Big Buck Bunny",
  "thumbnail": "https://...",
  "provider": "youtube"
}
```

**Response:**
```json
{
  "jobId": "b18a385f-8d9e-4b2a-89aa-50bfa6f3912a",
  "status": "queued"
}
```

#### `POST /api/queue/direct`
1-Click direct download endpoint. Automatically analyzes the URL, maps the highest resolution stream equal to or under the target, and immediately enqueues the transfer.

**Request Body:**
```json
{
  "url": "https://www.instagram.com/reel/DCe0XUeI2xY/",
  "quality": "1080p",
  "type": "video"
}
```

Normally, nothing is queued when the client disconnects before the answer. With `"background": true`, the download is queued anyway.

#### `GET /api/stream`
Direct in-browser streaming pipe. Streams media straight to client stdout without storing temporary files on disk. Works when the site has one file with picture and sound; YouTube offers that only in low quality and not for every video. When there is none, the answer explains that the link has to be downloaded instead. `type=audio` works for both. The file name and type follow the data that arrives.

```
GET /api/stream?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D...&itag=best&type=video
```

#### `GET /api/jobs/:jobId`
Fetches current status, downloaded byte count, download speed, and completion download URL.

#### `GET /api/jobs`
Returns all recoverable download jobs, concurrency, and any persistence warning. Public job records include `stage`, optional `stageProgress`, and timestamps without internal file paths.

#### `POST /api/jobs/:jobId/pause` / `POST /api/jobs/:jobId/resume`
Pause an active or queued download, or resume a paused download with retained partial files. Paused jobs do not consume a worker slot.

#### `POST /api/downloads/archive`
Pass `{ "jobIds": ["completed-job-id", "another-completed-job-id"] }` (1–500 IDs). The response supplies a short-lived `downloadUrl` for a streamed ZIP. Entry names use the configured filename template and receive suffixes when names collide.

#### `DELETE /api/jobs`
Pass `{ "jobIds": ["finished-job-id"] }` to clear completed/failed jobs durably in one request. Active jobs are rejected.

#### `POST /api/jobs/:jobId/retry`
Re-queues a failed job using the requested format and available partial files.

#### `DELETE /api/jobs/:jobId`
Cancels an active download, terminates child processes, and purges partial files from disk.

---

### Converter & Transcoder Endpoints

#### `POST /api/convert/upload`
Uploads source video or audio files via `multipart/form-data` (up to 1 GB per file). Only valid video and audio MIME extensions are accepted.

#### `POST /api/convert/process`
Starts an asynchronous batch conversion pipeline.

**Request Body:**
```json
{
  "items": [
    {
      "uploadId": "a1b2c3d4",
      "targetFormat": "mp3",
      "audioBitrate": "320k"
    },
    {
      "uploadId": "e5f6g7h8",
      "targetFormat": "mp4",
      "videoResolution": "1080p",
      "videoMode": "fast"
    }
  ]
}
```

`videoMode` is optional and applies to MP4, MOV, and MKV: `small` (default) or `fast`.

#### `GET /api/convert/status/:jobId`
Returns transcoding progress, frame speed, percentage, and ETA. `method` says how the file is made: `copy`, `chip`, or `processor`.

#### `GET /api/convert/download/:jobId`
Downloads the converted media file with appropriate `Content-Disposition` and MIME headers.

---

### Authentication & Cookies Endpoints

#### `GET /api/cookies`
Returns `configured`, the cookie `domains`, `cookieCount`, file `size`, and `updatedAt`.

#### `POST /api/cookies`
Body: `{ "cookies": "<Netscape cookies.txt or name=value; pairs>", "domain": ".youtube.com" }` (`domain` applies to `name=value` pairs). Cookies are sanitized to Latin-1 and merged into the file: only the domains present in the new content are replaced.

#### `DELETE /api/cookies` · `DELETE /api/cookies?domain=youtube.com`
Without a domain, deletes the cookies file. With a domain, removes only that site's cookies (including subdomains).

---

### Engine & Subtitles Endpoints

#### `GET /api/engine`
Returns yt-dlp and FFmpeg versions, `ytDlp.ageDays` (days since the installed yt-dlp release), free/total disk space for the storage directory, the active download count, and the last update result.

#### `POST /api/engine/warm`
Gets yt-dlp ready because a link is about to be entered. Always answers `204`.

#### `POST /api/engine/update`
Runs `yt-dlp --update-to stable`. Returns `409` while downloads are active. Queued downloads and new analyses wait for the update to finish. When GitHub's hourly limit on version lookups is used up, Pullio reads the newest version from the yt-dlp release page instead.

#### `GET /api/subtitles?url=…&lang=en&format=srt|vtt&auto=0|1&title=…`
Downloads one subtitle track as a file. Use `lang` and `auto` from the `subtitles` array that `/api/analyze` returns. At most two subtitle downloads run at once.

#### `GET /api/health`
Lightweight status for uptime checks: tool availability, app version, and queue counts. It never starts a child process.

---

## Security Model

Pullio has no user accounts. It is designed to run on your own machine (the default `HOST` is `127.0.0.1`) or behind an authenticating reverse proxy.

- **Cross-site protection**: `/api` refuses requests a browser marks `Sec-Fetch-Site: cross-site`, and refuses state-changing requests whose `Origin` does not match the `Host`. WebSocket upgrades from another origin are rejected. Another website open in your browser therefore cannot queue downloads, upload files, replace cookies, or use Pullio as a proxy.
- **DNS-rebinding protection**: When bound to loopback, only `localhost`, `127.x.x.x`, and `[::1]` host names are accepted (HTTP `421` otherwise). Behind a reverse proxy or custom domain, list your host names in `PULLIO_ALLOWED_HOSTS`.
- **SSRF protection**: Media, short-link, subtitle, stream, and thumbnail URLs must be HTTP(S) and must not resolve to loopback, private, carrier-grade NAT, link-local/metadata, multicast, or reserved addresses. Short links are followed one hop at a time with each hop checked. The thumbnail proxy validates the address at connect time. When Pullio is reachable from the network (`HOST` other than loopback), yt-dlp and FFmpeg also go through a small local proxy that checks every connection, including redirects, when it is opened. This is skipped when an `HTTP_PROXY`, `HTTPS_PROXY`, or `ALL_PROXY` variable sends their traffic through your own proxy.
- **Content security policy**: Production pages run only Pullio's own scripts and connect only to Pullio. Images may come from any site, and only the YouTube, Bilibili, and Vimeo players can be embedded.
- **No path disclosure**: Download and conversion responses never include server file paths, and conversion progress is only sent to clients that subscribed to that job.
- **Windows app**: The server uses a random port and answers only the app's own window, which gets a new secret at every start. The page has no direct access to Windows: it can only ask the server for a few fixed things, such as opening the folder dialog. Saved cookies are encrypted with a key that Windows protects for your account. Updates need a valid signature (see [Updates](#updates)). Smart copy is off until you turn it on. It then looks only at short copied text with a web address in it, skips what password managers mark as private, saves none of it, and contacts no website until you click.

---

## WebSocket Telemetry Protocol

Connect to the server WebSocket endpoint:
```
ws://localhost:3000
```

### Subscribe to Download Progress:
Send payload:
```json
{
  "type": "subscribe",
  "jobId": "your-download-job-id"
}
```

Server stream response:
```json
{
  "type": "progress",
  "job": {
    "jobId": "b18a385f-8d9e-4b2a-89aa-50bfa6f3912a",
    "status": "downloading",
    "progress": 72.4,
    "speed": "14.2 MB/s",
    "eta": "00:08",
    "fileSize": "145.2 MB",
    "bytesDownloaded": "105.1 MB"
  }
}
```

---

## Production Deployment & Hardening

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP and WebSocket server port |
| `HOST` | `127.0.0.1` (`0.0.0.0` on Cloud Run) | Network interface binding. Use `0.0.0.0` in containers. |
| `NODE_ENV` | `development` | `production` serves the built `dist/client` bundle instead of the Vite dev server |
| `PULLIO_ALLOWED_HOSTS` | *(none)* | Comma-separated host names allowed to reach the API, e.g. `media.example.com` or `.example.com` for subdomains. Required when a reverse proxy forwards a public `Host` to a loopback-bound server. |
| `PULLIO_STORAGE_DIR` | project directory | Root for `downloads/`, `uploads/`, `converted/`, and `pullio-data/`. Use a persistent volume in containers. |
| `PULLIO_COOKIES_FILE` | `./cookies.txt` | Netscape cookies file used for every yt-dlp call. |
| `PULLIO_DOWNLOAD_STALL_MS` | `180000` | Fail a transfer after this long without progress (1,000–1,800,000 ms). |
| `PULLIO_ENGINE_WORKER` | *(on)* | `0` starts yt-dlp separately for every link instead of keeping one process ready. Slower, but uses no memory between links. |
| `PULLIO_ENABLE_DEMOS` | *(off)* | `1` enables the `demo.pullio.invalid` sample URLs in development only. |

### Running with PM2 Process Manager

```bash
npm install -g pm2
npm run build
pm2 start dist/server.cjs --name "pullio-downloader" -i 1
pm2 logs pullio-downloader
```

### Running with Docker

Create a `Dockerfile`:

```dockerfile
FROM node:22-bookworm-slim

WORKDIR /app

# Install basic OS dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl python3 \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

EXPOSE 3000

ENV PORT=3000
ENV HOST=0.0.0.0
ENV NODE_ENV=production

CMD ["node", "dist/server.cjs"]
```

Build and launch:

```bash
docker build -t pullio:latest .
docker run -d -p 127.0.0.1:3000:3000 -e PULLIO_STORAGE_DIR=/data -e PULLIO_COOKIES_FILE=/data/cookies.txt -v pullio_data:/data --name pullio pullio:latest
```

The `/data` volume keeps downloads, the saved queue, and cookies when the container is replaced. The port is published to this computer only, because Pullio has no login; put an authenticating proxy in front before opening it to a network.

### Reverse Proxy Configuration (Nginx)

When deploying behind Nginx, configure WebSocket proxy headers and increase maximum client body size for file uploads. Because Nginx forwards your public `Host` header, also start Pullio with `PULLIO_ALLOWED_HOSTS=media.yourdomain.com`; otherwise a loopback-bound server answers `421` to protect against DNS rebinding. Pullio has no login of its own, so add authentication at the proxy (for example `auth_basic`) before exposing it to the internet.

```nginx
server {
    listen 80;
    server_name media.yourdomain.com;

    client_max_body_size 1024M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;

        # WebSocket support
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Disable proxy buffering for streaming downloads
        proxy_buffering off;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }
}
```

---

## Troubleshooting & FAQ

#### 0. Downloads that used to work now fail ("Unable to extract", "Requested format is not available", sudden 403s)
Platforms change their sites frequently and older yt-dlp releases stop working. Open **Settings → Download Engine**. If the release is flagged as old, pause active downloads and choose **Check for update**, then retry.

#### 1. Why do Instagram or Bilibili return HTTP 412 or access errors?
Certain platforms strictly limit guest access and enforce anti-crawler checks on server/datacenter IP ranges. 
- **Solution**: Open **Settings** in the web interface and paste your session cookies in Netscape format. For Instagram, include `sessionid` and `ds_user_id`. For Bilibili, include `SESSDATA` and `bili_jct`. The server auto-sanitizes Chinese punctuation (`；`) and non-ASCII characters to keep cookies compatible with Python's Latin-1 HTTP client.

#### 2. YouTube returns "Sign in to confirm you're not a bot" or 403 Forbidden
Google periodically tests bot challenge algorithms against datacenter IP addresses.
- Pullio automatically retries using Tier 2 embedded player configurations (`ios` / `tv_embedded`).
- For continuous high-volume operations, provide fresh YouTube session cookies via Settings.

#### 3. Why are 4K (2160p) and 1440p YouTube downloads outputting as MP4?
YouTube serves high-resolution streams as separate video-only tracks (VP9/AV1) and audio-only tracks. Pullio invokes FFmpeg post-download with `--merge-output-format mp4` and joins them with AAC sound into a single `.mp4` file. The picture is not re-encoded, so very old devices may not play VP9 or AV1; choose an `avc1` quality or convert the file for those.

#### 4. File uploads in Converter are rejected
Only valid media files (audio: `.mp3`, `.wav`, `.flac`, `.aac`, `.m4a`, `.ogg`, `.opus`; video: `.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`, `.flv`, `.wmv`) are permitted. Executables, scripts, HTML files, and double-extension attempts (e.g. `file.php.mp4`) are strictly blocked by the security filter.

#### 5. `npm install` fails with "rate limit exceeded"
The `youtube-dl-exec` package looks up yt-dlp through GitHub's API, which allows 60 anonymous lookups an hour per network address. Wait an hour and install again. To install right away, set `YOUTUBE_DL_SKIP_DOWNLOAD=1` for `npm install`, then save `yt-dlp` (`yt-dlp.exe` on Windows) from the [yt-dlp release page](https://github.com/yt-dlp/yt-dlp/releases/latest) in `node_modules/youtube-dl-exec/bin/`. On Linux and macOS, also run `chmod +x` on the file.

---

## Project Structure

```
.
├── downloads/             # Temporary folder for active/completed downloads
├── uploads/               # Temporary staging for Converter uploads
├── converted/             # Transcoded output storage
├── src/
│   ├── components/        # UI components (Analyze, Converter, Progress, Modals)
│   │   ├── AnalyzePanel.tsx       # Stream selector, preview, format tables
│   │   ├── ConverterPanel.tsx     # Drag-and-drop batch format transcoder
│   │   ├── DownloadProgress.tsx   # Active transfer cards and progress bars
│   │   ├── BatchDownloadModal.tsx # Multi-link analyzer modal
│   │   ├── AudioEnhancerStudio.tsx # Audio Studio
│   │   ├── SettingsPanel.tsx      # Cookie manager, defaults, engine status
│   │   ├── HistoryPanel.tsx       # Completed transfers history log
│   │   ├── Navigation.tsx         # Desktop tabs and phone tab bar
│   │   └── Dialog.tsx             # Shared modal window (focus, Escape, closing)
│   ├── lib/               # Utility libraries (security, error mapping, formatting)
│   ├── store/             # Zustand application state management
│   ├── App.tsx            # Root application layout and responsive viewports
│   └── main.tsx           # React entry point
├── public/                # Icons, manifest, offline page, service worker
├── src-tauri/             # Windows app: window, tray icon, installer
├── extension/             # Browser extension for Edge, Chrome, and Firefox
├── scripts/               # Prepare the Windows app, sign its releases, build the extension
├── tests/                 # Server and audio tests; browser tests in tests/e2e, installed app in tests/windows
├── server.ts              # Express server, WebSocket engine, yt-dlp & FFmpeg workers
├── AUDIT.md               # What was tested, fixed, and measured
├── cookies.txt            # Local Netscape cookies store (gitignored)
├── package.json           # Scripts and dependency specifications
├── tsconfig.json          # TypeScript compiler configuration
└── vite.config.ts         # Vite build configuration & server proxy rules
```

---

## License

This project is licensed under the [MIT License](LICENSE). You are free to use, modify, and distribute it in accordance with the terms of the license.

---

*Notice: This software is intended for personal media archival, offline caching, and format conversion of publicly available content or content you have authorization to access. Please respect the copyright policies and terms of service of each respective platform.*

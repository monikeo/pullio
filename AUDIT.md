# Pullio audit

Run on 28–29 December 2026 on Windows 11 with Node 22.18, on branch `audit/full-pass`. All tests used temporary storage and spare ports. No saved cookies were read or used.

**Status words:** PASS = ran and worked. FIXED = was broken, was repaired, then ran and worked. BLOCKED = needs something from you. NOT TESTED = could not be run here.

## 1. Results

### Checks

| Check | Before | After |
| :--- | :--- | :--- |
| `npm run lint` | PASS | PASS |
| `npm run test:audio` | 11 of 11 | 11 of 11 |
| `npm run test:server` | 14 of 14 | 39 of 39 (25 new) |
| `npm run test:e2e` (new) | did not exist | 29 of 29 in Chromium |
| `npm run build` | PASS | PASS |
| `npm audit` | 15 problems (3 critical, 7 high) | 0 |
| API checks | 31 of 51 | 51 of 51 |
| Conversion checks | 29 of 43 | 43 of 43 |
| Audio Studio checks | 34 of 36 | 36 of 36 |
| Transfer checks | 16 of 17 | 17 of 17 |
| Process clean-up checks | 1 of 5 | 5 of 5 |

### Downloader

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| Analyze, quality choice, download, save file | PASS | Browser test in Chromium, Firefox, WebKit, and an iPhone profile; real YouTube video |
| MP4 sound | FIXED | YouTube MP4s contained Opus sound, which several players cannot play. Now AAC when the site offers it |
| File name with `{quality}` | FIXED | The name contained the whole menu label (`144p · 192×144 · 15 fps · vp09 ·`); now `144p` |
| Playlists, track selection, 400 tracks | PASS | Browser tests |
| Batch, several pasted links, duplicates | FIXED | Repeated links were skipped without a word; now the page says so |
| Direct download | PASS | Real YouTube video |
| Live stream (`/api/stream`) | FIXED | Audio was named `.m4a` whatever it was; YouTube video failed with a misleading message. The name now follows the data, and the message says what to do. With yt-dlp 2026.12.12 the YouTube test video streams with picture and sound (240p) |
| Subtitles SRT and VTT | PASS | Real YouTube captions, Khmer file name |
| Embedded tags, chapters, cover | PASS | Read back from real MP3 and MP4 files |
| Preview player | PASS | A real YouTube video played inside the app; sites without a player show an explanation |
| Bad link, server unreachable, new link during analysis | PASS | Browser tests |

### Transfers

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| Progress, pause, resume, retry, reorder, cancel | PASS | Browser and API tests, 30 MB real file |
| Duplicate detection, ZIP export, clear finished | PASS | Browser and API tests |
| ZIP export and Enhance audio when the storage folder has a second spelling | FIXED | This audit broke it, and GitHub's Windows machine found it after the merge: with a short folder name (`RUNNER~1`) or other capital letters, Pullio refused its own finished downloads |
| Recovery after a server crash, automatic reconnect | PASS | Browser test that kills the server mid-download |
| Downloads started in another window | FIXED | They did not appear until the page was reloaded |
| Engine dies without a reason | FIXED | A raw FFmpeg log line was shown as the error |
| Full disk, folder cannot be written | FIXED | Uploads are refused early with 507; the message names the folder problem |

### Converter

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| Upload, all input and output formats, presets | FIXED | 14 of 43 checks failed before: OGG and Opus from mono sound, H.264 that players could not open, poor FLV quality, damaged non-English names |
| Apply one format to all, convert the same file again | PASS | Browser tests |
| Cancel midway | PASS | No FFmpeg process and no file left |
| Damaged file, not a media file, busy server | PASS | Browser and API tests |
| Connection lost during a conversion | PASS | Progress continued after 1.8 s |

### Audio Studio

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| Clean-up, tone, speed, trim, fades | PASS | API checks and a browser test |
| Every export format and quality | FIXED | OGG export failed for mono recordings |
| Loop | PASS | Played 1.5–2.5 s and repeated 3 times inside those limits |
| Compare with original | PASS | Browser test |
| Personal preset | PASS | Saved, reused, and still there after a reload |
| Starts only after a press | PASS | Tested with the strictest autoplay rule |

### History, Settings, engine, notifications

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| History search, export, clear, 100+ entries | PASS | Browser test |
| Deleted history entries | FIXED | They came back after a reload |
| Settings are saved | PASS | Browser test |
| Cookies per site: save, remove one, remove all | PASS | Tested with invented values. Values never appear in answers or in the log |
| Engine status | PASS | |
| Engine update: new version, already latest, no write access, no connection, busy | PASS | With a stand-in engine, so your real one was not replaced |
| Engine update downloading a real release | FIXED | It failed at GitHub's limit of 60 version lookups an hour and blamed the connection. Pullio now finds the version on the release page instead. yt-dlp went from 2026.10.26 to 2026.12.12 in 13 s, and the file matches the official checksum |
| Notifications | FIXED | Shown once when a download finishes in the background. Clicking one did nothing before; it now opens the right tab |

### API and WebSocket

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| All 36 API routes | PASS | Each one was called, most with bad input too |
| WebSocket: subscribe, disconnect, reconnect during a download and a conversion | PASS | |
| WebSocket: oversized or damaged messages | FIXED | One of them stopped the server |

### Installed app

| Feature | Status | Evidence |
| :--- | :--- | :--- |
| Install prompt, install help on iPhone and computers | PASS | Chrome reports no install problems |
| Offline start and offline page | PASS | Server stopped completely |
| Share target and shortcuts | PASS | Browser test |
| Update to a new version | FIXED | Old files stayed until a number was changed by hand. Now each build cleans up by itself, and a window with the old version keeps working |

### Sites

One or two short public links each, analyze + video + audio, without cookies. Repeated with yt-dlp 2026.12.12, with the same result for every site.

| Site | Status | Note |
| :--- | :--- | :--- |
| YouTube, Facebook, TikTok, Pinterest, X | PASS | |
| Instagram | PASS | A public reel worked without sign-in; other posts may need cookies |
| SoundCloud | PASS | Audio only |
| Bilibili | FIXED | Every download failed with HTTP 403 |
| Douyin, XiaoHongShu, Vimeo, Reddit | BLOCKED | Need your cookies. Each error explains this |

### Browsers and systems

| Target | Status | Evidence |
| :--- | :--- | :--- |
| Chromium | PASS | 29 of 29 |
| Firefox | PASS | 26 passed, 2 skipped (offline and notch cannot be simulated there) |
| WebKit (close to Safari) | PASS | 25 passed, 3 skipped (also keyboard-only dialogs) |
| iPhone 13 profile | PASS | 25 passed, 3 skipped |
| Notch, home bar, landscape | FIXED | The header sat under the clock in the installed iPhone app |
| Fields and the on-screen keyboard | FIXED | A focused field could end up behind the tab bar |
| Real iPhone, real Android phone | NOT TESTED | No devices here |
| Windows 11 server | PASS | Everything above |
| Linux server | PASS | GitHub Actions on Ubuntu with Python 3.11: lint, build, unit tests, and the browser tests in Chromium and Firefox. Downloads from real sites were not run there |
| macOS server | PASS | GitHub Actions on a Mac with Python 3.11: lint, build, unit tests, Chromium (28 passed), WebKit and the iPhone profile (together 50 passed, 6 skipped). Downloads from real sites were not run there. Since 2026-12-30, no check runs on a Mac anymore, so later changes are not tested there |
| Docker recipe in the README | NOT TESTED | Docker Desktop does not start on this PC. The old recipe used a system whose Python is too old for yt-dlp; corrected, but not run |

### Layout and accessibility

168 views: 21 screens and dialogs, at 320, 375, 768, 1024, 1440, and 1920 px, phone landscape, and 200% zoom.

| Check | Result |
| :--- | :--- |
| Sideways overflow, cut-off text, collapsed rows | 0 |
| Touch targets under 44 px | 0 |
| Fields under 16 px (iPhones zoom in on those) | 0 |
| Automatic WCAG 2.2 AA violations (axe, at 375 and 1440 px) | 0 |
| Console errors | 0 |
| Dialogs: focus stays inside, Escape closes, focus returns | PASS in Chromium and Firefox |

Automatic checks find only part of all accessibility problems. No test was made with a screen reader.

## 2. Performance

Measured in turns, original and current on the same PC. Lower is better except for the scores.

| Measure | Target | Before | After |
| :--- | :--- | ---: | ---: |
| Main script, compressed | under 130 KB | 141.6 KB, but sent uncompressed (454 KB) | 95.5 KB |
| Everything the first page loads | | 548 KB | 126 KB |
| Lighthouse mobile, performance | 90+ | 77 | 98 |
| Lighthouse accessibility / SEO | | 95 / 92 | 100 / 100 |
| Lighthouse best practices | | 79 | 82 (see note) |
| Largest content visible (LCP) | under 2.5 s | 4.25 s | 2.13 s |
| Slowest tap (INP), 4× slowed phone, 120 transfers + 100 history items | under 200 ms | 576 ms | 176 ms |
| Layout shift (CLS) | under 0.1 | 0 | 0 |
| Server start | | 733 ms | 440 ms |
| Idle CPU over one minute | near 0% | 0% | 0.03% |
| Idle memory, working set / private | | 75 / 96 MB | 66 / 55 MB |
| Server memory peak, 2 downloads + 2 conversions | | 82.5 MB | 74 MB |
| Same, including FFmpeg and yt-dlp | | about 930 MB | about 1,070 MB (see note) |
| 1080p to WebM | | 15.5 s | 5.5 s |
| Growth over repeated jobs | none | not measured the same way | 10.9 MB in use after 28 jobs, 11.3 MB after 112 |
| Left after cancel, failure, shutdown | nothing | processes and about 30 MB of files per cancelled download | nothing |

- **Best practices:** the remaining loss comes from Kaspersky on this PC, which adds its own script to every page over plain HTTP.
- **Memory with FFmpeg:** WebM conversion now uses several processor threads. It needs about 110 MB more, for a third of the time.
- **Engine start:** yt-dlp needs about 1.2 s to start on a quiet PC and up to 8 s on a busy one. This is part of every analysis and download.

## 3. Security

| Severity | Problem | Fix |
| :--- | :--- | :--- |
| High | One WebSocket message over 64 KB stopped the whole server | Handled per connection; at most 200 connections |
| High | Packages with known holes (3 critical, 7 high) | Updated, or removed where unused |
| Medium | On a network-exposed server, redirects and changing DNS answers could reach internal addresses | yt-dlp and FFmpeg go through a local proxy that checks each connection |
| Medium | Some private IPv6 ranges were accepted | Refused |
| Medium | No limit on analyses and thumbnails; processes kept running after the visitor left | Limits, shared results, and stop on disconnect |
| Medium | Runs at the same time could damage the cookies file | Private copy per run, merged back safely |
| Medium | Production allowed inline scripts, `eval`, and connections to any host | Strict policy in production; the loose one only in development |
| Low | The server's own code (`/server.cjs` and its map) could be downloaded | Only `dist/client` is served |
| Low | Errors showed command lines, server paths, and stack traces | Removed from all answers |
| Low | `X-Powered-By`; web page instead of an error for unknown addresses | Removed; proper 404 answers |

Also tested, with no problem found: command and argument injection, path traversal, uploads with double extensions, scripts in media titles, requests from other websites, WebSocket connections from other websites, DNS rebinding.

Regression tests are in `tests/server-regressions.test.ts`, `tests/server-hardening.test.ts`, and `tests/e2e`.

**Known leftover:** `scratch/test_douyin_cookie.txt` was deleted earlier but is still in the public git history. It holds one Douyin visitor cookie (`ttwid`), normally not a login.

## 4. Leads from the request

| Lead | Result |
| :--- | :--- |
| Loose content security policy | Confirmed, fixed |
| No long-term caching, no compression | Confirmed, fixed. Files are compressed during the build, never while running |
| Large main script | Confirmed, fixed. The animation library was replaced with CSS, dialogs load when opened |
| Unused packages, Vite listed twice, old Gemini settings | Confirmed, removed |
| Blocking file calls | Removed from progress and most request paths. About 50 short ones remain at start-up, on the cookies file, and when files are removed |
| Missing limits on analyze, batch, thumbnail | Confirmed, fixed |
| Service worker version by hand | Confirmed, fixed |
| `npm run clean` on Windows | Confirmed, fixed |
| No browser tests | Added. They run for every pull request on Windows and Linux |

## 5. Speed work after the audit (2026-12-29)

Old and new versions ran right after each other on the same PC (i7-12700H, Intel Iris Xe). Its load changed a lot between runs, so these show the direction, not exact gains.

| Measurement | Before | After |
| :--- | ---: | ---: |
| Analyze a YouTube link, first one | 6.1 s | 5.0 s |
| Analyze a YouTube link, later ones | 6.2–6.8 s | 2.9–3.1 s |
| Small MP3 or video download after its analysis | 9.3–10.3 s | 4.5–4.7 s |
| 20 s of 1080p H.264, MP4 to MKV with Fast (copied: 37 MB instead of 17 MB) | 4.9 s or more | 0.4 s |
| 10 s of 1080p VP9 to MP4 with Fast | 3.3–5.1 s | 1.6–3.0 s |
| 20 s of 1080p to 720p, FFmpeg alone, processor time | about 25 s | about 2 s |
| Memory for the ready yt-dlp | 0 MB | 53 MB at rest, 68 MB after use, 0 MB after 5 idle minutes |

- **Default conversions** that have to encode take as long as before; the settings did not change.
- **Checked:** same formats and details as a normal yt-dlp run, cookies, playlists, the checked proxy of shared servers, cancelling, an engine update, a missing video, refused addresses, and a worker that cannot start.
- **Fallbacks seen working:** a 5120-pixel-wide video that the chip cannot encode was finished by the processor.
- **Not tested:** NVIDIA and AMD chips, because this PC has neither.

## 6. Windows app (version 2.2.0, released 2026-12-29)

GitHub Actions builds the installer, installs it on a clean Windows Server 2025 machine, uses it, updates it, and removes it (`tests/windows`). All 21 checks passed for the released 2.2.0 installer in run 52493894604. That machine runs everything as administrator; installing without administrator rights was only tried on the real Windows 11 PC below.

| Check on the installed app | Status |
| :--- | :--- |
| Install for the current user, start, uninstall; downloaded files stay | PASS |
| Convert and download with the bundled FFmpeg and yt-dlp; files land in the chosen folder; **Show in folder** | PASS |
| Folder dialog, also with a Khmer folder name | PASS |
| Files made by the page (history export) are saved without a question | PASS |
| Close to the tray, open again, one copy only, `pullio://` links | PASS |
| Start with Windows on and off, only for the current user | FIXED: running as administrator would have set it for everyone |
| Settings, history, and cookies after a restart; cookies unreadable on disk | PASS |
| Server stopped by force: starts again. App stopped by force during a conversion: nothing keeps running | PASS |
| Install over a running copy | PASS |
| Unsigned, foreign, changed, and older updates are refused | PASS |
| **Restart and update**, and updating when quitting | PASS |
| Updating without an open window | PASS |
| Real Windows 11 PC: install, download, tray icon and its menu, notification, Fast conversion | Works in 2.1.0 (test build), as reported by the project's owner on 2026-12-29 |
| Public release: download without signing in, checksum, signature | PASS |
| The updater against the real release: 2.1.0 finds, downloads, and accepts 2.2.0; 2.2.0 finds nothing newer | PASS. Run outside the installed app |
| Installing an update from the real release in the installed app | NOT TESTED. The checks above use a local stand-in for GitHub's download page |
| Real Windows 10 PC | NOT TESTED |

| Measurement | Result |
| :--- | ---: |
| Installer | 66.6 MB (192 MB installed) |
| Installing | 6–9 s |
| First start, later starts | 7.3 s, 0.8–1.4 s |
| Opening a closed window | 0.4–0.7 s |
| Memory with an open, idle window | 197 MB (page 106, yt-dlp 56, server 25, window 8) |
| Memory just after closing the window | 190 MB. The page is freed after 15 minutes and yt-dlp after 5; that state was not measured |
| Processor when idle | under 1% of one core |
| From **Restart and update** to the new window | 7–12 s |

**Security**

- The server uses a random port and answers only the app's own window. The page cannot call Windows; four such calls were refused in the installed app.
- Cookies are encrypted with a key that Windows protects for the account.
- Updates need an Ed25519 signature over version, size, and SHA-256. They are checked after the download and again right before installing. The matching private key is not in the repository or on GitHub.
- The build stops unless Node, FFmpeg, and yt-dlp are proven originals.
- Known problems in packages: 0 in npm. For the 456 Rust packages, only three "no longer maintained" notes, all in a Linux-only part.
- Not covered: the installer has no publisher certificate, so Windows warns when it is started. Other programs running under the same Windows account can read what the app can read.

### Smart copy and the browser button (new in 2.3.0)

Checked in the installed app on the same kind of machine, in run 52572089390. All 26 checks of that run passed: 22 on using the app and 4 on updating it.

| Check | Status |
| :--- | :--- |
| Smart copy is off at first. Then a copied video link is offered next to the clock, without taking the keyboard | PASS |
| Other text, links copied in Pullio itself, and copies marked as private are left alone | PASS |
| Copying in other programs while Smart copy is on | FIXED: Pullio read too early, and a copy in the installed-app test failed. It now waits a quarter second, and 15 of 15 copies worked there. A stand-in with the same reading steps on Windows 11: 4 of 12 failed before, 0 of 12 after |
| The browser button is off until it is set up; its steps open in the browser | PASS |
| The button's code in real Edge and Chrome 159, on a stand-in page at a YouTube address with strict script rules | PASS |
| The button starts Pullio, which then shows only the small window | PASS |
| A download from the small window goes on when that closes at once | PASS |
| A download cancelled in its first moment | FIXED: it was still added. Checked with a real download on Windows 11, outside the installed app |
| Dragging the button into a real bookmarks bar, Firefox, and the real YouTube page | NOT TESTED |

Copied text is read only while Smart copy is on. It stays on the computer, is not saved, and no website is contacted before a click.

### Browser extension (new in 2.4.0, not in a store)

Checked on Windows 11 on 2026-12-30. Unless a row says otherwise, the pages are stand-ins at the real addresses, and a stand-in takes the place of Pullio.

| Check | Status |
| :--- | :--- |
| `npm run test:e2e` with the 8 new tests | 46 of 46 in Chromium. In Firefox, 7 of the 8 new tests; Playwright cannot open the toolbar menu there |
| `npm run test:server` with the 3 new tests | 64 of 64 |
| The button appears on 11 websites, and on YouTube only in Firefox. It stays away from playlists, start pages, posts without a video, and other websites | PASS |
| Strict page rules and hostile page styles do not affect the button, and the page's own code cannot press it | PASS |
| A click sends one link without tracking parts, also after a double click. The page stays as it was | PASS |
| Keyboard, hiding on one website, Undo, toolbar menu | PASS |
| The version for Chrome and Edge contains nothing about YouTube, and the only permission is to save settings | PASS |
| Installed Chrome 159 and Edge 159 | PASS: button, click, help, hiding, and menu |
| Installed Firefox 162 on the real YouTube page | PASS: a click passed the right link to a stand-in program. The toolbar menu was not tried |
| One real page each, without signing in | The button appeared on Instagram, SoundCloud, Pinterest, and Bilibili, and on TikTok and Facebook, where the chosen videos no longer exist. Vimeo showed it on its "are you human" page. X refused the test browser, and Reddit showed a robot check |
| Links to Bilibili's English pages | FIXED: neither the extension nor the app recognized them. The video page switched to such an address by itself |
| Links without tracking parts | FIXED: several names from Reddit, X, TikTok, Instagram, and Facebook stayed in the link, and some tell who shared it. Now a link keeps only the parts it needs. Smart copy uses the same rule |
| SoundCloud help pages, tags, and lists counted as tracks | FIXED, also for Smart copy |
| Space after a click on the button | FIXED: it pressed the button again instead of pausing the video |
| A click in Firefox without Pullio | PASS: the page stays as it is |
| Installed app, with the extension in real Edge and Chrome 159 on a stand-in page: the button, the toolbar menu, and **Copy clean link** while Smart copy is on each open the small window | PASS on GitHub's Windows Server 2025, run 52756900661. All 27 checks of that run passed |
| The ZIP files as people use them: unpacked in the installed Edge and Chrome 159, and as a ZIP file in the installed Firefox 162 | PASS |
| While the browser asks whether to open another program | Clicks do not reach the page until someone answers. Seen in Chromium with another kind of link. On Linux, this made a test fail in one of four runs. The test no longer causes the question |
| Answering the browser's own "Open Pullio?" question, and real pages while signed in | NOT TESTED |

While **Browser button** is off, Pullio ignores the extension like the bookmark, because both send the same kind of link. That was checked with the link itself, not with the extension.

## 7. Still open

1. Douyin, XiaoHongShu, Vimeo, and Reddit with real cookies.
2. The Docker recipe in the README, and downloads from real sites on Linux and macOS.
3. A real iPhone and a real Android phone: installing, saving a file, sharing a link to Pullio.
4. Fast conversions on NVIDIA and AMD graphics chips.
5. The Windows app on a real Windows 10 PC.
6. A publisher certificate for the Windows installer.
7. Installing an update from a real GitHub release in the installed app.
8. The browser button in a real bookmarks bar, in Firefox, and on the real YouTube page.
9. The browser extension on real videos of Reddit, X, Vimeo, Douyin, and XiaoHongShu, and its toolbar menu in Firefox.
10. The extension is not in a store, by choice. So it needs developer mode in Edge and Chrome, does not update itself, and stays in Firefox only until that closes.


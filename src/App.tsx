import React, { lazy, Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { useAppState, useAppStore } from './store/useAppStore';
import FooterGroup from './components/FooterGroup';
import ScrollEffects from './components/ScrollEffects';
import { DesktopNavigation, DocumentTitle, MobileNavigation, TABS, type TabId } from './components/Navigation';
import {
  Link2, Sparkles, Loader2, Info, X,
  Settings as SettingsIcon, Download, Smartphone, AlertCircle, Layers,
  Compass, WifiOff, Zap
} from 'lucide-react';
import { cn, extractMediaUrl, detectMediaProvider } from './lib/utils';
import { ANALYSIS_TIMEOUT_MS, describeQueueResult, extractMediaUrls, openQueuedTransfers, queueLinks } from './lib/batch';
import { prefersReducedMotion, warmEngine } from './lib/browser';
import { desktop } from './lib/desktop';
import { getMediaErrorGuidance, mediaErrorNeedsCookies } from './lib/mediaErrors';
import { ProviderType } from './types';

const loadAnalyzePanel = () => import('./components/AnalyzePanel');
const AnalyzePanel = lazy(loadAnalyzePanel);
const DownloadProgress = lazy(() => import('./components/DownloadProgress'));
const HistoryPanel = lazy(() => import('./components/HistoryPanel'));
const SettingsPanel = lazy(() => import('./components/SettingsPanel'));
const ConverterPanel = lazy(() => import('./components/ConverterPanel'));
const AudioEnhancerStudio = lazy(() => import('./components/AudioEnhancerStudio'));
const AboutModal = lazy(() => import('./components/AboutModal'));
const PwaInstallModal = lazy(() => import('./components/PwaInstallModal'));
const BatchDownloadModal = lazy(() => import('./components/BatchDownloadModal'));

function PanelLoading() {
  return (
    <div className="glass-panel w-full max-w-4xl mx-auto mt-6 p-6 text-center text-sm text-neutral-400" role="status" aria-live="polite">
      Loading…
    </div>
  );
}

// Fast public test sample links for 1-click testing
const SAMPLE_LINKS = [
  { label: 'YouTube 4K 60fps', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
  { label: 'YouTube Music Track', url: 'https://www.youtube.com/watch?v=kJQP7kiw5Fk' },
  { label: 'TikTok Clip', url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173' },
  { label: 'Public Domain MP3', url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3' }
];

const SUPPORTED_PLATFORMS = [
  { name: 'YouTube', href: 'https://www.youtube.com' },
  { name: 'TikTok', href: 'https://www.tiktok.com' },
  { name: 'Douyin 抖音', href: 'https://www.douyin.com' },
  { name: 'Bilibili 哔哩哔哩', href: 'https://www.bilibili.com' },
  { name: 'Instagram', href: 'https://www.instagram.com' },
  { name: 'Facebook', href: 'https://www.facebook.com' },
  { name: 'Vimeo', href: 'https://vimeo.com' },
  { name: 'Pinterest', href: 'https://www.pinterest.com' },
  { name: 'XiaoHongShu 小红书', href: 'https://www.xiaohongshu.com' },
  { name: 'X / Twitter', href: 'https://x.com' },
  { name: 'Reddit', href: 'https://www.reddit.com' },
  { name: 'SoundCloud', href: 'https://soundcloud.com' },
];

const LINK_PLACEHOLDER = window.matchMedia('(min-width: 640px)').matches
  ? 'Paste video, audio or playlist URL (press / to focus)...'
  : 'Paste a link';

const isTab = (value: string | null | undefined): value is TabId => TABS.some((tab) => tab.id === value);

/** True once the text is a web address with more than a site's home page, so typing does not start an analysis halfway. */
function pointsToMedia(value: string): boolean {
  try {
    const address = new URL(value);
    return /^https?:$/.test(address.protocol) && (address.pathname.length > 1 || address.search.length > 1);
  } catch { return false; }
}

/** Plain words for a failed request. Browsers only say "Failed to fetch". */
function requestErrorMessage(error: unknown, signal: AbortSignal, fallback: string): string {
  if (signal.aborted && signal.reason instanceof Error) return signal.reason.message;
  if (error instanceof TypeError) return 'The Pullio server did not answer. Check the connection and retry.';
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function App() {
  const {
    url, setUrl,
    provider, setProvider,
    metadata, setMetadata,
    isAnalyzing, setIsAnalyzing,
    activeTab, setActiveTab,
    audioStudioSource, setAudioStudioSource,
    setPwaInstallPrompt,
    isPwaInstalled, setIsPwaInstalled,
    preferences, acceptDownloadResponse, recoverDownloads
  } = useAppState('url', 'setUrl', 'provider', 'setProvider', 'metadata', 'setMetadata', 'isAnalyzing', 'setIsAnalyzing',
    'activeTab', 'setActiveTab', 'audioStudioSource', 'setAudioStudioSource', 'setPwaInstallPrompt', 'isPwaInstalled',
    'setIsPwaInstalled', 'preferences', 'acceptDownloadResponse', 'recoverDownloads');

  const [isAboutOpen, setIsAboutOpen] = useState(false);
  const [isPwaModalOpen, setIsPwaModalOpen] = useState(false);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [batchModalUrls, setBatchModalUrls] = useState<string[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [batchUrlsDetected, setBatchUrlsDetected] = useState<string[]>([]);
  const [batchFailed, setBatchFailed] = useState(false);
  const [isQueueingBatch, setIsQueueingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ completed: 0, total: 0 });
  const [busyAction, setBusyAction] = useState<'analyze' | 'direct' | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastAnalyzedUrlRef = useRef<string>('');
  const requestControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void recoverDownloads();
    const recover = () => { if (!document.hidden) void recoverDownloads(); };
    window.addEventListener('online', recover); window.addEventListener('focus', recover);
    const timer = setInterval(() => { if (useAppStore.getState().activeTab === 'transfers') recover(); }, 30_000);
    return () => { clearInterval(timer); window.removeEventListener('online', recover); window.removeEventListener('focus', recover); };
  }, [recoverDownloads]);
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'auto' }); }, [activeTab]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => setToastMessage(null), 3000);
  };

  const cancelCurrentRequest = () => {
    requestIdRef.current += 1;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
  };

  /** Stop the running analysis and leave the page ready for another link. */
  const stopAnalysis = () => {
    cancelCurrentRequest();
    setIsAnalyzing(false);
    setBusyAction(null);
  };

  const clearLink = () => {
    if (busyAction === 'direct' || isQueueingBatch) return;
    stopAnalysis();
    lastAnalyzedUrlRef.current = '';
    setUrl('');
    setMetadata(null);
    setProvider('unknown');
    setAnalyzeError(null);
    setBatchUrlsDetected([]);
    setActiveTab('downloader');
    setToastMessage(null);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const openBatch = (urls: string[] = []) => {
    setBatchModalUrls(urls);
    setIsBatchModalOpen(true);
  };

  /** Text from the clipboard, a drop or another app. One link fills the field; several links become a batch. */
  const acceptText = (text: string, analyzeNow: boolean): 'batch' | 'link' | 'text' => {
    if (isAnalyzing) stopAnalysis();
    setActiveTab('downloader');
    setAnalyzeError(null);
    setBatchFailed(false);
    const links = extractMediaUrls(text);
    if (links.length > 1) {
      setUrl('');
      setBatchUrlsDetected(links);
      showToast(`${links.length} links found`);
      return 'batch';
    }
    const link = links[0] || text.trim();
    setBatchUrlsDetected([]);
    setUrl(link);
    setProvider(detectMediaProvider(link));
    if (links[0] && analyzeNow) void analyzeUrl(link);
    else if (links[0]) lastAnalyzedUrlRef.current = extractMediaUrl(link);
    return links[0] ? 'link' : 'text';
  };

  const handleUrlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isAnalyzing) stopAnalysis();
    const rawVal = e.target.value;
    // If raw mobile share text with enclosed URL was pasted/typed, cleanly extract
    const extracted = extractMediaUrl(rawVal);
    const val = (extracted && rawVal.includes('http') && rawVal.length > extracted.length + 5) ? extracted : rawVal;
    setUrl(val);
    setBatchUrlsDetected([]);
    setProvider(detectMediaProvider(val));
  };

  const handleInputPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    // A one-line field joins pasted lines into one broken address, so read several links here first.
    const text = e.clipboardData.getData('text');
    if (extractMediaUrls(text).length < 2) return;
    e.preventDefault();
    acceptText(text, false);
  };

  const analyzeUrl = async (targetUrl: string) => {
    const cleanUrl = extractMediaUrl(targetUrl);
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      setAnalyzeError('Enter a valid video, audio, or playlist URL to continue.');
      return;
    }
    lastAnalyzedUrlRef.current = cleanUrl;
    cancelCurrentRequest();
    const requestId = requestIdRef.current;
    const controller = new AbortController();
    requestControllerRef.current = controller;
    // The panel's code loads while the server works.
    void loadAnalyzePanel().catch(() => undefined);
    const timeoutId = window.setTimeout(() => {
      controller.abort(new DOMException('Media analysis timed out. Please retry the link.', 'TimeoutError'));
    }, ANALYSIS_TIMEOUT_MS);
    setBusyAction('analyze');
    setIsAnalyzing(true);
    setMetadata(null);
    setAnalyzeError(null);
    setBatchUrlsDetected([]);

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: cleanUrl }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (requestId !== requestIdRef.current) return;
      
      if (!res.ok) {
        if (data?.provider && data.provider !== 'unknown') {
          setProvider(data.provider as ProviderType);
        }
        throw new Error(data?.error || 'Failed to analyze URL');
      }
      if (typeof data?.title !== 'string' || !Array.isArray(data?.formats)) {
        throw new Error('The extractor returned incomplete media details. Please retry the link.');
      }
      
      setProvider(data.provider as ProviderType);
      setMetadata(data);

    } catch (err: any) {
      if (requestId !== requestIdRef.current) return;
      if (controller.signal.aborted && controller.signal.reason?.name !== 'TimeoutError') return;
      setAnalyzeError(requestErrorMessage(err, controller.signal, 'This link could not be analyzed.'));
      const fallbackProvider = detectMediaProvider(cleanUrl);
      if (fallbackProvider !== 'unknown') {
        setProvider(fallbackProvider);
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (requestId === requestIdRef.current) {
        requestControllerRef.current = null;
        setBusyAction(null);
        setIsAnalyzing(false);
      }
    }
  };

  const handleDirectDownload = async () => {
    const cleanUrl = extractMediaUrl(url);
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      setAnalyzeError('Enter a valid video, audio, or playlist URL to continue.');
      return;
    }

    cancelCurrentRequest();
    const requestId = requestIdRef.current;
    const controller = new AbortController();
    requestControllerRef.current = controller;
    // The server reads the media details before it queues the file, which takes as long as an analysis.
    const timeoutId = window.setTimeout(() => {
      controller.abort(new DOMException('The download request timed out. Please retry.', 'TimeoutError'));
    }, ANALYSIS_TIMEOUT_MS);
    setBusyAction('direct');
    setIsAnalyzing(true);
    setAnalyzeError(null);
    showToast("⚡ Starting direct download...");

    try {
      const res = await fetch('/api/queue/direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: cleanUrl,
          quality: preferences?.defaultFormat || '1080p',
          type: preferences?.defaultFormat?.startsWith('audio-') ? 'audio' : 'video',
          maxConcurrentDownloads: preferences.maxConcurrentDownloads,
          filenameTemplate: preferences.filenameTemplate, embedMetadata: preferences.embedMetadata,
          filenameQuality: preferences?.defaultFormat || 'best',
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (requestId !== requestIdRef.current) return;
      if (!res.ok) throw new Error(data?.error || 'Failed to start direct download');
      if (typeof data?.jobId !== 'string' || !data.jobId) {
        throw new Error('The server did not confirm the download job. Please retry.');
      }

      acceptDownloadResponse(data);
      setActiveTab('transfers');
      showToast(data.duplicate ? 'Opened the existing transfer for this media and format.' : `Queued: ${(data.title || 'Media').slice(0, 30)}…`);
      setUrl('');
      setMetadata(null);
    } catch (err: any) {
      if (requestId !== requestIdRef.current) return;
      if (controller.signal.aborted && controller.signal.reason?.name !== 'TimeoutError') return;
      setAnalyzeError(requestErrorMessage(err, controller.signal, 'Direct download failed.'));
    } finally {
      window.clearTimeout(timeoutId);
      if (requestId === requestIdRef.current) {
        requestControllerRef.current = null;
        setBusyAction(null);
        setIsAnalyzing(false);
      }
    }
  };

  useEffect(() => () => {
    requestControllerRef.current?.abort();
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
  }, []);

  // Dynamic Smart Analyze: Automatically analyzes when a valid URL is typed or pasted
  useEffect(() => {
    const clean = extractMediaUrl(url);
    if (!pointsToMedia(clean)) {
      lastAnalyzedUrlRef.current = '';
      return;
    }
    if (!preferences.autoAnalyzeOnPaste || isAnalyzing) return;
    if (lastAnalyzedUrlRef.current === clean) return;
    if (metadata && metadata.url === clean) return;

    const timer = setTimeout(() => {
      lastAnalyzedUrlRef.current = clean;
      analyzeUrl(clean);
    }, 650);

    return () => clearTimeout(timer);
  }, [url, metadata?.url, isAnalyzing, preferences.autoAnalyzeOnPaste]);

  const handlePaste = async () => {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      showToast('Clipboard access is unavailable. Paste the link into the input field.');
      searchInputRef.current?.focus();
      return;
    }
    if (!text.trim()) { showToast('The clipboard is empty. Copy a link first.'); return; }
    if (acceptText(text, preferences.autoAnalyzeOnPaste) === 'text') setAnalyzeError('The clipboard has no link. Copy a video, audio, or playlist URL first.');
    else if (!preferences.autoAnalyzeOnPaste) showToast('Link pasted');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter also confirms a word in Chinese, Japanese and Korean keyboards; that must not submit.
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || busyAction === 'direct') return;
    if (!url && batchUrlsDetected.length > 1) void handleBatchProcess(batchUrlsDetected);
    else void analyzeUrl(url);
  };

  // Drag and Drop URL handler
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (busyAction === 'direct' || isQueueingBatch) return;
    const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text');
    if (text) acceptText(text, true);
    else if (e.dataTransfer.files.length) showToast('Open the Converter tab to convert files from this device.');
  };

  // Batch URLs downloader
  const handleBatchProcess = async (urls: string[]) => {
    if (urls.length === 0 || isQueueingBatch) return;
    setIsQueueingBatch(true);
    setAnalyzeError(null);
    setBatchProgress({ completed: 0, total: urls.length });
    const format = preferences.defaultFormat || 'best';
    const isAudio = format.startsWith('audio');
    const container = isAudio ? 'mp3' : ['mp4', 'mkv', 'webm'].includes(preferences.defaultContainer) ? preferences.defaultContainer : 'mkv';
    const result = await queueLinks(urls, { itag: format, type: isAudio ? 'audio' : 'video', targetContainer: container },
      (completed) => setBatchProgress({ completed, total: urls.length }));
    setIsQueueingBatch(false);
    setUrl('');
    setProvider('unknown');
    if (result.failed.length === 0) {
      setBatchUrlsDetected([]);
      openQueuedTransfers(result);
      return;
    }
    if (result.queued || result.duplicates) showToast(describeQueueResult(result));
    setBatchFailed(true);
    setBatchUrlsDetected(result.failed.map((item) => item.url));
    setAnalyzeError(`Could not queue ${result.failed.length} link${result.failed.length === 1 ? '' : 's'}: ${result.firstError}`);
  };

  const goToTab = (tab: TabId) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  // PWA, Network & Keyboard Listeners
  useEffect(() => {
    const standaloneQuery = window.matchMedia('(display-mode: standalone)');
    const syncInstalledState = () => {
      const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
      setIsPwaInstalled(Boolean(desktop) || standaloneQuery.matches || iosStandalone);
    };
    syncInstalledState();
    standaloneQuery.addEventListener?.('change', syncInstalledState);

    // 1. Capture PWA beforeinstallprompt
    const handleBeforeInstall = (e: any) => {
      e.preventDefault();
      setPwaInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);

    // 2. Capture appinstalled
    const handleAppInstalled = () => {
      setIsPwaInstalled(true);
      setPwaInstallPrompt(null);
      showToast("Pullio installed as an app!");
    };
    window.addEventListener('appinstalled', handleAppInstalled);

    // 3. Online / Offline network listeners
    const handleOnline = () => {
      setIsOnline(true);
      showToast('You are online again');
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // 4. Clicking a notification asks the open window to show its tab
    const handleWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === 'OPEN_TAB' && isTab(event.data.tab)) setActiveTab(event.data.tab);
    };
    navigator.serviceWorker?.addEventListener('message', handleWorkerMessage);

    // The desktop app reports a link opened from another program, and files it put into the download folder.
    const handleDesktopLink = (event: Event) => { acceptText(String((event as CustomEvent).detail || ''), true); };
    const handleDesktopSaved = (event: Event) => {
      const { name, ok } = (event as CustomEvent<{ name: string; ok: boolean }>).detail;
      showToast(ok ? `Saved ${name} to your download folder` : `${name} could not be saved. Check your download folder in Settings.`);
    };
    // The small window next to the clock can add downloads as well.
    const handleDesktopTransfers = () => void useAppStore.getState().recoverDownloads();
    if (desktop) {
      window.addEventListener('pullio-link', handleDesktopLink);
      window.addEventListener('pullio-saved', handleDesktopSaved);
      window.addEventListener('pullio-transfers', handleDesktopTransfers);
    }

    // 5. Handle PWA Share Target & Query Parameters
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    if (isTab(tabParam)) setActiveTab(tabParam);

    // Apps put the link in different fields when they share.
    const shared = ['url', 'text', 'title'].map((name) => params.get(name) || '').join('\n').trim();
    if (shared && acceptText(shared, true) === 'text') setAnalyzeError('The shared text has no link. Share a video, audio, or playlist URL.');
    // Reloading the page should not open the same link or tab again.
    if (shared || tabParam) window.history.replaceState({}, '', window.location.pathname);

    // 6. Global error handling and keyboard shortcuts
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason as { name?: string; message?: string } | undefined;
      if (reason?.name === 'AbortError') return;
      console.error('Unhandled Pullio promise rejection:', event.reason);
      showToast('Something unexpected happened. Please retry that action.');
    };
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      // Never hijack "/" while the user is typing in a field (cookie text, templates, batch links…) or using a dialog.
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      // The search box only exists on the Downloader tab, so switch there first.
      if (useAppStore.getState().activeTab !== 'downloader') setActiveTab('downloader');
      setTimeout(() => searchInputRef.current?.focus(), 50);
    };
    window.addEventListener('keydown', handleGlobalKeyDown);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneQuery.removeEventListener?.('change', syncInstalledState);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      navigator.serviceWorker?.removeEventListener('message', handleWorkerMessage);
      window.removeEventListener('pullio-link', handleDesktopLink);
      window.removeEventListener('pullio-saved', handleDesktopSaved);
      window.removeEventListener('pullio-transfers', handleDesktopTransfers);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    fetch('/api/queue/config', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxConcurrentDownloads: preferences.maxConcurrentDownloads }),
    })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok || data?.maxConcurrentDownloads !== preferences.maxConcurrentDownloads) {
          throw new Error(data?.error || 'The server did not apply the saved download queue limit.');
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.warn('Could not apply the saved download queue limit:', error);
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [preferences.maxConcurrentDownloads]);

  useEffect(() => {
    document.documentElement.setAttribute('data-provider', provider);
  }, [provider]);

  const showHero = activeTab === 'downloader' && !metadata && !isAnalyzing;

  return (
      <div className="min-h-screen flex flex-col relative font-sans overflow-x-clip selection:bg-[var(--accent)] selection:text-black bg-[#030303] text-neutral-100">
      <DocumentTitle />
      <ScrollEffects resetKey={`${activeTab}:${isAnalyzing}`} />

      {/* ─── OFFLINE NOTIFICATION PILL ─────────────────────────────────────── */}
      <div role="status" className="offline-pill fixed left-1/2 -translate-x-1/2 z-50 pointer-events-none w-max max-w-[calc(100vw-2rem)]">
        {!isOnline && (
          <div className="fade-in px-3.5 py-1.5 bg-[#2a1d06] border border-amber-500/40 rounded-full text-amber-300 text-xs font-bold flex items-center gap-2 shadow-2xl">
            <WifiOff className="size-3.5 text-amber-400 shrink-0" />
            <span>You are offline. New links need a connection.</span>
          </div>
        )}
      </div>

      {/* ─── DESKTOP & TABLET HEADER BAR ─────────────────────────────────────── */}
      <header className="app-header sticky top-0 p-3 sm:p-4 md:px-8 lg:px-10 flex justify-between items-center z-40 w-full backdrop-blur-xl border-b">
        <div className="w-full max-w-7xl mx-auto flex justify-between items-center gap-2 sm:gap-4">
          {/* Logo */}
          <button
            type="button"
            onClick={() => { setActiveTab('downloader'); }}
            className="flex items-center gap-2.5 cursor-pointer group shrink-0"
            aria-label="Pullio home"
          >
            <img src="/favicon.svg" alt="" className="size-8 rounded-[8px] shadow-md" width="32" height="32" />
            <span className="text-lg sm:text-xl font-bold tracking-tight">
              Pull<span className="text-[var(--accent-ink)] transition-colors duration-200">io</span>
            </span>
          </button>

          {/* Navigation Tabs Pill (Desktop) */}
          <DesktopNavigation />

          {/* Header Action Buttons: Batch, PWA Install & Engine Modal */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openBatch()}
              className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 sm:px-3 bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white border border-white/10 rounded-[8px] text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer min-h-8"
              title="Open Multi-URL Batch Downloader"
              aria-label="Batch download"
            >
              <Layers className="size-3.5 text-[var(--accent-ink)]" />
              <span className="hidden sm:inline">Batch</span>
            </button>

            {!isPwaInstalled && (
              <button
                onClick={() => setIsPwaModalOpen(true)}
                className="hidden xl:flex items-center gap-1.5 py-1.5 px-3 bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-300 border border-indigo-500/40 rounded-[8px] text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
              >
                <Smartphone className="size-3.5" /> Install PWA
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsAboutOpen(true)}
              className="hover:text-white transition-colors cursor-pointer font-bold uppercase tracking-wider text-xs flex items-center justify-center gap-1.5 py-1.5 px-2.5 sm:px-3 bg-white/5 border border-white/10 rounded-[8px] text-gray-400 min-h-8"
              title="About Pullio and its engine"
              aria-label="Engine information"
            >
              <Info className="size-3.5 text-[var(--accent-ink)]" />
              <span className="hidden sm:inline">Engine</span>
            </button>
          </div>
        </div>
      </header>

      {/* ─── MAIN CONTENT ────────────────────────────────────────────────────── */}
      <main className="flex-1 flex flex-col items-center justify-start px-4 w-full min-w-0 z-10 pb-12 lg:pb-20 pt-4 max-w-7xl mx-auto">
        {!showHero && <h1 className="sr-only">Pullio {TABS.find((tab) => tab.id === activeTab)?.label}</h1>}
        {activeTab === 'converter' && (
          <div className="w-full">
            <Suspense fallback={<PanelLoading />}><ConverterPanel /></Suspense>
          </div>
        )}

        {activeTab === 'transfers' && (
          <div className="w-full">
            <Suspense fallback={<PanelLoading />}><DownloadProgress /></Suspense>
          </div>
        )}

        {activeTab === 'history' && (
          <div className="w-full">
            <Suspense fallback={<PanelLoading />}><HistoryPanel /></Suspense>
          </div>
        )}

        {activeTab === 'settings' && (
          <div className="w-full">
            <Suspense fallback={<PanelLoading />}><SettingsPanel onShowInstallHelp={() => setIsPwaModalOpen(true)} /></Suspense>
          </div>
        )}

        {activeTab === 'downloader' && (
          <>
            {/* Hero Section with Scroll Reveal */}
              {showHero && (
                <div className="hero-in text-center w-full max-w-4xl pt-4 sm:pt-8 pb-3">
                  <h1 className="text-3xl sm:text-5xl md:text-6xl font-extrabold tracking-tighter mb-3 text-white leading-tight">
                    Download Media <span className="text-[var(--accent-ink)] transition-colors duration-200">Instantly</span>
                  </h1>
                  <p className="text-gray-400 text-xs sm:text-base md:text-lg mb-6 max-w-xl mx-auto leading-relaxed">
                    Universal video &amp; audio extractor. Supports YouTube, TikTok, <span className="whitespace-nowrap">Douyin (抖音)</span>, Instagram, Facebook, Bilibili, Vimeo, Pinterest, <span className="whitespace-nowrap">XiaoHongShu (小红书)</span>, Reddit, SoundCloud, and X.
                  </p>
                </div>
              )}

            {/* Smart Search Bar Container */}
            <div
              className={cn(
                "w-full z-20",
                showHero ? "max-w-2xl" : "max-w-3xl"
              )}
              onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragOver(false);
              }}
              onDrop={handleDrop}
            >
              <div className="relative group">
                <div 
                  className="absolute inset-0 bg-[var(--accent)]/[0.08] blur-xl rounded-[10px] transition-opacity duration-200 opacity-75 pointer-events-none transform-gpu"
                  style={{
                    boxShadow: `0 0 40px 10px rgba(var(--accent-rgb), 0.15)`,
                  }}
                ></div>
                
                <div className={cn(
                  "link-field relative bg-[#0b0b0b]/90 border rounded-[10px] p-1.5 sm:p-2 flex items-center transition-[border-color] duration-150",
                  isDragOver ? "border-[var(--accent)]" : "border-white/10"
                )}>
                  <label htmlFor="media-link" className="pl-3 pr-1 sm:pl-4 sm:pr-2 text-neutral-400 shrink-0">
                    <Link2 className="size-5 text-[var(--accent-ink)]" />
                    <span className="sr-only">Video, audio or playlist link</span>
                  </label>

                  <input
                    id="media-link"
                    ref={searchInputRef}
                    type="url"
                    inputMode="url"
                    enterKeyHint="go"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder={LINK_PLACEHOLDER}
                    className="flex-1 bg-transparent border-none outline-none text-white text-base placeholder:text-neutral-400 py-2 px-1 sm:px-2 appearance-none min-w-0 text-ellipsis"
                    value={url}
                    onChange={handleUrlChange}
                    onFocus={warmEngine}
                    onPaste={handleInputPaste}
                    onKeyDown={handleKeyDown}
                    readOnly={busyAction === 'direct'}
                  />
                  
                  {(url || metadata || batchUrlsDetected.length > 0 || analyzeError) && (
                    <button
                      type="button"
                      onClick={clearLink}
                      title="Clear link and return to the downloader home"
                      aria-label="Clear link and return to the downloader home"
                      disabled={busyAction === 'direct' || isQueueingBatch}
                      className="size-9 flex items-center justify-center text-neutral-400 hover:text-white transition-colors shrink-0 mr-1 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <X className="size-4" />
                    </button>
                  )}

                  <div className="pr-1 flex items-center gap-1.5 sm:gap-2 shrink-0">
                    {url && (!metadata || url !== metadata.url) && batchUrlsDetected.length === 0 && (
                      <div className="flex items-center gap-1.5 sm:gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDirectDownload()}
                          disabled={isAnalyzing}
                          className="h-9 sm:h-10 px-3 sm:px-4 bg-emerald-500 hover:bg-emerald-400 text-black font-extrabold transition-colors flex items-center justify-center gap-1.5 text-xs sm:text-sm cursor-pointer disabled:opacity-50 shadow-md rounded-[8px]"
                          title="Download now with your default quality from Settings"
                          aria-label="Direct download with your default quality"
                        >
                          {busyAction === 'direct' ? <Loader2 className="size-4 animate-spin" /> : <Zap className="size-4 fill-black" />}
                          <span className="hidden sm:inline">Direct</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void analyzeUrl(url)}
                          disabled={isAnalyzing}
                          aria-label="Analyze link"
                          className="h-9 sm:h-10 px-3.5 sm:px-6 rounded-[8px] flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm cursor-pointer disabled:opacity-50 btn-accent shadow-lg"
                        >
                          {busyAction === 'analyze' ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                          <span className="hidden min-[360px]:inline">Analyze</span>
                        </button>
                      </div>
                    )}

                    {!url && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openBatch()}
                          className="h-9 sm:h-10 px-3 sm:px-4 rounded-[8px] bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer border border-white/5"
                          title="Open Multi-URL Batch Downloader"
                          aria-label="Batch download"
                        >
                          <Layers className="size-3.5 text-[var(--accent-ink)]" />
                          <span className="hidden min-[400px]:inline">Batch</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePaste()}
                          className="h-9 sm:h-10 px-3.5 sm:px-6 rounded-[8px] bg-white/10 hover:bg-white/20 text-white text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer"
                        >
                          Paste
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Sample Link Quick Pills (Helpful for instant testing) */}
              {showHero && !url && (
                <div className="mt-3 flex items-center justify-center flex-wrap gap-2 text-[11px] text-gray-400">
                  <span className="flex items-center gap-1">
                    <Compass className="size-3 text-[var(--accent-ink)]" /> Try test links:
                  </span>
                  {SAMPLE_LINKS.map(s => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => acceptText(s.url, true)}
                      className="px-2.5 py-1 rounded-full bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white border border-white/5 transition-colors cursor-pointer font-medium"
                    >
                      {s.label}
                    </button>
                  ))}
                  <p className="basis-full text-center text-xs text-gray-400 mt-0.5">
                    Paste a link, choose a format, then save the file. Use Batch for multiple links.
                  </p>
                </div>
              )}

              {/* Multi-URL / Batch Detected Notification */}
              {batchUrlsDetected.length > 0 && (
                <div className="fade-in mt-3 p-4 rounded-[10px] bg-white/5 border border-white/10 flex flex-col sm:flex-row sm:flex-wrap items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Layers className="size-5 text-[var(--accent-ink)] shrink-0" />
                    <div>
                      <h2 className="text-xs font-bold text-white">
                        {batchFailed ? 'Not queued' : 'Links found'} ({batchUrlsDetected.length} link{batchUrlsDetected.length === 1 ? '' : 's'})
                      </h2>
                      <p className="text-[11px] text-gray-400 mt-0.5">
                        {batchFailed
                          ? `${batchUrlsDetected.length === 1 ? 'This link' : 'These links'} could not be queued. Retry or change the output format.`
                          : 'Download all with your default format, or choose another one first.'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => openBatch(batchUrlsDetected)}
                      disabled={isQueueingBatch}
                      className="flex-1 sm:flex-none px-3.5 py-2 rounded-[8px] bg-white/10 hover:bg-white/20 text-white text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="size-3.5 text-[var(--accent-ink)]" />
                      Customize
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBatchProcess(batchUrlsDetected)}
                      disabled={isQueueingBatch}
                      className="flex-1 sm:flex-none px-4 py-2 rounded-[8px] text-xs uppercase tracking-wider btn-accent cursor-pointer shrink-0 disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-md whitespace-nowrap"
                    >
                      {isQueueingBatch ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                      {isQueueingBatch ? `Queueing ${batchProgress.completed}/${batchProgress.total}` : batchFailed ? 'Retry' : 'Download All'}
                    </button>
                  </div>
                  {isQueueingBatch && (
                    <div className="basis-full w-full h-1 bg-white/10 rounded-full overflow-hidden" role="progressbar" aria-label="Queueing links" aria-valuemin={0} aria-valuemax={batchProgress.total} aria-valuenow={batchProgress.completed}>
                      <div className="progress-fill h-full w-full" style={{ transform: `translateX(${batchProgress.total ? (batchProgress.completed / batchProgress.total) * 100 - 100 : -100}%)` }} />
                    </div>
                  )}
                </div>
              )}

              {/* Inline Analysis Error Banner with Actionable Recovery */}
              {analyzeError && !isAnalyzing && (
                <div role="alert" className="fade-in mt-3 p-3.5 rounded-[10px] bg-red-950/40 border border-red-500/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                  <div className="flex items-start gap-2.5 text-red-300 min-w-0 flex-1">
                    <AlertCircle className="size-4 text-red-400 shrink-0" />
                    <div className="min-w-0 break-words">
                      <p className="leading-relaxed font-medium">{analyzeError}</p>
                      <p className="text-[11px] text-red-200 mt-1 leading-relaxed">{getMediaErrorGuidance(analyzeError)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto justify-end">
                    {mediaErrorNeedsCookies(analyzeError) && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('settings');
                          setAnalyzeError(null);
                        }}
                        className="px-3 py-1.5 rounded-[6px] text-xs uppercase tracking-wider cursor-pointer flex items-center gap-1.5 shadow-md btn-accent whitespace-nowrap"
                      >
                        <SettingsIcon className="size-3" />
                        Configure Cookies
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setAnalyzeError(null)}
                      className="px-2.5 py-1 min-h-7 text-gray-300 hover:text-white text-xs cursor-pointer"
                    >
                      Dismiss
                    </button>
                    {url && (
                      <button
                        type="button"
                        onClick={() => void analyzeUrl(url)}
                        className="px-3 py-1.5 rounded-[6px] bg-red-500/20 hover:bg-red-500/30 text-red-200 border border-red-500/30 text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                      >
                        Try Again
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Analyzing Indicator */}
            {isAnalyzing && (
              <div className="fade-in flex flex-col items-center text-[var(--accent-ink)] py-6" role="status">
                <Loader2 className="size-8 animate-spin mb-3 text-[var(--accent-ink)]" />
                <p className="font-mono text-xs uppercase tracking-widest text-neutral-400">{busyAction === 'direct' ? 'Starting your download…' : 'Extracting available media streams…'}</p>
              </div>
            )}

            {/* Analyze Panel (Single or Playlist) */}
            <p role="status" className="sr-only">{metadata && !isAnalyzing ? `Ready to download: ${metadata.title}` : ''}</p>
            {metadata && !isAnalyzing && (
              <div key={metadata.url} className="fade-in w-full">
                <Suspense fallback={<PanelLoading />}><AnalyzePanel /></Suspense>
              </div>
            )}
          </>
        )}
      </main>

      {/* ─── NATIVE MOBILE BOTTOM NAVIGATION BAR (Phones) ──────────────────────── */}
      <MobileNavigation />

      {/* ─── RESPONSIVE FOOTER ───────────────────────────────────────────────── */}
      <footer className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-6 z-10" aria-label="Site footer">
        <div className="rounded-2xl border border-white/10 bg-white/[0.025] px-4 py-2 sm:px-6 sm:py-6">
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.7fr)_minmax(15rem,1fr)] gap-2 sm:gap-6 lg:gap-10">
            <FooterGroup title="Supported platforms" detail={`${SUPPORTED_PLATFORMS.length} platforms · video & audio`}>
              <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
                {SUPPORTED_PLATFORMS.map((platform) => (
                  <a
                    key={platform.name}
                    href={platform.href}
                    target="_blank"
                    rel="noreferrer"
                    className="touch-target flex items-center justify-center min-h-11 sm:min-h-9 rounded-lg sm:rounded-full border border-white/10 bg-black/30 px-2.5 py-2 text-[11px] sm:text-xs font-semibold text-neutral-400 transition-colors hover:border-[var(--accent)]/40 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  >
                    {platform.name}
                  </a>
                ))}
              </div>
            </FooterGroup>

            <div className="border-t border-white/10 pt-2 sm:pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
              <FooterGroup title="Media tools" detail="Download, convert & enhance">
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { label: 'Video & audio', action: () => goToTab('downloader') },
                    { label: 'Batch downloads', action: () => openBatch() },
                    { label: 'File converter', action: () => goToTab('converter') },
                    { label: 'Audio studio', action: () => { goToTab('converter'); showToast('Add a file, then choose Enhance audio to open the studio.'); } },
                  ].map((tool) => <button key={tool.label} type="button" onClick={tool.action} className="min-h-11 rounded-lg border border-white/10 px-3 py-2 text-left text-xs text-neutral-300 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">{tool.label}</button>)}
                </div>
                <p className="mt-3 text-[11px] leading-relaxed text-neutral-400">Powered by yt-dlp &amp; FFmpeg.</p>
              </FooterGroup>
            </div>
          </div>
          <div className="mt-3 sm:mt-5 border-t border-white/10 pt-3 pb-2 sm:pb-0 flex flex-col sm:flex-row gap-1 sm:justify-between text-[11px] leading-relaxed text-neutral-400"><span>Use content you own or have permission to save.</span><span>&copy; {new Date().getFullYear()} Pullio</span></div>
        </div>
      </footer>

      {/* Interactive Toast Notification */}
      <div role="status" className="app-toast-region">
        {toastMessage && (
          <div className="app-toast">
            <Sparkles className="size-3.5 text-[var(--accent-ink)] shrink-0" />
            <span className="min-w-0 break-words">{toastMessage}</span>
          </div>
        )}
      </div>

      {/* Dialogs load when they are opened */}
      <Suspense fallback={null}>
        {isAboutOpen && <AboutModal onClose={() => setIsAboutOpen(false)} />}
        {isPwaModalOpen && <PwaInstallModal onClose={() => setIsPwaModalOpen(false)} />}
        {isBatchModalOpen && <BatchDownloadModal onClose={() => setIsBatchModalOpen(false)} initialUrls={batchModalUrls} />}
        {audioStudioSource && <AudioEnhancerStudio source={audioStudioSource} onClose={() => setAudioStudioSource(null)} />}
      </Suspense>
    </div>
  );
}

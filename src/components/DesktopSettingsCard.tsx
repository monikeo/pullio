import { useEffect, useState } from 'react';
import { FolderOpen, Loader2, MonitorDown } from 'lucide-react';
import { DesktopSettings, UpdateStatus, desktopRequest, showInFolder } from '../lib/desktop';

const BUTTON = 'px-3 py-2 rounded-[8px] text-xs font-bold min-h-[36px] cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60';
const CHECKBOX = 'size-5 accent-[var(--accent)] rounded cursor-pointer shrink-0 disabled:opacity-40';

/** The installed version, and what is new. */
function UpdateRow({ first }: { first: UpdateStatus }) {
  const [update, setUpdate] = useState(first);
  const [error, setError] = useState<string | null>(null);
  const isBusy = update.phase === 'checking' || update.phase === 'downloading';

  useEffect(() => {
    // Pullio also looks by itself, so a result can appear at any time while this page is open.
    const read = () => { if (isBusy || !document.hidden) desktopRequest<UpdateStatus>('/update').then(setUpdate, () => {}); };
    const timer = setInterval(read, isBusy ? 700 : 5000);
    return () => clearInterval(timer);
  }, [isBusy]);

  const act = async (action: 'check' | 'install') => {
    setError(null);
    try { setUpdate(await desktopRequest<UpdateStatus>(`/update/${action}`, {}, 60_000)); } catch (reason) { setError((reason as Error).message); }
  };

  const text = {
    off: 'This test version does not look for updates.',
    idle: 'Pullio looks for a new version once a day.',
    checking: 'Looking for a new version…',
    current: 'You have the newest version.',
    downloading: `Downloading Pullio ${update.next}: ${update.progress ?? 0}%`,
    ready: `Pullio ${update.next} is ready. It was checked and is signed by Pullio.`,
    failed: update.error,
  }[update.phase];

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="min-w-0">
        <h4 className="text-xs font-bold text-white">Version {update.version}</h4>
        {/* The percentage changes too often to be read out. */}
        <p role={update.phase === 'failed' ? 'alert' : update.phase === 'downloading' ? undefined : 'status'} className={`text-xs mt-1 ${update.phase === 'failed' ? 'text-red-300' : 'text-neutral-300'}`}>{text}</p>
        {error && <p role="alert" className="text-xs mt-1 text-red-300">{error}</p>}
      </div>
      {update.phase !== 'off' && <button type="button" disabled={isBusy} onClick={() => void act(update.phase === 'ready' ? 'install' : 'check')}
        className={`${BUTTON} shrink-0 ${update.phase === 'ready' ? 'btn-accent' : 'bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-200'}`}>
        {isBusy && <Loader2 className="size-3.5 animate-spin" />} {update.phase === 'ready' ? 'Restart and update' : 'Check for updates'}
      </button>}
    </div>
  );
}

/** Desktop app only: where files go, and how the app behaves in Windows. */
export default function DesktopSettingsCard() {
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [busy, setBusy] = useState<'folder' | 'keepRunning' | 'autostart' | 'autoUpdate' | 'smartCopy' | 'browserButton' | null>(null);
  const [message, setMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  useEffect(() => {
    let current = true;
    desktopRequest<DesktopSettings>('').then((value) => { if (current) setSettings(value); }, (error: Error) => { if (current) setMessage({ text: error.message, isError: true }); });
    return () => { current = false; };
  }, []);

  const run = async (name: NonNullable<typeof busy>, work: () => Promise<string | null>) => {
    setBusy(name); setMessage(null);
    try { const text = await work(); if (text) setMessage({ text }); } catch (error) { setMessage({ text: (error as Error).message, isError: true }); }
    setBusy(null);
  };

  const chooseFolder = () => run('folder', async () => {
    // The Windows dialog stays open as long as the person needs.
    const { folder, changed } = await desktopRequest<{ folder: string; changed: boolean }>('/folder', {}, 16 * 60_000);
    setSettings((value) => value && { ...value, folder });
    return changed ? 'New files go to this folder. Earlier files stay where they are.' : null;
  });

  const setUpButton = () => run('browserButton', async () => {
    await desktopRequest('/bookmark', {});
    setSettings((value) => value && { ...value, browserButton: true });
    return 'The browser button is on. The steps to add it are open in your browser.';
  });

  const toggle = (name: 'keepRunning' | 'autostart' | 'autoUpdate' | 'smartCopy' | 'browserButton', enabled: boolean) => run(name, async () => {
    const show = (checked: boolean) => setSettings((value) => value && { ...value, [name]: checked });
    show(enabled);
    try { await desktopRequest('/settings', { [name]: enabled }); } catch (error) { show(!enabled); throw error; }
    return null;
  });

  return (
    <section aria-label="Windows app" className="p-5 rounded-[12px] bg-white/5 border border-white/10 flex flex-col gap-4">
      <div className="flex items-center gap-2.5">
        <div className="size-9 rounded-[8px] bg-[var(--accent)]/15 border border-[var(--accent)]/30 flex items-center justify-center text-[var(--accent-ink)] shrink-0"><MonitorDown className="size-4" /></div>
        <div>
          <h3 className="text-sm font-bold text-white">Windows App</h3>
          <p className="text-[11px] text-gray-400">Where finished files go, and how Pullio runs in Windows</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-xs font-bold text-white">Download folder</h4>
          <p className="text-xs text-neutral-300 mt-1 break-all">{settings?.folder ?? 'Loading…'}</p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button type="button" disabled={!settings} onClick={() => void showInFolder().then((text) => { if (text) setMessage({ text, isError: true }); })} className={`${BUTTON} bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-200`}><FolderOpen className="size-3.5" /> Open</button>
          <button type="button" disabled={!settings || busy !== null} onClick={() => void chooseFolder()} className={`${BUTTON} btn-accent`}>{busy === 'folder' && <Loader2 className="size-3.5 animate-spin" />} Change folder</button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <label htmlFor="browser-button" className="min-w-0 cursor-pointer">
          <span className="text-xs font-bold text-white block">Browser button</span>
          <span className="text-[11px] text-gray-400 block mt-0.5 leading-snug">Send the page you are on to Pullio with one click in your bookmarks bar. When this is off, Pullio ignores that click.</span>
        </label>
        <div className="flex items-center justify-between gap-3 shrink-0 min-h-11">
          <button type="button" disabled={!settings || busy !== null} onClick={() => void setUpButton()} className={`${BUTTON} bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-200`}>Set it up</button>
          <input id="browser-button" type="checkbox" checked={settings?.browserButton ?? false} disabled={!settings || busy !== null} onChange={(event) => void toggle('browserButton', event.target.checked)} className={CHECKBOX} />
        </div>
      </div>

      {([
        ['smartCopy', 'Smart copy', 'Copy a video link in any browser, and a small window offers the download. Pullio looks the link up only when you click.'],
        ['keepRunning', 'Keep running when the window is closed', 'Downloads continue, and Pullio stays next to the clock. Quit it from that icon.'],
        ['autostart', 'Start with Windows', 'Pullio starts in the background when you sign in'],
        ['autoUpdate', 'Update automatically', 'New versions are checked and installed when you quit Pullio or do not use it'],
      ] as const).filter(([name]) => name !== 'autoUpdate' || settings && settings.update.phase !== 'off').map(([name, title, help]) => (
        <label key={name} className="flex items-center justify-between gap-3 cursor-pointer min-h-11">
          <span>
            <span className="text-xs font-bold text-white block">{title}</span>
            <span className="text-[11px] text-gray-400 block mt-0.5 leading-snug">{help}</span>
          </span>
          <input type="checkbox" checked={settings?.[name] ?? false} disabled={!settings || busy !== null} onChange={(event) => void toggle(name, event.target.checked)} className={CHECKBOX} />
        </label>
      ))}

      {settings && <UpdateRow first={settings.update} />}

      {message && <p role={message.isError ? 'alert' : 'status'} className={`text-xs ${message.isError ? 'text-red-300' : 'text-emerald-300'}`}>{message.text}</p>}
    </section>
  );
}

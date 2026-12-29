import React, { useEffect } from 'react';
import { DownloadCloud, History, Repeat, Settings as SettingsIcon, Sparkles } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { cn } from '../lib/utils';

export const TABS = [
  { id: 'downloader', label: 'Downloader', short: 'Download', Icon: Sparkles },
  { id: 'converter', label: 'Converter', short: 'Convert', Icon: Repeat },
  { id: 'transfers', label: 'Transfers', short: 'Transfers', Icon: DownloadCloud },
  { id: 'history', label: 'History', short: 'History', Icon: History },
  { id: 'settings', label: 'Settings', short: 'Settings', Icon: SettingsIcon },
] as const;

export type TabId = (typeof TABS)[number]['id'];

const isRunning = (job: { status: string }) => job.status === 'downloading' || job.status === 'queued';

function TabCount({ tab, className }: { tab: TabId; className: string }) {
  // Each badge reads only its own number, so download progress does not redraw the rest of the page.
  const count = useAppStore((state) => tab === 'transfers' ? Object.values(state.activeJobs).filter(isRunning).length
    : tab === 'converter' ? state.conversionQueue.length : 0);
  if (!count) return null;
  return (
    <span className={cn('rounded-full text-white font-mono font-bold', tab === 'transfers' ? 'bg-red-600' : 'bg-indigo-600', className)}>
      {count}<span className="sr-only">{tab === 'transfers' ? ' running' : count === 1 ? ' file' : ' files'}</span>
    </span>
  );
}

export function DesktopNavigation() {
  const activeTab = useAppStore((state) => state.activeTab);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  return (
    <nav aria-label="Main navigation" className="hidden lg:flex items-center bg-black/60 border border-white/10 rounded-[10px] p-1 gap-0.5">
      {TABS.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => setActiveTab(id)}
          aria-current={activeTab === id ? 'page' : undefined}
          className={cn(
            'px-3.5 py-1.5 rounded-[8px] text-xs font-bold uppercase tracking-wider transition-colors flex items-center gap-1.5 cursor-pointer',
            activeTab === id ? 'accent-fill shadow' : 'text-neutral-400 hover:text-white',
          )}
        >
          <Icon className="size-3.5" />
          {label}
          <TabCount tab={id} className="ml-1 px-1.5 text-[10px]" />
        </button>
      ))}
    </nav>
  );
}

export function MobileNavigation() {
  const activeTab = useAppStore((state) => state.activeTab);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  return (
    <nav aria-label="Mobile and tablet navigation" className="app-bottom-nav lg:hidden fixed bottom-0 left-0 right-0 z-50 bg-[#080808]/95 backdrop-blur-lg border-t border-white/10 px-1 py-1.5 flex items-center justify-around shadow-2xl safe-area-pb">
      {TABS.map(({ id, short, Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => setActiveTab(id)}
          aria-current={activeTab === id ? 'page' : undefined}
          className={cn(
            'flex flex-col items-center justify-center gap-1 py-1 px-2 min-h-[44px] rounded-[8px] transition-colors cursor-pointer flex-1',
            activeTab === id ? 'text-[var(--accent-ink)] font-bold' : 'text-gray-400 hover:text-white',
          )}
        >
          <span className="relative">
            <Icon className="size-5" />
            <TabCount tab={id} className="absolute -top-1.5 -right-3 px-1 min-w-4 text-center text-[10px] leading-4" />
          </span>
          <span className="text-[10px] tracking-wider uppercase font-semibold">{short}</span>
        </button>
      ))}
    </nav>
  );
}

/** Shows overall transfer progress in the browser tab title, so it is visible from other tabs. */
export function DocumentTitle() {
  const title = useAppStore((state) => {
    const running = Object.values(state.activeJobs).filter(isRunning);
    if (!running.length) return 'Pullio · Universal Media Downloader & Converter';
    const average = Math.round(running.reduce((total, job) => total + (job.progress || 0), 0) / running.length);
    return `(${running.length}) ${average}% · Pullio`;
  });
  useEffect(() => { document.title = title; }, [title]);
  return null;
}

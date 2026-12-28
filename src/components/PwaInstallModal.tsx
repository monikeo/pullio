import React from 'react';
import { useAppState } from '../store/useAppStore';
import { Zap, Share2, CheckCircle2, Shield, WifiOff } from 'lucide-react';
import Dialog, { DialogCloseButton } from './Dialog';
import { isAppleMobile } from '../lib/browser';

const PERKS = [
  [Zap, 'text-[var(--accent-ink)]', 'Instant Load Speed'],
  [WifiOff, 'text-emerald-400', 'Opens Without a Connection'],
  [Share2, 'text-indigo-400', 'Direct Share Target'],
  [Shield, 'text-amber-400', 'Zero Browser Bars'],
] as const;

export default function PwaInstallModal({ onClose }: { onClose: () => void }) {
  const { pwaInstallPrompt, triggerInstall, isPwaInstalled } = useAppState('pwaInstallPrompt', 'triggerInstall', 'isPwaInstalled');

  const handleInstallClick = async () => {
    if (await triggerInstall()) onClose();
  };

  return (
    <Dialog onClose={onClose} labelledBy="pwa-install-title" className="max-w-md">
      <div className="p-5 sm:p-7">
        <div className="flex justify-between items-start gap-3 mb-5">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/favicon.svg" alt="" className="size-10 rounded-[10px] shadow-lg shrink-0" width="40" height="40" />
            <div className="min-w-0">
              <h2 id="pwa-install-title" className="text-lg font-bold text-white leading-snug">Install Pullio</h2>
              <p className="text-xs text-gray-400 font-medium">Native Web Experience (PWA)</p>
            </div>
          </div>
          <DialogCloseButton onClose={onClose} />
        </div>

        <ul className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 mb-6">
          {PERKS.map(([Icon, color, label]) => (
            <li key={label} className="p-2.5 bg-white/5 border border-white/5 rounded-[8px] flex items-center gap-2">
              <Icon className={`size-4 shrink-0 ${color}`} />
              <span className="text-xs font-medium text-gray-300">{label}</span>
            </li>
          ))}
        </ul>

        {isPwaInstalled ? (
          <div className="p-4 rounded-[10px] bg-green-500/10 border border-green-500/20 text-center flex flex-col gap-1">
            <CheckCircle2 className="size-6 text-green-400 mx-auto mb-1" />
            <h3 className="text-xs font-bold text-green-300 uppercase tracking-wider">Already Installed!</h3>
            <p className="text-xs text-gray-400">Pullio is running as an installed application on your device.</p>
          </div>
        ) : pwaInstallPrompt ? (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-gray-400 leading-relaxed">
              Click below to install directly to your home screen or desktop application dock.
            </p>
            <button type="button" onClick={() => void handleInstallClick()} className="w-full py-3 rounded-[8px] text-xs uppercase tracking-wider flex items-center justify-center gap-2 btn-accent cursor-pointer shadow-lg min-h-[44px]">
              <Zap className="size-4" /> Install to Device Now
            </button>
          </div>
        ) : isAppleMobile() ? (
          <div className="flex flex-col gap-3 bg-white/5 p-4 rounded-[10px] border border-white/5 text-xs text-gray-300">
            <h3 className="font-bold text-white text-xs uppercase tracking-wider">iPhone &amp; iPad:</h3>
            <ol className="flex flex-col gap-3">
              {[
                <>Tap the <strong className="text-white">Share</strong> button in your browser's toolbar.</>,
                <>Scroll down and tap <strong className="text-white">"Add to Home Screen"</strong>.</>,
                <>Tap <strong className="text-white">Add</strong> in the top right corner.</>,
              ].map((step, index) => (
                <li key={index} className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="size-5 rounded-full bg-white/10 flex items-center justify-center text-[10px] font-bold text-[var(--accent-ink)] shrink-0">{index + 1}</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </div>
        ) : (
          <div className="flex flex-col gap-2 bg-white/5 p-4 rounded-[10px] border border-white/5 text-xs text-gray-400">
            <h3 className="font-bold text-white text-xs uppercase tracking-wider mb-1">Desktop &amp; Android Browser:</h3>
            <p className="leading-relaxed">
              Look for the <strong className="text-white">Install</strong> icon in your browser's address bar, or open the browser menu and choose <strong className="text-white">"Install Pullio"</strong> or <strong className="text-white">"Add to Home screen"</strong>.
            </p>
            {!window.isSecureContext && <p className="leading-relaxed text-amber-200">Browsers only install apps from HTTPS addresses or from this computer (localhost). This address uses plain HTTP.</p>}
          </div>
        )}

        <div className="mt-5 pt-3 border-t border-white/5 text-center">
          <button type="button" onClick={onClose} className="min-h-6 px-3 text-xs text-gray-400 hover:text-white transition-colors cursor-pointer font-medium">
            Close Window
          </button>
        </div>
      </div>
    </Dialog>
  );
}

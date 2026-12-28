import React from 'react';
import { Github, Heart, Shield, Zap } from 'lucide-react';
import Dialog, { DialogCloseButton } from './Dialog';

export default function AboutModal({ onClose }: { onClose: () => void }) {
  return (
    <Dialog onClose={onClose} labelledBy="about-pullio-title" className="max-w-lg">
      <div className="p-5 sm:p-8">
        <div className="flex justify-between items-start gap-3 mb-6">
          <div className="min-w-0">
            <h2 id="about-pullio-title" className="text-2xl font-bold tracking-tight text-white">
              About <span className="text-[var(--accent-ink)]">Pullio</span>
            </h2>
            <p className="text-xs font-mono text-gray-400 uppercase mt-1 tracking-widest">
              Universal Media Downloader &amp; Converter
            </p>
          </div>
          <DialogCloseButton onClose={onClose} />
        </div>

        <div className="flex flex-col gap-6 text-sm text-gray-300 leading-relaxed">
          <p>
            <strong>Pullio</strong> extracts and converts media from supported platforms, with quality and format options powered by yt-dlp and FFmpeg.
          </p>

          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-3 pt-2">
            <div className="p-3 rounded-[8px] bg-white/5 border border-white/5 flex gap-3 items-start">
              <Zap className="size-5 text-[var(--accent-ink)] mt-0.5 shrink-0"/>
              <div>
                <h3 className="font-semibold text-white text-xs uppercase tracking-wider">Fast Queues</h3>
                <p className="text-xs text-gray-400 mt-1">Run up to 4 downloads at the same time</p>
              </div>
            </div>
            <div className="p-3 rounded-[8px] bg-white/5 border border-white/5 flex gap-3 items-start">
              <Shield className="size-5 text-[var(--accent-ink)] mt-0.5 shrink-0"/>
              <div>
                <h3 className="font-semibold text-white text-xs uppercase tracking-wider">Private</h3>
                <p className="text-xs text-gray-400 mt-1">No trackers. Files stay on your own Pullio server and are removed after a day</p>
              </div>
            </div>
          </div>

          <div className="border-t border-white/5 pt-6 flex flex-col items-center text-center">
            <p className="inline-flex items-center gap-1.5 py-1 px-3 bg-red-500/10 text-red-300 text-xs font-bold uppercase rounded-full mb-3 tracking-widest border border-red-500/20">
              <Heart className="size-3.5 fill-current"/> Crafted By
            </p>
            <h3 className="text-lg font-bold text-white">KEO MONI</h3>
            <p className="text-gray-400 text-xs mt-1">Lead Architect &amp; Developer</p>
            <a href="https://github.com/monikeo" target="_blank" rel="noopener noreferrer" className="touch-target mt-4 inline-flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-[8px] text-xs font-bold uppercase tracking-wider transition-colors border border-white/10 min-h-[36px]">
              <Github className="size-4"/> GitHub
            </a>
          </div>
        </div>

        <div className="mt-8 pt-4 border-t border-white/5">
          <button type="button" onClick={onClose} className="w-full py-2.5 rounded-[8px] uppercase tracking-wider text-xs btn-accent cursor-pointer min-h-[40px]">
            Close Info
          </button>
        </div>
      </div>
    </Dialog>
  );
}

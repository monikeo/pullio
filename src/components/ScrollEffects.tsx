import React, { useEffect, useRef } from 'react';
import { ArrowUp } from 'lucide-react';
import { useScrollNavigation } from '../lib/useScrollNavigation';
import { prefersReducedMotion } from '../lib/browser';

/** Page-wide scroll extras: progress line, moving background glows, header shade and the "to top" button.
 *  Everything is written straight to the elements, so scrolling never re-renders React. */
export default function ScrollEffects({ resetKey }: { resetKey: string }) {
  const progressRef = useRef<HTMLDivElement>(null);
  const topGlowRef = useRef<HTMLDivElement>(null);
  const bottomGlowRef = useRef<HTMLDivElement>(null);
  useScrollNavigation(resetKey);

  useEffect(() => {
    const root = document.documentElement;
    const still = prefersReducedMotion();
    let frame = 0;
    const draw = () => {
      frame = 0;
      const distance = root.scrollHeight - window.innerHeight;
      const progress = distance > 0 ? Math.min(1, Math.max(0, window.scrollY / distance)) : 0;
      if (progressRef.current) progressRef.current.style.transform = `scaleX(${progress})`;
      if (!still) {
        if (topGlowRef.current) topGlowRef.current.style.transform = `translate3d(0, ${-120 * progress}px, 0)`;
        if (bottomGlowRef.current) bottomGlowRef.current.style.transform = `translate3d(0, ${90 * progress}px, 0)`;
      }
      root.toggleAttribute('data-scrolled', window.scrollY > 30);
      root.toggleAttribute('data-scrolled-far', window.scrollY > 300);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(draw); };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [resetKey]);

  return (
    <>
      <div ref={progressRef} aria-hidden="true" className="fixed top-0 left-0 right-0 h-[2.5px] bg-gradient-to-r from-[var(--accent)] via-indigo-500 to-purple-500 z-[100] origin-left scale-x-0 shadow-[0_0_12px_var(--accent)] pointer-events-none" />
      <div ref={topGlowRef} aria-hidden="true" className="page-glow page-glow-top hidden sm:block" />
      <div ref={bottomGlowRef} aria-hidden="true" className="page-glow page-glow-bottom hidden md:block" />
      <button
        type="button"
        onClick={() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })}
        className="scroll-top-button fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] lg:bottom-8 right-4 z-40 p-2.5 rounded-full bg-black/90 hover:bg-black border border-white/15 text-white shadow-2xl cursor-pointer hover:border-[var(--accent)] flex items-center justify-center"
        title="Scroll to top"
        aria-label="Scroll to top"
      >
        <ArrowUp className="size-4 text-[var(--accent-ink)]" />
      </button>
    </>
  );
}

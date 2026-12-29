import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/**
 * Modal built on the browser's own <dialog>: it keeps focus inside, makes the page behind it inert,
 * closes with Escape or a click outside, and gives focus back when it closes.
 */
export default function Dialog({ onClose, labelledBy, locked = false, className = '', children }: {
  onClose: () => void;
  labelledBy: string;
  /** While true (work in progress), Escape and outside clicks do nothing. */
  locked?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const requestClose = () => { if (!locked) onClose(); };

  useEffect(() => {
    const dialog = ref.current!;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    // Typing dialogs start in their field, except on touch screens, where that would open the keyboard at once.
    if (window.matchMedia('(pointer: fine)').matches) dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      className={`app-dialog ${className}`}
      onCancel={(event) => {
        // File pickers inside the dialog also send a bubbling "cancel" event.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        requestClose();
      }}
      onClose={(event) => {
        if (event.target !== event.currentTarget || event.currentTarget.open) return;
        // Browsers may close a dialog on a second Escape without asking.
        if (locked) event.currentTarget.showModal(); else onClose();
      }}
      onClick={(event) => { if (event.target === event.currentTarget) requestClose(); }}
    >
      {children}
    </dialog>
  );
}

export function DialogCloseButton({ onClose, disabled, label = 'Close' }: { onClose: () => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" onClick={onClose} disabled={disabled} aria-label={label} className="size-9 rounded-[8px] flex items-center justify-center text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed">
      <X className="size-5" />
    </button>
  );
}

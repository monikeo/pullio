import React, { useEffect, useRef, useState } from 'react';

/** Button for actions that cannot be undone: the first press asks, the second one does it. */
export default function ConfirmButton({ onConfirm, confirmLabel, className, disabled, children }: {
  onConfirm: () => void;
  confirmLabel: string;
  className: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  useEffect(() => {
    // Focus follows the question, so keyboard and screen-reader users are not left on a removed button.
    if (asking) cancelRef.current?.focus();
    else if (wasAsking.current) openRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) return <button ref={openRef} type="button" disabled={disabled} onClick={() => setAsking(true)} className={className}>{children}</button>;
  return (
    <span role="group" aria-label={confirmLabel} className="inline-flex flex-wrap items-center gap-2" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setAsking(false); } }}>
      <button type="button" onClick={() => { setAsking(false); onConfirm(); }} className="px-3 py-2 rounded-[8px] bg-red-600 hover:bg-red-500 text-white text-xs font-bold cursor-pointer min-h-[36px]">{confirmLabel}</button>
      <button ref={cancelRef} type="button" onClick={() => setAsking(false)} className="px-3 py-2 rounded-[8px] bg-white/10 hover:bg-white/20 text-white text-xs font-bold cursor-pointer min-h-[36px]">Cancel</button>
    </span>
  );
}

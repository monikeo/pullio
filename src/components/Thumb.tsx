import React, { useEffect, useState } from 'react';

/** Cover image that loads only when it is near the screen and falls back when it is missing or blocked. */
export default function Thumb({ src, className, fallback }: { src?: string; className?: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) return <>{fallback}</>;
  return <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className={className} onError={() => setFailed(true)} />;
}

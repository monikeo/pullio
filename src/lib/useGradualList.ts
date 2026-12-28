import { startTransition, useEffect, useState } from 'react';

const FIRST_ROWS = 24;

/**
 * Draws the first rows of a long list at once and the rest right after, so opening a tab with
 * hundreds of items responds immediately. Later rows are added below, so nothing on screen moves.
 */
export function useGradualList<T>(items: T[]): T[] {
  const [showAll, setShowAll] = useState(items.length <= FIRST_ROWS);
  useEffect(() => {
    if (showAll) return;
    const timer = setTimeout(() => startTransition(() => setShowAll(true)), 60);
    return () => clearTimeout(timer);
  }, [showAll]);
  return showAll ? items : items.slice(0, FIRST_ROWS);
}

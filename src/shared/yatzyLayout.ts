// Where a Yatzy turn's controls sit (#159). The choice follows the screen, so exactly one set
// of Throw and Score exists at a time: nothing is doubled for a keyboard or a screen reader.
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/**
 * - `inline`: Throw and Score side by side under the dice. Forced mode everywhere (one row is
 *   possible, so nothing is read on the card first), and Free mode beside the card on a wide screen.
 * - `pinned`: Free mode on a phone. A bar pinned to the bottom of the screen carries Throw and
 *   Score, and the dice once the tray has scrolled away, so the card can be read without losing them.
 * - `short`: Free mode on a screen too low to give a bar room (a phone on its side). Throw stays
 *   under the dice and Score sits under the card, unpinned.
 */
export type TurnLayout = 'inline' | 'pinned' | 'short';

const WIDE = '(min-width: 960px)';
const SHORT = '(max-height: 519px)';

function read(): 'wide' | 'short' | 'phone' {
  // Where the screen cannot be asked there is nothing to pin to.
  if (typeof window.matchMedia !== 'function') return 'wide';
  if (window.matchMedia(WIDE).matches) return 'wide';
  return window.matchMedia(SHORT).matches ? 'short' : 'phone';
}

function subscribe(changed: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const queries = [window.matchMedia(WIDE), window.matchMedia(SHORT)];
  for (const query of queries) query.addEventListener?.('change', changed);
  return () => {
    for (const query of queries) query.removeEventListener?.('change', changed);
  };
}

export function useTurnLayout(mode: 'forced' | 'free'): TurnLayout {
  const screen = useSyncExternalStore(subscribe, read);
  if (mode === 'forced' || screen === 'wide') return 'inline';
  return screen === 'short' ? 'short' : 'pinned';
}

/** Whether most of an element has scrolled out of view. False where that cannot be observed. */
export function useOutOfSight(target: RefObject<Element | null>, watch: boolean): boolean {
  const [out, setOut] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (!watch || !element || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(([entry]) => setOut(!entry.isIntersecting), { threshold: 0.35 });
    observer.observe(element);
    return () => {
      observer.disconnect();
      setOut(false);
    };
  }, [target, watch]);
  return watch && out;
}

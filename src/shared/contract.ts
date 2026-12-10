// How this site starts games, decided by what the deployed backend offers (#134).
//
// The site publishes on merge; the backend is deployed separately. So the site asks: a backend
// that knows challenges says so (`GET /contract`), one from before them has no such answer
// (404), and then games start at once as they always did. When the question could not be
// answered, nothing is assumed: a start waits until it is.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, gameApi } from './gameApi';

/** `challenges`: everyone accepts first. `legacy`: an older backend, games start at once. `unknown`: not answered yet. */
export type Starts = 'challenges' | 'legacy' | 'unknown';

// What the backend last answered, kept for the life of the page so a second page does not
// flicker through "unknown". Asked again whenever a page opens or comes back to the foreground.
let lastKnown: Starts = 'unknown';
// Whether the backend lets a player resign from a Yatzy table (#136). False until it says so.
let resignation = false;

export async function askStarts(): Promise<Starts> {
  try {
    const { contract } = await gameApi.contract();
    lastKnown = contract?.challenges === true ? 'challenges' : 'legacy';
    resignation = contract?.yatzyResignation === true;
  } catch (e) {
    // "No such route" is an answer: a backend from before challenges. Anything else is no answer.
    if (e instanceof ApiError && e.status === 404) {
      lastKnown = 'legacy';
      resignation = false;
    } else return lastKnown;
  }
  return lastKnown;
}

/** For tests: forget what an earlier test's backend answered. */
export function forgetStarts(): void {
  lastKnown = 'unknown';
  resignation = false;
}

/**
 * Whether the deployed backend offers resigning from a Yatzy table (#136): asked when the page
 * opens and when it returns to the foreground. Until the backend has said yes, the table
 * offers no Resign.
 */
export function useYatzyResignation(): boolean {
  const [offered, setOffered] = useState(resignation);
  useEffect(() => {
    let open = true;
    const ask = async () => {
      await askStarts();
      if (open) setOffered(resignation);
    };
    const first = setTimeout(ask, 0);
    const onVisible = () => document.visibilityState === 'visible' && ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return offered;
}

export function useStarts(): { starts: Starts; ask: () => Promise<Starts> } {
  const [starts, setStarts] = useState<Starts>(lastKnown);
  const open = useRef(false);
  const ask = useCallback(async () => {
    const answer = await askStarts();
    if (open.current) setStarts(answer);
    return answer;
  }, []);
  useEffect(() => {
    open.current = true;
    const first = setTimeout(ask, 0);
    const onVisible = () => document.visibilityState === 'visible' && ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open.current = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ask]);
  return { starts, ask };
}

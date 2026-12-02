// A reply that arrives after the player has gone elsewhere must not act on their behalf (#134):
// no navigation, no message on a page they left. `mark()` before a request remembers where the
// player was; the function it returns says whether they are still there when the reply comes.
import { useCallback, useEffect, useRef } from 'react';

export function useStillHere(): () => () => boolean {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => {
    const at = window.location.hash;
    return () => mounted.current && window.location.hash === at;
  }, []);
}

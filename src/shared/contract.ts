// How this site starts games, decided by what the deployed backend offers (#134).
//
// The site publishes on merge; the backend is deployed separately. So the site asks: a backend
// that knows challenges says so (`GET /contract`), one from before them has no such answer
// (404), and then games start at once as they always did. When the question could not be
// answered, nothing is assumed: a start waits until it is.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, gameApi, offerStatements } from './gameApi';

/** `challenges`: everyone accepts first. `legacy`: an older backend, games start at once. `unknown`: not answered yet. */
export type Starts = 'challenges' | 'legacy' | 'unknown';

// What the backend last answered, kept for the life of the page so a second page does not
// flicker through "unknown". Asked again whenever a page opens or comes back to the foreground.
let lastKnown: Starts = 'unknown';
// Whether the backend lets a player resign from a Yatzy table (#136). False until it says so.
let resignation = false;
// Whether the backend can delete a player's profile (#138). False until it says so.
let profileDeletion = false;
// Whether the backend can end this browser's credential at Log out (#174). False until it says so.
let logout = false;
// Whether the backend knows Word duel (#176). False until it says so.
let wordDuel = false;
// Whether the backend keeps statements at games (#188). False until it says so.
let statements = false;
// Whether the backend knows the chess grace setting (#190). False until it says so.
let moveGrace = false;
const setStatements = (offered: boolean) => {
  statements = offered;
  offerStatements(offered);
};

export async function askStarts(): Promise<Starts> {
  try {
    const { contract } = await gameApi.contract();
    lastKnown = contract?.challenges === true ? 'challenges' : 'legacy';
    resignation = contract?.yatzyResignation === true;
    profileDeletion = contract?.profileDeletion === true;
    logout = contract?.logout === true;
    wordDuel = contract?.wordDuel === true;
    moveGrace = contract?.moveGrace === true;
    setStatements(contract?.statements === true);
  } catch (e) {
    // "No such route" is an answer: a backend from before challenges. Anything else is no answer.
    if (e instanceof ApiError && e.status === 404) {
      lastKnown = 'legacy';
      resignation = false;
      profileDeletion = false;
      logout = false;
      wordDuel = false;
      moveGrace = false;
      setStatements(false);
    } else return lastKnown;
  }
  return lastKnown;
}

/** For tests: forget what an earlier test's backend answered. */
export function forgetStarts(): void {
  lastKnown = 'unknown';
  resignation = false;
  profileDeletion = false;
  logout = false;
  wordDuel = false;
  moveGrace = false;
  setStatements(false);
}

/**
 * Whether the deployed backend knows the chess grace setting (#190), asked the same way as the
 * others. Until it has said yes, Start a game offers no choice and sends no setting: a backend
 * that does not know the field would drop it without saying so.
 */
export function useMoveGrace(): boolean {
  return useOffered(() => moveGrace);
}

/**
 * Whether the deployed backend keeps statements at games (#188), asked the same way as the
 * others. Until it has said yes, no game shows a statement area and no request asks for one.
 */
export function useStatements(): boolean {
  return useOffered(() => statements);
}

/**
 * Whether the deployed backend knows Word duel (#176), asked the same way as the others. Until
 * it has said yes, Start a game does not list the game: a family that cannot be played is not
 * advertised. Duels that already exist are shown whatever this says; the backend sent them.
 */
export function useWordDuel(): boolean {
  return useOffered(() => wordDuel);
}

/**
 * Whether the deployed backend offers resigning from a Yatzy table (#136): asked when the page
 * opens and when it returns to the foreground. Until the backend has said yes, the table
 * offers no Resign.
 */
export function useYatzyResignation(): boolean {
  return useOffered(() => resignation);
}

/**
 * Whether the deployed backend can delete a profile (#138), asked the same way. Until it has
 * said yes, the player's details offer no Delete profile.
 */
export function useProfileDeletion(): boolean {
  return useOffered(() => profileDeletion);
}

/**
 * Whether the deployed backend can log this browser out (#174), asked the same way. Until it has
 * said yes, the player's details offer no Log out: a button that only forgot the player here
 * would promise an ended sign-in that it cannot deliver.
 */
export function useLogout(): boolean {
  return useOffered(() => logout);
}

function useOffered(read: () => boolean): boolean {
  const [offered, setOffered] = useState(read);
  useEffect(() => {
    let open = true;
    const ask = async () => {
      await askStarts();
      if (open) setOffered(read());
    };
    const first = setTimeout(ask, 0);
    const onVisible = () => document.visibilityState === 'visible' && ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // `read` only reads a module variable: the same question whatever function object asks it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

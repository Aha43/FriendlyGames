// "Play again" on a finished chess-family game (#134). With challenges, a rematch is a challenge
// like any other: one player asks, the other accepts or declines, and both asking is one
// challenge. On a backend from before challenges it starts at once, as it always did.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStarts } from '../shared/contract';
import { ApiError, gameApi, NetworkError, type Challenge, type SharedGame } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import { newRequestId } from '../shared/requestId';
import { navigate } from '../shared/route';
import { GuestChallenge, HostChallenge } from './Challenges';

const POLL_MS = 15_000;

interface RematchProps {
  identity: Identity;
  game: SharedGame;
  /** The other player's name. */
  opponent: string;
  /** "Play again (you take Black)": what a rematch would be. */
  label: string;
  onIdentityRejected: () => void;
}

export default function Rematch({ identity, game, opponent, label, onIdentityRejected }: RematchProps) {
  const { starts, ask } = useStarts();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The pending rematch challenge of this game, whoever asked.
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  // One request ID per intent: a retry after a lost answer finds the challenge it made.
  const requestId = useRef<string | null>(null);
  const sending = useRef(false);
  const open = useRef(false);

  const load = useCallback(async () => {
    if (starts !== 'challenges') return;
    try {
      const { incoming, outgoing } = await gameApi.listChallenges(identity.credential);
      const pending = [...incoming, ...outgoing].find((c) => c.rematchOf === game.id) ?? null;
      // Nothing pending and nothing being sent: whatever was asked before is over, so the next
      // press is a new request. (At most one rematch per game exists, whatever the request ID.)
      if (!pending && !sending.current) requestId.current = null;
      if (open.current) setChallenge(pending);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onIdentityRejected();
      // Otherwise keep what is shown; the next look will tell.
    }
  }, [starts, identity.credential, game.id, onIdentityRejected]);

  useEffect(() => {
    open.current = true;
    const first = setTimeout(load, 0);
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), POLL_MS);
    const onReturn = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      open.current = false;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [load]);

  async function playAgain() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const how = starts === 'unknown' ? await ask() : starts;
      if (how === 'unknown') return setNotice('Couldn’t reach the game server. Try again.');
      if (how === 'legacy') {
        const { game: next } = await gameApi.rematch(identity.credential, game.id);
        return navigate(`#/game/${next.id}`);
      }
      requestId.current ??= newRequestId();
      const { challenge: made } = await gameApi.createChallenge(identity.credential, requestId.current, { rematchOf: game.id });
      if (made.state === 'started' && made.gameId) return navigate(`#/game/${made.gameId}`);
      if (open.current) setChallenge(made);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      if (e instanceof ApiError && e.code === 'rematch_exists' && e.game) return navigate(`#/game/${e.game.id}`);
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        // Safe to press again: the same request, and there is at most one rematch per game.
        return setNotice(
          starts === 'legacy'
            ? 'Couldn’t start a new game: the game server didn’t answer. Try again.'
            : 'Couldn’t confirm that the rematch challenge was sent: the game server didn’t answer. Trying again is safe.',
        );
      }
      // Answered: this request is over, and the next press is a new one.
      requestId.current = null;
      if (e instanceof ApiError && e.code === 'challenge_closed') setNotice('That rematch challenge was declined or cancelled. Ask again if you still want to play.');
      else if (e instanceof ApiError && e.code === 'game_deleted') setNotice('That rematch was played and has since been deleted.');
      else if (e instanceof ApiError && (e.code === 'unsupported_game' || e.code === 'challenge_limit')) setNotice(e.message);
      else setNotice('Couldn’t start a new game. Please try again.');
    } finally {
      sending.current = false;
      if (open.current) setBusy(false);
    }
  }

  if (challenge && challenge.state === 'pending') {
    const changed = () => {
      // Declined or cancelled here: the next request is a new one.
      requestId.current = null;
      void load();
    };
    return (
      <ul className="challenges rematch-challenge" aria-label="Rematch">
        {challenge.yourResponse === 'host' ? (
          <HostChallenge identity={identity} challenge={challenge} onChanged={changed} onIdentityRejected={onIdentityRejected} />
        ) : (
          <GuestChallenge identity={identity} challenge={challenge} onChanged={changed} onIdentityRejected={onIdentityRejected} />
        )}
      </ul>
    );
  }

  return (
    <>
      <button type="button" className="button button-primary" disabled={busy} onClick={playAgain}>
        {busy ? (starts === 'challenges' ? 'Sending…' : 'Setting up…') : label}
      </button>
      {starts === 'challenges' && <p className="fine-print-inline">{opponent} has to accept before the rematch starts.</p>}
      <p className="form-error" role="alert">
        {notice}
      </p>
    </>
  );
}

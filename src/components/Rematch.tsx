// "Play again" on a finished chess-family game (#134). With challenges, a rematch is a challenge
// like any other: one player asks, the other accepts or declines, and both asking is one
// challenge. On a backend from before challenges it starts at once, as it always did.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStarts } from '../shared/contract';
import { ApiError, gameApi, NetworkError, type Challenge } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import { newRequestId } from '../shared/requestId';
import { navigate } from '../shared/route';
import { useStillHere } from '../shared/stillHere';
import { GuestChallenge, HostChallenge } from './Challenges';

const POLL_MS = 15_000;

interface RematchProps {
  identity: Identity;
  /** The finished game: a chess-family game, or a Word duel (always by a challenge). */
  game: { id: string };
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
  // One request ID per intent. It is kept until the server has answered that request, one way
  // or the other: only then is its outcome known. A lost answer keeps it, whatever the lists
  // show meanwhile, so the retry finds the challenge that request made (even one since
  // cancelled or declined) and never makes a second one.
  const requestId = useRef<string | null>(null);
  const mark = useStillHere();
  const sending = useRef(false);
  const open = useRef(false);

  const load = useCallback(async () => {
    if (starts !== 'challenges') return;
    try {
      const { incoming, outgoing } = await gameApi.listChallenges(identity.credential);
      if (open.current) setChallenge([...incoming, ...outgoing].find((c) => c.rematchOf === game.id) ?? null);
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
    // A reply that comes after the player has left this game neither moves them nor speaks here.
    const here = mark();
    try {
      const how = starts === 'unknown' ? await ask() : starts;
      if (how === 'unknown') return setNotice('Couldn’t reach the game server. Try again.');
      if (how === 'legacy') {
        const { game: next } = await gameApi.rematch(identity.credential, game.id);
        if (here()) navigate(`#/game/${next.id}`);
        return;
      }
      requestId.current ??= newRequestId();
      const { challenge: made } = await gameApi.createChallenge(identity.credential, requestId.current, { rematchOf: game.id });
      // Answered: that request's outcome is known, so the next press is a new request.
      requestId.current = null;
      if (!here()) return;
      if (made.state === 'started' && made.gameId) return navigate(`#/game/${made.gameId}`);
      setChallenge(made);
    } catch (e) {
      const answered = e instanceof ApiError && e.status < 500;
      if (answered) requestId.current = null;
      if (!here()) return;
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
    // Declined or cancelled here. The request ID is left alone: if an earlier request of this
    // player's is still unanswered, its retry must find this same challenge, now closed.
    const changed = () => void load();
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

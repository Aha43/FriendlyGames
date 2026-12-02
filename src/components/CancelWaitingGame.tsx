// Cancelling a waiting game nobody joined (#134): for games created before challenges, whose
// creator waits for a friend who may never come. Only the creator is offered it.
import { useRef, useState } from 'react';
import { ApiError, gameApi, NetworkError, type AnyGame } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import { useStillHere } from '../shared/stillHere';

interface CancelWaitingGameProps {
  identity: Identity;
  gameId: string;
  /** White has already saved an opening move in this game. */
  hasOpening: boolean;
  /** The game is gone: cancelled now, or found already gone when asking again. */
  onCancelled: () => void;
  /** Someone joined just before: the game is on, and is never deleted by this. */
  onJoined: (game: AnyGame) => void;
  onIdentityRejected: () => void;
}

export default function CancelWaitingGame({ identity, gameId, hasOpening, onCancelled, onJoined, onIdentityRejected }: CancelWaitingGameProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The previous attempt got no answer: it may have cancelled the game.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const sending = useRef(false);
  const mark = useStillHere();

  async function cancel() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    // A late reply does nothing on a page the player has left: both outcomes navigate.
    const here = mark();
    try {
      await gameApi.cancelWaitingGame(identity.credential, gameId);
      if (here()) onCancelled();
    } catch (e) {
      if (!here()) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      if (e instanceof ApiError && e.code === 'already_joined' && e.game) return onJoined(e.game);
      // After an attempt with no answer, "no such game" means that attempt did cancel it.
      if (e instanceof ApiError && e.code === 'game_not_found' && unconfirmed) return onCancelled();
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        setUnconfirmed(true);
        setError('Couldn’t confirm that the invitation was cancelled: the game server didn’t answer. Try again to find out.');
      } else if (e instanceof ApiError && e.code === 'game_not_found') {
        setError('This game is no longer there.');
      } else {
        setError(e instanceof ApiError && e.code === 'unsupported_game' ? e.message : 'Couldn’t cancel it. Please try again.');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <button type="button" className="button button-quiet cancel-waiting" onClick={() => setConfirming(true)}>
        Cancel invitation…
      </button>
    );
  }
  return (
    <div className="confirm cancel-waiting" role="group" aria-label="Confirm cancelling the invitation">
      <span>
        Cancel this invitation? The game is removed{hasOpening ? ', together with the opening move you saved' : ''}, and the link stops
        working. Nothing is recorded as a win or a loss.
      </span>
      <p className="form-error" role="alert">
        {error}
      </p>
      <button type="button" className="button button-primary" disabled={busy} onClick={cancel}>
        {busy ? 'Cancelling…' : error ? 'Try again' : 'Cancel invitation'}
      </button>
      <button type="button" className="button" disabled={busy} onClick={() => (setConfirming(false), setError(null))}>
        Keep waiting
      </button>
    </div>
  );
}

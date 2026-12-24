// A Word duel shared with a friend (#177). The server is authoritative, and it sends each player
// only their own side: this page never holds the other player's word, guesses or count until the
// game has ended with a result, and never works out a clue. The two players act independently:
// there is no turn to wait for, only what this player may do now.
//
// A word being chosen and a guess being typed live in this component's memory and nowhere else:
// not in storage, not in the address, not in a message. A reload shows what the server has and
// loses what was typed but not sent; the page says so.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import DeleteGame from '../components/DeleteGame';
import Disclosure from '../components/Disclosure';
import Voice from '../components/Voice';
import Rematch from '../components/Rematch';
import { duelView, UNSUPPORTED_GAME_TEXT } from '../games/registry';
import {
  alphabet,
  canonicalWord,
  CLUE_MARK,
  CLUE_TEXT,
  CLUES_SUMMARY,
  guessInWords,
  LANGUAGE_LABELS,
  letterClues,
  LETTERS_TEXT,
  MAX_GUESSES,
  opponentDeleted,
  opponentOf,
  outcomeExplanation,
  outcomeHeadline,
  RULES_SUMMARY,
  solved,
  TRUST_SUMMARY,
  WORD_LENGTH,
} from '../games/wordduel';
import { ApiError, gameApi, isDuel, NetworkError, type DuelAction, type DuelClue, type DuelGame, type DuelGuess, type DuelLanguage } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import { newRequestId } from '../shared/requestId';
import { useOwnSession } from '../shared/session';

const POLL_MS = 4_000;
const finishedDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** The three rows everyone knows; a language's other letters go on a fourth, between Guess and Delete. */
const KEY_ROWS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

interface Pending {
  /** One ID for one intent: a retry sends the same ID and the same action, never a new one. */
  requestId: string;
  action: DuelAction;
  /** Set when sending failed: whether it was saved is unknown, and it can be retried as-is. */
  failure: string | null;
}

/**
 * Whether the game as the server now shows it settles an action whose answer was lost. Only this
 * player makes this player's steps, so their own side says whether it arrived: `saved`, or
 * `other` when something else of theirs took its place first (another tab). `null`: not known yet.
 */
function settledBy(action: DuelAction, game: DuelGame): 'saved' | 'other' | 'ended' | null {
  const view = game.wordduel;
  if (action.type === 'word') {
    if (view.you.word !== null) return view.you.word === action.word ? 'saved' : 'other';
    // Setup that ended removed every locked word: whether this one had arrived cannot be told.
    return game.status === 'finished' ? 'ended' : null;
  }
  if (action.type === 'guess') {
    const made = view.you.guesses[action.attempt - 1];
    if (made) return made.word === action.word ? 'saved' : 'other';
    return game.status === 'finished' ? 'other' : null;
  }
  if (game.status !== 'finished' || !view.outcome) return null;
  // Leaving or resigning: saved if the game ended that way by this player's doing.
  // Ended another way: whether this player's own step arrived first or too late is not known either.
  if (action.type === 'leave') return view.outcome.kind === 'none' && view.outcome.leftBy === 'you' ? 'saved' : 'ended';
  return view.outcome.kind === 'forfeit' && view.outcome.winner === 'opponent' ? 'saved' : 'ended';
}

interface WordDuelPageProps {
  identity: Identity;
  gameId: string;
  /** The duel as first loaded by the game route. */
  initial: DuelGame;
  onIdentityRejected: () => void;
}

export default function WordDuelPage({ identity, gameId, initial, onIdentityRejected }: WordDuelPageProps) {
  const [game, setGame] = useState<DuelGame>(initial);
  const [missing, setMissing] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // What the rules say is wrong with the word just checked or sent. Never the word itself.
  const [wordError, setWordError] = useState<string | null>(null);
  // Memory only, and only while this page is shown: the word being chosen, the spelling the
  // player was shown and has yet to confirm, and the letters of the guess being typed. The
  // typed guess belongs to one attempt, so a board that has moved on never inherits it.
  const [draft, setDraft] = useState('');
  const [checked, setChecked] = useState<string | null>(null);
  const [typed, setTyped] = useState<{ attempt: number; letters: string }>({ attempt: 0, letters: '' });
  const [confirming, setConfirming] = useState<'leave' | 'resign' | null>(null);
  const sending = useRef(false);
  const wordInput = useRef<HTMLInputElement>(null);
  const confirmQuestion = useRef<HTMLParagraphElement>(null);
  // An answer for a session this browser no longer holds, or for a page no longer shown, is
  // nobody's here: it is neither shown nor acted on (#174).
  const mine = useOwnSession(identity.credential);
  const ids = useId();

  /** Accept a confirmed duel from the server, never going back to an older version of this player's side. */
  const accept = useCallback((next: DuelGame) => {
    if (!duelView(next)) return setUnsupported(true);
    setGame((current) => (current.id === next.id && current.revision > next.revision ? current : next));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { game } = await gameApi.getGame(identity.credential, gameId);
      if (!mine()) return;
      if (isDuel(game)) accept(game);
      else setUnsupported(true);
      setOffline(false);
    } catch (e) {
      if (!mine()) return;
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) setOffline(true);
      else if (e instanceof ApiError && e.status === 401) onIdentityRejected();
      else if (e instanceof ApiError && e.status === 404) setMissing(true);
      else if (e instanceof ApiError && e.code === 'unsupported_game') setUnsupported(true);
    }
  }, [identity.credential, gameId, accept, mine, onIdentityRejected]);

  const view = game.wordduel;
  const finished = game.status === 'finished';
  // A finished duel only changes when someone starts a rematch.
  const still = finished && game.rematchGameId !== null;

  // Poll while the page is visible and the duel can still change.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !still && !sending.current) refresh();
    }, POLL_MS);
    const onReturn = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [refresh, still]);

  // An unconfirmed action is settled as soon as the player's own side shows what became of it:
  // never "couldn't confirm" beside a board that already holds the guess. Nothing is resent for
  // the player to find that out.
  const settled = pending?.failure ? settledBy(pending.action, game) : null;
  const active = settled ? null : pending;
  const busy = !!active;

  const send = useCallback(
    async (next: Pending) => {
      // One request at a time: a second press, a held key or a second tap sends nothing more.
      if (sending.current) return;
      sending.current = true;
      setPending({ ...next, failure: null });
      setNotice(null);
      setWordError(null);
      try {
        const result = await gameApi.submitDuelAction(identity.credential, gameId, next.requestId, next.action);
        if (!mine()) return;
        accept(result.game);
        setPending(null);
        setConfirming(null);
        setChecked(null);
        setDraft('');
        setOffline(false);
      } catch (e) {
        if (!mine()) return;
        if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
          // Unknown whether it arrived. Kept for a retry with the same request ID and the same
          // action: the server then answers with what it already saved, and uses no second guess.
          const kind = next.action.type;
          const what = kind === 'word' ? 'word was locked' : kind === 'guess' ? 'guess was saved' : kind === 'leave' ? 'leaving was saved' : 'resignation was saved';
          const twice = kind === 'word' ? 'your word can only be locked once' : kind === 'guess' ? 'it won’t use a second guess' : 'nothing is done twice';
          setPending({ ...next, failure: `Couldn’t confirm whether your ${what}: the game server didn’t answer. Trying again is safe; ${twice}.` });
        } else if (e instanceof ApiError && e.status === 401) {
          onIdentityRejected();
        } else {
          setPending(null);
          const shown = e instanceof ApiError && e.game && isDuel(e.game) ? e.game : null;
          if (shown) accept(shown);
          const code = e instanceof ApiError ? e.code : '';
          if (code === 'word_length' || code === 'word_letters') {
            setWordError((e as ApiError).message);
          } else if (code === 'stale_progress') {
            setNotice('Your board had changed before that guess arrived, perhaps from another tab or device. This is your board now; that guess was not made.');
          } else if (code === 'phase_changed') {
            // Never turned into the other action: the player is shown where the game stands and decides again.
            setConfirming(null);
            setNotice(
              next.action.type === 'leave'
                ? 'A word was locked just before that, so the game is on and can no longer be left. Nothing was resigned for you: you can guess, or resign if you choose to.'
                : 'The words are not both locked yet, so there is nothing to resign from. You can leave the game instead.',
            );
          } else {
            setConfirming(null);
            setNotice(e instanceof ApiError ? e.message : 'That didn’t work.');
            if (!shown) void refresh();
          }
        }
      } finally {
        sending.current = false;
      }
    },
    [identity.credential, gameId, accept, mine, refresh, onIdentityRejected],
  );

  const act = useCallback(
    (action: DuelAction) => {
      if (busy || sending.current) return;
      void send({ requestId: newRequestId(), action, failure: null });
    },
    [busy, send],
  );

  const language = view.language;
  const letters = alphabet(language);
  const opponent = opponentOf(game);
  const canLock = !finished && view.moves.includes('word');
  const canGuess = !finished && view.moves.includes('guess') && view.nextGuess !== null;
  const attempt = view.nextGuess ?? 0;
  const guess = canGuess && typed.attempt === attempt ? typed.letters : '';
  const complete = [...guess].length === WORD_LENGTH;

  const type = useCallback(
    (letter: string) => {
      setWordError(null);
      setTyped((now) => {
        const current = now.attempt === attempt ? now.letters : '';
        return [...current].length >= WORD_LENGTH ? { attempt, letters: current } : { attempt, letters: current + letter };
      });
    },
    [attempt],
  );
  const erase = useCallback(() => {
    setWordError(null);
    setTyped((now) => ({ attempt, letters: now.attempt === attempt ? [...now.letters].slice(0, -1).join('') : '' }));
  }, [attempt]);
  const submitGuess = useCallback(() => {
    if (!canGuess || !complete) return;
    act({ type: 'guess', word: guess, attempt });
  }, [canGuess, complete, guess, attempt, act]);

  // The player's own keyboard types into the board too. Never while something else is being
  // typed in, and never as part of a shortcut (Ctrl or ⌘). Option and AltGr are not shortcuts
  // here: on many keyboards they are how Å, Æ and Ø are typed. Enter sends the guess, also when one of the letter
  // buttons has focus (after a tap or a click on it): there Space presses the button and Enter
  // means what it means on the board. On any other control Enter is that control's own.
  // While the player is being asked whether to leave or resign, the board takes no keys at all:
  // Enter on that question must never send a guess.
  useEffect(() => {
    if (!canGuess || busy || confirming !== null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || (event.ctrlKey && !event.altKey) || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"]') !== null)) return;
      if (event.key === 'Backspace') return erase();
      if (event.key === 'Enter') {
        const onLetters = target?.closest('.duel-keys') ?? null;
        if (!onLetters && target?.closest('button, a, summary')) return;
        // Not also a press of the focused letter; and a held Enter is one Enter.
        if (onLetters) event.preventDefault();
        if (event.repeat) return;
        return submitGuess();
      }
      const letter = event.key.length <= 2 ? event.key.normalize('NFC').toLocaleUpperCase('nb') : '';
      if (letters.includes(letter)) type(letter);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canGuess, busy, confirming, letters, type, erase, submitGuess]);

  // Move focus to a question when it opens, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (confirming || checked) confirmQuestion.current?.focus();
  }, [confirming, checked]);

  if (unsupported) {
    return (
      <div className="page">
        <section className="card">
          <h2>Can’t show this game</h2>
          <p>{UNSUPPORTED_GAME_TEXT}</p>
          <a className="button" href="#/">
            Your games
          </a>
        </section>
      </div>
    );
  }
  if (missing) {
    return (
      <div className="page">
        <section className="card">
          <h2>Game not found</h2>
          <p>This game doesn’t exist, was deleted, or isn’t one of yours.</p>
          <a className="button" href="#/">
            Your games
          </a>
        </section>
      </div>
    );
  }

  function checkWord(event: FormEvent) {
    event.preventDefault();
    const result = canonicalWord(language, draft);
    if ('message' in result) {
      setChecked(null);
      return setWordError(result.message);
    }
    setWordError(null);
    setChecked(result.word);
  }

  const mineSolved = solved(view.you.guesses);
  const made = view.you.guesses.length;
  const lastGuess = view.you.guesses[made - 1];

  // What the game waits for, in one line. While something is being sent, that is said instead.
  let statusLine: string;
  if (finished) statusLine = `${outcomeHeadline(view, opponent)}`;
  else if (view.phase === 'setup') statusLine = canLock ? `Choose a word for ${opponent}` : 'Word locked—waiting for your opponent.';
  else if (canGuess) statusLine = `Your guess · ${view.you.guessesLeft} left`;
  else statusLine = `You have finished · waiting for ${opponent}`;
  if (active && !active.failure) {
    const kind = active.action.type;
    statusLine = kind === 'word' ? 'Locking your word…' : kind === 'guess' ? 'Sending your guess…' : kind === 'leave' ? 'Leaving…' : 'Resigning…';
  }

  // The other player, as far as anyone may know: choosing, playing or finished. Solved and out
  // of guesses look the same, and no count is ever shown.
  const theirStatus = view.opponent.status;
  const theirLine =
    view.phase === 'setup'
      ? theirStatus === 'choosing'
        ? `${opponent}: choosing a word`
        : `${opponent}: word locked`
      : theirStatus === 'finished'
        ? `${opponent}: has finished`
        : `${opponent}: still guessing`;

  const recovery = active?.failure ? (
    <div className="banner banner-error" role="alert">
      <p>{active.failure}</p>
      <div className="button-row">
        <button type="button" className="button button-primary" onClick={() => void send(active)}>
          Try again
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            // Given up here, not undone: the board is read again and shows whether it arrived.
            setPending(null);
            void refresh();
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  ) : null;

  const outcome = view.outcome;
  const noResult = outcome?.kind === 'none';
  const description = `Word duel with ${opponent}, finished ${finishedDate.format(new Date(game.updatedAt))}`;

  return (
    <>
      <section className="table duel-table" aria-label={`Word duel with ${opponent}`}>
        <div className="duel-head">
          <p className="duel-kind">Word duel · {LANGUAGE_LABELS[language]}</p>
          <p className={`duel-status${finished ? ' duel-status-finished' : ''}`} role="status">
            {statusLine}
          </p>
          {finished && <p className="duel-explanation">{outcomeExplanation(view, opponent)}</p>}
        </div>

        {/* What needs the player now is here, by the board, and never inside a section that closes. */}
        {offline && (
          <p className="banner banner-warning" role="alert">
            Can’t reach the game server. Showing the last saved game.
          </p>
        )}
        {settled === 'other' && pending && (
          <p className="banner banner-warning" role="status">
            Something else was saved for you before that arrived, perhaps from another tab or device. This is your game now; what you
            sent from here was not saved.{' '}
            <button type="button" className="text-button" onClick={() => setPending(null)}>
              OK
            </button>
          </p>
        )}
        {settled === 'ended' && pending && (
          <p className="banner banner-warning" role="status">
            {pending.action.type === 'word'
              ? 'Setup ended before your lock was confirmed. Words locked during setup are removed when it ends, so it can’t be told now whether yours arrived. Either way it is gone, and it was shown to nobody.'
              : 'The game ended before that was confirmed. This is how it ended.'}{' '}
            <button type="button" className="text-button" onClick={() => setPending(null)}>
              OK
            </button>
          </p>
        )}
        <p className="game-notice" aria-live="polite">
          {notice}
        </p>
        {recovery}

        {!finished && view.phase === 'setup' && canLock && (
          <div className="duel-card">
            {checked === null ? (
              <form className="form duel-word-form" onSubmit={checkWord}>
                <label htmlFor={`${ids}-word`}>Your word for {opponent}</label>
                <input
                  id={`${ids}-word`}
                  ref={wordInput}
                  className="duel-word-input"
                  type="text"
                  value={draft}
                  onChange={(e) => (setDraft(e.target.value), setWordError(null))}
                  // Not a field a browser should remember or correct: no name, no history, no suggestions.
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={24}
                  disabled={busy}
                  aria-describedby={`${ids}-word-help`}
                />
                <p id={`${ids}-word-help`} className="fine-print-inline">
                  Five letters, {LETTERS_TEXT[language]}. {TRUST_SUMMARY} It is kept only on this page until you lock it: reloading loses what
                  you have typed.
                </p>
                <p className="form-error" role="alert">
                  {wordError}
                </p>
                <button type="submit" className="button button-primary" disabled={busy || draft.trim() === ''}>
                  Check spelling
                </button>
              </form>
            ) : (
              <div className="confirm duel-confirm" role="group" aria-label="Lock this word?">
                <p className="duel-question" ref={confirmQuestion} tabIndex={-1}>
                  Lock this word?
                </p>
                <Row label={`Your word: ${checked}`} letters={[...checked]} />
                <p>
                  <strong>It cannot be changed afterwards.</strong> {opponent} gets six guesses at it, and sees it only when you have both
                  finished.
                </p>
                <p className="form-error" role="alert">
                  {wordError}
                </p>
                <div className="button-row">
                  <button type="button" className="button button-primary" disabled={busy} onClick={() => act({ type: 'word', word: checked })}>
                    Lock {checked}
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => {
                      setChecked(null);
                      setWordError(null);
                    }}
                  >
                    Change it
                  </button>
                </div>
              </div>
            )}
            <p className="duel-other">{theirLine}. {theirStatus === 'choosing' ? 'Guessing starts when you have both locked a word.' : 'Guessing starts when you lock yours.'}</p>
          </div>
        )}

        {!finished && view.phase === 'setup' && !canLock && (
          <div className="duel-card">
            <p className="duel-label">Your word for {opponent}</p>
            {view.you.word && <Row label={`Your word: ${view.you.word}`} letters={[...view.you.word]} />}
            <p className="duel-other">
              {theirLine}. You each get six guesses once {opponent} has locked a word too.
            </p>
          </div>
        )}

        {!finished && view.phase === 'playing' && (
          <>
            <Board label={`Your board: ${made} of ${MAX_GUESSES} guesses made`} guesses={view.you.guesses} typing={canGuess ? guess : null} />
            {/* Read out once, when a guess has been answered. */}
            <p className="visually-hidden" aria-live="polite">
              {lastGuess ? `Guess ${made}. ${guessInWords(lastGuess)}.` : ''}
            </p>
            <p className="form-error" role="alert">
              {wordError}
            </p>
            {!canGuess && (
              <p className="duel-done">
                {mineSolved ? `You found the word in ${made === 1 ? 'one guess' : `${made} guesses`}.` : 'You have used all six guesses without finding the word.'} The words,{' '}
                {opponent}’s board and the result are shown when {opponent} has finished too.
              </p>
            )}
            <p className="duel-other">
              Your word for {opponent}: <strong>{view.you.word}</strong> · {theirLine}
            </p>
            {canGuess && (
              <Keys
                language={language}
                known={letterClues(view.you.guesses)}
                disabled={busy}
                canDelete={guess !== ''}
                canSubmit={complete}
                onLetter={type}
                onDelete={erase}
                onSubmit={submitGuess}
              />
            )}
            <Legend />
          </>
        )}

        {finished && noResult && (
          <div className="duel-card">
            <p>Nobody won and nobody lost: this game is not counted in your results. No word from it is kept, and none was shown to anyone.</p>
          </div>
        )}

        {finished && !noResult && (
          <>
            <div className="duel-boards">
              <div className="duel-side">
                <h3>You</h3>
                <p className="duel-side-word">
                  guessing <strong>{view.opponent.word}</strong> · {solved(view.you.guesses) ? `found in ${made}` : made === 0 ? 'no guesses' : 'not found'}
                </p>
                <Board label={`Your board, guessing ${view.opponent.word}`} guesses={view.you.guesses} final />
              </div>
              <div className="duel-side">
                <h3>{opponent}</h3>
                <p className="duel-side-word">
                  guessing <strong>{view.you.word}</strong> ·{' '}
                  {solved(view.opponent.guesses ?? []) ? `found in ${(view.opponent.guesses ?? []).length}` : (view.opponent.guesses ?? []).length === 0 ? 'no guesses' : 'not found'}
                </p>
                <Board label={`${opponent}’s board, guessing ${view.you.word}`} guesses={view.opponent.guesses ?? []} final />
              </div>
            </div>
            <Legend />
          </>
        )}

        {finished && (
          <div className="duel-after">
            {game.rematchGameId ? (
              <a className="button button-primary" href={`#/game/${game.rematchGameId}`}>
                Go to the rematch
              </a>
            ) : opponentDeleted(game) ? (
              <p className="fine-print-inline">This player’s profile was deleted, so there is nobody to play again with.</p>
            ) : (
              <Rematch
                identity={identity}
                game={game}
                opponent={opponent}
                label={`Play again in ${LANGUAGE_LABELS[language]}`}
                onIdentityRejected={onIdentityRejected}
              />
            )}
          </div>
        )}
      </section>

      <section className="game-panel duel-panel" aria-label="About this game">
        {finished && <p className="finished-date">Finished {finishedDate.format(new Date(game.updatedAt))}</p>}
        {finished && game.canDelete && <DeleteGame identity={identity} gameId={game.id} description={description} onIdentityRejected={onIdentityRejected} />}

        <Voice identity={identity} game={game} />

        {!finished && (view.moves.includes('leave') || view.moves.includes('resign')) && (
          <Disclosure title="Game">
            {confirming === null ? (
              view.moves.includes('leave') ? (
                <button type="button" className="button button-quiet" disabled={busy} onClick={() => setConfirming('leave')}>
                  Leave game…
                </button>
              ) : (
                <button type="button" className="button button-quiet" disabled={busy} onClick={() => setConfirming('resign')}>
                  Resign…
                </button>
              )
            ) : confirming === 'leave' ? (
              <div className="confirm duel-confirm" role="group" aria-label="Confirm leaving the game">
                <p ref={confirmQuestion} tabIndex={-1}>
                  Leave this game? It ends with <strong>no result</strong>: nobody wins or loses, and it is not counted.
                  {view.you.word ? ` Your locked word is removed and is never shown to ${opponent}.` : ''} {opponent} is told that you left.
                </p>
                <div className="button-row">
                  {/* The confirmation stays until the answer has come: a second press lands on a disabled button. */}
                  <button type="button" className="button button-danger" disabled={busy} onClick={() => act({ type: 'leave' })}>
                    Leave game
                  </button>
                  <button type="button" className="button" disabled={busy} onClick={() => setConfirming(null)}>
                    Stay
                  </button>
                </div>
              </div>
            ) : (
              <div className="confirm duel-confirm" role="group" aria-label="Confirm resignation">
                <p ref={confirmQuestion} tabIndex={-1}>
                  Resign this game? {opponent} wins. Both words and both boards are then shown to you both.
                </p>
                <div className="button-row">
                  <button type="button" className="button button-danger" disabled={busy} onClick={() => act({ type: 'resign' })}>
                    Resign
                  </button>
                  <button type="button" className="button" disabled={busy} onClick={() => setConfirming(null)}>
                    Keep playing
                  </button>
                </div>
              </div>
            )}
          </Disclosure>
        )}

        <Disclosure title="How Word duel works">
          <p>{RULES_SUMMARY}</p>
          <p>{TRUST_SUMMARY}</p>
          <p>{CLUES_SUMMARY}</p>
          <p>
            You guess independently: there are no turns and no clock. Until you have both finished you see only that {opponent} is choosing,
            guessing or finished, never their guesses or how many they have made.
          </p>
          <p>
            Before both words are locked either of you can leave, and the game ends with no result. After that, resigning gives the other
            player the win.
          </p>
          <p>
            What you have locked or guessed is saved on the game server. A word or a guess you have typed but not sent is kept only on
            this page: reloading, or leaving the page, loses it.
          </p>
        </Disclosure>

        <p className="page-footnote">
          <a href="#/" className="back-link">
            ← Your games
          </a>
        </p>
      </section>
    </>
  );
}

/** One row of five tiles. With clues each tile says what it means in words, a mark and a colour. */
function Row({ label, letters, clues }: { label: string; letters: string[]; clues?: DuelClue[] }) {
  return (
    <div className="duel-row" role="group" aria-label={label}>
      {Array.from({ length: WORD_LENGTH }, (_, i) => {
        const letter = letters[i];
        const clue = clues?.[i];
        if (!letter) return <span key={i} className="duel-tile duel-tile-blank" aria-hidden="true" />;
        return (
          <span key={i} className={`duel-tile${clue ? ` duel-tile-${clue}` : ' duel-tile-typed'}`} role="img" aria-label={clue ? `${letter}: ${CLUE_TEXT[clue]}` : letter}>
            {letter}
            {clue && CLUE_MARK[clue] && (
              <span className="duel-mark" aria-hidden="true">
                {CLUE_MARK[clue]}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

/**
 * A board of guesses with the server's clues. While guessing it has six rows, one of them the
 * guess being typed; a final board has only the rows that were used.
 */
function Board({ label, guesses, typing = null, final = false }: { label: string; guesses: DuelGuess[]; typing?: string | null; final?: boolean }) {
  const rows = final ? guesses.length : MAX_GUESSES;
  return (
    <div className={`duel-board${final ? ' duel-board-final' : ''}`} role="group" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => {
        const guess = guesses[i];
        if (guess) return <Row key={i} label={`Guess ${i + 1}: ${guess.word}`} letters={[...guess.word]} clues={guess.clues} />;
        if (i === guesses.length && typing !== null) {
          return <Row key={i} label={typing ? `Guess ${i + 1}, not sent yet: ${typing}` : `Guess ${i + 1}: nothing typed yet`} letters={[...typing]} />;
        }
        return <Row key={i} label={`Guess ${i + 1}: not made`} letters={[]} />;
      })}
      {final && guesses.length === 0 && <p className="fine-print-inline">No guesses were made.</p>}
    </div>
  );
}

function Legend() {
  return (
    <p className="duel-legend">
      {(['correct', 'present', 'absent'] as const).map((clue) => (
        <span key={clue} className="duel-legend-item">
          <span className={`duel-tile duel-tile-${clue} duel-swatch`} aria-hidden="true">
            A{CLUE_MARK[clue] && <span className="duel-mark">{CLUE_MARK[clue]}</span>}
          </span>{' '}
          {CLUE_TEXT[clue]}
        </span>
      ))}
    </p>
  );
}

/**
 * The letters of the language as buttons, for touch and for anyone who prefers them. Each key
 * shows the best the player's own guesses have told about its letter, in words as well.
 */
function Keys({
  language,
  known,
  disabled,
  canDelete,
  canSubmit,
  onLetter,
  onDelete,
  onSubmit,
}: {
  language: DuelLanguage;
  known: Map<string, DuelClue>;
  disabled: boolean;
  canDelete: boolean;
  canSubmit: boolean;
  onLetter: (letter: string) => void;
  onDelete: () => void;
  onSubmit: () => void;
}) {
  const extra = alphabet(language).filter((letter) => !KEY_ROWS.some((row) => row.includes(letter)));
  const key = (letter: string) => {
    const clue = known.get(letter);
    return (
      <button key={letter} type="button" className={`duel-key${clue ? ` duel-key-${clue}` : ''}`} disabled={disabled} aria-label={clue ? `${letter}, ${CLUE_TEXT[clue]}` : letter} onClick={() => onLetter(letter)}>
        {letter}
        {clue && CLUE_MARK[clue] && (
          <span className="duel-mark" aria-hidden="true">
            {CLUE_MARK[clue]}
          </span>
        )}
      </button>
    );
  };
  return (
    <div className="duel-keys" role="group" aria-label="Letters">
      {KEY_ROWS.map((row) => (
        <div key={row} className="duel-key-row">
          {[...row].map(key)}
        </div>
      ))}
      <div className="duel-key-row duel-key-row-last">
        <button type="button" className="duel-key duel-key-wide duel-key-primary" disabled={disabled || !canSubmit} onClick={onSubmit}>
          Guess
        </button>
        {extra.map(key)}
        <button type="button" className="duel-key duel-key-wide" disabled={disabled || !canDelete} aria-label="Delete the last letter" onClick={onDelete}>
          ⌫ Delete
        </button>
      </div>
    </div>
  );
}

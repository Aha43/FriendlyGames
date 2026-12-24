// Voice at the table (#189): each seated player's one current statement, and an editor for the
// player's own. Not a chat: no history, no feed, no notification. Publishing replaces what the
// player said before; clearing removes it.
//
// What is shown comes from the server through the statement store. What the player is writing is
// kept in this component only, so it is gone on a reload, on leaving the game and when the browser
// changes hands. Nothing is sent while typing: only Publish, Replace and Clear send.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { canonicalStatement, MAX_CODE_POINTS, REFUSED_MESSAGE, TEXT_MESSAGE } from '@shared/statements/text';
import { useStatements } from '../shared/contract';
import { ApiError, gameApi, NetworkError, SessionEndedError, type StatementWrite } from '../shared/gameApi';
import type { Identity } from '../shared/identity';
import { newRequestId } from '../shared/requestId';
import { useOwnSession } from '../shared/session';
import { tellStatements, useStatementsOf } from '../shared/statementStore';

interface VoiceProps {
  identity: Identity;
  game: { id: string; status: string; players: Partial<Record<string, { displayName: string } | null>> };
}

/** A write that is on its way, or whose answer never came. `retried`: sent again after such a silence. */
type Pending = StatementWrite & { unconfirmed: boolean; retried: boolean };

const STALE =
  'Your statement was changed from somewhere else since you started writing, so what you wrote here was not published. This is how it stands now.';
const CANNOT_TELL =
  'Your statement was changed from somewhere else in the meantime. Whether what you sent from here was ever shown can’t be told; it is not what is shown now.';
const FINISHED = 'The game is over, so nothing new can be written. You can still clear your own statement.';

/** Code points of the text as it would be stored, as far as that can be told while it is typed. */
const lengthOf = (draft: string) => Array.from(draft.replace(/\r\n?/g, '\n').normalize('NFC').trim()).length;

export default function Voice({ identity, game }: VoiceProps) {
  const offered = useStatements();
  const statements = useStatementsOf(identity.credential, game.id);
  const mine = useOwnSession(identity.credential);
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Open or closed is the player's once they have chosen; until then it opens when there is something to read.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const sending = useRef(false);
  const id = useId();

  // The page's own request may have been made before the backend said it keeps statements, and a
  // finished game is not asked again: ask once, so the area is there without waiting for a move.
  useEffect(() => {
    if (!offered || statements) return;
    // The answer goes to the statement store by itself; a failure is the page's own to show.
    gameApi.getGame(identity.credential, game.id).catch(() => undefined);
    // Asked once per game and player when the capability is known; the store tells the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offered, identity.credential, game.id]);

  const send = useCallback(
    async (write: StatementWrite, retried: boolean) => {
      if (sending.current) return;
      sending.current = true;
      setPending({ ...write, unconfirmed: false, retried });
      setNotice(null);
      setRefusal(null);
      try {
        const answer = await gameApi.writeStatement(identity.credential, game.id, write);
        if (!mine()) return;
        tellStatements(identity.credential, game.id, answer.statements);
        setPending(null);
        setDraft(null);
      } catch (e) {
        if (!mine() || e instanceof SessionEndedError) return;
        if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
          // No answer: it may or may not have been saved. Kept, with its request, until that is known.
          setPending({ ...write, unconfirmed: true, retried });
          return;
        }
        setPending(null);
        if (!(e instanceof ApiError)) {
          setNotice('Something went wrong. Your statement was not changed.');
          return;
        }
        if (e.statements) tellStatements(identity.credential, game.id, e.statements);
        if (e.code === 'stale_statement' || e.code === 'request_id_reused') setNotice(retried ? CANNOT_TELL : STALE);
        else if (e.code === 'game_finished') {
          setNotice(FINISHED);
          setDraft(null);
        } else if (e.code === 'nothing_to_clear') setDraft(null);
        else if (e.status === 422) setRefusal(e.message);
        else setNotice(e.message);
      } finally {
        sending.current = false;
      }
    },
    [identity.credential, game.id, mine],
  );


  if (!offered || !statements) return null;

  const nameOf = (seat: string) => game.players[seat]?.displayName ?? 'A player';
  // An unanswered write is settled by what the server shows next, without sending anything: once
  // the player's version has moved on, it either holds what was sent (it arrived) or something
  // else (then nobody can tell whether it was ever shown).
  const settled =
    pending?.unconfirmed && statements.you.version > pending.expectedVersion
      ? statements.you.version === pending.expectedVersion + 1 && (pending.op === 'clear' ? statements.you.text === null : statements.you.text === pending.text)
        ? 'arrived'
        : 'other'
      : null;
  const busy = pending !== null && settled === null;
  const unconfirmed = pending?.unconfirmed === true && settled === null;
  const editing = draft !== null && settled !== 'arrived';
  const count = editing ? lengthOf(draft) : 0;
  const written = statements.others.length + (statements.you.text === null ? 0 : 1);
  const open = chosen ?? (written > 0 || editing || pending !== null);

  const publish = () => {
    if (!editing || busy) return;
    // Said here before anything is sent, in the server's own words; the server decides all the same.
    const judged = canonicalStatement(draft);
    if (!judged.ok) {
      setRefusal(judged.code === 'statement_characters' ? REFUSED_MESSAGE[judged.kind] : TEXT_MESSAGE[judged.code]);
      return;
    }
    void send({ requestId: newRequestId(), expectedVersion: statements.you.version, op: 'publish', text: judged.text }, false);
  };
  const clear = () => {
    if (busy) return;
    void send({ requestId: newRequestId(), expectedVersion: statements.you.version, op: 'clear' }, false);
  };
  const again = () => {
    if (!pending || !unconfirmed) return;
    const { requestId, expectedVersion } = pending;
    void send(pending.op === 'clear' ? { requestId, expectedVersion, op: 'clear' } : { requestId, expectedVersion, op: 'publish', text: pending.text }, true);
  };
  /** Start writing: what the player last had in the editor if a write of theirs went unanswered, otherwise what stands now. */
  const write = () => {
    setPending(null);
    setDraft(settled === 'other' && draft !== null ? draft : (statements.you.text ?? ''));
  };

  return (
    <details className="disclosure voice" open={open} onToggle={(event) => setChosen(event.currentTarget.open)}>
      <summary>
        <h2 className="disclosure-title">{written > 0 ? `Voice at the table (${written})` : 'Voice at the table'}</h2>
      </summary>
      <div className="disclosure-body voice-body">
        <ul className="voice-list" aria-label="What each player says now" aria-live="polite">
          {statements.others.map((other) => (
            <li key={other.seat} className="voice-item">
              <span className="voice-author">{nameOf(other.seat)}</span>
              <p className="voice-text">{other.text}</p>
            </li>
          ))}
          {statements.you.text !== null && (
            <li className="voice-item voice-item-own">
              <span className="voice-author">You</span>
              <p className="voice-text">{statements.you.text}</p>
            </li>
          )}
          {written === 0 && <li className="voice-empty muted">Nobody has written anything at this game.</li>}
        </ul>

        {pending && unconfirmed && (
          <p className="banner banner-warning" role="alert">
            {pending.op === 'clear' ? 'Couldn’t confirm whether your statement was cleared.' : 'Couldn’t confirm whether your statement was published.'}{' '}
            Trying again is safe: it can’t publish twice, and it can’t bring back something you have replaced since.{' '}
            <button type="button" className="text-button" onClick={again}>
              Try again
            </button>
          </p>
        )}
        {(notice || settled === 'other') && (
          <p className="banner banner-warning" role="status">
            {settled === 'other' ? CANNOT_TELL : notice}{' '}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setNotice(null);
                if (settled === 'other') setPending(null);
              }}
            >
              OK
            </button>
          </p>
        )}

        {!editing ? (
          <div className="button-row voice-actions">
            {statements.canPublish && (
              <button type="button" className="button" disabled={busy} onClick={write}>
                {statements.you.text === null ? 'Write a statement…' : 'Replace my statement…'}
              </button>
            )}
            {statements.canClear && (
              <button type="button" className="button button-quiet" disabled={busy} onClick={clear}>
                {pending?.op === 'clear' && !pending.unconfirmed ? 'Clearing…' : 'Clear my statement'}
              </button>
            )}
            {!statements.canPublish && <p className="details-note">The game is over: statements can be cleared, not written.</p>}
          </div>
        ) : (
          <form
            className="voice-form"
            onSubmit={(event) => {
              event.preventDefault();
              publish();
            }}
          >
            <label htmlFor={`${id}-text`}>Your statement</label>
            <textarea
              id={`${id}-text`}
              // The player asked for the editor: typing starts there. Never moved by a poll.
              autoFocus
              rows={3}
              value={draft ?? ''}
              disabled={busy}
              autoComplete="off"
              aria-describedby={`${id}-hint ${id}-count`}
              aria-invalid={refusal !== null}
              onChange={(event) => {
                setDraft(event.target.value);
                setRefusal(null);
              }}
            />
            <p className="voice-meta">
              <span id={`${id}-hint`} className="details-note">
                Everyone at this game sees it. It replaces what you said before; nothing is sent until you press{' '}
                {statements.you.text === null ? 'Publish' : 'Replace'}.
              </span>
              <span id={`${id}-count`} className={`voice-count${count > MAX_CODE_POINTS ? ' voice-count-over' : ''}`}>
                {count} / {MAX_CODE_POINTS}
              </span>
            </p>
            {refusal && (
              <p className="form-error" role="alert">
                {refusal} Nothing was published.
              </p>
            )}
            <div className="button-row voice-actions">
              <button type="submit" className="button button-primary" disabled={busy || count === 0}>
                {pending?.op === 'publish' && !pending.unconfirmed ? 'Sending…' : statements.you.text === null ? 'Publish' : 'Replace'}
              </button>
              <button
                type="button"
                className="button button-quiet"
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  setRefusal(null);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <details className="voice-about">
          <summary>About statements</summary>
          <p>
            Each player has one statement at a game, up to {MAX_CODE_POINTS} characters and three lines. Writing a new one replaces the old; FriendlyGames
            keeps no earlier versions. Someone who already has the page open may still see the old one for a few seconds, and backups made while it stood
            still hold it.
          </p>
          <p>
            There is no sign-in check beyond the email address: anyone who enters a player’s email can write as that player. A browser tab from before
            statements existed shows none until it is reloaded. Deleting a game or a profile removes the statements that belong to it.
          </p>
        </details>
      </div>
    </details>
  );
}

// Voice at the table (#189): each seated player's one current statement, and an editor for the
// player's own. Not a chat: no history, no feed, no notification. Publishing replaces what the
// player said before; clearing removes it.
//
// What is shown comes from the server through the statement store. What the player is writing is
// kept in this component only, so it is gone on a reload, on leaving the game and when the browser
// changes hands. Nothing is sent while typing: only Publish, Replace and Clear send.
import { useCallback, useEffect, useId, useState } from 'react';
import { canonicalStatement, MAX_CODE_POINTS, REFUSED_MESSAGE, TEXT_MESSAGE } from '@shared/statements/text';
import { useStatements } from '../shared/contract';
import { ApiError, gameApi, NetworkError, SessionEndedError, type StatementWrite } from '../shared/gameApi';
import { storedIs, type Identity } from '../shared/identity';
import { newRequestId } from '../shared/requestId';
import { acknowledgeCannotTell, beginWrite, writeCannotBeTold, useOwnWrites, useStatementsOf, writeAnswered, writeUnanswered } from '../shared/statementStore';

interface VoiceProps {
  identity: Identity;
  game: { id: string; status: string; players: Partial<Record<string, { displayName: string } | null>> };
}

const STALE =
  'Your statement was changed from somewhere else since you started writing, so what you wrote here was not published. This is how it stands now.';
const CANNOT_TELL =
  'Your statement was changed from somewhere else in the meantime. Whether what you sent from here was ever shown can’t be told; it is not what is shown now.';
const FINISHED = 'The game is over, so nothing new can be written. You can still clear your own statement.';

/** Code points of the text as it would be stored, as far as that can be told while it is typed. */
const lengthOf = (draft: string) => Array.from(draft.replace(/\r\n?/g, '\n').normalize('NFC').trim()).length;

/**
 * What the player is writing. `base` is the version of their statement that the editor was opened
 * on: that, and not whatever a later poll shows, is what the result replaces, so a change made
 * elsewhere meanwhile is a conflict and not something silently written over. `arrivals` is the
 * store's count when it opened: the editor closes when a write of the player's has arrived since.
 */
interface Draft {
  text: string;
  base: number;
  arrivals: number;
}

export default function Voice({ identity, game }: VoiceProps) {
  const offered = useStatements();
  const { credential } = identity;
  const statements = useStatementsOf(credential, game.id);
  // The player's writes are kept by the store, not here: one that went unanswered is still
  // unanswered, with its request, after leaving this game and coming back.
  const own = useOwnWrites(credential, game.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Open or closed is the player's once they have chosen; until then it opens when there is something to read.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const id = useId();

  // The page's own request may have been made before the backend said it keeps statements, and a
  // finished game is not asked again: ask once, so the area is there without waiting for a move.
  useEffect(() => {
    if (!offered || statements) return;
    // The answer goes to the statement store by itself; a failure is the page's own to show.
    gameApi.getGame(credential, game.id).catch(() => undefined);
    // Asked once per game and player when the capability is known; the store tells the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offered, credential, game.id]);

  const send = useCallback(
    async (write: StatementWrite, retried: boolean) => {
      // One at a time, decided by the store in the same turn: a second press finds the first in hand.
      if (!beginWrite(credential, game.id, write, retried)) return;
      setNotice(null);
      setRefusal(null);
      // What follows belongs to the session, not to this page: it is finished even if the player
      // has left the game meanwhile, and dropped if the browser has changed hands.
      try {
        await gameApi.writeStatement(credential, game.id, write);
        if (!storedIs(credential)) return;
        writeAnswered(credential, game.id, write.requestId, true);
      } catch (e) {
        if (!storedIs(credential) || e instanceof SessionEndedError) return;
        if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
          // No answer: it may or may not have been saved. Kept, with its request, until that is known.
          writeUnanswered(credential, game.id, write.requestId);
          return;
        }
        if (!(e instanceof ApiError)) {
          writeAnswered(credential, game.id, write.requestId, false);
          setNotice('Something went wrong. Your statement was not changed.');
          return;
        }
        const closes = e.code === 'game_finished' || e.code === 'nothing_to_clear';
        const changedSince = e.code === 'stale_statement' || e.code === 'request_id_reused';
        // A second sending refused: whether the first was shown can't be told. The session keeps
        // that until it is read, wherever the player is when the refusal comes.
        if (changedSince && retried) writeCannotBeTold(credential, game.id, write.requestId);
        else writeAnswered(credential, game.id, write.requestId, closes);
        if (changedSince) {
          setNotice(retried ? null : STALE);
          // Shown how it stands now: pressing again replaces that, knowingly.
          if (e.statements) setDraft((open) => open && { ...open, base: e.statements!.you.version });
        } else if (e.code === 'game_finished') setNotice(FINISHED);
        else if (e.code === 'nothing_to_clear') setNotice(null);
        else if (e.status === 422) setRefusal(e.message);
        else setNotice(e.message);
      }
    },
    [credential, game.id],
  );

  if (!offered || !statements) return null;

  const nameOf = (seat: string) => game.players[seat]?.displayName ?? 'A player';
  const pending = own.write;
  const busy = pending !== null;
  const unconfirmed = pending?.unanswered === true;
  // An editor opened before one of the player's writes arrived has done its work.
  const editing = draft !== null && draft.arrivals === own.arrivals;
  const count = editing ? lengthOf(draft.text) : 0;
  const written = statements.others.length + (statements.you.text === null ? 0 : 1);
  const open = chosen ?? (written > 0 || editing || pending !== null || own.cannotTell);

  const publish = () => {
    if (!editing || busy) return;
    // Said here before anything is sent, in the server's own words; the server decides all the same.
    const judged = canonicalStatement(draft.text);
    if (!judged.ok) {
      setRefusal(judged.code === 'statement_characters' ? REFUSED_MESSAGE[judged.kind] : TEXT_MESSAGE[judged.code]);
      return;
    }
    // Against the version the editor was opened on, whatever has been shown since.
    void send({ requestId: newRequestId(), expectedVersion: draft.base, op: 'publish', text: judged.text }, false);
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
  /** Start writing, from the statement as it stands and on its version. */
  const write = () => setDraft({ text: statements.you.text ?? '', base: statements.you.version, arrivals: own.arrivals });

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
        {(notice || own.cannotTell) && (
          <p className="banner banner-warning" role="status">
            {own.cannotTell ? CANNOT_TELL : notice}{' '}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setNotice(null);
                // Read: what stands now is what a further press would replace.
                if (own.cannotTell) setDraft((open) => open && { ...open, base: statements.you.version });
                acknowledgeCannotTell(credential, game.id);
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
                {pending?.op === 'clear' && !pending.unanswered ? 'Clearing…' : 'Clear my statement'}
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
              value={draft.text}
              disabled={busy}
              autoComplete="off"
              aria-describedby={`${id}-hint ${id}-count`}
              aria-invalid={refusal !== null}
              onChange={(event) => {
                setDraft({ ...draft, text: event.target.value });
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
                {pending?.op === 'publish' && !pending.unanswered ? 'Sending…' : statements.you.text === null ? 'Publish' : 'Replace'}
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

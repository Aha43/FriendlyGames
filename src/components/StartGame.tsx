// Start a game (#157): pick the game, pick who, send. The request itself is sent and kept by
// the coordinator (shared/requests), so closing this view, going Back or opening a table never
// loses it, and opening the view again shows where it stands.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CATALOGUE, familyOf, offeredFamilies, optionTitle, type CatalogueOption, type FamilyId } from '../games/catalogue';
import { CHESS960_CASTLING, CHESS960_SUMMARY, typeLabel, type GameType } from '../games/registry';
import { LANGUAGE_LABELS, RULES_SUMMARY, TRUST_SUMMARY } from '../games/wordduel';
import { listNames, TOKENS_SUMMARY } from '../games/yatzy';
import { useMoveGrace, useWordDuel, type Starts } from '../shared/contract';
import { ApiError, gameApi, type DuelLanguage, type PreviousOpponent } from '../shared/gameApi';
import { challengeLink, forgetInvitation, type Identity } from '../shared/identity';
import { describeIntent, discardStart, sendStart, startRequest, useStartRequest, type StartIntent, type StartRecord } from '../shared/requests';
import { navigate } from '../shared/route';
import { useStillHere } from '../shared/stillHere';
import FocusView from './FocusView';
import InvitationShare, { LinkShare } from './InvitationShare';
import PlayerDetails from './PlayerDetails';

interface StartGameProps {
  identity: Identity;
  /** How this backend starts games (#134): with challenges everyone accepts first. */
  starts: Starts;
  askStarts: () => Promise<Starts>;
  onClose: () => void;
  /** Go to Invite a friend instead. */
  onInvite: () => void;
  onIdentityRejected: () => void;
}

/** Who a chess game is with: someone already connected (by player ID, never by name) or someone new. */
type Target = { kind: 'player'; playerId: string } | { kind: 'email' };

const MAX_GUESTS = 3;
/** People shown before "Show all": the most recent ones, keeping the list compact. */
const SHORT_LIST = 6;
const sharedDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "3 games together · Last shared game 12 Nov 2026", or for a friend connected by invitation (#111): "No games together yet". */
function sharedSummary(o: PreviousOpponent): string {
  if (o.sharedGames === 0 || !o.lastSharedGameUpdatedAt) return 'No games together yet';
  return `${o.sharedGames} ${o.sharedGames === 1 ? 'game' : 'games'} together · Last shared game ${sharedDate.format(new Date(o.lastSharedGameUpdatedAt))}`;
}

export default function StartGame({ identity, starts, askStarts, onClose, onInvite, onIdentityRejected }: StartGameProps) {
  const record = useStartRequest(identity.playerId);
  // What the form opens with: a start that is not finished is shown as it was asked.
  const [opened] = useState<StartIntent | null>(() => (record && record.state !== 'done' ? record.intent : null));
  // The family, and each family's own choice (#163). They are kept apart, so looking at the
  // other family and coming back finds the variant, the order and the people as they were left.
  const [family, setFamily] = useState<FamilyId>(opened ? familyOf(opened.game) : 'chess');
  const [variant, setVariant] = useState<GameType>(opened && opened.game !== 'yatzy' && opened.game !== 'wordduel' ? opened.game : 'chess');
  // Word duel (#177): the language both words and all guesses are in. Norwegian unless chosen otherwise.
  const [language, setLanguage] = useState<DuelLanguage>(opened?.game === 'wordduel' ? opened.language : 'no');
  // Listed only where the backend says it knows the game, and only with challenges: nothing that
  // cannot be played is offered. A duel start already made here is still shown as it was asked.
  const duelOffered = useWordDuel() && starts !== 'legacy';
  // Undo before sending (#191), for the chess games: offered only where the backend says it
  // knows the setting and games start by challenge. Otherwise there is no choice, nothing is
  // sent about it, and moves are sent at once as they always were. On unless turned off.
  const opensWithGrace = opened && opened.game !== 'yatzy' && opened.game !== 'wordduel' ? opened.moveGrace : undefined;
  const graceOffered = (useMoveGrace() && starts === 'challenges') || opensWithGrace !== undefined;
  const [grace, setGrace] = useState(opensWithGrace ?? true);
  const families = offeredFamilies(duelOffered || opened?.game === 'wordduel');
  // What is sent and saved: the stored type, never the family.
  const game: GameType | 'yatzy' | 'wordduel' = family === 'chess' ? variant : family;
  // Nobody is chosen until the player picks someone (#73).
  const [choice, setChoice] = useState<Target | null>(() =>
    opened && opened.game !== 'yatzy' ? (opened.with.kind === 'player' ? { kind: 'player', playerId: opened.with.id } : { kind: 'email' }) : null,
  );
  const [email, setEmail] = useState(opened && opened.game !== 'yatzy' && opened.with.kind === 'email' ? opened.with.email : '');
  const [mode, setMode] = useState<'forced' | 'free'>(opened?.game === 'yatzy' ? opened.mode : 'forced');
  // Guests in the order picked: that is the turn order after the host.
  const [guests, setGuests] = useState<string[]>(opened?.game === 'yatzy' ? opened.guests.map((g) => g.id) : []);
  const [showAll, setShowAll] = useState(false);
  const [opponents, setOpponents] = useState<PreviousOpponent[] | null>(null);
  const [opponentsFailed, setOpponentsFailed] = useState(false);
  // Whose details are open, from the Details button beside a name (#113).
  const [details, setDetails] = useState<PreviousOpponent | null>(null);
  const open = useRef(false);
  const mark = useStillHere();
  // The start this view sent, and whether the player is still where they were when they sent it.
  const asked = useRef<{ requestId: string; here: () => boolean } | null>(null);

  const loadOpponents = useCallback(async () => {
    try {
      const { opponents } = await gameApi.listOpponents(identity.credential);
      if (!open.current) return;
      setOpponents(opponents);
      setOpponentsFailed(false);
    } catch (e) {
      if (!open.current) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      // Keep any list already shown; never present a failure as "nobody yet".
      setOpponentsFailed(true);
    }
  }, [identity.credential, onIdentityRejected]);

  useEffect(() => {
    open.current = true;
    const first = setTimeout(loadOpponents, 0);
    const onVisible = () => document.visibilityState === 'visible' && loadOpponents();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      open.current = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadOpponents]);

  // The game is on, and the player is still here waiting for it: take them to the table. An
  // answer that comes after they closed this view or went elsewhere never moves them.
  useEffect(() => {
    if (record?.state !== 'done' || record.outcome.kind !== 'started') return;
    const mine = asked.current;
    if (mine?.requestId !== record.requestId) return;
    asked.current = null;
    if (mine.here()) navigate(`#/game/${record.outcome.gameId}`);
  }, [record]);

  const people = opponents ?? [];
  const known = people.length > 0;
  const viaChallenge = starts === 'challenges';

  // Chess and Fischer Random: one opponent, or someone new by a link. Without anyone to pick
  // (still loading, failed or nobody yet) the link is the way. An email typed before the list
  // arrived keeps that path chosen.
  const way: Target['kind'] | null = !known ? 'email' : (choice?.kind ?? (email ? 'email' : null));
  const opponent = way === 'player' && choice?.kind === 'player' ? people.find((o) => o.id === choice.playerId) : undefined;
  // Yatzy: only people still on the list can be seated (a refreshed list never leaves a stale ID chosen).
  const roster = guests.filter((id) => people.some((o) => o.id === id));
  const nameOf = (id: string) => people.find((o) => o.id === id)?.displayName ?? '';
  const full = roster.length >= MAX_GUESTS;

  const intent: StartIntent | null =
    game === 'yatzy'
      ? roster.length > 0
        ? { game, mode, guests: roster.map((id) => ({ id, name: nameOf(id) })) }
        : null
      : way === 'player'
        ? opponent
          ? withGame({ kind: 'player', id: opponent.id, name: opponent.displayName })
          : null
        : way === 'email' && email.trim()
          ? withGame({ kind: 'email', email: email.trim() })
          : null;
  // A duel is its language too: choosing the other language is another request, not this one again.
  function withGame(who: { kind: 'player'; id: string; name: string } | { kind: 'email'; email: string }): StartIntent {
    if (game === 'wordduel') return { game, language, with: who };
    return { game: game as GameType, with: who, ...(graceOffered ? { moveGrace: grace } : {}) };
  }

  function send(what: StartIntent) {
    const here = mark();
    if (!sendStart({ identity, onIdentityRejected }, what, starts, askStarts)) return;
    const sent = startRequest(identity.playerId);
    if (sent) asked.current = { requestId: sent.requestId, here };
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (intent) send(intent);
  }

  function startAnother() {
    discardStart(identity.playerId);
    setChoice(null);
    setEmail('');
    setGuests([]);
  }

  const held = record?.state === 'sending';
  const locked = record?.state === 'sending' || record?.state === 'unconfirmed';

  const opponentsStatus = (
    <>
      {opponents === null && !opponentsFailed && <p className="muted">Looking for people you can play with…</p>}
      {opponentsFailed && (
        <p className="banner banner-warning opponents-failed">
          Couldn’t load the people you can play with.{known || game === 'yatzy' ? '' : ' You can still invite someone by email.'}{' '}
          <button type="button" className="text-button" onClick={loadOpponents}>
            Load the list again
          </button>
        </p>
      )}
    </>
  );

  const submitLabel =
    game === 'yatzy'
      ? viaChallenge
        ? 'Send Yatzy challenge'
        : 'Start Yatzy'
      : viaChallenge
        ? way === 'email'
          ? 'Create challenge link'
          : 'Send challenge'
        : way === 'email'
          ? 'Create game'
          : 'Start game';

  return (
    <FocusView title="Start a game" held={held} onClose={onClose}>
      {details && (
        <PlayerDetails identity={identity} subject={{ kind: 'other', player: details }} onClose={() => setDetails(null)} onIdentityRejected={onIdentityRejected} />
      )}
      {record?.state === 'done' ? (
        <Outcome record={record} identity={identity} onClose={onClose} onAnother={startAnother} onIdentityRejected={onIdentityRejected} />
      ) : locked && record ? (
        <Unanswered record={record} viaChallenge={viaChallenge} onRetry={() => send(record.intent)} onDiscard={() => discardStart(identity.playerId)} />
      ) : (
        <form onSubmit={submit} className="form">
          <Cards legend="Game" name="game-family" options={families.map((f) => ({ id: f.id, name: f.title, title: f.title, meta: f.players, line: f.line }))} value={family} onChange={setFamily} />
          {families.map((entry) =>
            entry.id !== family ? null : entry.id === 'chess' ? (
              <Cards key={entry.id} legend={entry.choice.legend} name="game-type" options={entry.choice.options} value={variant} onChange={setVariant} />
            ) : entry.id === 'yatzy' ? (
              <Cards key={entry.id} legend={entry.choice.legend} name="yatzy-mode" options={entry.choice.options} value={mode} onChange={setMode} />
            ) : (
              <Cards key={entry.id} legend={entry.choice.legend} name="duel-language" options={entry.choice.options} value={language} onChange={setLanguage} />
            ),
          )}

          {game === 'wordduel' && (
            <div className="type-explainer">
              <p>{RULES_SUMMARY}</p>
              <p>
                {TRUST_SUMMARY} Both words and every guess are in {LANGUAGE_LABELS[language]}. Nothing starts until your friend accepts;
                then you each choose your word.
              </p>
              {!duelOffered && (
                <p className="banner banner-warning" role="status">
                  Word duel isn’t available on the game server right now, so it can’t be started. The other games can.
                </p>
              )}
            </div>
          )}

          {family === 'chess' && graceOffered && (
            <fieldset className="choice-cards move-grace-choice">
              <legend>Sending moves</legend>
              <label className="choice">
                <input
                  type="checkbox"
                  name="move-grace"
                  checked={grace}
                  onChange={(e) => setGrace(e.target.checked)}
                  aria-labelledby="move-grace-title"
                  aria-describedby="move-grace-line"
                />
                <span className="choice-text">
                  <span id="move-grace-title" className="choice-title">
                    Undo before sending
                  </span>
                  <span id="move-grace-line" className="choice-desc">
                    {grace
                      ? 'Each move waits 5 seconds before it is sent, so a slip can be taken back with Undo, or sent at once with Send now. Leaving or hiding the page in that time cancels the move.'
                      : 'Moves are sent the moment they are made. There is no Undo.'}{' '}
                    This is set for the whole game and its rematches and can’t be changed later. Your friend sees it before accepting; on a
                    version of the site from before this choice their moves are always sent at once.
                  </span>
                </span>
              </label>
            </fieldset>
          )}

          {game === 'chess960' && (
            <div className="type-explainer">
              <p>{CHESS960_SUMMARY} The server draws your starting arrangement when the game is created.</p>
              <p>{CHESS960_CASTLING}</p>
            </div>
          )}
          {game === 'yatzy' && (
            <div className="type-explainer">
              <p>
                Yatzy for two to four players, with people you’ve already played or connected with. The server throws the dice.
                {viaChallenge && ' Everyone you seat has to accept before the table starts.'}
              </p>
              <p>{TOKENS_SUMMARY}</p>
            </div>
          )}

          {opponentsStatus}

          {game === 'yatzy' ? (
            <>
              {opponents !== null && !known && (
                <p className="muted">
                  Nobody to seat yet. Yatzy is for your friends:{' '}
                  <button type="button" className="text-button" onClick={onInvite}>
                    invite a friend
                  </button>
                  , and once they’ve accepted you can seat them here.
                </p>
              )}
              {known && (
                <>
                  <fieldset className="opponent-picker">
                    <legend>Players (pick 1 to {MAX_GUESTS}, in playing order)</legend>
                    {(showAll ? people : people.slice(0, SHORT_LIST)).map((o) => {
                      const place = roster.indexOf(o.id);
                      return (
                        <div key={o.id} className="opponent-row">
                          <label className="opponent-option">
                            <input
                              type="checkbox"
                              name="guest"
                              value={o.id}
                              checked={place >= 0}
                              disabled={place < 0 && full}
                              onChange={() => setGuests(place >= 0 ? roster.filter((g) => g !== o.id) : [...roster, o.id])}
                              aria-labelledby={`guest-${o.id}-name`}
                            />
                            <span className="opponent-text">
                              <span id={`guest-${o.id}-name`} className="opponent-name">
                                {o.displayName}
                              </span>
                              {place >= 0 && <span className="opponent-meta">Plays {['second', 'third', 'fourth'][place]}</span>}
                            </span>
                          </label>
                          <button type="button" className="button button-quiet opponent-details" aria-label={`Details about ${o.displayName}`} onClick={() => setDetails(o)}>
                            Details
                          </button>
                        </div>
                      );
                    })}
                    {!showAll && people.length > SHORT_LIST && (
                      <button type="button" className="text-button show-all" onClick={() => setShowAll(true)}>
                        Show all {people.length}
                      </button>
                    )}
                  </fieldset>
                  {full && <p className="fine-print-inline">That’s a full table of four.</p>}

                  <div className="turn-order summary-line">
                    <p id="turn-order-title" className="turn-order-title">
                      Turn order
                    </p>
                    <ol aria-labelledby="turn-order-title">
                      <li>You (host)</li>
                      {roster.map((id) => (
                        <li key={id}>{nameOf(id)}</li>
                      ))}
                    </ol>
                    {roster.length === 0 ? (
                      <p id="start-hint" className="fine-print-inline">
                        Pick who plays. They take their turns in the order you pick them.
                      </p>
                    ) : (
                      <p className="fine-print-inline">
                        {viaChallenge
                          ? `The table starts when ${roster.length === 1 ? nameOf(roster[0]) + ' has' : 'all of them have'} accepted. If one of them declines, it is cancelled for everyone.`
                          : 'Everyone is seated at once and finds the table in their lobby.'}
                      </p>
                    )}
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              {known && (
                <fieldset className="opponent-picker">
                  <legend>Play with</legend>
                  {(showAll ? people : people.slice(0, SHORT_LIST)).map((o) => (
                    <div key={o.id} className="opponent-row">
                      <label className="opponent-option">
                        <input
                          type="radio"
                          name="opponent"
                          value={o.id}
                          checked={way === 'player' && choice?.kind === 'player' && choice.playerId === o.id}
                          onChange={() => setChoice({ kind: 'player', playerId: o.id })}
                          aria-labelledby={`opponent-${o.id}-name`}
                          aria-describedby={`opponent-${o.id}-meta`}
                        />
                        <span className="opponent-text">
                          <span id={`opponent-${o.id}-name`} className="opponent-name">
                            {o.displayName}
                          </span>
                          <span id={`opponent-${o.id}-meta`} className="opponent-meta">
                            {sharedSummary(o)}
                          </span>
                        </span>
                      </label>
                      {/* Beside the name, not inside its label: a second control (#113). */}
                      <button type="button" className="button button-quiet opponent-details" aria-label={`Details about ${o.displayName}`} onClick={() => setDetails(o)}>
                        Details
                      </button>
                    </div>
                  ))}
                  {!showAll && people.length > SHORT_LIST && (
                    <button type="button" className="text-button show-all" onClick={() => setShowAll(true)}>
                      Show all {people.length}
                    </button>
                  )}
                  <label className="opponent-option opponent-option-new">
                    <input type="radio" name="opponent" value="new" checked={way === 'email'} onChange={() => setChoice({ kind: 'email' })} />
                    <span className="opponent-name">Invite someone new</span>
                  </label>
                </fieldset>
              )}

              {way === 'player' && opponent && (
                <p className="matchup summary-line">
                  {game === 'wordduel'
                    ? `A Word duel in ${LANGUAGE_LABELS[language]} with ${opponent.displayName}. It starts when ${opponent.displayName} accepts your challenge; then you each choose a word for the other.`
                    : viaChallenge
                      ? `You play White and ${opponent.displayName} plays Black.${graceOffered ? (grace ? ' Moves wait 5 seconds before they are sent, with Undo.' : ' Moves are sent at once, without Undo.') : ''} The game starts when ${opponent.displayName} accepts your challenge.`
                      : `You play White. ${opponent.displayName} plays Black and sees the game in their lobby.`}
                </p>
              )}
              {way === 'email' && (
                <>
                  <label>
                    Friend’s email
                    <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} />
                  </label>
                  <p className="fine-print-inline">
                    You’ll get a link to send them yourself. No email is sent.
                    {viaChallenge && ' The game starts when they accept.'}
                  </p>
                </>
              )}
              {way === null && (
                <p id="start-hint" className="fine-print-inline">
                  Choose someone to play with, or invite someone new.
                </p>
              )}
            </>
          )}

          <p className="form-error" role="alert">
            {record?.state === 'refused' ? record.message : null}
          </p>
          <button
            type="submit"
            className="button button-primary"
            disabled={game === 'yatzy' ? roster.length === 0 : way === null || (way === 'player' && !opponent) || (game === 'wordduel' && !duelOffered)}
            aria-describedby={(game === 'yatzy' ? roster.length === 0 && known : way === null) ? 'start-hint' : undefined}
          >
            {submitLabel}
          </button>
        </form>
      )}
      {/* A duel has no one-device version: each player keeps a word from the other. */}
      {game === 'wordduel' ? (
        <p className="page-footnote focus-footnote">Word duel is played each on your own device. Play on one device is for chess.</p>
      ) : (
        <p className="page-footnote focus-footnote">
          Sitting together? <a href="#/local">Play on one device</a> is separate: you take turns on this device, nobody is challenged,
          and the game is saved only in this browser.
        </p>
      )}
    </FocusView>
  );
}

/** One choice as a row of cards: a radio group where each option says what it is before it is picked. */
function Cards<Id extends string>({
  legend,
  name,
  options,
  value,
  onChange,
}: {
  legend: string;
  name: string;
  options: readonly CatalogueOption<Id>[];
  value: Id;
  onChange: (id: Id) => void;
}) {
  return (
    <fieldset className="choice-cards">
      <legend>{legend}</legend>
      {options.map((option) => (
        <label key={option.id} className="choice">
          <input
            type="radio"
            name={name}
            value={option.id}
            checked={value === option.id}
            onChange={() => onChange(option.id)}
            aria-label={option.name}
            aria-describedby={`${name}-${option.id}-meta ${name}-${option.id}-line`}
          />
          <span className="choice-text">
            <span className="choice-title">{option.title}</span>
            <span id={`${name}-${option.id}-meta`} className="choice-meta">
              {option.meta}
            </span>
            <span id={`${name}-${option.id}-line`} className="choice-desc">
              {option.line}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

const gameLabel = (intent: StartIntent) => typeLabel(intent.game);

/** What was asked for, read back: the request is on its way or unanswered, and cannot be changed. */
function Asked({ intent }: { intent: StartIntent }) {
  return (
    <dl className="asked summary-line" aria-label="What you asked for">
      <div>
        <dt>Game</dt>
        <dd>{CATALOGUE.find((f) => f.id === familyOf(intent.game))?.title}</dd>
      </div>
      {intent.game === 'yatzy' ? (
        <>
          <div>
            <dt>Order</dt>
            <dd>{optionTitle(intent.mode)}</dd>
          </div>
          <div>
            <dt>Players, in turn order</dt>
            <dd>{listNames(['You', ...intent.guests.map((g) => g.name)])}</dd>
          </div>
        </>
      ) : (
        <>
          {intent.game === 'wordduel' ? (
            <div>
              <dt>Language</dt>
              <dd>{optionTitle(intent.language)}</dd>
            </div>
          ) : (
            <div>
              <dt>Variant</dt>
              <dd>{optionTitle(intent.game)}</dd>
            </div>
          )}
          {intent.game !== 'wordduel' && intent.moveGrace !== undefined && (
            <div>
              <dt>Undo before sending</dt>
              <dd>{intent.moveGrace ? 'Yes, moves wait 5 seconds' : 'No, moves are sent at once'}</dd>
            </div>
          )}
          <div>
            <dt>With</dt>
            <dd>{intent.with.kind === 'player' ? intent.with.name : `Someone new, by a link you send (${intent.with.email})`}</dd>
          </div>
        </>
      )}
    </dl>
  );
}

function Unanswered({ record, viaChallenge, onRetry, onDiscard }: { record: StartRecord; viaChallenge: boolean; onRetry: () => void; onDiscard: () => void }) {
  // Discarding is asked about once: it does not undo anything.
  const [discarding, setDiscarding] = useState(false);
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (discarding) question.current?.focus();
  }, [discarding]);
  const thing = record.intent.game === 'yatzy' ? 'table' : 'game';

  return (
    <>
      <Asked intent={record.intent} />
      {record.state === 'sending' ? (
        <p className="banner" role="status">
          {viaChallenge ? 'Sending…' : 'Creating…'} This stays open until the game server has answered.
        </p>
      ) : discarding ? (
        <div className="banner banner-error" role="group" aria-label="Confirm discarding">
          <p ref={question} tabIndex={-1}>
            Discard this? It may still have been sent: if it was, you find it under <strong>Waiting</strong> or among your games, where
            you can cancel it. Discarding only stops this view from trying again.
          </p>
          <div className="button-row">
            <button type="button" className="button button-primary" onClick={onDiscard}>
              Discard it
            </button>
            <button type="button" className="button" onClick={() => setDiscarding(false)}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="banner banner-error">
            <p role="alert">
              Couldn’t confirm whether the {thing} was created: the game server didn’t answer. Trying again is safe; it won’t create a
              second {thing}.
            </p>
            <div className="button-row">
              <button type="button" className="button button-primary" onClick={onRetry}>
                Try again
              </button>
              <button type="button" className="button" onClick={() => setDiscarding(true)}>
                Discard…
              </button>
            </div>
          </div>
          <p className="fine-print-inline">To start something different, try again or discard this one first.</p>
        </>
      )}
    </>
  );
}

/**
 * The challenge was made, but the answer did not confirm the Undo choice that was asked for
 * (#190, #191). That is not "nothing was made" and not "it is on": the challenge is there, the
 * setting is not known, and the player decides whether to keep it. Nothing is made again here.
 */
function UnconfirmedSetting({
  identity,
  challengeId,
  asked,
  onCancelled,
  onIdentityRejected,
}: {
  identity: Identity;
  challengeId: string;
  asked: boolean;
  onCancelled: () => void;
  onIdentityRejected: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mark = useStillHere();
  async function cancel() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const here = mark();
    try {
      await gameApi.cancelChallenge(identity.credential, challengeId);
      if (here()) onCancelled();
    } catch (e) {
      if (!here()) return;
      if (e instanceof ApiError && e.status === 401) return onIdentityRejected();
      setError(
        e instanceof ApiError && e.status < 500
          ? 'It could not be cancelled: it may already have been answered. Look under Waiting or among your games.'
          : 'Couldn’t confirm that it was cancelled: the game server didn’t answer. Trying again is safe.',
      );
      setBusy(false);
    }
  }
  return (
    <div className="banner banner-warning" role="alert">
      <p>
        The game server didn’t confirm the Undo setting for this challenge. You asked for {asked ? 'Undo before sending' : 'moves sent at once'}
        ; the game may be played {asked ? 'with moves sent at once' : 'with Undo before sending'} instead. The challenge was sent and is under{' '}
        <strong>Waiting</strong>. You can keep it, or cancel it and send a new one later.
      </p>
      <div className="button-row">
        <button type="button" className="button" disabled={busy} onClick={cancel}>
          {busy ? 'Cancelling…' : 'Cancel this challenge'}
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

function Outcome({
  record,
  identity,
  onClose,
  onAnother,
  onIdentityRejected,
}: {
  record: StartRecord & { state: 'done' };
  identity: Identity;
  onClose: () => void;
  onAnother: () => void;
  onIdentityRejected: () => void;
}) {
  const { intent, outcome } = record;
  const [cancelled, setCancelled] = useState(false);
  if (cancelled) {
    return (
      <>
        <p className="banner flash" role="status">
          Challenge cancelled. No game was started.
        </p>
        <div className="button-row">
          <button type="button" className="button button-primary" onClick={onClose}>
            Back to Your games
          </button>
          <button type="button" className="button" onClick={onAnother}>
            Start another
          </button>
        </div>
      </>
    );
  }
  const label = gameLabel(intent);
  const names = intent.game === 'yatzy' ? listNames(intent.guests.map((g) => g.name)) : intent.with.kind === 'player' ? intent.with.name : null;
  return (
    <>
      {outcome.kind === 'started' ? (
        <p className="banner flash" role="status">
          {describeIntent(intent)} has started.
        </p>
      ) : outcome.kind === 'created' ? (
        outcome.token ? (
          <>
            <p role="status">Your {label} game is ready. You play White.</p>
            <InvitationShare token={outcome.token} gameLabel={label} />
          </>
        ) : (
          <p role="status">Your friend has already joined this game.</p>
        )
      ) : outcome.token ? (
        <>
          <p role="status">
            Your {label} challenge is ready. The game starts when your friend accepts{intent.game === 'wordduel' ? '' : '; you play White'}. Until
            then you’ll find it, and this link, under <strong>Waiting</strong>.
          </p>
          <LinkShare link={challengeLink(outcome.token)} shareTitle={`${label} in the park`}>
            Send this link to your friend yourself, by message or email. They see who invites them and choose to accept or decline. It
            works for the first person who answers, so share it only with them.
          </LinkShare>
        </>
      ) : intent.game === 'yatzy' ? (
        <p className="banner flash" role="status">
          Challenge sent to {names}. The table starts when everyone has accepted; until then you’ll find it under <strong>Waiting</strong>.
        </p>
      ) : (
        <p className="banner flash" role="status">
          Challenge sent to {names}. The {label} {intent.game === 'wordduel' ? '' : 'game '}starts when {names} accepts; until then you’ll find
          it under <strong>Waiting</strong>.{intent.game === 'wordduel' ? ' Then you each choose your word.' : ' You play White.'}
        </p>
      )}
      {outcome.kind === 'sent' && outcome.unconfirmed && (
        <UnconfirmedSetting
          identity={identity}
          challengeId={outcome.challengeId}
          asked={outcome.unconfirmed.asked}
          onCancelled={() => {
            forgetInvitation(identity.credential, outcome.challengeId);
            setCancelled(true);
          }}
          onIdentityRejected={onIdentityRejected}
        />
      )}
      <div className="button-row">
        {outcome.kind !== 'sent' && (
          <a className="button button-primary" href={`#/game/${outcome.gameId}`}>
            Go to the table
          </a>
        )}
        <button type="button" className={`button${outcome.kind === 'sent' ? ' button-primary' : ''}`} onClick={onClose}>
          Back to Your games
        </button>
        <button type="button" className="button" onClick={onAnother}>
          Start another
        </button>
      </div>
    </>
  );
}

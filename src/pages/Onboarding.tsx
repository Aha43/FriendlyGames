import { useEffect, useRef, useState, type FormEvent } from 'react';
import { gameApi, NetworkError, ApiError } from '../shared/gameApi';
import { loadIdentity, saveIdentity, type Identity } from '../shared/identity';

interface OnboardingProps {
  /** What brought the player here: a game invitation, a friend invitation (#111), or nothing in particular. */
  /** `true`: a legacy game link. `friend`: a friend link. `challenge`: a challenge link (#134), which the email alone never accepts. */
  invited: boolean | 'friend' | 'challenge';
  onDone: (identity: Identity) => void;
}

/**
 * Email entry (prototype, #29). Email first: an email that belongs to a player opens that player
 * here; a new email asks for a name and creates the player. Email ownership isn't checked.
 */
export default function Onboarding({ invited, onDone }: OnboardingProps) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [needsName, setNeedsName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server refused the typed name because another player has it (#76).
  const [nameTaken, setNameTaken] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  // Whether this form is still on the page: its answer may come after it has gone.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    // Who the browser holds while this entry is under way: nobody, as a rule.
    const before = loadIdentity()?.credential ?? null;
    try {
      const { player, deviceCredential } = await gameApi.enterPlayer(email.trim(), needsName ? name.trim() : undefined);
      // The answer came late (#174): meanwhile this form was taken away, or another tab let
      // someone in (or out). The browser is theirs now. This entry is dropped: nothing is saved,
      // nobody is replaced, and the credential it was just given, which no browser will ever
      // hold, is ended on the server (if that request fails, it is simply never used).
      if (!shown.current || (loadIdentity()?.credential ?? null) !== before) {
        gameApi.logOut(deviceCredential).catch(() => undefined);
        return;
      }
      const identity = { playerId: player.id, displayName: player.displayName, credential: deviceCredential };
      if (!saveIdentity(identity)) {
        setError('This browser won’t let FriendlyGames remember you (private browsing or blocked storage?). Try a normal window.');
        return;
      }
      onDone(identity);
    } catch (e) {
      if (!shown.current) return; // nobody is at this form any more
      if (e instanceof ApiError && e.code === 'player_not_found') {
        setNeedsName(true);
        requestAnimationFrame(() => nameInput.current?.focus());
        return;
      }
      if (e instanceof ApiError && e.code === 'name_taken') {
        // Names are unique (ignoring case and spaces); nothing was created. Keep both inputs.
        setNameTaken(true);
        setError('That name is already in use. Please choose another.');
        requestAnimationFrame(() => {
          nameInput.current?.focus();
          nameInput.current?.select();
        });
        return;
      }
      setError(
        e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)
          ? 'Couldn’t reach the game server. Check your connection and try again.'
          : e instanceof ApiError && e.status === 400
            ? needsName
              ? 'Please enter your name (up to 40 characters).'
              : 'Please enter a valid email address.'
            : 'Something went wrong. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  function changeEmail(value: string) {
    setEmail(value);
    if (needsName) setNeedsName(false); // a different email may belong to a player
  }

  const label = busy ? (needsName ? 'Creating your player…' : 'Opening…') : needsName ? 'Create my player' : 'Continue';

  return (
    <section className="card onboarding" aria-labelledby="onboarding-title">
      <h2 id="onboarding-title">{invited === 'friend' || invited === 'challenge' ? 'First, who are you?' : invited ? 'You’re invited to a game' : 'Welcome to the park'}</h2>
      <p>
        {invited === 'friend'
          ? 'Enter your email. Then you can accept the invitation.'
          : invited === 'challenge'
            ? 'Enter your email. Then you can accept or decline the challenge.'
            : invited
            ? 'Enter your email. Then you’ll go straight to the table.'
            : 'Enter your email to open your games, or to start playing chess with a friend.'}
      </p>

      <form onSubmit={submit} className="form">
        <label>
          Your email
          <input
            type="email"
            value={email}
            onChange={(e) => changeEmail(e.target.value)}
            required
            maxLength={254}
            autoComplete="email"
          />
        </label>
        {needsName && (
          <>
            <p className="notice-box" id="new-player">
              Nice to meet you! This email is new here, so you’ll get a new player. What should your friends call you?
            </p>
            <label>
              Your name
              <input
                ref={nameInput}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameTaken) setNameTaken(false);
                }}
                aria-invalid={nameTaken || undefined}
                aria-describedby={nameTaken ? 'onboarding-error' : undefined}
                required
                maxLength={40}
                autoComplete="given-name"
              />
            </label>
          </>
        )}
        <p className="fine-print-inline" id="prototype-access">
          Prototype: enter your email to open your games. Email ownership isn’t checked yet, so anyone who knows your
          email can play as you.
        </p>
        <p className="form-error" role="alert" id="onboarding-error">
          {error}
        </p>
        <button type="submit" className="button button-primary" disabled={busy} aria-describedby="prototype-access">
          {label}
        </button>
      </form>
    </section>
  );
}

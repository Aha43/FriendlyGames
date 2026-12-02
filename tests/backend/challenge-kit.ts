// Shared set-up for the challenge tests (#133): a level-2 client and people who may play together.
import { call, db, newPlayer, randomUUID, resign, setupFailure, type TestPlayer } from './client';

/** A client that knows every game type and declares contract level 2. */
export const C = '?types=chess,chess960,yatzy&contract=2';
/** A client from before challenges: every game type, no contract declaration (v0.6.0). */
export const OLD = '?types=chess,chess960,yatzy';

export const get = (p: TestPlayer | undefined, path: string) => call('GET', path, { credential: p?.credential });
export const post = (p: TestPlayer | undefined, path: string, body?: unknown) => call('POST', path, { credential: p?.credential, body });

/** Two players connected by a friend link: eligible for each other without ever sharing a game. */
export async function connect(a: TestPlayer, b: TestPlayer) {
  const link = await post(a, '/friend-invitations', { requestId: randomUUID() });
  if (link.status !== 201) throw setupFailure('friendInvitation', link);
  const accepted = await post(b, '/friend-invitations/accept', { token: link.body.invitation.token });
  if (accepted.status !== 200) throw setupFailure('acceptFriend', accepted);
}

/** A host and `guests` friends of theirs (the guests do not know each other). */
export async function table(guests: number, names = ['Harald', 'Ingrid', 'William']) {
  const host = await newPlayer('Arne');
  const others: TestPlayer[] = [];
  for (let i = 0; i < guests; i++) {
    const guest = await newPlayer(names[i]);
    await connect(host, guest);
    others.push(guest);
  }
  return { host, guests: others };
}

export async function challenge(host: TestPlayer, body: Record<string, unknown>, requestId = randomUUID()) {
  const made = await post(host, `/challenges${C}`, { requestId, ...body });
  if (made.status !== 201) throw setupFailure('createChallenge', made);
  return { ...made.body, requestId } as { challenge: any; link: { token: string } | null; duplicate: boolean; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A chess challenge by player ID, accepted: the game that started. */
export async function startedChess(host: TestPlayer, guest: TestPlayer, type = 'chess') {
  const made = await challenge(host, { type, friendPlayerId: guest.id });
  const accepted = await post(guest, `/challenges/${made.challenge.id}/accept${C}`);
  if (accepted.status !== 200 || !accepted.body.game) throw setupFailure('acceptChallenge', accepted);
  return { ...made, game: accepted.body.game };
}

/** Finish a chess game by White resigning, and delete it. */
export async function finishAndDelete(white: TestPlayer, gameId: string) {
  const game = (await get(white, `/games/${gameId}${C}`)).body.game;
  const resigned = await resign(white, gameId, game.revision);
  if (resigned.status !== 200) throw setupFailure('resign', resigned);
  const preview = await get(white, `/games/${gameId}/deletion${C}`);
  const warned = (preview.body.deletion.removesFromPlayWith as { id: string }[]).map((p) => p.id).join(',');
  const deleted = await call('DELETE', `/games/${gameId}${C}&warned=${warned}`, { credential: white.credential });
  if (deleted.status !== 200) throw setupFailure('deleteGame', deleted);
}

export { db };

// Statement writes against the requests they must be ordered with (#188), in both orders and
// without timing: one side runs the real handler inside a transaction the test holds open, the
// other is sent to the server and must be seen waiting for it before the first commits.
//
// The order every transaction takes its locks in: the caller's player row, then game rows, then
// (statements only) the caller's own seat row. A statement write holds the player FOR KEY SHARE
// and the game FOR SHARE and upgrades neither. What it must wait for, and what waits for it:
//   - a move, a resignation, any ending: the game FOR UPDATE;
//   - a finished game's deletion: every seated player FOR NO KEY UPDATE (by ID), the game FOR UPDATE;
//   - the author's profile deletion: the player FOR UPDATE;
//   - another seated player's profile deletion: their unfinished games FOR UPDATE (by ID);
//   - the same author's other device: the seat row.
import { afterAll, describe, expect, it } from 'vitest';
import { move, resign } from './client';
import { anotherDevice, deletion } from './profile-kit';
import { races, send } from './race-kit';
import { call, chess, clear, D, finishedChess, gameRow, get, newPlayer, phrase, post, publish, randomUUID, rows, S, say, shown, sql, type TestPlayer } from './statement-kit';

afterAll(() => sql.end());
const firstThen = races(sql);

const N = '?types=chess,chess960,yatzy&contract=3';
const body = (text: string, expectedVersion: number, requestId = randomUUID()) => ({ requestId, expectedVersion, op: 'publish', text });
const resignation = (revision: number) => ({ requestId: randomUUID(), expectedRevision: revision, action: { type: 'resign' } });
const deleteGame = async (p: TestPlayer, id: string) => {
  const asked = await get(p, `/games/${id}/deletion${D}`);
  return `/games/${id}${D}&warned=${(asked.body.deletion.removesFromPlayWith as { id: string }[]).map((o) => o.id).join(',')}`;
};
const outcome = (answer: { status: number; body: any }) => [answer.status, answer.body.error?.code ?? 'ok'];

describe('a statement and the end of the game', () => {
  it('a publish that waited for the resignation that ended the game is refused as finished', async () => {
    const { white, black, id, revision } = await chess();
    const [ended, said] = await firstThen(
      (api) => api('POST', `/games/${id}/actions`, { credential: white.credential, body: resignation(revision) }),
      () => publish(black, id, phrase('Et siste ord'), 0),
    );
    expect([outcome(ended), outcome(said)]).toEqual([[200, 'ok'], [409, 'game_finished']]);
    expect(said.body.error.statements.canPublish).toBe(false);
    expect(await rows(id)).toEqual([]);
  });

  it('a resignation that waited for a publish ends the game with the statement in place', async () => {
    const { white, black, id, revision } = await chess();
    const text = phrase('Bra spilt');
    const [said, ended] = await firstThen(
      (api) => api('POST', `/games/${id}/statement${S}`, { credential: black.credential, body: body(text, 0) }),
      () => resign(white, id, revision),
    );
    expect([outcome(said), outcome(ended)]).toEqual([[200, 'ok'], [200, 'ok']]);
    expect(ended.body.game).toMatchObject({ status: 'finished', revision: revision + 1 });
    expect(await shown(white, id)).toMatchObject({ others: [{ seat: 'black', text }], canPublish: false });
  });

  it('a move and a publish wait for each other and both stand: the move is not made stale', async () => {
    const first = await chess();
    const [moved, said] = await firstThen(
      (api) => api('POST', `/games/${first.id}/actions`, { credential: first.white.credential, body: { requestId: randomUUID(), expectedRevision: first.revision, action: { type: 'move', from: 'e2', to: 'e4' } } }),
      () => publish(first.black, first.id, phrase('Kongebonden, altså'), 0),
    );
    expect([outcome(moved), outcome(said)]).toEqual([[200, 'ok'], [200, 'ok']]);

    const second = await chess();
    const [saidFirst, movedAfter] = await firstThen(
      (api) => api('POST', `/games/${second.id}/statement${S}`, { credential: second.black.credential, body: body(phrase('Din tur'), 0) }),
      () => move(second.white, second.id, second.revision, 'e2e4'),
    );
    expect([outcome(saidFirst), outcome(movedAfter)]).toEqual([[200, 'ok'], [200, 'ok']]);
    expect(movedAfter.body.game.revision).toBe(second.revision + 1);
  });
});

describe('a statement and the deletion of its finished game', () => {
  const seeded = async () => {
    const game = await finishedChess();
    const text = phrase('Skrevet før slutt');
    await sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${game.id}, ${game.white.id}, ${text}, 1, ${randomUUID()}), (${game.id}, ${game.black.id}, ${text}, 1, ${randomUUID()})`;
    return { ...game, text };
  };

  it('a clear that waited for the deletion finds no game, and nothing is left or made', async () => {
    const { white, black, id } = await seeded();
    const path = await deleteGame(white, id);
    const [deleted, cleared] = await firstThen(
      (api) => api('DELETE', path, { credential: white.credential }),
      () => clear(black, id, 1),
    );
    expect([outcome(deleted), outcome(cleared)]).toEqual([[200, 'ok'], [404, 'game_not_found']]);
    expect(await rows(id)).toEqual([]);
    expect(await sql`select 1 from games where id = ${id}`).toHaveLength(0);
  });

  it('a deletion that waited for a clear removes the game and every statement row with it', async () => {
    const { white, black, id } = await seeded();
    const path = await deleteGame(white, id);
    const [cleared, deleted] = await firstThen(
      (api) => api('POST', `/games/${id}/statement${S}`, { credential: black.credential, body: { requestId: randomUUID(), expectedVersion: 1, op: 'clear' } }),
      () => call('DELETE', path, { credential: white.credential }),
    );
    expect([outcome(cleared), outcome(deleted)]).toEqual([[200, 'ok'], [200, 'ok']]);
    expect(await rows(id)).toEqual([]);
  });

  it('two players deleting two of their games take the same players’ locks in one order: neither is refused', async () => {
    // Two finished games of the same two, seated the other way round, each with statements.
    const a = await seeded();
    const second = await call('POST', '/games', { credential: a.black.credential, body: { friendEmail: a.white.email } });
    const joined = await call('POST', '/invitations/redeem', { credential: a.white.credential, body: { token: second.body.invitation.token } });
    const b = { id: joined.body.game.id as string };
    await say(a.white, b.id, phrase('Andre spill'));
    await say(a.black, b.id, phrase('Ja'));
    expect((await resign(a.black, b.id, joined.body.game.revision)).status).toBe(200);
    // Each warning is computed while both games exist; deleting one changes the other's, so only
    // the first is expected to go through as asked. What matters here: no deadlock, no half state.
    const [pathA, pathB] = [await deleteGame(a.white, a.id), await deleteGame(a.black, b.id)];
    const [one, two] = await firstThen(
      (api) => api('DELETE', pathA, { credential: a.white.credential }),
      () => call('DELETE', pathB, { credential: a.black.credential }),
    );
    expect(outcome(one)).toEqual([200, 'ok']);
    expect([[200, 'ok'], [409, 'deletion_changed']]).toContainEqual(outcome(two));
    expect(await rows(a.id)).toEqual([]);
    if (two.status === 200) expect(await rows(b.id)).toEqual([]);
    else expect(await rows(b.id)).toHaveLength(2);
  });
});

describe('a statement and its author’s profile deletion', () => {
  it('a publish that waited for the author’s own deletion is refused: the player is gone', async () => {
    const { white, black, id } = await chess();
    const mine = phrase('Før jeg går');
    await say(white, id, mine);
    const confirmed = await deletion(white);
    const [deleted, said] = await firstThen(
      (api) => api('POST', `/profile/deletion${N}`, { credential: white.credential, body: confirmed }),
      () => publish(white, id, phrase('Vent litt'), 1),
    );
    expect([outcome(deleted), outcome(said)]).toEqual([[200, 'ok'], [401, 'unauthenticated']]);
    expect(await rows(id)).toEqual([]);
    expect((await shown(black, id)).others).toEqual([]);
  });

  it('a deletion that waited for the author’s publish removes what was just written', async () => {
    const { white, black, id } = await chess();
    const confirmed = await deletion(white);
    const text = phrase('Det aller siste');
    const [said, deleted] = await firstThen(
      (api) => api('POST', `/games/${id}/statement${S}`, { credential: white.credential, body: body(text, 0) }),
      () => post(white, `/profile/deletion${N}`, confirmed),
    );
    expect([outcome(said), outcome(deleted)]).toEqual([[200, 'ok'], [200, 'ok']]);
    expect(await rows(id)).toEqual([]);
    expect((await shown(black, id)).others).toEqual([]);
  });

  it('another player’s deletion ends the shared game: a publish that waited for it is refused as finished, and their words are gone', async () => {
    const { white, black, id } = await chess();
    const theirs = phrase('Ha det');
    await say(white, id, theirs);
    const confirmed = await deletion(white);
    const [deleted, said] = await firstThen(
      (api) => api('POST', `/profile/deletion${N}`, { credential: white.credential, body: confirmed }),
      () => publish(black, id, phrase('Hvor ble du av?'), 0),
    );
    expect([outcome(deleted), outcome(said)]).toEqual([[200, 'ok'], [409, 'game_finished']]);
    expect(said.body.error.statements).toMatchObject({ you: { text: null, version: 0 }, others: [], canPublish: false });
    expect(await rows(id)).toEqual([]);
  });

  it('another player’s deletion that waited for a publish leaves that statement and removes only their own', async () => {
    const { white, black, id } = await chess();
    await say(white, id, phrase('Ha det'));
    const confirmed = await deletion(white);
    const text = phrase('Takk for spillet');
    const [said, deleted] = await firstThen(
      (api) => api('POST', `/games/${id}/statement${S}`, { credential: black.credential, body: body(text, 0) }),
      () => post(white, `/profile/deletion${N}`, confirmed),
    );
    expect([outcome(said), outcome(deleted)]).toEqual([[200, 'ok'], [200, 'ok']]);
    expect(await rows(id)).toMatchObject([{ player_id: black.id, text, version: 1 }]);
    expect(await shown(black, id)).toMatchObject({ you: { text, version: 1 }, others: [], canPublish: false, canClear: true });
  });

  it('a profile deletion and the deletion of one of that player’s finished games, each with statements, in both orders', async () => {
    for (const profileFirst of [true, false]) {
      const one = await finishedChess();
      const kept = await finishedChess([one.white.name.split('-')[0], 'Ingrid']);
      // The same author in two finished games: seat White in `one`, and a row put into `kept` for them too.
      const texts = [phrase('I det ene'), phrase('I det andre')];
      await sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${one.id}, ${one.white.id}, ${texts[0]}, 1, ${randomUUID()}), (${one.id}, ${one.black.id}, ${texts[1]}, 1, ${randomUUID()})`;
      await sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${kept.id}, ${kept.black.id}, ${texts[1]}, 1, ${randomUUID()})`;
      const confirmed = await deletion(one.white);
      const path = await deleteGame(one.black, one.id);
      const profile = { method: 'POST', path: `/profile/deletion${N}`, options: { credential: one.white.credential, body: confirmed } };
      const game = { method: 'DELETE', path, options: { credential: one.black.credential } };
      const [first, second] = profileFirst ? [profile, game] : [game, profile];
      const answers = await firstThen(
        (api) => api(first.method, first.path, first.options),
        () => send(second.method, second.path, second.options),
      );
      // Neither is turned away as a deadlock or left half done. The game's deletion may be asked to
      // confirm again when the profile went first (who it affects has changed); it never fails otherwise.
      expect(outcome(answers[profileFirst ? 0 : 1])).toEqual([200, 'ok']);
      expect([[200, 'ok'], [409, 'deletion_changed']]).toContainEqual(outcome(answers[profileFirst ? 1 : 0]));
      expect(await sql`select 1 from game_statements where player_id = ${one.white.id}`).toHaveLength(0);
      expect((await rows(kept.id)).map((r) => r.player_id)).toEqual([kept.black.id]);
    }
  });
});

describe('one author, and two', () => {
  it('the same author on two devices: the second write is judged against the first’s result, and is stale', async () => {
    const { white, id } = await chess();
    const other = await anotherDevice(white);
    const [first, second] = [phrase('Fra telefonen'), phrase('Fra nettbrettet')];
    const [phone, tablet] = await firstThen(
      (api) => api('POST', `/games/${id}/statement${S}`, { credential: white.credential, body: body(first, 0) }),
      () => publish(other, id, second, 0),
    );
    expect([outcome(phone), outcome(tablet)]).toEqual([[200, 'ok'], [409, 'stale_statement']]);
    expect(tablet.body.error.statements.you).toEqual({ text: first, version: 1 });
    expect(await rows(id)).toMatchObject([{ text: first, version: 1 }]);
  });

  it('the same request from two devices at once is written once and answered twice', async () => {
    const { white, id } = await chess();
    const other = await anotherDevice(white);
    const [text, requestId] = [phrase('Bare én gang'), randomUUID()];
    const [one, two] = await firstThen(
      (api) => api('POST', `/games/${id}/statement${S}`, { credential: white.credential, body: body(text, 0, requestId) }),
      () => publish(other, id, text, 0, requestId),
    );
    expect([one.status, one.body.duplicate, two.status, two.body.duplicate]).toEqual([200, false, 200, true]);
    expect(await rows(id)).toMatchObject([{ text, version: 1, request_id: requestId }]);
  });

  it('two authors at one game do not wait for each other', async () => {
    const { white, black, id } = await chess();
    const texts = [phrase('Hvit sier'), phrase('Svart sier')];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const { apiOn } = await import('./race-kit');
    const open = sql.begin(async (tx) => {
      const answer = await apiOn(tx)('POST', `/games/${id}/statement${S}`, { credential: white.credential, body: body(texts[0], 0) });
      expect(answer.status).toBe(200);
      held();
      await gate;
    });
    try {
      await holding;
      // White's write is done and not committed. Black's goes through meanwhile, and does not see White's.
      const said = await publish(black, id, texts[1], 0);
      expect(said.status).toBe(200);
      expect(said.body.statements).toMatchObject({ you: { text: texts[1], version: 1 }, others: [] });
    } finally {
      release();
      await open;
    }
    expect(await shown(black, id)).toMatchObject({ you: { text: texts[1], version: 1 }, others: [{ seat: 'white', text: texts[0] }] });
  });

  it('many writes, moves, a resignation and a profile deletion at once: nothing is turned away as a deadlock, and what is left is consistent', async () => {
    // Three games around one player, so that their deletion locks several game rows while the
    // others write statements and play in them.
    const hub = await newPlayer('Arne');
    const games: { id: string; revision: number; other: TestPlayer }[] = [];
    for (const name of ['Harald', 'Ingrid', 'William']) {
      const other = await newPlayer(name);
      const created = await call('POST', '/games', { credential: hub.credential, body: { friendEmail: other.email } });
      const joined = await call('POST', '/invitations/redeem', { credential: other.credential, body: { token: created.body.invitation.token } });
      games.push({ id: joined.body.game.id, revision: joined.body.game.revision, other });
    }
    const before = await Promise.all(games.map((g) => gameRow(g.id)));
    const confirmed = await deletion(hub);
    const requests = [
      ...games.flatMap((g, i) => [
        publish(g.other, g.id, phrase(`Motspiller ${i}`), 0),
        publish(hub, g.id, phrase(`Navet ${i}`), 0),
        move(hub, g.id, g.revision, 'e2e4'),
        publish(g.other, g.id, phrase(`Motspiller ${i} igjen`), 1),
      ]),
      resign(games[2].other, games[2].id, games[2].revision),
      post(hub, `/profile/deletion${N}`, confirmed),
      ...games.map((g, i) => publish(g.other, g.id, phrase(`Til slutt ${i}`), 0)),
    ];
    const answers = await Promise.all(requests);
    const codes = answers.map((a) => a.body.error?.code ?? 'ok');
    expect(codes).not.toContain('try_again');
    expect(codes).not.toContain('internal');
    expect(answers.filter((a) => a.status >= 500)).toEqual([]);
    // The hub is deleted or was told its preview had changed; either way no statement of theirs
    // outlives a deletion, every row belongs to a seated, live player, and versions are whole.
    const deleted = (await sql`select deleted_at from players where id = ${hub.id}`)[0].deleted_at !== null;
    if (deleted) expect(await sql`select 1 from game_statements where player_id = ${hub.id}`).toHaveLength(0);
    for (const g of games) {
      for (const row of await rows(g.id)) {
        expect([hub.id, g.other.id]).toContain(row.player_id);
        expect(row.version).toBeGreaterThanOrEqual(1);
      }
    }
    expect(before).toHaveLength(3);
  });
});

// One current statement per seated player at a shared game (#188), against the real API.
// Contract: docs/decisions/0005-game-statements.md. Disposable players and phrases only.
import { afterAll, describe, expect, it } from 'vitest';
import { move, resign } from './client';
import { deleteProfile, legacyGame, preview as profilePreview, yatzyTable } from './profile-kit';
import { act as duelAct, locked, newDuel, viewOf, WRONG } from './duel-kit';
import {
  call, chess, clear, connect, D, everywhere, finishedChess, gameRow, get, newPlayer, phrase, post, publish, randomUUID, rows, S, say, shown, sql,
} from './statement-kit'; // prettier-ignore

afterAll(() => sql.end());

const LIMITS = { characters: 280, lineBreaks: 2 };
const NOTHING = { you: { text: null, version: 0 }, others: [], canPublish: true, canClear: false, limits: LIMITS };
const V08 = '?types=chess,chess960,yatzy&contract=3';

describe('reading statements', () => {
  it('says the backend has them, and gives them only to a site that asks', async () => {
    expect((await get(undefined, '/contract')).body.contract).toMatchObject({ level: 3, statements: true });
    const { white, black, id } = await chess();
    const before = await get(white, `/games/${id}${D}`);
    expect(Object.keys(before.body)).toEqual(['game']);
    // With the parameter: the same game, and the statements beside it.
    const asked = await get(white, `/games/${id}${S}`);
    expect(Object.keys(asked.body)).toEqual(['game', 'statements']);
    expect(asked.body.game).toEqual(before.body.game);
    expect(asked.body.statements).toEqual(NOTHING);

    // Statements at the game change nothing in what a site that does not ask is sent: the
    // answer is the same, key for key and byte for byte, for every earlier way of asking.
    const asIs = async () => ({
      today: JSON.stringify((await get(white, `/games/${id}${D}`)).body),
      v08: JSON.stringify((await get(white, `/games/${id}${V08}`)).body),
      v06: JSON.stringify((await get(white, `/games/${id}?types=chess,chess960,yatzy`)).body),
      bare: JSON.stringify((await get(white, `/games/${id}`)).body),
      other: JSON.stringify((await get(white, `/games/${id}${D}&statements=0`)).body),
    });
    const without = await asIs();
    await say(white, id, phrase('Lykke til'));
    await say(black, id, phrase('Takk, i like måte'));
    expect(await asIs()).toEqual(without);
    expect(without.today).not.toContain('statements');
  });

  it('shows each player their own with its version, and the others’ text and nothing else', async () => {
    const { white, black, id } = await chess();
    const [mine, theirs] = [phrase('God jul fra Bergen'), phrase('Takk, likeså')];
    expect((await say(white, id, mine)).you).toEqual({ text: mine, version: 1 });
    await say(black, id, theirs);
    await say(black, id, theirs); // the same words again: Black is at version 2

    expect(await shown(white, id)).toEqual({ you: { text: mine, version: 1 }, others: [{ seat: 'black', text: theirs }], canPublish: true, canClear: true, limits: LIMITS });
    expect(await shown(black, id)).toEqual({ you: { text: theirs, version: 2 }, others: [{ seat: 'white', text: mine }], canPublish: true, canClear: true, limits: LIMITS });
    // No time, no version and no ID of another author, anywhere in what a player is sent.
    const sent = JSON.stringify((await get(white, `/games/${id}${S}`)).body.statements);
    expect(sent).not.toMatch(/At"|_at"|requestId|request_id/);
    expect(Object.keys((await shown(white, id)).others[0])).toEqual(['seat', 'text']);
  });

  it('is for the game’s seated players only, as the game itself is', async () => {
    const { white, id } = await chess();
    const text = phrase('Bare for oss to');
    await say(white, id, text);
    const stranger = await newPlayer('Ingrid');
    for (const answer of [await get(stranger, `/games/${id}${S}`), await publish(stranger, id, 'Hei', 0), await clear(stranger, id, 0)]) {
      expect([answer.status, answer.body.error.code]).toEqual([404, 'game_not_found']);
      expect(JSON.stringify(answer.body)).not.toContain(text);
    }
    for (const answer of [await get(undefined, `/games/${id}${S}`), await publish(undefined, id, 'Hei', 0)]) {
      expect([answer.status, answer.body.error.code]).toEqual([401, 'unauthenticated']);
    }
    for (const answer of [await get(white, `/games/not-a-game${S}`), await publish(white, 'not-a-game', 'Hei', 0), await publish(white, randomUUID(), 'Hei', 0)]) {
      expect([answer.status, answer.body.error.code]).toEqual([404, 'game_not_found']);
    }
    expect(await rows(id)).toHaveLength(1);
  });

  it('follows the game’s own rule for a site that does not know the game type', async () => {
    const duel = await newDuel();
    const text = phrase('Lykke til med ordet');
    await say(duel.host, duel.id, text);
    // A site from before Word duel is sent nothing of a duel, statements included, and can write none.
    for (const answer of [await get(duel.guest, `/games/${duel.id}${V08}&statements=1`), await publish(duel.guest, duel.id, 'Hei', 0, randomUUID(), `${V08}&statements=1`)]) {
      expect([answer.status, answer.body.error.code]).toEqual([422, 'unsupported_game']);
      expect(JSON.stringify(answer.body)).not.toContain(text);
    }
    expect((await rows(duel.id)).map((r) => r.player_id)).toEqual([duel.host.id]);
  });

  it('is not part of any list, history, challenge or notice', async () => {
    const { white, black, id } = await chess();
    const text = phrase('Dette står bare ved bordet');
    await say(white, id, text);
    for (const path of ['/games', '/history', '/opponents', '/challenges', '/notices', '/me']) {
      const answer = await get(black, `${path}${S}`);
      expect(JSON.stringify(answer.body)).not.toContain(text);
      expect(JSON.stringify(answer.body)).not.toContain('"statements"');
    }
  });
});

describe('writing a statement: the decision table', () => {
  it('1. refuses a malformed request before anything else', async () => {
    const { white, id } = await chess();
    const send = (body: unknown) => post(white, `/games/${id}/statement${S}`, body);
    const ok = { requestId: randomUUID(), expectedVersion: 0, op: 'publish', text: 'Hei' };
    for (const body of [
      { ...ok, requestId: 'nope' },
      { ...ok, requestId: undefined },
      { ...ok, expectedVersion: undefined }, // the version edited is required on every publish…
      { requestId: randomUUID(), op: 'clear' }, // …and on every clear
      { ...ok, expectedVersion: -1 },
      { ...ok, expectedVersion: 1.5 },
      { ...ok, expectedVersion: '0' },
      { ...ok, expectedVersion: null },
      { ...ok, op: 'replace' },
      { ...ok, op: undefined },
      { ...ok, text: undefined },
      { ...ok, text: 7 },
      { ...ok, text: null },
      { requestId: randomUUID(), expectedVersion: 0, op: 'clear', text: 'Hei' },
    ]) {
      const answer = await send(body);
      expect([answer.status, answer.body.error.code]).toEqual([400, 'bad_request']);
    }
    expect(await rows(id)).toEqual([]);
  });

  it('2. refuses a text that breaks a rule, saying which rule and never the text', async () => {
    const { white, id } = await chess();
    const marker = phrase('hemmelig');
    const cases: [string, string, Record<string, unknown>][] = [
      [`${marker}\tmed tab`, 'statement_characters', { kind: 'control', at: [...marker].length }],
      [`${marker}\u202e`, 'statement_characters', { kind: 'direction', at: [...marker].length }],
      [`myk\u00ad${marker}`, 'statement_characters', { kind: 'invisible', at: 3 }],
      // Emoji before it: thumbs up, skin tone, space, then the zero-width space at place 3.
      [`\u{1f44d}\u{1f3fd} \u200b${marker}`, 'statement_characters', { kind: 'invisible', at: 3 }],
      [`${marker}\u{e0061}`, 'statement_characters', { kind: 'tag', at: [...marker].length }],
      ['   ', 'statement_empty', {}],
      [`${marker}${'a'.repeat(281)}`, 'statement_too_long', {}],
      [`${marker}\na\nb\nc`, 'statement_lines', {}],
    ];
    for (const [text, code, details] of cases) {
      const answer = await publish(white, id, text, 0);
      expect([answer.status, answer.body.error.code]).toEqual([422, code]);
      expect(answer.body.error).toMatchObject(details);
      expect(Object.keys(answer.body.error).sort()).toEqual(['code', 'message', ...Object.keys(details)].sort());
      expect(JSON.stringify(answer.body)).not.toContain(marker);
    }
    expect(await rows(id)).toEqual([]);
    expect(await everywhere(marker)).toEqual([]);
    // A lone surrogate cannot be sent as JSON text by this client; it is covered in the rules' own tests.
  });

  it('stores one spelling: line breaks as LF, composed letters, nothing at the ends', async () => {
    const { white, black, id } = await chess();
    const tail = phrase('slutt');
    const answer = await publish(white, id, `  Bla\u030abær\r\npå brødskiva ${tail}\n\n`, 0);
    const stored = `Blåbær\npå brødskiva ${tail}`;
    expect(answer.body.statements.you).toEqual({ text: stored, version: 1 });
    expect((await rows(id))[0].text).toBe(stored);
    expect((await shown(black, id)).others).toEqual([{ seat: 'white', text: stored }]);
    // What may look odd and is kept: the non-joiner of Persian spelling, a flag, a family, an Arabic number sign.
    const kept = `می\u200cخواهم \u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} \u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u0600١٢٣`;
    expect((await publish(black, id, kept, 0)).body.statements.you.text).toBe(kept);
    expect((await shown(white, id)).others).toEqual([{ seat: 'black', text: kept }]);
    // Exactly 280 code points is allowed, whatever they are.
    const full = '\u{1f600}'.repeat(280);
    expect((await publish(black, id, full, 1)).body.statements.you).toEqual({ text: full, version: 2 });
  });

  it('5. answers an exact repeat of the latest accepted write as a duplicate, and writes nothing', async () => {
    const { white, id } = await chess();
    const text = phrase('Første ord');
    const requestId = randomUUID();
    const first = await publish(white, id, text, 0, requestId);
    expect([first.status, first.body.duplicate]).toEqual([200, false]);
    const stored = await rows(id);
    expect(stored).toEqual([{ player_id: white.id, text, version: 1, request_id: requestId }]);

    // The same request again, and again spelled differently but to the same stored text.
    for (const sent of [text, `  ${text}\r\n`]) {
      const again = await publish(white, id, sent, 0, requestId);
      expect([again.status, again.body.duplicate]).toEqual([200, true]);
      expect(again.body.statements).toEqual(first.body.statements);
    }
    expect(await rows(id)).toEqual(stored);

    // The same for a clear: its repeat is a duplicate, never "nothing to clear", though the text is gone.
    const clearing = randomUUID();
    const cleared = await clear(white, id, 1, clearing);
    expect([cleared.status, cleared.body.duplicate, cleared.body.statements.you]).toEqual([200, false, { text: null, version: 2 }]);
    const again = await clear(white, id, 1, clearing);
    expect([again.status, again.body.duplicate, again.body.statements]).toEqual([200, true, cleared.body.statements]);
    expect(await rows(id)).toEqual([{ player_id: white.id, text: null, version: 2, request_id: clearing }]);
  });

  it('6. refuses the latest request’s ID for anything but that request', async () => {
    const { white, id } = await chess();
    const text = phrase('Det jeg sa');
    const requestId = randomUUID();
    await publish(white, id, text, 0, requestId);
    const reused = async (answer: Promise<{ status: number; body: any }>) => {
      const got = await answer;
      expect([got.status, got.body.error.code]).toEqual([409, 'request_id_reused']);
      expect(Object.keys(got.body.error).sort()).toEqual(['code', 'message']);
      expect(JSON.stringify(got.body)).not.toContain(text);
    };
    await reused(publish(white, id, `${text} og litt til`, 0, requestId)); // other text
    await reused(clear(white, id, 0, requestId)); // other operation
    await reused(publish(white, id, text, 1, requestId)); // other version: the current one
    await reused(publish(white, id, text, 5, requestId));
    expect(await rows(id)).toEqual([{ player_id: white.id, text, version: 1, request_id: requestId }]);

    // After a clear, the clear's ID cannot be turned into a publish, nor into a clear of another version.
    const clearing = randomUUID();
    await clear(white, id, 1, clearing);
    await reused(publish(white, id, text, 1, clearing));
    await reused(clear(white, id, 2, clearing));
    await reused(clear(white, id, 0, clearing));
    expect(await rows(id)).toEqual([{ player_id: white.id, text: null, version: 2, request_id: clearing }]);
  });

  it('7. answers a write against an old version as stale, with how things stand, and never restores anything', async () => {
    const { white, black, id } = await chess();
    const [first, second] = [phrase('Det første'), phrase('Det andre')];
    const [firstId, secondId] = [randomUUID(), randomUUID()];
    await publish(white, id, first, 0, firstId);
    await say(black, id, phrase('Svar'));
    await publish(white, id, second, 1, secondId);
    const now = await shown(white, id);
    const stale = async (answer: Promise<{ status: number; body: any }>, state = now) => {
      const got = await answer;
      expect([got.status, got.body.error.code]).toEqual([409, 'stale_statement']);
      expect(got.body.error.statements).toEqual(state);
      expect(JSON.stringify(got.body)).not.toContain(first);
    };

    // The older request, repeated exactly as it was sent: it had been accepted, and is now only
    // stale. Whether it was ever published cannot be told from this answer, by design.
    await stale(publish(white, id, first, 0, firstId));
    // A fresh write from a screen that is out of date (another device), and from one ahead of itself.
    await stale(publish(white, id, phrase('Fra den andre telefonen'), 1));
    await stale(publish(white, id, phrase('Fra ingen steder'), 3));
    await stale(clear(white, id, 1));
    expect((await rows(id)).find((r) => r.player_id === white.id)).toEqual({ player_id: white.id, text: second, version: 2, request_id: secondId });

    // Cleared, then the earlier publishes arrive late: nothing comes back.
    await clear(white, id, 2);
    const cleared = await shown(white, id);
    expect(cleared.you).toEqual({ text: null, version: 3 });
    await stale(publish(white, id, first, 0, firstId), cleared);
    await stale(publish(white, id, second, 1, secondId), cleared);
    expect((await shown(black, id)).others).toEqual([]);
    expect(await everywhere(first)).toEqual([]);
    expect(await everywhere(second)).toEqual([]);
    // The author writes again from the version they are shown.
    expect((await publish(white, id, phrase('Nytt'), 3)).body.statements.you.version).toBe(4);
  });

  it('an old request ID sent with the current version is a new write: the ID alone decides nothing', async () => {
    const { white, id } = await chess();
    const [firstId, text] = [randomUUID(), phrase('Om igjen')];
    await publish(white, id, phrase('En'), 0, firstId);
    await publish(white, id, phrase('To'), 1);
    const again = await publish(white, id, text, 2, firstId);
    expect([again.status, again.body.duplicate, again.body.statements.you]).toEqual([200, false, { text, version: 3 }]);
  });

  it('8. and 9. after the game: no publishing, the author may clear, and an empty clear is refused without a new version', async () => {
    const { white, black, id } = await chess();
    const [whites, blacks] = [phrase('Bra spilt'), phrase('Takk for kampen')];
    const lastId = randomUUID();
    await say(white, id, whites);
    const last = await publish(black, id, blacks, 0, lastId);
    const before = await gameRow(id);
    expect((await resign(white, id, (await get(white, `/games/${id}`)).body.game.revision)).status).toBe(200);
    const finished = await gameRow(id);

    // Still shown, read-only for publishing.
    expect(await shown(white, id)).toEqual({ you: { text: whites, version: 1 }, others: [{ seat: 'black', text: blacks }], canPublish: false, canClear: true, limits: LIMITS });
    for (const answer of [await publish(white, id, phrase('Ett ord til'), 1), await publish(white, id, whites, 1)]) {
      expect([answer.status, answer.body.error.code]).toEqual([409, 'game_finished']);
      expect(answer.body.error.statements).toEqual(await shown(white, id));
    }
    // A repeat of a publish that was accepted before the end is still a duplicate, with the statement as published.
    const repeat = await publish(black, id, blacks, 0, lastId);
    expect([repeat.status, repeat.body.duplicate]).toEqual([200, true]);
    expect(repeat.body.statements).toEqual({ ...last.body.statements, canPublish: false });
    // An older write is stale before it is "finished": the version is judged first.
    expect((await publish(white, id, phrase('For sent'), 0)).body.error.code).toBe('stale_statement');

    // The author clears their own; the other's stays.
    const cleared = await clear(white, id, 1);
    expect([cleared.status, cleared.body.statements]).toEqual([200, { you: { text: null, version: 2 }, others: [{ seat: 'black', text: blacks }], canPublish: false, canClear: false, limits: LIMITS }]);
    expect((await shown(black, id)).others).toEqual([]);
    // Nothing left to clear: refused, with the state, and the version stays where it was.
    const empty = await clear(white, id, 2);
    expect([empty.status, empty.body.error.code]).toEqual([409, 'nothing_to_clear']);
    expect(empty.body.error.statements).toEqual(cleared.body.statements);
    expect((await rows(id)).find((r) => r.player_id === white.id)!.version).toBe(2);
    // The finished game itself is as it ended: clearing wrote nothing of it.
    expect(await gameRow(id)).toEqual(finished);
    expect(finished).not.toEqual(before);
  });

  it('9. refuses a clear where nothing was ever written, and makes no row for it', async () => {
    const { white, id } = await chess();
    const empty = await clear(white, id, 0);
    expect([empty.status, empty.body.error.code, empty.body.error.statements]).toEqual([409, 'nothing_to_clear', NOTHING]);
    expect(await rows(id)).toEqual([]);
  });
});

describe('who may write, and where', () => {
  it('every seat of every shared game type, a resigned Yatzy seat included, each without touching the others', async () => {
    // Fischer Random.
    const [a, b] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const fischer = await legacyGame(a, b, 'chess960');
    await say(a, fischer.id, phrase('Sjakk 960'));
    expect((await shown(b, fischer.id)).others).toHaveLength(1);

    // Yatzy with three seats; the second resigns and may still speak and clear.
    const [host, second, third] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Ingrid')];
    for (const guest of [second, third]) await connect(host, guest);
    const table = await yatzyTable(host, [second, third]);
    const texts = [phrase('Vert'), phrase('Andre'), phrase('Tredje')];
    await say(host, table.id, texts[0]);
    await say(second, table.id, texts[1]);
    const N = '?types=chess,chess960,yatzy&contract=3';
    const left = await post(second, `/games/${table.id}/actions${N}`, { requestId: randomUUID(), expectedRevision: (await get(second, `/games/${table.id}${N}`)).body.game.revision, action: { type: 'resign' } });
    expect(left.status).toBe(200);
    expect(left.body.game.status).toBe('active');
    await say(third, table.id, texts[2]);
    const replaced = phrase('Andre, etter å ha gitt seg');
    expect((await say(second, table.id, replaced)).you).toEqual({ text: replaced, version: 2 });
    expect((await shown(host, table.id)).others).toEqual([{ seat: 'p2', text: replaced }, { seat: 'p3', text: texts[2] }]);
    expect((await clear(second, table.id, 2)).status).toBe(200);
    expect((await shown(third, table.id)).others).toEqual([{ seat: 'p1', text: texts[0] }]);

    // Word duel, in setup and while guessing: a statement says nothing of the game's own secrets.
    const duel = await newDuel();
    await say(duel.host, duel.id, phrase('Velg noe vanskelig'));
    await locked(duel);
    await say(duel.guest, duel.id, phrase('Det gjorde jeg'));
    expect((await shown(duel.host, duel.id)).others).toEqual([{ seat: 'p2', text: expect.stringContaining('Det gjorde jeg') }]);
  });

  it('a waiting game shows only who is seated, and the one who joins sees what was said', async () => {
    const [host, guest] = [await newPlayer('Arne'), await newPlayer('Harald')];
    const created = await call('POST', '/games', { credential: host.credential, body: { friendEmail: guest.email } });
    const id = created.body.game.id as string;
    const text = phrase('Jeg venter her');
    expect((await say(host, id, text)).others).toEqual([]);
    // Holding the link is not sitting at the game.
    expect((await get(guest, `/games/${id}${S}`)).status).toBe(404);
    expect((await publish(guest, id, 'Hei', 0)).status).toBe(404);
    const preview = await call('POST', '/invitations/preview', { credential: guest.credential, body: { token: created.body.invitation.token } });
    expect(JSON.stringify(preview.body)).not.toContain(text);
    await call('POST', '/invitations/redeem', { credential: guest.credential, body: { token: created.body.invitation.token } });
    expect(await shown(guest, id)).toEqual({ you: { text: null, version: 0 }, others: [{ seat: 'white', text }], canPublish: true, canClear: false, limits: LIMITS });
  });

  it('a Word duel that ended with no result keeps what was said, to be cleared and not added to', async () => {
    const duel = await newDuel();
    const text = phrase('Jeg må gå');
    await say(duel.host, duel.id, text);
    expect((await duelAct(duel.host, duel.id, { type: 'leave' })).body.game.result).toBe('none');
    expect(await shown(duel.guest, duel.id)).toEqual({ you: { text: null, version: 0 }, others: [{ seat: 'p1', text }], canPublish: false, canClear: false, limits: LIMITS });
    expect((await publish(duel.guest, duel.id, phrase('Synd'), 0)).body.error.code).toBe('game_finished');
    expect((await clear(duel.host, duel.id, 1)).status).toBe(200);
    expect((await shown(duel.guest, duel.id)).others).toEqual([]);
  });
});

describe('a game that a read refuses', () => {
  // Each damages an unfinished game after statements were written at it, the way a bad write or a
  // bug might: a roster the game type does not allow, a saved record its rules cannot read, a
  // format this server does not know.
  const damaged: [string, (ids: { chess: string; duel: string }) => Promise<string>][] = [
    ['a roster with a seat the game type has none of', async ({ chess: id }) => (await sql`update game_participants set seat = 'p2' where game_id = ${id} and seat = 'black'`, id)],
    ['a roster with a seat missing', async ({ chess: id }) => {
      // The seat's statement goes with it; the other player's stays, and is the one written against.
      await sql`delete from game_participants where game_id = ${id} and seat = 'black'`;
      return id;
    }],
    ['a saved record the rules cannot read', async ({ duel: id }) => (await sql`update games set payload = '{"words":{}}' where id = ${id}`, id)],
    ['a saved format this server does not know', async ({ duel: id }) => (await sql`update games set schema_version = 99 where id = ${id}`, id)],
  ];

  it.each(damaged)('%s: publish, clear and an exact repeat are refused as the read is, and nothing changes', async (_name, damage) => {
    const board = await chess();
    const duel = await newDuel();
    // The first player of each has a statement, whose request could be repeated; the other has none.
    const said = new Map<string, { text: string; requestId: string }>();
    for (const [who, id] of [[board.white, board.id], [duel.host, duel.id]] as const) {
      const [text, requestId] = [phrase('Skrevet mens alt var i orden'), randomUUID()];
      expect((await publish(who, id, text, 0, requestId)).status).toBe(200);
      said.set(id, { text, requestId });
    }
    const id = await damage({ chess: board.id, duel: duel.id });
    const [author, other] = id === board.id ? [board.white, board.black] : [duel.host, duel.guest];
    const { text, requestId } = said.get(id)!;
    const before = await rows(id);
    expect(before).toMatchObject([{ player_id: author.id, text, version: 1, request_id: requestId }]);

    // What a direct read of this game answers now: a refusal, not a server fault.
    const read = await get(author, `/games/${id}${S}`);
    expect(read.status).toBeGreaterThanOrEqual(400);
    expect(read.status).toBeLessThan(500);
    const refusal = [read.status, read.body.error];
    expect(Object.keys(read.body)).toEqual(['error']);

    const attempts = [
      await publish(author, id, text, 0, requestId), // the exact repeat of the accepted write
      await publish(author, id, phrase('Nytt'), 1), // a replacement, with the right version
      await clear(author, id, 1), // a clear, with the right version
      await publish(author, id, phrase('Gammelt'), 0), // a stale write
      await clear(author, id, 1, requestId), // the accepted ID, reused
    ];
    for (const answer of attempts) {
      expect([answer.status, answer.body.error]).toEqual(refusal);
      // Nothing of the statements is told with the refusal.
      expect(JSON.stringify(answer.body)).not.toContain(text);
      expect(answer.body.error).not.toHaveProperty('statements');
    }
    // The other player, if still seated, is refused the same way for a first statement.
    const others = await publish(other, id, phrase('Fra den andre'), 0);
    expect(others.status).toBeGreaterThanOrEqual(400);
    expect(await rows(id)).toEqual(before);
  });

  it('a sound game still answers its repeats and keeps its order of answers', async () => {
    const { white, id } = await chess();
    const [text, requestId] = [phrase('Alt i orden'), randomUUID()];
    expect((await publish(white, id, text, 0, requestId)).body.duplicate).toBe(false);
    expect((await publish(white, id, text, 0, requestId)).body.duplicate).toBe(true);
    expect((await clear(white, id, 0)).body.error.code).toBe('stale_statement');
    expect((await clear(white, id, 1)).status).toBe(200);
  });
});

describe('statements touch nothing else', () => {
  it('leave the game, its place in every list, the history and both deletion previews exactly as they were', async () => {
    const { white, black, id, revision } = await chess();
    const other = await chess(['Arne', 'Ingrid']); // a second game, to have an order to keep
    const whiteLists = async (p = white) => ({
      row: await gameRow(id),
      games: JSON.stringify((await get(p, `/games${D}`)).body),
      history: JSON.stringify((await get(p, `/history${D}`)).body),
      opponents: JSON.stringify((await get(p, `/opponents${D}`)).body),
      profile: (await profilePreview(p)).impactToken,
    });
    const [beforeWhite, beforeBlack] = [await whiteLists(), await whiteLists(black)];
    const text = phrase('Ingenting annet rører seg');
    await say(white, id, text);
    await say(black, id, phrase('Nei'));
    await say(white, id, phrase('Og om igjen'));
    await clear(black, id, 1);
    expect(await whiteLists()).toEqual(beforeWhite);
    expect(await whiteLists(black)).toEqual(beforeBlack);

    // A move made from the game as it was read before any statement is as good as ever.
    const moved = await move(white, id, revision, 'e2e4');
    expect([moved.status, moved.body.game.revision]).toEqual([200, revision + 1]);
    // The text is in one table and nowhere else: no action, notice, request record or log of it.
    expect(await everywhere(text)).toEqual([]);
    const current = phrase('Bare her');
    await say(white, id, current);
    expect(await everywhere(current)).toEqual(['game_statements']);
    expect(other.id).not.toBe(id);
  });

  it('leave a Word duel’s private progress and each player’s own version and order alone', async () => {
    const duel = await locked(await newDuel());
    await duelAct(duel.host, duel.id, { type: 'guess', word: WRONG[0], attempt: 1 });
    const before = { host: await viewOf(duel.host, duel.id), guest: await viewOf(duel.guest, duel.id), row: await gameRow(duel.id) };
    await say(duel.guest, duel.id, phrase('Hvor mange forsøk har du brukt?'));
    await say(duel.host, duel.id, phrase('Det sier jeg ikke'));
    expect({ host: await viewOf(duel.host, duel.id), guest: await viewOf(duel.guest, duel.id), row: await gameRow(duel.id) }).toEqual(before);
    // The guest's next guess is still their first, and is accepted as such.
    expect((await duelAct(duel.guest, duel.id, { type: 'guess', word: WRONG[1], attempt: 1 })).status).toBe(200);
    // What a player is sent with the statements holds nothing of the other's guesses.
    const sent = JSON.stringify((await get(duel.guest, `/games/${duel.id}${S}`)).body);
    expect(sent).not.toContain(WRONG[0]);
  });
});

describe('statements end with their game and with their author', () => {
  it('deleting a finished game removes every statement at it, and no late request can make one again', async () => {
    const { white, black, id } = await finishedChess();
    // Written before the end in another game of the same two, which stays.
    const kept = await chess(['Arne', 'Harald']);
    const stays = phrase('Dette blir');
    await say(kept.white, kept.id, stays);
    // Nothing was said before this game ended, so put rows there directly as the API would have.
    const gone = phrase('Dette forsvinner');
    const requestId = randomUUID();
    await sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${id}, ${white.id}, ${gone}, 1, ${requestId}), (${id}, ${black.id}, ${gone}, 1, ${randomUUID()})`;
    expect((await shown(black, id)).others).toEqual([{ seat: 'white', text: gone }]);

    const asked = await get(white, `/games/${id}/deletion${D}`);
    const warned = (asked.body.deletion.removesFromPlayWith as { id: string }[]).map((o) => o.id).join(',');
    expect((await call('DELETE', `/games/${id}${D}&warned=${warned}`, { credential: white.credential })).status).toBe(200);
    expect(await rows(id)).toEqual([]);
    expect(await everywhere(gone)).toEqual([]);
    // The exact request that wrote it, a clear, a new publish: the game is not there for any of them.
    for (const answer of [await publish(white, id, gone, 0, requestId), await clear(black, id, 1), await publish(black, id, phrase('Hallo?'), 1), await get(white, `/games/${id}${S}`)]) {
      expect([answer.status, answer.body.error.code]).toEqual([404, 'game_not_found']);
    }
    expect(await rows(id)).toEqual([]);
    expect((await shown(kept.black, kept.id)).others).toEqual([{ seat: 'white', text: stays }]);
  });

  it('deleting a profile removes that player’s statements everywhere, finished games included, and nobody else’s', async () => {
    const [arne, harald, ingrid] = [await newPlayer('Arne'), await newPlayer('Harald'), await newPlayer('Ingrid')];
    const N = '?types=chess,chess960,yatzy&contract=3';
    // An unfinished game with Harald, a game with Ingrid that will be finished, and a Yatzy table of three.
    const open = (await call('POST', '/invitations/redeem', { credential: harald.credential, body: { token: (await call('POST', '/games', { credential: arne.credential, body: { friendEmail: harald.email } })).body.invitation.token } })).body.game;
    const done = (await call('POST', '/invitations/redeem', { credential: ingrid.credential, body: { token: (await call('POST', '/games', { credential: arne.credential, body: { friendEmail: ingrid.email } })).body.invitation.token } })).body.game;
    for (const guest of [arne, ingrid]) await connect(harald, guest);
    const table = await yatzyTable(harald, [arne, ingrid]);
    const mine = [phrase('Arnes ord i åpent spill'), phrase('Arnes ord i ferdig spill'), phrase('Arnes ord ved bordet')];
    const theirs = [phrase('Haralds ord'), phrase('Ingrids ord'), phrase('Ingrids ord ved bordet')];
    await say(arne, open.id, mine[0]);
    await say(harald, open.id, theirs[0]);
    await say(arne, done.id, mine[1]);
    await say(ingrid, done.id, theirs[1]);
    await say(arne, table.id, mine[2]);
    await say(ingrid, table.id, theirs[2]);
    expect((await resign(ingrid, done.id, done.revision)).status).toBe(200);
    const doneBefore = await gameRow(done.id);

    // The preview and its token are what they would be with no statement at all.
    const withStatements = await profilePreview(arne);
    expect(JSON.stringify(withStatements)).not.toMatch(/statement/i);
    for (const text of mine) expect(JSON.stringify(withStatements)).not.toContain(text);
    await say(arne, open.id, phrase('Endret'));
    expect((await profilePreview(arne)).impactToken).toBe(withStatements.impactToken);

    await deleteProfile(arne);
    expect(await sql`select 1 from game_statements where player_id = ${arne.id}`).toHaveLength(0);
    for (const text of mine) expect(await everywhere(text)).toEqual([]);
    // The others' words stand, and the finished game is as it ended.
    expect((await shown(harald, open.id)).you.text).toBe(theirs[0]);
    expect(await shown(ingrid, done.id)).toMatchObject({ you: { text: theirs[1], version: 1 }, others: [], canPublish: false });
    expect((await shown(ingrid, table.id)).others).toEqual([]);
    expect(await gameRow(done.id)).toEqual(doneBefore);
    // Arne's old credential writes nothing: not as a player, though the seat is still there.
    for (const answer of [await publish(arne, open.id, phrase('Fra graven'), 2), await clear(arne, done.id, 1), await get(arne, `/games/${done.id}${S}`)]) {
      expect([answer.status, answer.body.error.code]).toEqual([401, 'unauthenticated']);
    }
    // Nor does the database let a row be written for a deleted player, whoever asks.
    await expect(
      sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${done.id}, ${arne.id}, 'x', 1, ${randomUUID()})`,
    ).rejects.toMatchObject({ code: 'P0D01' });
    expect(N).toBeTruthy();
  });

  it('the database keeps a statement to a seated player and to 280 code points, as a backstop', async () => {
    const { white, id } = await chess();
    const stranger = await newPlayer('Ingrid');
    await expect(sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${id}, ${stranger.id}, 'x', 1, ${randomUUID()})`).rejects.toMatchObject({ code: '23503' });
    await expect(sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${id}, ${white.id}, ${'a'.repeat(281)}, 1, ${randomUUID()})`).rejects.toMatchObject({ code: '23514' });
    await expect(sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${id}, ${white.id}, '', 1, ${randomUUID()})`).rejects.toMatchObject({ code: '23514' });
    await expect(sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${id}, ${white.id}, 'x', 0, ${randomUUID()})`).rejects.toMatchObject({ code: '23514' });
    // 280 emoji are 280 for the database too.
    await sql`insert into game_statements (game_id, player_id, text, version, request_id) values (${id}, ${white.id}, ${'\u{1f600}'.repeat(280)}, 1, ${randomUUID()})`;
    // No client role can read or write the table.
    const [rights] = await sql`select has_table_privilege('anon', 'public.game_statements', 'select') as anon, has_table_privilege('authenticated', 'public.game_statements', 'select, insert, update, delete') as authenticated,
      (select relrowsecurity from pg_class where oid = 'public.game_statements'::regclass) as rls`;
    expect(rights).toEqual({ anon: false, authenticated: false, rls: true });
  });
});

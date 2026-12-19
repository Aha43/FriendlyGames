// Log out (#174), against the real local backend: the credential the request was sent with stops
// working, and nothing else changes. Disposable players only.
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { call, db, move, newPlayer, startGame, type TestPlayer } from './client';

const sql = db();
afterAll(() => sql.end());

const logOut = (credential: string) => call('POST', '/logout', { credential });
const me = (credential: string) => call('GET', '/me', { credential });
const sha256 = (secret: string) => createHash('sha256').update(secret).digest();

/** The same player from another browser that entered the email: a later credential. */
async function secondBrowser(player: TestPlayer): Promise<TestPlayer> {
  const entered = await call('POST', '/players', { body: { email: player.email } });
  expect(entered.status).toBe(200);
  return { ...player, credential: entered.body.deviceCredential };
}

async function stored(player: TestPlayer) {
  const credentials = await sql`select credential_hash from player_credentials where player_id = ${player.id}`;
  const [row] = await sql`select credential_hash, deleted_at, display_name from players where id = ${player.id}`;
  return {
    credentials: credentials.map((c) => Buffer.from(c.credential_hash as Uint8Array).toString('hex')).sort(),
    onPlayer: Buffer.from(row.credential_hash as Uint8Array).toString('hex'),
    deleted: row.deleted_at !== null,
    name: row.display_name as string,
  };
}

describe('the contract', () => {
  it('says that this backend can log a browser out', async () => {
    const { status, body } = await call('GET', '/contract');
    expect(status).toBe(200);
    expect(body.contract.logout).toBe(true);
  });
});

describe('logging out', () => {
  it('needs a credential, and tells nothing without one', async () => {
    expect((await call('POST', '/logout')).status).toBe(401);
    expect((await logOut('x'.repeat(43))).status).toBe(401);
  });

  it('ends a later credential and leaves the first one, the player and their games as they were', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const { game } = await startGame(arne, harald);
    const laptop = await secondBrowser(arne);
    const before = await stored(arne);
    expect(before.credentials).toHaveLength(2);

    const out = await logOut(laptop.credential);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ loggedOut: true });

    // That browser is turned away from everything, reads and writes.
    expect((await me(laptop.credential)).status).toBe(401);
    expect((await call('GET', '/games', { credential: laptop.credential })).status).toBe(401);
    expect((await move(laptop, game.id, game.revision, 'e2e4')).status).toBe(401);

    // The first browser is not: same player, same game, and it can play.
    const still = await me(arne.credential);
    expect(still.status).toBe(200);
    expect(still.body.player).toEqual({ id: arne.id, displayName: arne.name, email: arne.email });
    expect((await move(arne, game.id, game.revision, 'e2e4')).status).toBe(200);

    const after = await stored(arne);
    expect(after.credentials).toEqual([sha256(arne.credential).toString('hex')]);
    expect(after.onPlayer).toBe(before.onPlayer); // the first browser's, untouched
    expect(after).toMatchObject({ deleted: false, name: arne.name });
  });

  it('ends the first credential too, and replaces its copy on the player’s row with one nothing matches', async () => {
    const arne = await newPlayer('Arne');
    const phone = await secondBrowser(arne);
    const first = sha256(arne.credential).toString('hex');
    expect((await stored(arne)).onPlayer).toBe(first);

    expect((await logOut(arne.credential)).status).toBe(200);
    expect((await me(arne.credential)).status).toBe(401);

    const after = await stored(arne);
    expect(after.credentials).toEqual([sha256(phone.credential).toString('hex')]);
    expect(after.onPlayer).not.toBe(first);
    expect(after.onPlayer).toMatch(/^[0-9a-f]{64}$/);
    expect(after.credentials).not.toContain(after.onPlayer);
    // The other browser is the same player still.
    expect((await me(phone.credential)).body.player.id).toBe(arne.id);
  });

  it('repeated, is refused as any request from a logged-out browser is, and revokes nothing more', async () => {
    const arne = await newPlayer('Arne');
    const phone = await secondBrowser(arne);
    expect((await logOut(arne.credential)).status).toBe(200);
    const again = await logOut(arne.credential);
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('unauthenticated');
    expect((await me(phone.credential)).status).toBe(200);
    expect((await stored(arne)).credentials).toHaveLength(1);
  });

  // The first browser's credential is the hard case: its copy on the player's row is replaced,
  // which needs a stronger lock than the one every request of that player starts with. Many
  // rounds, with the player's other requests under way, so that a wait on each other would show.
  it.each([
    ['the first credential', true],
    ['a later credential', false],
  ])('sent several times at once for %s, with the player’s other requests under way, ends that one credential and answers every request', async (_name, first) => {
    for (let round = 0; round < 8; round++) {
      const arne = await newPlayer('Arne');
      const other = await secondBrowser(arne);
      const [leaving, staying] = first ? [arne, other] : [other, arne];
      const started = Date.now();
      const answers = await Promise.all([
        logOut(leaving.credential),
        me(staying.credential),
        logOut(leaving.credential),
        call('GET', '/games', { credential: staying.credential }),
        logOut(leaving.credential),
        call('POST', '/friend-invitations', { credential: staying.credential, body: { requestId: crypto.randomUUID() } }),
        logOut(leaving.credential),
      ]);
      expect(Date.now() - started, 'no request waited on another').toBeLessThan(5000);
      const outs = [answers[0], answers[2], answers[4], answers[6]].map(({ status }) => status);
      // Each was either let in before the credential went (200) or turned away after (401).
      expect(outs.every((status) => status === 200 || status === 401), outs.join()).toBe(true);
      expect(outs).toContain(200);
      expect([answers[1].status, answers[3].status, answers[5].status]).toEqual([200, 200, 201]);
      expect((await me(leaving.credential)).status).toBe(401);
      expect((await me(staying.credential)).status).toBe(200);
      expect((await stored(arne)).credentials).toEqual([sha256(staying.credential).toString('hex')]);
    }
  });

  it('is refused for a deleted profile like any other request, and changes nothing', async () => {
    const arne = await newPlayer('Arne');
    const phone = await secondBrowser(arne);
    const { deletion } = (await call('GET', '/profile/deletion', { credential: arne.credential })).body;
    const gone = await call('POST', '/profile/deletion', { credential: arne.credential, body: { requestId: crypto.randomUUID(), email: arne.email, impactToken: deletion.impactToken } });
    expect(gone.status).toBe(200);
    expect((await logOut(phone.credential)).status).toBe(401);
    expect((await stored(arne)).deleted).toBe(true);
  });

  it('of the only browser leaves the player with no credential, and the email opens the same player again', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const { game } = await startGame(arne, harald);
    expect((await logOut(arne.credential)).status).toBe(200);
    expect((await stored(arne)).credentials).toEqual([]);

    const back = await secondBrowser(arne);
    expect(back.credential).not.toBe(arne.credential);
    const games = await call('GET', '/games', { credential: back.credential });
    expect(games.body.games.map((g: { id: string }) => g.id)).toContain(game.id);
    // The old one stays ended.
    expect((await me(arne.credential)).status).toBe(401);
  });

  it('never touches another player', async () => {
    const arne = await newPlayer('Arne');
    const harald = await newPlayer('Harald');
    const before = await stored(harald);
    expect((await logOut(arne.credential)).status).toBe(200);
    expect(await stored(harald)).toEqual(before);
    expect((await me(harald.credential)).status).toBe(200);
  });

  it('counts as one browser fewer where the profile’s sign-ins are counted', async () => {
    const arne = await newPlayer('Arne');
    const laptop = await secondBrowser(arne);
    const count = async () => (await call('GET', '/profile/deletion', { credential: arne.credential })).body.deletion.impact.removes.devices;
    expect(await count()).toBe(2);
    expect((await logOut(laptop.credential)).status).toBe(200);
    expect(await count()).toBe(1);
  });
});

// Word duels for component tests: built from a scripted record through the same adapter the
// server uses, so each view is exactly what the API would send that player, and nothing else.
import { play, type Play } from '@shared/wordduel/fixtures.ts';
import { wordduel } from '../../supabase/functions/game-api/gameTypes.ts';
import type { DuelGame, DuelLanguage, DuelSeat, DuelView, PlayerSummary } from '../shared/gameApi';

export type { Play };
export const DUEL_ID = '77777777-2222-3333-4444-555555555555';
export const DUELLISTS: Record<DuelSeat, PlayerSummary> = {
  p1: { id: 'p-arne', displayName: 'Arne' },
  p2: { id: 'p-harald', displayName: 'Harald' },
};
/** Both words locked: seat 0's word is for seat 1 to find, and the other way round. */
export const LOCKED: Play[] = [['word', 0, 'PLANT'], ['word', 1, 'CRANE']];
export const WRONG = ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'];

/** The duel after `script`, as the server would send it to `yourSeat`. */
export function duel(script: Play[] = [], yourSeat: DuelSeat = 'p1', language: DuelLanguage = 'en', overrides: Partial<DuelGame> = {}): DuelGame {
  const payload = play(language, script);
  const view = wordduel.view(payload, yourSeat).wordduel as DuelView;
  const own = wordduel.caller!(payload, yourSeat);
  const outcome = view.outcome;
  const seatOf = (who: 'you' | 'opponent'): DuelSeat => (who === 'you' ? yourSeat : yourSeat === 'p1' ? 'p2' : 'p1');
  return {
    id: DUEL_ID,
    type: 'wordduel',
    schemaVersion: 1,
    status: outcome ? 'finished' : 'active',
    result: !outcome ? null : outcome.kind === 'none' ? 'none' : outcome.winner === null ? 'draw' : seatOf(outcome.winner),
    termination: !outcome ? null : outcome.kind === 'none' ? 'left-setup' : outcome.kind === 'forfeit' ? 'resignation' : 'duel-complete',
    revision: own.revision,
    createdAt: '2026-12-20T10:00:00Z',
    updatedAt: '2026-12-20T11:00:00Z',
    players: DUELLISTS,
    yourSeat,
    turn: null,
    moveCount: own.moveCount,
    canAct: own.canAct,
    wordduel: view,
    rematchGameId: null,
    ...(outcome ? { canDelete: true } : {}),
    ...overrides,
  };
}

// What deleting a profile does to ongoing games and open challenges, in words (#138): one line
// each, naming who is affected, from the server's preview.
import { typeLabel } from '../games/registry';
import { listNames } from '../games/yatzy';
import type { ProfileDeletion } from './gameApi';

const names = (players: { displayName: string }[]) => listNames(players.map((p) => p.displayName));

/** What happens to ongoing games and open challenges, one line each, naming who is affected. */
export function impactLines(impact: ProfileDeletion['impact']): string[] {
  const lines: string[] = [];
  for (const game of impact.resigns) {
    const who = game.opponent?.displayName;
    lines.push(
      who
        ? `You resign your ${typeLabel(game.type)} game with ${who}: ${who} wins by resignation.`
        : `You resign your ${typeLabel(game.type)} game: your opponent wins by resignation.`,
    );
  }
  for (const table of impact.leavesTables) {
    const at = `You resign from the ${typeLabel(table.type)} table with ${names(table.others)}`;
    if (table.effect === 'last_player_wins') {
      lines.push(`${at}: ${(table.winner ?? table.others[0])?.displayName ?? 'the other player'} wins by resignation.`);
    } else if (table.effect === 'ends_by_scorecards') {
      const winners = table.winners ?? [];
      lines.push(
        `${at}: every other card is full, so the table ends on the scorecards${
          winners.length === 0 ? '' : winners.length === 1 ? ` and ${winners[0].displayName} wins` : ` and ${names(winners)} share the win`
        }.`,
      );
    } else {
      lines.push(`${at}: they play on without you, and you get no place in the result.`);
    }
  }
  // Word duels (#176): what leaving does depends on whether both words are locked, and is said so.
  for (const duel of impact.endsDuels ?? []) {
    const who = duel.opponent?.displayName ?? 'your opponent';
    lines.push(
      duel.effect === 'no_result'
        ? `Your ${typeLabel(duel.type)} with ${who} ends with no result: the words are not both locked yet, so nobody wins and no word is shown.`
        : `You resign your ${typeLabel(duel.type)} with ${who}: ${who} wins, and both words and boards are shown to ${who}.`,
    );
  }
  for (const game of impact.cancelsWaitingGames) {
    lines.push(`Your ${typeLabel(game.type)} invitation that nobody has joined is cancelled, and its link stops working.`);
  }
  for (const challenge of impact.cancelsChallenges) {
    const told = challenge.told.length ? ` ${names(challenge.told)} ${challenge.told.length === 1 ? 'is' : 'are'} told.` : '';
    lines.push(
      challenge.role === 'host'
        ? `Your ${typeLabel(challenge.type)} challenge is cancelled.${told}`
        : `The ${typeLabel(challenge.type)} challenge you were invited to is declined, which ends it for everyone.${told}`,
    );
  }
  return lines;
}

// Word duel (#177): names and plain-language descriptions for the views. The server is
// authoritative for everything that depends on a secret word: the clues of a guess, who has
// finished, who won. This client holds only the player's own side as the server sent it, and
// never works out a clue. The shared rules module is used for two things that need no secret:
// the language's alphabet, and the spelling a typed word is sent and shown in.
import { alphabet, MAX_GUESSES, normalizeWord, WORD_LENGTH } from '@shared/wordduel/rules.ts';
import type { DuelClue, DuelGame, DuelGuess, DuelHistoryEntry, DuelLanguage, DuelSeat, DuelView } from '../shared/gameApi';

export { alphabet, MAX_GUESSES, WORD_LENGTH };

export const LANGUAGE_LABELS: Record<DuelLanguage, string> = { no: 'Norwegian', en: 'English' };

/** The letters of each language as they are said to the player. */
export const LETTERS_TEXT: Record<DuelLanguage, string> = { no: 'A–Z and Æ, Ø, Å', en: 'A–Z' };

export const RULES_SUMMARY =
  'You each choose a secret five-letter word for the other to find, then guess on your own boards, in your own time. Six guesses each. Whoever finds the word in fewer guesses wins; the same number, or neither finding it, is a draw.';
export const TRUST_SUMMARY = 'No list of words is checked: any five letters are accepted, so agree between you to use ordinary words.';
export const CLUES_SUMMARY =
  'After each guess every letter is marked: ✓ right letter in the right place, ◦ in the word but elsewhere, no mark when it is not in the word. A letter is marked as many times as the word has it.';

/** How a clue is said in words, beside its colour and mark. */
export const CLUE_TEXT: Record<DuelClue, string> = { correct: 'right place', present: 'elsewhere in the word', absent: 'not in the word' };
/** The mark drawn on a tile or key, so that a clue never rests on colour alone. */
export const CLUE_MARK: Record<DuelClue, string> = { correct: '✓', present: '◦', absent: '' };

/**
 * The word as it will be sent and shown (upper case, composed letters), or why it cannot be one.
 * The same function the server uses; what the server answers is still what counts.
 */
export function canonicalWord(language: DuelLanguage, typed: string): { word: string } | { message: string } {
  const result = normalizeWord(language, typed);
  return 'word' in result ? { word: result.word } : { message: result.error.message };
}

const other = (seat: DuelSeat): DuelSeat => (seat === 'p1' ? 'p2' : 'p1');

/** The other player's name as the server gives it ("Deleted player" for a deleted profile). */
export function opponentOf(game: Pick<DuelGame, 'players' | 'yourSeat'>): string {
  return game.players[other(game.yourSeat)]?.displayName ?? 'your opponent';
}
export const opponentDeleted = (game: Pick<DuelGame, 'players' | 'yourSeat'>): boolean => game.players[other(game.yourSeat)]?.deleted === true;

/** Whether the player found the word: their last guess is right in every place. */
export const solved = (guesses: DuelGuess[]): boolean => guesses.length > 0 && guesses[guesses.length - 1].clues.every((clue) => clue === 'correct');

const guessCount = (n: number) => `${n} ${n === 1 ? 'guess' : 'guesses'}`;

/**
 * The best thing known about each letter from the player's OWN guesses, for the keyboard: taken
 * from the clues the server sent with those guesses, never from a word.
 */
export function letterClues(guesses: DuelGuess[]): Map<string, DuelClue> {
  const rank: Record<DuelClue, number> = { absent: 0, present: 1, correct: 2 };
  const best = new Map<string, DuelClue>();
  for (const guess of guesses) {
    [...guess.word].forEach((letter, i) => {
      const clue = guess.clues[i];
      const known = best.get(letter);
      if (clue && (known === undefined || rank[clue] > rank[known])) best.set(letter, clue);
    });
  }
  return best;
}

/** A guess in words, for a screen reader: "SLÅTT: S not in the word, L elsewhere in the word, …". */
export function guessInWords(guess: DuelGuess): string {
  return `${guess.word}: ${[...guess.word].map((letter, i) => `${letter} ${CLUE_TEXT[guess.clues[i]]}`).join(', ')}`;
}

/** How a finished duel ended, as a headline: "You won", "Harald won", "Draw", "No result". */
export function outcomeHeadline(view: DuelView, opponent: string): string {
  const outcome = view.outcome;
  if (!outcome) return '';
  if (outcome.kind === 'none') return 'No result';
  if (outcome.winner === null) return 'Draw';
  return outcome.winner === 'you' ? 'You won' : `${opponent} won`;
}

/** And why, in a sentence. A game with no result names who left and says nothing of any word. */
export function outcomeExplanation(view: DuelView, opponent: string): string {
  const outcome = view.outcome;
  if (!outcome) return '';
  if (outcome.kind === 'none') {
    return outcome.leftBy === 'you' ? 'You left before both words were locked.' : `${opponent} left before both words were locked.`;
  }
  if (outcome.kind === 'forfeit') {
    return outcome.winner === 'you' ? `${opponent} resigned, so you win.` : `You resigned, so ${opponent} wins.`;
  }
  const mine = view.you.guesses;
  const theirs = view.opponent.guesses ?? [];
  const [iSolved, theySolved] = [solved(mine), solved(theirs)];
  if (iSolved && theySolved) {
    if (outcome.winner === null) return `You both found the word in ${guessCount(mine.length)}.`;
    return outcome.winner === 'you'
      ? `You found the word in ${guessCount(mine.length)}; ${opponent} needed ${theirs.length}.`
      : `${opponent} found the word in ${guessCount(theirs.length)}; you needed ${mine.length}.`;
  }
  if (iSolved) return `You found the word in ${guessCount(mine.length)}. ${opponent} did not find yours.`;
  if (theySolved) return `${opponent} found the word in ${guessCount(theirs.length)}. You did not find theirs.`;
  return 'Neither of you found the word in six guesses.';
}

/** The lobby and status line: what the game waits for, or how it ended. */
export function describeDuel(game: DuelGame): string {
  const view = game.wordduel;
  const opponent = opponentOf(game);
  if (game.status === 'finished') return `Finished. ${outcomeHeadline(view, opponent)}`;
  if (view.phase === 'setup') {
    return view.you.status === 'choosing' ? 'Choose your word' : 'Word locked—waiting for your opponent';
  }
  if (view.you.status === 'playing') return `Your guess · ${view.you.guessesLeft} left`;
  return 'You have finished—waiting for your opponent';
}

/** What the player has done so far, for the list: "No guesses yet", "2 of 6 guesses used". */
export function progressText(view: DuelView): string {
  if (view.phase === 'setup') return view.you.status === 'choosing' ? 'No word yet' : 'Your word is locked';
  const used = view.you.guesses.length;
  return used === 0 ? 'No guesses yet' : `${used} of ${MAX_GUESSES} guesses used`;
}

/** One finished duel in the history, as the player's result: "Won", "Lost", "Draw", "No result". */
export const HISTORY_RESULT: Record<DuelHistoryEntry['games'][number]['outcome'], string> = { win: 'Won', loss: 'Lost', draw: 'Draw', none: 'No result' };

/** How a finished duel in the history ended, without any word. */
export function historyEnding(game: DuelHistoryEntry['games'][number], opponent: string): string {
  if (game.outcome === 'none') return 'Ended before both words were locked · not counted';
  if (game.termination === 'resignation') return game.outcome === 'win' ? `${opponent} resigned` : 'You resigned';
  return `You made ${guessCount(game.moveCount)}`;
}

/** "1 win, 0 draws, 2 losses", and the games with no result apart: they are in no tally. */
export function tallyText(entry: Pick<DuelHistoryEntry, 'wins' | 'draws' | 'losses' | 'noResult'>): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const tally = `${count(entry.wins, 'win', 'wins')}, ${count(entry.draws, 'draw', 'draws')}, ${count(entry.losses, 'loss', 'losses')}`;
  return entry.noResult > 0 ? `${tally} · ${count(entry.noResult, 'game', 'games')} with no result, not counted` : tally;
}

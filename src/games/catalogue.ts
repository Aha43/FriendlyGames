// What a player can start, as they choose it (#163): a game family first, then the one choice
// that family has. Chess has variants, which are game types; Yatzy has order modes, which are
// an option of one type. This is only how the choice is laid out. What is sent and saved stays
// `chess`, `chess960` and `yatzy` with its mode, as in the registry and the game-type contract.
//
// A new family is one more entry here and its form in Start a game; it gets a card, not a tab.
// Nothing is listed before it can be played.
import type { GameType } from './registry';

export type YatzyMode = 'forced' | 'free';

export interface CatalogueOption<Id extends string> {
  id: Id;
  /** The accessible name of the choice: unique in the view, and stable for people who know it. */
  name: string;
  title: string;
  /** A few words under the title. */
  meta: string;
  /** One line saying what it is. */
  line: string;
}

interface FamilyBase {
  title: string;
  /** How many play, as shown before anything is committed. */
  players: string;
  line: string;
}

export type CatalogueFamily =
  | (FamilyBase & { id: 'chess'; choice: { legend: 'Variant'; options: readonly CatalogueOption<GameType>[] } })
  | (FamilyBase & { id: 'yatzy'; choice: { legend: 'Order'; options: readonly CatalogueOption<YatzyMode>[] } });

export type FamilyId = CatalogueFamily['id'];

const CHESS = {
  id: 'chess',
  title: 'Chess',
  players: '2 players',
  line: 'Standard or Fischer Random.',
  choice: {
    legend: 'Variant',
    options: [
      { id: 'chess', name: 'Standard', title: 'Standard', meta: 'The usual start', line: 'Classic chess.' },
      {
        id: 'chess960',
        name: 'Fischer Random (Chess960)',
        title: 'Fischer Random',
        meta: 'Shuffled back row',
        line: 'Also called Chess960. Same rules, a new start each game.',
      },
    ],
  },
} as const satisfies CatalogueFamily;

const YATZY = {
  id: 'yatzy',
  title: 'Yatzy',
  players: '2 to 4 players',
  line: 'Five dice. The server throws them.',
  choice: {
    legend: 'Order',
    options: [
      { id: 'forced', name: 'Forced', title: 'Forced', meta: 'Top to bottom', line: 'Fill the card one row after another.' },
      { id: 'free', name: 'Free', title: 'Free', meta: 'Any empty row', line: 'Score any empty row you like.' },
    ],
  },
} as const satisfies CatalogueFamily;

/** The families in the order they are offered. */
export const CATALOGUE: readonly CatalogueFamily[] = [CHESS, YATZY];

/** The family a stored game type belongs to in the catalogue. */
export const familyOf = (type: GameType | 'yatzy'): FamilyId => (type === 'yatzy' ? 'yatzy' : 'chess');

/** What a stored type or mode is called as a choice: "Standard", "Fischer Random", "Forced", "Free". */
export function optionTitle(id: GameType | YatzyMode): string {
  for (const family of CATALOGUE) for (const option of family.choice.options) if (option.id === id) return option.title;
  return id;
}

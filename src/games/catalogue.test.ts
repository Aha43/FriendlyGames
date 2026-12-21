// The catalogue (#163) is only how the choice is laid out: every option is a stored type or
// mode that already exists, each exactly once, and nothing that cannot be played is listed.
import { describe, expect, it } from 'vitest';
import { CATALOGUE, familyOf, offeredFamilies, optionTitle } from './catalogue';
import { DUEL_TYPES, GAME_TYPES, SUPPORTED_TYPES, TABLE_TYPES } from './registry';
import { LANGUAGE_LABELS } from './wordduel';
import { MODE_LABELS } from './yatzy';

describe('the catalogue of games to start', () => {
  it('offers Chess with its two stored types, Yatzy with its two order modes and Word duel with its two languages, and nothing else', () => {
    expect(CATALOGUE.map((family) => [family.id, family.choice.legend, family.choice.options.map((option) => option.id)])).toEqual([
      ['chess', 'Variant', ['chess', 'chess960']],
      ['yatzy', 'Order', ['forced', 'free']],
      // Norwegian first: it is what the form opens with (#177).
      ['wordduel', 'Language', ['no', 'en']],
    ]);
  });

  it('lists Word duel only where the backend says it knows the game', () => {
    expect(offeredFamilies(false).map((family) => family.id)).toEqual(['chess', 'yatzy']);
    expect(offeredFamilies(true).map((family) => family.id)).toEqual(['chess', 'yatzy', 'wordduel']);
  });

  it('covers every type the client supports, by its stored identifier, once', () => {
    const chess = CATALOGUE.find((family) => family.id === 'chess')!.choice.options.map((option) => option.id);
    expect([...chess].sort()).toEqual(Object.keys(GAME_TYPES).sort());
    expect(CATALOGUE.filter((family) => family.id !== 'chess').map((family) => family.id)).toEqual([...Object.keys(TABLE_TYPES), ...Object.keys(DUEL_TYPES)]);
    expect([...chess, 'yatzy', 'wordduel'].sort()).toEqual([...SUPPORTED_TYPES].sort());
    expect(CATALOGUE.find((family) => family.id === 'yatzy')!.choice.options.map((option) => option.id)).toEqual(Object.keys(MODE_LABELS));
    expect(CATALOGUE.find((family) => family.id === 'wordduel')!.choice.options.map((option) => option.id).sort()).toEqual(Object.keys(LANGUAGE_LABELS).sort());
  });

  it('names every choice so it can be told from the others, and says what it is and how many play', () => {
    const names = CATALOGUE.flatMap((family) => [family.title, ...family.choice.options.map((option) => option.name)]);
    expect(new Set(names).size).toBe(names.length);
    for (const family of CATALOGUE) {
      expect(family.players).toMatch(/players$/);
      for (const text of [family.line, ...family.choice.options.flatMap((option) => [option.meta, option.line])]) expect(text.length).toBeGreaterThan(5);
      // What is shown contains the name read out, or the other way round: one thing, one name.
      for (const option of family.choice.options) expect(option.name).toContain(option.title);
    }
  });

  it('maps stored values to their family and their name as a choice', () => {
    expect([familyOf('chess'), familyOf('chess960'), familyOf('yatzy'), familyOf('wordduel')]).toEqual(['chess', 'chess', 'yatzy', 'wordduel']);
    expect(['chess', 'chess960', 'forced', 'free', 'no', 'en'].map((id) => optionTitle(id as 'chess'))).toEqual(['Standard', 'Fischer Random', 'Forced', 'Free', 'Norwegian', 'English']);
    // The registry's own labels, used in lists and history, are untouched.
    expect([GAME_TYPES.chess.label, GAME_TYPES.chess960.label, TABLE_TYPES.yatzy.label, MODE_LABELS.forced, MODE_LABELS.free]).toEqual(['Chess', 'Fischer Random', 'Yatzy', 'Forced', 'Free']);
  });
});

import { describe, expect, it } from 'vitest';
import { canonicalStatement, MAX_CODE_POINTS, REFUSED_MESSAGE, TEXT_MESSAGE } from './text';

const cp = (...points: number[]) => String.fromCodePoint(...points);
const SCOTLAND = cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f);
const FAMILY = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);

describe('a statement’s text: what is kept', () => {
  it.each([
    ['Norwegian letters', 'Blåbærsyltetøy på brødskiva', 'Blåbærsyltetøy på brødskiva'],
    ['spaces at the ends go', '  Lykke til!  ', 'Lykke til!'],
    ['CR LF becomes one LF', 'Linje én\r\nLinje to', 'Linje én\nLinje to'],
    ['a lone CR becomes LF', 'en\rto', 'en\nto'],
    ['line breaks at the ends go', '\n\nhei\n\n\n', 'hei'],
    ['a letter and its combining mark become one', `e${cp(0x0301)}`, 'é'],
    ['the zero-width non-joiner of Persian spelling', `می${cp(0x200c)}خواهم`, `می${cp(0x200c)}خواهم`],
    ['an emoji joined from several', FAMILY, FAMILY],
    ['a variation selector', cp(0x2764, 0xfe0f), cp(0x2764, 0xfe0f)],
    ['a keycap', cp(0x31, 0xfe0f, 0x20e3), cp(0x31, 0xfe0f, 0x20e3)],
    ['the flag of Scotland', SCOTLAND, SCOTLAND],
    ['the flag of England between words', `Kom igjen ${cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f)} i dag`, `Kom igjen ${cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f)} i dag`],
    ['a black flag with no tags', `${cp(0x1f3f4)} piratflagg`, `${cp(0x1f3f4)} piratflagg`],
    ['a no-break space inside', `God${cp(0xa0)}jul`, `God${cp(0xa0)}jul`],
    ['the Arabic number sign, which is visible', `${cp(0x0600)}١٢٣`, `${cp(0x0600)}١٢٣`],
    ['the Arabic end of ayah', `${cp(0x06dd)}١`, `${cp(0x06dd)}١`],
    ['the Syriac abbreviation mark', `ܐ${cp(0x070f)}ܒ`, `ܐ${cp(0x070f)}ܒ`],
    ['three lines', 'a\nb\nc', 'a\nb\nc'],
  ])('%s', (_name, given, stored) => {
    expect(canonicalStatement(given)).toEqual({ ok: true, text: stored });
  });

  it('counts code points after canonicalising, up to the limit', () => {
    expect(canonicalStatement('a'.repeat(MAX_CODE_POINTS))).toEqual({ ok: true, text: 'a'.repeat(MAX_CODE_POINTS) });
    // 280 emoji are 280, though twice as many UTF-16 units.
    expect(canonicalStatement(cp(0x1f600).repeat(MAX_CODE_POINTS)).ok).toBe(true);
    // 280 letters each with a combining mark are 280 once composed.
    expect(canonicalStatement(`e${cp(0x0301)}`.repeat(MAX_CODE_POINTS)).ok).toBe(true);
    // Spaces around it are not counted.
    expect(canonicalStatement(`   ${'a'.repeat(MAX_CODE_POINTS)}   `).ok).toBe(true);
  });

  it('gives the same stored text for every spelling of the same statement', () => {
    const stored = canonicalStatement('Blåbær\ner godt');
    expect(canonicalStatement(`  Bla${cp(0x030a)}bær\r\ner godt\n`)).toEqual(stored);
  });
});

describe('a statement’s text: what is refused, by kind and place', () => {
  it.each([
    ['a tab', 'a\tb', 'control', 1],
    ['NUL', 'ab\u0000', 'control', 2],
    ['escape', '\u001bx', 'control', 0],
    ['a C1 control (next line)', 'ab\u0085c', 'control', 2],
    ['the line separator', 'a\u2028b', 'control', 1],
    ['the paragraph separator', 'a\u2029b', 'control', 1],
    ['a right-to-left override', `abc${cp(0x202e)}def`, 'direction', 3],
    ['a left-to-right mark', `${cp(0x200e)}abc`, 'direction', 0],
    ['a right-to-left mark', `ab${cp(0x200f)}`, 'direction', 2],
    ['the Arabic letter mark', `ab${cp(0x061c)}`, 'direction', 2],
    ['a directional isolate', `a${cp(0x2066)}b${cp(0x2069)}`, 'direction', 1],
    ['a soft hyphen', `myk${cp(0xad)}bindestrek`, 'invisible', 3],
    ['a byte-order mark', `${cp(0xfeff)}hei`, 'invisible', 0],
    ['a zero-width space', `null${cp(0x200b)}bredde`, 'invisible', 4],
    ['a word joiner', `a${cp(0x2060)}b`, 'invisible', 1],
    ['an invisible operator', `2${cp(0x2062)}x`, 'invisible', 1],
    ['a tag letter with no flag', `a${cp(0xe0061)}`, 'tag', 1],
    ['a flag sequence never closed', cp(0x1f3f4, 0xe0067, 0xe0062), 'tag', 1],
    ['a flag with only the cancel tag', cp(0x1f3f4, 0xe007f), 'tag', 1],
    ['a tag space inside a flag', cp(0x1f3f4, 0xe0067, 0xe0020, 0xe007f), 'tag', 1],
    ['the old language tag', `a${cp(0xe0001)}`, 'tag', 1],
    ['a lone high surrogate', '\ud83d', 'malformed', 0],
    ['a lone low surrogate after text', 'ab\udc00', 'malformed', 2],
  ])('%s', (_name, given, kind, at) => {
    expect(canonicalStatement(given)).toEqual({ ok: false, code: 'statement_characters', kind, at });
  });

  it('counts the place in code points of the text as given, emoji before it included', () => {
    // Thumbs up (1) + skin tone (1) + space (1) + "ok" (2), then the tab: place 5. In UTF-16 units it would be 7.
    expect(canonicalStatement(`${cp(0x1f44d, 0x1f3fd)} ok\tja`)).toEqual({ ok: false, code: 'statement_characters', kind: 'control', at: 5 });
    // A family of three is five code points, a flag seven: the soft hyphen is at 5 + 1 + 7 = 13.
    expect(canonicalStatement(`${FAMILY} ${SCOTLAND}${cp(0xad)}`)).toEqual({ ok: false, code: 'statement_characters', kind: 'invisible', at: 13 });
    // As given, before anything is composed or any line break merged: "e" + mark + CR + LF is four.
    expect(canonicalStatement(`e${cp(0x0301)}\r\n\tx`)).toEqual({ ok: false, code: 'statement_characters', kind: 'control', at: 4 });
    // Spaces at the start are counted too: nothing has been trimmed yet.
    expect(canonicalStatement(`  a${cp(0x200b)}`)).toEqual({ ok: false, code: 'statement_characters', kind: 'invisible', at: 3 });
  });

  it('reports the first one when there are several', () => {
    expect(canonicalStatement(`a${cp(0x200b)}b\tc${cp(0x202e)}`)).toEqual({ ok: false, code: 'statement_characters', kind: 'invisible', at: 1 });
  });

  it.each([
    ['nothing', ''],
    ['spaces', '   '],
    ['line breaks', '\n\r\n'],
    ['a no-break space', cp(0xa0)],
    ['joiners only', cp(0x200c, 0x200d)],
    ['a variation selector between spaces', ` ${cp(0xfe0f)} `],
  ])('is empty when it is %s', (_name, given) => {
    expect(canonicalStatement(given)).toEqual({ ok: false, code: 'statement_empty' });
  });

  it('is too long at 281 code points, and has too many lines at three line breaks', () => {
    expect(canonicalStatement('a'.repeat(MAX_CODE_POINTS + 1))).toEqual({ ok: false, code: 'statement_too_long' });
    expect(canonicalStatement(cp(0x1f600).repeat(MAX_CODE_POINTS + 1))).toEqual({ ok: false, code: 'statement_too_long' });
    expect(canonicalStatement('a\nb\nc\nd')).toEqual({ ok: false, code: 'statement_lines' });
    expect(canonicalStatement('a\r\nb\rc\nd')).toEqual({ ok: false, code: 'statement_lines' });
  });

  it('has a fixed sentence for every refusal, none of which can hold the text', () => {
    for (const message of [...Object.values(REFUSED_MESSAGE), ...Object.values(TEXT_MESSAGE)]) {
      expect(message).toMatch(/^[A-Z].*\.$/);
      expect(message).not.toMatch(/\$\{|undefined/);
    }
  });
});

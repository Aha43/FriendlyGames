// The text of a statement at a game (#188): what may be published, and the one spelling of it
// that is stored and compared. Used by the server, which decides, and by the site, which can
// say the same thing before sending. Nothing here keeps, logs or returns the text it refuses.

/** At most this many code points, counted after canonicalising. */
export const MAX_CODE_POINTS = 280;
/** At most this many line breaks. */
export const MAX_LINE_BREAKS = 2;

export type RefusedKind = 'control' | 'direction' | 'invisible' | 'tag' | 'malformed';

export type StatementText =
  | { ok: true; text: string }
  | { ok: false; code: 'statement_characters'; kind: RefusedKind; at: number }
  | { ok: false; code: 'statement_empty' | 'statement_too_long' | 'statement_lines' };

/** What the author is told for each kind of refused character. Fixed sentences: never the text. */
export const REFUSED_MESSAGE: Record<RefusedKind, string> = {
  control: 'Your statement contains a control character, such as a tab. Remove it and try again.',
  direction: 'Your statement contains an invisible character that changes the direction of text. Remove it and try again.',
  invisible:
    'Your statement contains an invisible formatting character, such as a soft hyphen or a zero-width space. These often come along when text is pasted. Remove it and try again.',
  tag: 'Your statement contains hidden tag characters that are not part of a flag. Remove them and try again.',
  malformed: 'Your statement contains a damaged character. Remove it and try again.',
};

export const TEXT_MESSAGE = {
  statement_empty: 'Write something first: a statement cannot be empty.',
  statement_too_long: `A statement can be at most ${MAX_CODE_POINTS} characters.`,
  statement_lines: `A statement can have at most ${MAX_LINE_BREAKS + 1} lines.`,
} as const;

const LF = 0x0a;
const CR = 0x0d;
const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const BLACK_FLAG = 0x1f3f4;
const CANCEL_TAG = 0xe007f;

const CONTROL = /^\p{Cc}$/u;
const FORMAT = /^\p{Cf}$/u;
/** Marks and overrides that change the direction text runs in. */
const isDirection = (c: number) => c === 0x061c || c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
/**
 * Format characters that are visible signs written before numbers (Unicode's
 * Prepended_Concatenation_Mark): Arabic number signs, the end of ayah, the Syriac abbreviation
 * mark, the Kaithi number signs. Kept, since they are part of the spelling.
 */
const isNumberSign = (c: number) =>
  (c >= 0x0600 && c <= 0x0605) || c === 0x06dd || c === 0x070f || c === 0x0890 || c === 0x0891 || c === 0x08e2 || c === 0x110bd || c === 0x110cd;
const isTag = (c: number) => c === 0xe0001 || (c >= 0xe0020 && c <= 0xe007f);
/** The letters and digits a flag's tag sequence is spelled with. */
const isTagSpec = (c: number) => (c >= 0xe0030 && c <= 0xe0039) || (c >= 0xe0061 && c <= 0xe007a);
const isSurrogate = (c: number) => c >= 0xd800 && c <= 0xdfff;
const isVariationSelector = (c: number) => (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef);

/** Why this code point may not be in a statement, or null. Tag characters are judged by `refusal`. */
function kindOf(c: number): RefusedKind | null {
  if (isSurrogate(c)) return 'malformed';
  if (c === LF || c === CR) return null;
  if (c === 0x2028 || c === 0x2029) return 'control';
  const char = String.fromCodePoint(c);
  if (CONTROL.test(char)) return 'control';
  if (isDirection(c)) return 'direction';
  if (c === ZWNJ || c === ZWJ || isNumberSign(c) || isTag(c)) return null;
  if (FORMAT.test(char)) return 'invisible';
  return null;
}

/**
 * The first character that may not be there, as its kind and its place. `at` counts Unicode code
 * points from zero in the text exactly as it was given: an emoji is one, or several when it is a
 * sequence (a skin tone, a joiner, a variation selector each count), a letter with a separate
 * combining mark is two, and CR LF is two. It is not a count of UTF-16 units or of what a reader
 * sees as one character.
 */
function refusal(points: number[]): { kind: RefusedKind; at: number } | null {
  for (let i = 0; i < points.length; i++) {
    const c = points[i];
    const kind = kindOf(c);
    if (kind) return { kind, at: i };
    if (c === BLACK_FLAG && i + 1 < points.length && isTag(points[i + 1])) {
      // A flag such as Scotland's: the black flag, one or more tag letters or digits, the cancel tag.
      let j = i + 1;
      while (j < points.length && isTagSpec(points[j])) j++;
      if (j === i + 1 || points[j] !== CANCEL_TAG) return { kind: 'tag', at: i + 1 };
      i = j;
      continue;
    }
    if (isTag(c)) return { kind: 'tag', at: i };
  }
  return null;
}

/**
 * A text as it would be published, or why not. In order: refuse what may not be there (in the
 * text as given), make line breaks LF, normalise to NFC, trim, then judge emptiness, length and
 * lines. The same text always gives the same result, so two requests can be compared by it.
 */
export function canonicalStatement(given: string): StatementText {
  const points = Array.from(given, (char) => char.codePointAt(0)!);
  const refused = refusal(points);
  if (refused) return { ok: false, code: 'statement_characters', ...refused };
  const text = given.replace(/\r\n?/g, '\n').normalize('NFC').trim();
  const canonical = Array.from(text, (char) => char.codePointAt(0)!);
  // Nothing a reader would see: only spaces, joiners and selectors.
  if (!canonical.some((c) => c !== ZWNJ && c !== ZWJ && !isVariationSelector(c) && !/^\s$/u.test(String.fromCodePoint(c)))) {
    return { ok: false, code: 'statement_empty' };
  }
  if (canonical.length > MAX_CODE_POINTS) return { ok: false, code: 'statement_too_long' };
  if (canonical.filter((c) => c === LF).length > MAX_LINE_BREAKS) return { ok: false, code: 'statement_lines' };
  return { ok: true, text };
}

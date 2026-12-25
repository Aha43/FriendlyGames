// Comparing today's function with an earlier one (#190). Today's names the chess grace setting
// on every chess-family game and challenge it answers with; an earlier function does not know
// it. Where a rehearsal says "today's function answers what the earlier one answered", that is
// meant of everything else, and the setting is taken out before the two are compared.

/** The same answer without any `moveGrace`, at any depth. Text is read as JSON where it holds the field. */
export function withoutGrace<T>(value: T): T {
  if (typeof value === 'string') return value.replace(/,"moveGrace":(true|false)/g, '') as T;
  if (Array.isArray(value)) return value.map(withoutGrace) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'moveGrace').map(([key, inner]) => [key, withoutGrace(inner)])) as T;
  }
  return value;
}

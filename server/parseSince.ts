/**
 * Read the `since` value from a URL. Returns null when it was left out and
 * undefined when it isn't a whole number.
 */
export function parseSince(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) return undefined;
  return Number(value);
}

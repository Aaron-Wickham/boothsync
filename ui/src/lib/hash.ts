/** A short name for a value, for an address that has to change when it does. */
export function shortHash(value: unknown): string {
  let h = 5381;
  for (const c of JSON.stringify(value) ?? "") h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

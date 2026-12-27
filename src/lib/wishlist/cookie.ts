/**
 * The guest wish list cookie (D75): product ids, newest first, joined with dots. Framework-free.
 *
 * The browser can send anything, so it is parsed strictly: whole-number ids only, no repeats, at most
 * MAX_SAVED. It isn't signed because there is nothing to protect: the ids are public, and a product a
 * visitor may not see is left out when the list is read.
 */
export const MAX_SAVED = 100;

/** 100 ids of up to 10 digits plus separators is under 1100 characters; anything much longer isn't ours. */
const MAX_LENGTH = 2000;

/** A product id from a form or the cookie, or null. */
export function parseProductId(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) return null;
  return Number(value);
}

export function parseSaved(raw: string | undefined): number[] {
  if (!raw || raw.length > MAX_LENGTH) return [];
  const ids = raw.split(".").map(parseProductId).filter((id): id is number => id !== null);
  return [...new Set(ids)].slice(0, MAX_SAVED);
}

export const serializeSaved = (ids: readonly number[]): string => ids.slice(0, MAX_SAVED).join(".");

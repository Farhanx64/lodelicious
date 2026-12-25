/**
 * The wish list (D75). Framework-free: the member id is always given by the caller, which takes it
 * from the signed session (./session.ts), never from a form. Lists hold products, not options.
 *
 * Ids are passed to SQLite as one JSON value (`json_each`), not one parameter each: D1 allows 100
 * parameters in a statement, and a full list alone would use them up.
 */
import type { Payload } from "payload";

import { iso, query, runBatch } from "../inventory/db";
import { MAX_SAVED } from "./cookie";

export type SaveResult = { ok: true } | { ok: false; error: string };

export const LIST_FULL = `Your wishlist is full (${MAX_SAVED} products). Remove one to save another.`;
export const NOT_AVAILABLE = "That product isn't in the shop any more.";

/** What a visitor may see: the same rule as `visible` in ../catalog/queries.ts. */
const VISIBLE = "p._status = 'published' AND COALESCE(p.channel, '') <> 'hidden'";

const idsOf = (rows: Record<string, unknown>[]): number[] => rows.map((r) => Number(r.id));

/** The ids a visitor may see, in the order given. */
export async function visibleIds(payload: Payload, ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  return idsOf(await query(payload, `SELECT p.id AS id FROM json_each(:ids) j JOIN products p ON p.id = j.value WHERE ${VISIBLE} ORDER BY j.key`, { ids: JSON.stringify(ids) }));
}

/** A member's saved products that are in the shop now, newest first. */
export async function memberSavedIds(payload: Payload, memberId: number): Promise<number[]> {
  return idsOf(
    await query(payload, `SELECT p.id AS id FROM wishlist_items w JOIN products p ON p.id = w.product_id WHERE w.member_id = :mid AND ${VISIBLE} ORDER BY w.id DESC`, { mid: memberId }),
  );
}

/** Saves a product to a member's list. Saving it twice is one row; the limit is checked in the same statement. */
export async function saveForMember(payload: Payload, memberId: number, productId: number, now: Date = new Date()): Promise<SaveResult> {
  const args = { mid: memberId, pid: productId, max: MAX_SAVED, now: iso(now) };
  await runBatch(payload, [
    {
      sql: `INSERT INTO wishlist_items (member_id, product_id, updated_at, created_at)
            SELECT :mid, p.id, :now, :now FROM products p
            WHERE p.id = :pid AND ${VISIBLE} AND (SELECT COUNT(*) FROM wishlist_items WHERE member_id = :mid) < :max
            ON CONFLICT (member_id, product_id) DO NOTHING`,
      args,
    },
  ]);
  const saved = await query(payload, "SELECT id FROM wishlist_items WHERE member_id = :mid AND product_id = :pid", { mid: memberId, pid: productId });
  if (saved.length > 0) return { ok: true };
  return { ok: false, error: (await visibleIds(payload, [productId])).length ? LIST_FULL : NOT_AVAILABLE };
}

export async function removeForMember(payload: Payload, memberId: number, productId: number): Promise<void> {
  await runBatch(payload, [{ sql: "DELETE FROM wishlist_items WHERE member_id = :mid AND product_id = :pid", args: { mid: memberId, pid: productId } }]);
}

/** A guest's list with one more product on it. */
export async function saveForGuest(payload: Payload, saved: readonly number[], productId: number): Promise<{ ok: true; ids: number[] } | { ok: false; error: string }> {
  if (saved.includes(productId)) return { ok: true, ids: [...saved] };
  if ((await visibleIds(payload, [productId])).length === 0) return { ok: false, error: NOT_AVAILABLE };
  if (saved.length >= MAX_SAVED) return { ok: false, error: LIST_FULL };
  return { ok: true, ids: [productId, ...saved] };
}

/**
 * Adds a guest's list to a member's on joining or signing in. Products already there are left alone;
 * the newest guest choices go in first when the member's list is nearly full. Ids of products that
 * no longer exist are dropped; unpublished ones are kept, and show again if the product comes back.
 */
export async function mergeIntoMember(payload: Payload, memberId: number, guest: readonly number[], now: Date = new Date()): Promise<void> {
  if (guest.length === 0) return;
  const existing = new Set(idsOf(await query(payload, "SELECT product_id AS id FROM wishlist_items WHERE member_id = :mid", { mid: memberId })));
  const fresh = guest.filter((id) => !existing.has(id)).slice(0, Math.max(0, MAX_SAVED - existing.size));
  if (fresh.length === 0) return;
  // Oldest first, so the rows keep the guest's order (lists show the newest row first).
  await runBatch(payload, [
    {
      sql: `INSERT INTO wishlist_items (member_id, product_id, updated_at, created_at)
            SELECT :mid, p.id, :now, :now FROM json_each(:ids) j JOIN products p ON p.id = j.value WHERE true ORDER BY j.key
            ON CONFLICT (member_id, product_id) DO NOTHING`,
      args: { mid: memberId, ids: JSON.stringify([...fresh].reverse()), now: iso(now) },
    },
  ]);
}

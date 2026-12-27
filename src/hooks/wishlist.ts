import type { CollectionBeforeDeleteHook } from "payload";

import { runBatch } from "../lib/inventory/db";

/**
 * Removes the wish list rows of a member or product about to be deleted (D75). Never stops the
 * delete: if this fails, the database empties the link instead and the row matches nobody.
 */
export function clearWishlistRows(column: "member_id" | "product_id"): CollectionBeforeDeleteHook {
  return async ({ id, req }) => {
    try {
      await runBatch(req.payload, [{ sql: `DELETE FROM wishlist_items WHERE ${column} = :id`, args: { id: Number(id) } }]);
    } catch (e) {
      console.error(`[wishlist] rows for ${column} ${id} weren't cleared: ${(e as Error)?.message ?? "unknown error"}`);
    }
  };
}

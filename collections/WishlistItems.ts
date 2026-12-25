import type { CollectionConfig } from "payload";

import { nobody } from "../src/access/roles";

/**
 * Members' saved products (D75), one row per member and product. Server-only, like Carts: every read
 * and write goes through `src/lib/wishlist/service.ts` with the member id from the signed session, so
 * no list can be reached over the API. Guests' lists live in a cookie, never here.
 *
 * Both links are optional in the schema on purpose: the database then empties them (rather than
 * refusing) when a member or product is deleted. The delete hooks on Members and Products remove the
 * rows first, so that is only the backstop.
 */
export const WishlistItems: CollectionConfig = {
  slug: "wishlist-items",
  admin: { hidden: true },
  lockDocuments: false,
  access: { read: nobody, create: nobody, update: nobody, delete: nobody },
  indexes: [{ fields: ["member", "product"], unique: true }],
  fields: [
    { name: "member", type: "relationship", relationTo: "members", index: true },
    { name: "product", type: "relationship", relationTo: "products", index: true },
  ],
};

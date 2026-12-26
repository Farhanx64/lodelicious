"use server";

import { revalidatePath } from "next/cache";

import { TOO_MANY_ATTEMPTS } from "@/src/lib/rate-limit";
import { isRateLimited } from "@/src/lib/rate-limit-server";
import { parseProductId } from "@/src/lib/wishlist/cookie";
import { NOT_AVAILABLE } from "@/src/lib/wishlist/service";
import { setSaved } from "@/src/lib/wishlist/session";

export type WishlistState = { error: string | null };

/**
 * Saves or removes one product (D75). The form says which it wants, not "toggle", so a repeated
 * submit does no harm. The list is the visitor's own: the form can't name a member.
 */
export async function changeWishlist(_prev: WishlistState, form: FormData): Promise<WishlistState> {
  if (await isRateLimited("wishlist")) return { error: TOO_MANY_ATTEMPTS };
  const productId = parseProductId(form.get("product"));
  if (productId === null) return { error: NOT_AVAILABLE };
  const result = await setSaved(productId, form.get("want") !== "remove");
  if (!result.ok) return { error: result.error };
  revalidatePath("/", "layout");
  return { error: null };
}

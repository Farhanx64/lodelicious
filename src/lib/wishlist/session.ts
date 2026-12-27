import "server-only";

import config from "@payload-config";
import { cookies } from "next/headers";
import { getPayload, type Payload } from "payload";
import { cache } from "react";

import { currentMember } from "../rewards/session";
import { parseSaved, serializeSaved } from "./cookie";
import { memberSavedIds, mergeIntoMember, removeForMember, saveForGuest, saveForMember, visibleIds, type SaveResult } from "./service";

/** The guest list's cookie (D75): httpOnly, product ids only. Members' lists are in the database. */
const SAVED = "sp_wishlist";
const secure = process.env.NODE_ENV === "production";

async function guestIds(): Promise<number[]> {
  return parseSaved((await cookies()).get(SAVED)?.value);
}

async function writeGuestIds(ids: readonly number[]): Promise<void> {
  const jar = await cookies();
  if (ids.length === 0) jar.delete(SAVED);
  else jar.set(SAVED, serializeSaved(ids), { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 60 * 60 * 24 * 180 });
}

/**
 * The products this visitor has saved that are in the shop now, newest first. Read once per page view
 * (the header count, every heart and the wish list page share it); a guest with nothing saved costs no query.
 */
export const savedProductIds = cache(async (): Promise<number[]> => {
  const payload = await getPayload({ config });
  const member = await currentMember();
  return member ? memberSavedIds(payload, member.id) : visibleIds(payload, await guestIds());
});

/** Saves or removes one product on this visitor's own list. Whose list it is comes only from their cookies. */
export async function setSaved(productId: number, save: boolean): Promise<SaveResult> {
  const payload = await getPayload({ config });
  const member = await currentMember();
  if (member) {
    if (save) return saveForMember(payload, member.id, productId);
    await removeForMember(payload, member.id, productId);
    return { ok: true };
  }
  const saved = await guestIds();
  if (!save) {
    await writeGuestIds(saved.filter((id) => id !== productId));
    return { ok: true };
  }
  const result = await saveForGuest(payload, saved, productId);
  if (!result.ok) return result;
  await writeGuestIds(result.ids);
  return { ok: true };
}

/** After joining or signing in: moves the guest list onto the member's, then clears the cookie. Never stops the sign-in. */
export async function adoptGuestList(payload: Payload, memberId: number): Promise<void> {
  try {
    const saved = await guestIds();
    if (saved.length === 0) return;
    await mergeIntoMember(payload, memberId, saved);
    await writeGuestIds([]);
  } catch (e) {
    // The cookie is kept, so the next sign-in tries again.
    console.error(`[wishlist] the guest list wasn't added to the account: ${(e as Error)?.message ?? "unknown error"}`);
  }
}

"use server";

import { GIFT_TEXT_MAX, giftCardText, parseGiftCard } from "@/src/lib/checkout/gift-card";
import { redirect } from "next/navigation";

import { loadBuilderCatalog } from "@/src/lib/catalog/builder-data";
import { failedWith, paidWithWallet, type FormState } from "@/src/lib/checkout/form-state";
import { reserveBasket } from "@/src/lib/checkout/service";
import { checkoutPayload, clearBasketDraft, readBasketDraft, saveBasketDraft } from "@/src/lib/checkout/session";
import { EXPIRED_FORM, verifySubmission } from "@/src/lib/checkout/submission";
import { catalogOf, validateGift, type GiftValidation } from "@/src/lib/gifts";
import { parseCustomRequest } from "@/src/lib/gifts/request";
import { TOO_MANY_ATTEMPTS } from "@/src/lib/rate-limit";
import { isRateLimited, requestIp } from "@/src/lib/rate-limit-server";
import { currentMember } from "@/src/lib/rewards/session";

/**
 * Server-authoritative re-check with fresh prices, stock and rules — the browser's live preview
 * is never trusted. Milestone 4's add-to-cart and checkout run this same validation.
 */
export async function checkBasket(input: unknown): Promise<GiftValidation | { error: string }> {
  if (await isRateLimited("checkBasket")) return { error: TOO_MANY_ATTEMPTS };
  const request = parseCustomRequest(input);
  if (!request) return { error: "That basket couldn't be read. Please refresh the page and try again." };
  const { settings, products } = await loadBuilderCatalog();
  return validateGift(request, settings, catalogOf(products));
}

/**
 * Baskets are reserved, not added to the bag (D36): re-check the basket, keep it in a signed
 * cookie and continue to the reservation form.
 */
export async function startReservation(input: { request: unknown; giftTo?: unknown; giftFrom?: unknown; message: unknown; requests: unknown }): Promise<{ error: string }> {
  if (await isRateLimited("startReservation")) return { error: TOO_MANY_ATTEMPTS };
  const request = parseCustomRequest(input.request);
  if (!request) return { error: "That basket couldn't be read. Please refresh the page and try again." };
  const { settings, products } = await loadBuilderCatalog();
  const result = validateGift(request, settings, catalogOf(products));
  if (!result.complete) return { error: result.violations[0]?.message ?? "Please finish your basket first." };
  // To / From / message like the checkout gift card (D73), kept as one card text on the basket.
  const gift = parseGiftCard({ giftTo: input.giftTo, giftFrom: input.giftFrom, giftMessage: input.message });
  if (!gift.ok) return { error: gift.error };
  await saveBasketDraft({ request, message: giftCardText(gift.card).slice(0, GIFT_TEXT_MAX), requests: String(input.requests ?? "").slice(0, 500) });
  redirect("/reserve");
}

export type ReserveState = FormState;

export async function submitReservation(_prev: ReserveState, form: FormData): Promise<ReserveState> {
  if (await isRateLimited("submitReservation")) return failedWith(TOO_MANY_ATTEMPTS, form);
  const submission = verifySubmission("reservation", form.get("submission"));
  if (!submission) return failedWith(EXPIRED_FORM, form);
  const draft = await readBasketDraft();
  if (!draft) return failedWith("Your basket has expired. Please build it again.", form);
  const { payload, ctx } = await checkoutPayload();
  // The member comes from the signed session cookie only, never from the form (D47).
  const member = ctx.rewards.active ? await currentMember() : null;
  const result = await reserveBasket(payload, { draft, form: Object.fromEntries(form), submission, memberId: member?.id ?? null, clientIp: await requestIp() }, ctx);
  if (!result.ok) return failedWith(result.error, form);
  await clearBasketDraft();
  const receipt = `/reservation/${result.number}?t=${encodeURIComponent(result.token)}`;
  // Apple Pay (D59): the browser tells Apple's sheet it worked, then opens the receipt itself.
  if (paidWithWallet(form)) return { error: null, next: receipt };
  redirect(receipt);
}

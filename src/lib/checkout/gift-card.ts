/**
 * The gift card a customer can add at checkout (D73): who it's to, who it's from and a short
 * message, written on the card that goes with the order. Optional, and never a reason for staff
 * review (unlike notes, D42). Framework-free: the server parses, templates and the Clover print
 * format it.
 */
export const GIFT_CARD_LIMITS = { to: 40, from: 40, message: 250 } as const;
/** The card as one text ("To: …\nFrom: …\n\nmessage"), as Build a Basket stores it: the limits above plus labels. */
export const GIFT_TEXT_MAX = 400;
export const GIFT_CARD_FIELDS = ["giftTo", "giftFrom", "giftMessage"] as const;

export type GiftCard = { to: string; from: string; message: string };

const clean = (value: unknown, keepNewlines: boolean): string =>
  (typeof value === "string" ? value : "")
    .replace(/\r\n?/g, "\n")
    .replace(keepNewlines ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, keepNewlines ? "" : " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+/g, " ")
    .trim();

/** The gift card from the checkout form: null when every field is empty, an error when one is too long. */
export function parseGiftCard(form: Record<string, unknown>): { ok: true; card: GiftCard | null } | { ok: false; error: string } {
  const card = { to: clean(form.giftTo, false), from: clean(form.giftFrom, false), message: clean(form.giftMessage, true) };
  if (!card.to && !card.from && !card.message) return { ok: true, card: null };
  for (const [key, label] of [["to", "To"], ["from", "From"], ["message", "Message"]] as const) {
    if (card[key].length > GIFT_CARD_LIMITS[key]) return { ok: false, error: `Please keep the gift card's "${label}" under ${GIFT_CARD_LIMITS[key]} characters.` };
  }
  return { ok: true, card };
}

/** The card as plain text for emails, the order page and staff: "To: Ann\nFrom: Bob\n\nHappy birthday!". */
export function giftCardText(card: { to?: string | null; from?: string | null; message?: string | null } | null | undefined): string {
  if (!card) return "";
  const head = [card.to ? `To: ${card.to}` : "", card.from ? `From: ${card.from}` : ""].filter(Boolean).join("\n");
  return [head, card.message ?? ""].filter(Boolean).join("\n\n");
}

/** One line for the Clover ticket: `To Ann · From Bob · "Happy birthday!"`. */
export function giftCardLine(card: { to?: string | null; from?: string | null; message?: string | null } | null | undefined, max = 200): string {
  if (!card) return "";
  const parts = [card.to ? `To ${card.to}` : "", card.from ? `From ${card.from}` : "", card.message ? `"${card.message.replace(/\s+/g, " ")}"` : ""].filter(Boolean);
  const line = parts.join(" · ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

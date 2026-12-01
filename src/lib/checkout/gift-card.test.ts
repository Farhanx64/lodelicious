import { describe, expect, it } from "vitest";

import { customerOrderConfirmation, staffNewOrder } from "../email/templates";
import { GIFT_TEXT_MAX, giftCardLine, giftCardText, parseGiftCard } from "./gift-card";

describe("gift card (D73)", () => {
  it("is optional: all fields empty means no card", () => {
    expect(parseGiftCard({})).toEqual({ ok: true, card: null });
    expect(parseGiftCard({ giftTo: "  ", giftMessage: "\n" })).toEqual({ ok: true, card: null });
  });

  it("cleans control characters and spacing, keeps line breaks in the message", () => {
    expect(parseGiftCard({ giftTo: "Ann\u0000\nLee", giftFrom: "Bob", giftMessage: "Hi\n\n\n\nthere\u0007" })).toEqual({ ok: true, card: { to: "Ann Lee", from: "Bob", message: "Hi\n\nthere" } });
  });

  it("refuses fields over their limits", () => {
    expect(parseGiftCard({ giftTo: "x".repeat(41) })).toMatchObject({ ok: false, error: expect.stringMatching(/"To"/) });
  });

  it("formats for emails and the Clover ticket", () => {
    const card = { to: "Mom", from: "Sam", message: "Happy birthday!\nLove you" };
    expect(giftCardText(card)).toBe("To: Mom\nFrom: Sam\n\nHappy birthday!\nLove you");
    expect(giftCardLine(card)).toBe('To Mom · From Sam · "Happy birthday! Love you"');
    expect(giftCardLine({ message: "y".repeat(300) }).length).toBe(200);
  });

  it("appears, escaped, in the customer confirmation and the staff alert", () => {
    const store = { name: "Lodelicious" };
    const order = {
      number: "SP-1", customerName: "Pat Customer", lines: [], subtotalCents: 0, taxCents: 0, totalCents: 0, taxApproved: true, pickupLabel: "Sat", notes: "",
      staffReview: false, testMode: false, link: null, adminLink: null, customerEmail: "p@example.test", customerPhone: "1", store,
      giftCard: { to: "<b>Mom</b>", from: "Sam", message: "Love you" },
    };
    const customer = customerOrderConfirmation(order as never);
    expect(customer.text).toContain("Your gift card");
    expect(customer.html).toContain("&lt;b&gt;Mom&lt;/b&gt;");
    expect(staffNewOrder(order as never).text).toContain("write this on the card");
  });
});

describe("Build a Basket gift card text (D73)", () => {
  it("joins To, From and the message into the basket's one message field", () => {
    const parsed = parseGiftCard({ giftTo: "Mom", giftFrom: "Sam", giftMessage: "Love you" });
    if (!parsed.ok) throw new Error(parsed.error);
    expect(giftCardText(parsed.card)).toBe("To: Mom\nFrom: Sam\n\nLove you");
    expect(giftCardText(parsed.card).length).toBeLessThanOrEqual(GIFT_TEXT_MAX);
    const longest = parseGiftCard({ giftTo: "t".repeat(40), giftFrom: "f".repeat(40), giftMessage: "m".repeat(250) });
    if (!longest.ok) throw new Error(longest.error);
    expect(giftCardText(longest.card).length).toBeLessThanOrEqual(GIFT_TEXT_MAX);
  });
});

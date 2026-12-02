import { describe, expect, it } from "vitest";

import { dueEmails } from "./due";
import { customerReadyForPickup, customerShipped } from "./templates";

const store = { name: "Lodelicious", siteUrl: "https://shoplodelicious.com" };

describe("shipped basket reservations (2026-12-02)", () => {
  it("a paid reservation saved as Shipped emails the customer once", () => {
    const doc = { reservationStatus: "shipped", paymentStatus: "paid_in_full", fulfillment: { method: "ship" }, emails: { confirmationSentAt: "x", staffNotifiedAt: "x" } };
    expect(dueEmails("reservations", doc as never)).toEqual(["customer_shipped"]);
    expect(dueEmails("reservations", { ...doc, emails: { ...doc.emails, shippedSentAt: "x" } } as never)).toEqual([]);
    expect(dueEmails("reservations", { ...doc, paymentStatus: "failed" } as never)).toEqual([]);
  });

  it("says gift basket, lists the contents and carries the shop's note, escaped", () => {
    const mail = customerShipped({
      number: "SPR-1003", customerName: "Tim Lewis", lines: [], shipTo: "Tim, 1 Main St, Los Angeles, CA 90064", testMode: false, link: null, store,
      basket: { title: "Sweet basket — Small", items: ["1 × Vegan Bark"] }, carrierName: "USPS", trackingNumber: "9400100000000000000000",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000000", shopNote: "Sorry <b>about</b> the payment trouble.",
    });
    expect(mail.subject).toBe("Your gift basket SPR-1003 has shipped");
    expect(mail.text).toContain("1 × Vegan Bark");
    expect(mail.text).toContain("A note from us");
    expect(mail.html).toContain("Sorry &lt;b&gt;about&lt;/b&gt;");
  });

  it("the ready-for-pickup email carries the note too", () => {
    const mail = customerReadyForPickup({ kind: "reservation", number: "SPR-9", customerName: "A B", basketTitle: "Basket", components: [], balanceDueCents: 0, pickupLabel: "Sat", testMode: false, link: null, store, shopNote: "See you soon!" } as never);
    expect(mail.text).toContain("See you soon!");
  });
});

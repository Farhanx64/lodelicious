import { describe, expect, it } from "vitest";

import { daysWaiting, emailOutcome, emailWarning, nextStep, parseShipDetails, waitingWords } from "./finish-steps";

describe("the next step (D77)", () => {
  it.each([
    ["awaiting_payment", "preparing", "preparing"],
    ["staff_review", "preparing", "preparing"],
    ["confirmed", "ready", "shipped"],
    ["preparing", "ready", "shipped"],
    ["ready", "completed", "shipped"],
    ["shipped", "completed", "completed"],
    ["completed", undefined, undefined],
    ["canceled", undefined, undefined],
    ["nonsense", undefined, undefined],
  ])("%s: pickup goes to %s, shipping to %s", (status, pickup, ship) => {
    expect(nextStep(status, false)?.to).toBe(pickup);
    expect(nextStep(status, true)?.to).toBe(ship);
  });

  it("uses the shop's words, and only ready and shipped email the customer", () => {
    expect(nextStep("staff_review", false)).toMatchObject({ label: "Looks good, start preparing", email: null });
    expect(nextStep("preparing", false)).toMatchObject({ label: "Ready for pickup", email: "customer_ready" });
    expect(nextStep("ready", false)).toMatchObject({ label: "Picked up, all done", email: null });
    expect(nextStep("preparing", true)).toMatchObject({ label: "Mark shipped", email: "customer_shipped" });
    expect(nextStep("shipped", true)).toMatchObject({ label: "Delivered, all done", email: null });
  });
});

describe("days waiting", () => {
  it("counts calendar days in the shop's time zone", () => {
    // 11:30 PM on October 4 in Plymouth, seen at 8 AM the next morning.
    expect(daysWaiting("2026-10-05T03:30:00Z", new Date("2026-10-05T12:00:00Z"))).toBe(1);
    expect(daysWaiting("2026-10-05T12:00:00Z", new Date("2026-10-05T20:00:00Z"))).toBe(0);
    // Across the end of daylight saving time.
    expect(daysWaiting("2026-10-30T16:00:00Z", new Date("2026-11-02T16:00:00Z"))).toBe(3);
    expect([0, 1, 2].map(waitingWords)).toEqual(["Placed today", "Waiting 1 day", "Waiting 2 days"]);
  });
});

describe("the Mark shipped form", () => {
  it("cleans the tracking number and keeps the note's line breaks", () => {
    expect(parseShipDetails({ carrier: "usps", tracking: " 9400 1000-0000 0000 ", note: " Hi\r\nthere\u0007 " })).toEqual({
      ok: true,
      value: { trackingCarrier: "usps", trackingNumber: "9400100000000000", customerMessage: "Hi\nthere" },
    });
    expect(parseShipDetails({ carrier: "other" })).toEqual({ ok: true, value: { trackingCarrier: "other", trackingNumber: "", customerMessage: "" } });
  });

  it.each([
    [{ tracking: "9400100000" }, /carrier/],
    [{ carrier: "dhl", tracking: "9400100000" }, /carrier/],
    [{ carrier: "ups" }, /tracking number/],
    [{ carrier: "ups", tracking: "--" }, /tracking number/],
    [{ carrier: "ups", tracking: "1Z<script>" }, /doesn't look right/],
    [{ carrier: "ups", tracking: "12345" }, /doesn't look right/],
    [{ carrier: "ups", tracking: "1".repeat(41) }, /doesn't look right/],
    [{ carrier: "ups", tracking: { a: 1 } }, /tracking number/],
    [{ carrier: "ups", tracking: "1Z999AA10123456784", note: "x".repeat(601) }, /600/],
  ])("refuses %j", (raw, error) => {
    expect(parseShipDetails(raw)).toEqual({ ok: false, error: expect.stringMatching(error) });
  });
});

describe("what the card and the result say about emails", () => {
  it("names every email", () => {
    expect(emailWarning("orders", [])).toBe("");
    expect(emailWarning("orders", ["customer"])).toBe("This sends the order confirmation they never got.");
    expect(emailWarning("orders", ["customer_shipped"])).toBe("This sends the customer the shipped email.");
    expect(emailWarning("reservations", ["customer", "customer_ready"])).toBe("This sends the customer the ready-for-pickup email. It also sends the reservation confirmation they never got.");
    expect(emailOutcome("orders", [], [])).toBe("No email was sent.");
    expect(emailOutcome("orders", ["customer"], ["customer_shipped"])).toBe("Sent to the customer: the order confirmation. Not sent: the shipped email. Open the record to check, or call them.");
  });
});

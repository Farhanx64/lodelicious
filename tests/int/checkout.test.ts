/**
 * Milestone 4 end to end against a real Payload instance: bag → order, basket → reservation with
 * deposit, idempotency, immutable snapshots and staff permissions (D35, D36).
 */
import type { Payload } from "payload";
import { beforeAll, describe, expect, it } from "vitest";

import type { Product, User } from "@/payload-types";
import { loadCatalogSeed, seedCatalog } from "@/src/lib/catalog/seed";
import {
  changeBag,
  findByToken,
  loadCheckoutContext,
  newCartToken,
  placeOrder,
  priceBag,
  priceBagForCheckout,
  priceBasket,
  reserveBasket,
  type BasketDraft,
  type CheckoutContext,
} from "@/src/lib/checkout/service";
import { importSourceRecords } from "@/src/lib/source-import";
import { readSourceRows } from "@/src/lib/source-files";

import { getTestPayload } from "./payload-instance";

const FORBIDDEN = /not allowed to perform this action/i;
// Monday 2026-10-05, 10:00 in Plymouth.
const NOW = new Date("2026-10-05T14:00:00Z");
const CONTACT = { name: "Pat Customer", email: "pat@example.test", phone: "(508) 555-0100" };

let payload: Payload;
let ctx: CheckoutContext;
let manager: User;
let fulfillment: User;

async function bySlug(slug: string): Promise<Product> {
  return (await payload.find({ collection: "products", where: { slug: { equals: slug } }, overrideAccess: true, depth: 0 })).docs[0] as Product;
}

async function stock(slug: string, quantity: number) {
  const p = await bySlug(slug);
  await payload.update({ collection: "products", id: p.id, data: { stockState: "known", stockQuantity: quantity }, overrideAccess: true });
  return p;
}

beforeAll(async () => {
  payload = await getTestPayload();
  const make = (email: string, roles: User["roles"]) =>
    payload.create({ collection: "users", data: { email, password: "test-password-123", roles }, overrideAccess: true });
  await make("lody@example.test", ["owner"]);
  manager = await make("faisal@example.test", ["manager"]);
  fulfillment = await make("staff@example.test", ["fulfillment"]);
  await importSourceRecords(payload, readSourceRows());
  const { seed, allergens, assetsDir } = loadCatalogSeed();
  await seedCatalog(payload, seed, allergens, assetsDir);
  ctx = await loadCheckoutContext(payload, { APP_ENV: "test" });
});

describe("tax class seed (D34)", () => {
  it("starts with Clover's 6.25% as the approved default", () => {
    expect(ctx.taxClasses).toEqual([expect.objectContaining({ rateBasisPoints: 625, approved: true })]);
    expect(ctx.defaultTaxClassId).toBe(ctx.taxClasses[0].id);
    expect(ctx.packagingTaxClassId).toBe(ctx.taxClasses[0].id);
  });
});

describe("bag and order (D35)", () => {
  it("only accepts products that can be bought, and clamps to sellable stock", async () => {
    const token = newCartToken();
    const bar = await stock("phillips-smores-bar", 4); // reserve 1 → 3 sellable
    expect(await changeBag(payload, token, { unitId: String(bar.id), quantity: 5, mode: "add" }, ctx)).toEqual({ ok: true });
    const bag = await priceBag(payload, token, ctx);
    expect(bag.payable).toEqual([expect.objectContaining({ title: "Phillips Chocolate S'mores Bar", quantity: 3, unitPriceCents: 425 })]);

    const unknown = await bySlug("teddy-bear"); // stock never counted, and staff said it is tracked (D54)
    await payload.update({ collection: "products", id: unknown.id, data: { alwaysAvailable: "no" }, overrideAccess: true });
    expect(await changeBag(payload, token, { unitId: String(unknown.id), quantity: 1, mode: "add" }, ctx)).toMatchObject({ ok: false });
  });

  it("places a test order with an immutable snapshot, once, and clears the bag", async () => {
    const token = newCartToken();
    const bar = await stock("phillips-dark-chocolate-bar", 10);
    await changeBag(payload, token, { unitId: String(bar.id), quantity: 2, mode: "add" }, ctx);
    const form = { ...CONTACT, pickup: "2026-10-06|11:00", notes: "Gift wrap please" };

    const first = await placeOrder(payload, { cartToken: token, form, now: NOW }, ctx);
    expect(first).toMatchObject({ ok: true, number: expect.stringMatching(/^SP-\d+$/) });
    if (!first.ok) throw new Error(first.error);

    const order = await findByToken(payload, "orders", first.number, first.token);
    expect(order).toMatchObject({
      paymentStatus: "paid",
      // Notes from the customer put a paid order in staff review before packing (A12).
      fulfillmentStatus: "staff_review",
      testMode: true,
      customer: CONTACT,
      pickup: { date: "2026-10-06", start: "11:00", end: "12:00", label: "Tuesday, October 6, 11:00 AM–12:00 PM" },
      totals: { subtotalCents: 850, taxCents: 53, totalCents: 903, taxApproved: true },
    });
    expect(await findByToken(payload, "orders", first.number, "wrong-token")).toBeNull();
    expect((await priceBag(payload, token, ctx)).payable).toEqual([]);

    // A price edit later never changes what was bought.
    await payload.update({ collection: "products", id: bar.id, data: { priceCents: 999 }, overrideAccess: true });
    const again = await findByToken(payload, "orders", first.number, first.token);
    expect((again!.lines as { unitPriceCents: number }[])[0].unitPriceCents).toBe(425);
  });

  it("keeps a gift card on the order without sending it to staff review (D73)", async () => {
    const token = newCartToken();
    const bar = await stock("phillips-milk-chocolate-bar", 10);
    await changeBag(payload, token, { unitId: String(bar.id), quantity: 1, mode: "add" }, ctx);
    const form = { ...CONTACT, pickup: "2026-10-06|11:00", giftTo: "Mom", giftFrom: " Sam\u0007 ", giftMessage: "Happy birthday!\nLove you" };
    const placed = await placeOrder(payload, { cartToken: token, form, now: NOW }, ctx);
    if (!placed.ok) throw new Error(placed.error);
    const order = await findByToken(payload, "orders", placed.number, placed.token);
    expect(order).toMatchObject({ fulfillmentStatus: "preparing", giftCard: { to: "Mom", from: "Sam", message: "Happy birthday!\nLove you" } });

    const token2 = newCartToken();
    await changeBag(payload, token2, { unitId: String(bar.id), quantity: 1, mode: "add" }, ctx);
    expect(await placeOrder(payload, { cartToken: token2, form: { ...form, giftMessage: "x".repeat(251) }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/250/) });
  });

  it("treats a double submit as one order", async () => {
    const token = newCartToken();
    const bar = await stock("phillips-milk-chocolate-bar", 10);
    await changeBag(payload, token, { unitId: String(bar.id), quantity: 1, mode: "add" }, ctx);
    const form = { ...CONTACT, pickup: "2026-10-06|12:00" };
    const [a, b] = await Promise.all([placeOrder(payload, { cartToken: token, form, now: NOW }, ctx), placeOrder(payload, { cartToken: token, form, now: NOW }, ctx)]);
    expect(a).toEqual(b);
    const { totalDocs } = await payload.count({ collection: "orders", where: { "customer.email": { equals: CONTACT.email }, "pickup.start": { equals: "12:00" } }, overrideAccess: true });
    expect(totalDocs).toBe(1);
  });

  it("refuses bad pickup times and contact details", async () => {
    const token = newCartToken();
    const bar = await stock("phillips-smores-bar", 10);
    await changeBag(payload, token, { unitId: String(bar.id), quantity: 1, mode: "add" }, ctx);
    expect(await placeOrder(payload, { cartToken: token, form: { ...CONTACT, pickup: "2026-10-05|15:00" }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/pickup time/) });
    expect(await placeOrder(payload, { cartToken: token, form: { ...CONTACT, email: "nope", pickup: "2026-10-06|11:00" }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/email/) });
  });

  it("can't place orders without a payment provider (production)", async () => {
    const live = await loadCheckoutContext(payload, { APP_ENV: "production" });
    expect(await placeOrder(payload, { cartToken: newCartToken(), form: CONTACT, now: NOW }, live)).toMatchObject({ ok: false, error: expect.stringMatching(/coming soon/) });
  });
});

describe("basket reservations (D36)", () => {
  let draft: BasketDraft;

  beforeAll(async () => {
    // Count stock on every basket-eligible product so a small basket can be completed.
    const eligible = await payload.find({ collection: "products", where: { basketEligible: { equals: true } }, limit: 100, depth: 0, overrideAccess: true });
    for (const p of eligible.docs) {
      await payload.update({ collection: "products", id: p.id, data: { stockState: "known", stockQuantity: 10, variants: (p.variants ?? []).map((v) => ({ ...v, stockState: "known" as const, stockQuantity: 10 })) }, overrideAccess: true });
    }
    const sweet = (premium: boolean) =>
      payload.find({ collection: "products", where: { and: [{ basketEligible: { equals: true } }, { _status: { equals: "published" } }, { priceApproved: { equals: true } }, { premium: { equals: premium } }, { exclusiveTo: { exists: false } }, { giftTypes: { contains: "sweet" } }] }, limit: 20, depth: 0, overrideAccess: true });
    // A small basket: 6 items, at most 1 premium (Phillips) — the catalog has 5 plain sweet items today.
    const picks = [...(await sweet(false)).docs.slice(0, 5), ...(await sweet(true)).docs.slice(0, 1)];
    expect(picks).toHaveLength(6);
    draft = {
      request: { kind: "custom", size: "small", giftType: "sweet", budgetCents: null, selections: picks.map((p) => ({ productId: p.variants?.length ? `${p.id}:${p.variants[0].key}` : String(p.id), quantity: 1 })) },
      message: "Happy birthday, Sam!",
      requests: "",
    };
  });

  it("takes the percentage deposit, records the balance, and writes assembly instructions", async () => {
    const result = await reserveBasket(payload, { draft, form: { ...CONTACT, pickup: "2026-10-08|11:00", payment: "deposit" }, now: NOW }, ctx);
    expect(result).toMatchObject({ ok: true, number: expect.stringMatching(/^SPR-\d+$/) });
    if (!result.ok) throw new Error(result.error);
    const r = await findByToken(payload, "reservations", result.number, result.token);
    expect(r).toMatchObject({ paymentStatus: "deposit_paid", reservationStatus: "confirmed", testMode: true });
    expect(r!.depositCents).toBe(Math.floor((r!.totalCents * 2500 + 5000) / 10000));
    expect(r!.amountPaidCents + r!.balanceDueCents).toBe(r!.totalCents);
    expect(r!.assembly).toMatch(/^Sweet basket — Small — 12" basket\n• 1 × /);
    expect(r!.assembly).toContain('Gift message: "Happy birthday, Sam!"');
  });

  it("uses a flat deposit, allows paying in full, and sends requests to staff review", async () => {
    await payload.updateGlobal({ slug: "checkout-settings", data: { depositType: "flat", depositFlatCents: 2000 }, user: manager, overrideAccess: false });
    const flat = await loadCheckoutContext(payload, { APP_ENV: "test" });
    const deposit = await reserveBasket(payload, { draft, form: { ...CONTACT, pickup: "2026-10-08|12:00", payment: "deposit" }, now: NOW }, flat);
    if (!deposit.ok) throw new Error(deposit.error);
    expect(await findByToken(payload, "reservations", deposit.number, deposit.token)).toMatchObject({ amountPaidCents: 2000 });

    const full = await reserveBasket(payload, { draft: { ...draft, requests: "No nuts please" }, form: { ...CONTACT, pickup: "2026-10-08|13:00", payment: "full" }, now: NOW }, flat);
    if (!full.ok) throw new Error(full.error);
    const r = await findByToken(payload, "reservations", full.number, full.token);
    expect(r).toMatchObject({ paymentStatus: "paid_in_full", balanceDueCents: 0, reservationStatus: "staff_review" });
    expect(r!.amountPaidCents).toBe(r!.totalCents);

    await payload.updateGlobal({ slug: "checkout-settings", data: { allowPayInFull: false }, overrideAccess: true });
    const noFull = await loadCheckoutContext(payload, { APP_ENV: "test" });
    expect(await reserveBasket(payload, { draft, form: { ...CONTACT, pickup: "2026-10-08|14:00", payment: "full" }, now: NOW }, noFull)).toMatchObject({ ok: false });
  });

  it("refuses an incomplete basket and pickups inside the 48-hour notice", async () => {
    const short = { ...draft, request: { ...draft.request, selections: draft.request.selections.slice(0, 2) } };
    expect(await reserveBasket(payload, { draft: short, form: { ...CONTACT, pickup: "2026-10-08|11:00" }, now: NOW }, ctx)).toMatchObject({ ok: false });
    expect(await reserveBasket(payload, { draft, form: { ...CONTACT, pickup: "2026-10-06|15:00" }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/pickup time/) });
  });
});

describe("shipping (D54)", () => {
  const ADDRESS = { shipLine1: "1 Main St", shipCity: "Boston", shipState: "MA", shipZip: "02108" };
  let draft: BasketDraft;

  async function shippable(slug: string, quantity = 10, patch: Partial<Product> = {}) {
    const p = await stock(slug, quantity);
    return payload.update({ collection: "products", id: p.id, data: { shippable: true, perishable: false, ...patch }, overrideAccess: true }) as Promise<Product>;
  }

  beforeAll(async () => {
    const eligible = await payload.find({ collection: "products", where: { basketEligible: { equals: true } }, limit: 100, depth: 0, overrideAccess: true });
    for (const p of eligible.docs) await payload.update({ collection: "products", id: p.id, data: { shippable: true, perishable: false }, overrideAccess: true });
    const sweet = (premium: boolean) =>
      payload.find({ collection: "products", where: { and: [{ basketEligible: { equals: true } }, { _status: { equals: "published" } }, { priceApproved: { equals: true } }, { premium: { equals: premium } }, { exclusiveTo: { exists: false } }, { giftTypes: { contains: "sweet" } }] }, limit: 20, depth: 0, overrideAccess: true });
    const picks = [...(await sweet(false)).docs.slice(0, 5), ...(await sweet(true)).docs.slice(0, 1)];
    draft = {
      request: { kind: "custom", size: "small", giftType: "sweet", budgetCents: null, selections: picks.map((p) => ({ productId: p.variants?.length ? `${p.id}:${p.variants[0].key}` : String(p.id), quantity: 1 })) },
      message: "For Sam",
      requests: "",
    };
  });

  it("ships a bag of regular products for the flat $8.95, once, with the address on the order and no pickup time", async () => {
    const a = await shippable("phillips-dark-chocolate-bar");
    const b = await shippable("phillips-milk-chocolate-bar");
    const token = newCartToken();
    await changeBag(payload, token, { unitId: String(a.id), quantity: 2, mode: "add" }, ctx);
    await changeBag(payload, token, { unitId: String(b.id), quantity: 1, mode: "add" }, ctx);
    const { bag, shipping } = await priceBagForCheckout(payload, token, ctx);
    expect(shipping).toMatchObject({ available: true, cents: 895 });

    const result = await placeOrder(payload, { cartToken: token, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, ctx);
    if (!result.ok) throw new Error(result.error);
    const order = await findByToken(payload, "orders", result.number, result.token);
    expect(order).toMatchObject({
      paymentStatus: "paid",
      fulfillmentStatus: "preparing",
      fulfillment: { method: "ship", shippingCents: 895, shipTo: { name: CONTACT.name, line1: "1 Main St", city: "Boston", state: "MA", zip: "02108" } },
      pickup: { date: "2026-10-05", label: "Ships by mail (no pickup)" },
      totals: { subtotalCents: bag.subtotalCents, taxCents: bag.taxCents, shippingCents: 895, totalCents: bag.totalCents + 895 },
    });
  });

  it("charges a mixed bag only the highest single rate: a large gift basket's $20, not $8.95 + $20", async () => {
    const bar = await shippable("phillips-smores-bar");
    const large = await shippable("large-gift-basket", 5, { channel: "online", priceApproved: true, priceCents: 7500 });
    const small = await shippable("small-gift-basket", 5, { channel: "online", priceApproved: true, priceCents: 4500 });
    const token = newCartToken();
    for (const p of [bar, small, large]) expect(await changeBag(payload, token, { unitId: String(p.id), quantity: 1, mode: "add" }, ctx)).toEqual({ ok: true });
    expect((await priceBagForCheckout(payload, token, ctx)).shipping).toMatchObject({ available: true, cents: 2000 });

    const result = await placeOrder(payload, { cartToken: token, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, ctx);
    if (!result.ok) throw new Error(result.error);
    expect((await findByToken(payload, "orders", result.number, result.token))?.totals).toMatchObject({ shippingCents: 2000 });
  });

  it("keeps a bag with anything perishable or not shippable to pickup, and pickup stays free", async () => {
    const bar = await shippable("phillips-smores-bar");
    const truffle = await shippable("phillips-dark-chocolate-bar", 10, { perishable: true });
    const token = newCartToken();
    await changeBag(payload, token, { unitId: String(bar.id), quantity: 1, mode: "add" }, ctx);
    await changeBag(payload, token, { unitId: String(truffle.id), quantity: 1, mode: "add" }, ctx);
    expect((await priceBagForCheckout(payload, token, ctx)).shipping).toMatchObject({ available: false, reason: "not_shippable", blockers: [truffle.title] });
    expect(await placeOrder(payload, { cartToken: token, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/can't be shipped.*choose pickup/) });

    const pickup = await placeOrder(payload, { cartToken: token, form: { ...CONTACT, pickup: "2026-10-06|15:00" }, now: NOW }, ctx);
    if (!pickup.ok) throw new Error(pickup.error);
    expect(await findByToken(payload, "orders", pickup.number, pickup.token)).toMatchObject({ fulfillment: { method: "pickup", shippingCents: 0 }, totals: { shippingCents: 0 } });
    await payload.update({ collection: "products", id: truffle.id, data: { perishable: false }, overrideAccess: true });
  });

  it("refuses a shipping order with a bad address, and follows the admin's rates and switch", async () => {
    const bar = await shippable("phillips-smores-bar");
    const token = newCartToken();
    await changeBag(payload, token, { unitId: String(bar.id), quantity: 1, mode: "add" }, ctx);
    expect(await placeOrder(payload, { cartToken: token, form: { ...CONTACT, method: "ship", ...ADDRESS, shipZip: "123" }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/ZIP/) });

    await payload.updateGlobal({ slug: "shipping-settings", data: { flatRateCents: 1095 }, user: manager, overrideAccess: false });
    expect((await priceBagForCheckout(payload, token, await loadCheckoutContext(payload, { APP_ENV: "test" }))).shipping).toMatchObject({ available: true, cents: 1095 });
    await payload.updateGlobal({ slug: "shipping-settings", data: { shippingEnabled: false }, overrideAccess: true });
    expect((await priceBagForCheckout(payload, token, await loadCheckoutContext(payload, { APP_ENV: "test" }))).shipping).toMatchObject({ available: false, reason: "disabled" });
    await payload.updateGlobal({ slug: "shipping-settings", data: { shippingEnabled: true, flatRateCents: 895 }, overrideAccess: true });
    // Only owner and manager may change shipping rates.
    await expect(payload.updateGlobal({ slug: "shipping-settings", data: { flatRateCents: 1 }, user: fulfillment, overrideAccess: false })).rejects.toThrow(FORBIDDEN);
  });

  it("ships a Build a Basket basket at its size's rate, paid in full up front", async () => {
    await payload.updateGlobal({ slug: "checkout-settings", data: { depositType: "percent", allowPayInFull: true }, overrideAccess: true });
    const fresh = await loadCheckoutContext(payload, { APP_ENV: "test" });
    const priced = await priceBasket(payload, draft, fresh, { now: NOW });
    if (!priced.ok) throw new Error(priced.error);
    expect(priced.shipping).toMatchObject({ available: true, cents: 1000 }); // small basket

    const result = await reserveBasket(payload, { draft, form: { ...CONTACT, method: "ship", payment: "deposit", ...ADDRESS }, now: NOW }, fresh);
    if (!result.ok) throw new Error(result.error);
    const r = await findByToken(payload, "reservations", result.number, result.token);
    expect(r).toMatchObject({
      paymentStatus: "paid_in_full",
      fulfillment: { method: "ship", shippingCents: 1000, shipTo: { city: "Boston" } },
      totalCents: priced.totalCents + 1000,
      amountPaidCents: priced.totalCents + 1000,
      balanceDueCents: 0,
    });
  });

  it("keeps a basket to pickup when anything in it can't ship", async () => {
    const first = draft.request.selections[0].productId.split(":")[0];
    await payload.update({ collection: "products", id: Number(first), data: { perishable: true }, overrideAccess: true });
    const priced = await priceBasket(payload, draft, ctx, { now: NOW });
    if (!priced.ok) throw new Error(priced.error);
    expect(priced.shipping).toMatchObject({ available: false, reason: "not_shippable" });
    expect(await reserveBasket(payload, { draft, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, ctx)).toMatchObject({ ok: false, error: expect.stringMatching(/choose pickup/) });
    await payload.update({ collection: "products", id: Number(first), data: { perishable: false }, overrideAccess: true });
  });
});

describe("shipping boxes by weight (D60)", () => {
  const ADDRESS = { shipLine1: "1 Main St", shipCity: "Boston", shipState: "MA", shipZip: "02108" };
  const fresh = () => loadCheckoutContext(payload, { APP_ENV: "test" });

  async function weighed(slug: string, shippingWeightLbs: number | null) {
    const p = await stock(slug, 10);
    return payload.update({ collection: "products", id: p.id, data: { shippable: true, perishable: false, shippingWeightLbs }, overrideAccess: true }) as Promise<Product>;
  }

  it("keeps Lody's four boxes on the Shipping settings, with charging by box off, after staff save other fields", async () => {
    await payload.updateGlobal({ slug: "shipping-settings", data: { flatRateCents: 895 }, user: manager, overrideAccess: false });
    const saved = await payload.findGlobal({ slug: "shipping-settings", overrideAccess: true });
    expect(saved.chargeByBox).toBe(false);
    expect((saved.boxes ?? []).map((b) => [b.name, b.maxWeightLbs, b.priceCents])).toEqual([
      ["Small box", 3, 1000],
      ["Medium box", 4, 1500],
      ["Large box", 6, 2000],
      ["Extra large box", 7, 2500],
    ]);
    expect((await fresh()).shipping.boxes.map((b) => b.name)).toEqual(["Small box", "Medium box", "Large box", "Extra large box"]);
  });

  it("puts the box to pack on a shipped order; the price only changes once Charge by box is ticked", async () => {
    const dark = await weighed("phillips-dark-chocolate-bar", 0.75);
    const milk = await weighed("phillips-milk-chocolate-bar", 1.5);
    const token = newCartToken();
    await changeBag(payload, token, { unitId: String(dark.id), quantity: 2, mode: "add" }, ctx);
    await changeBag(payload, token, { unitId: String(milk.id), quantity: 1, mode: "add" }, ctx);

    // Off (the default): the D54 flat rate, and staff still see the box.
    expect((await priceBagForCheckout(payload, token, await fresh())).shipping).toMatchObject({ cents: 895, chargedBy: "rules", packing: { box: { name: "Small box" }, weightLbs: 3 } });

    await payload.updateGlobal({ slug: "shipping-settings", data: { chargeByBox: true }, user: manager, overrideAccess: false });
    const on = await fresh();
    expect((await priceBagForCheckout(payload, token, on)).shipping).toMatchObject({ cents: 1000, chargedBy: "box" });
    const result = await placeOrder(payload, { cartToken: token, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, on);
    if (!result.ok) throw new Error(result.error);
    expect(await findByToken(payload, "orders", result.number, result.token)).toMatchObject({
      fulfillment: { method: "ship", shippingCents: 1000, box: "Small box, 14 × 9 × 14 in", weightLbs: 3 },
      totals: { shippingCents: 1000 },
    });
  });

  it("falls back to today's rules when an item has no weight or the order is heavier than the largest box", async () => {
    const dark = await weighed("phillips-dark-chocolate-bar", 0.75);
    const bare = await weighed("phillips-smores-bar", null);
    const token = newCartToken();
    await changeBag(payload, token, { unitId: String(dark.id), quantity: 1, mode: "add" }, ctx);
    await changeBag(payload, token, { unitId: String(bare.id), quantity: 1, mode: "add" }, ctx);
    const on = await fresh();
    expect(on.shipping.chargeByBox).toBe(true);
    expect((await priceBagForCheckout(payload, token, on)).shipping).toMatchObject({ cents: 895, chargedBy: "rules", packing: { box: null, reason: "missing_weight", missing: [bare.title] } });
    const result = await placeOrder(payload, { cartToken: token, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, on);
    if (!result.ok) throw new Error(result.error);
    expect((await findByToken(payload, "orders", result.number, result.token))?.fulfillment).toMatchObject({ shippingCents: 895, box: `Choose a box by hand: no shipping weight for ${bare.title}`, weightLbs: null });

    const heavy = newCartToken();
    const brick = await weighed("phillips-milk-chocolate-bar", 4);
    await changeBag(payload, heavy, { unitId: String(brick.id), quantity: 2, mode: "add" }, ctx);
    expect((await priceBagForCheckout(payload, heavy, on)).shipping).toMatchObject({ cents: 895, chargedBy: "rules", packing: { reason: "too_heavy", weightLbs: 8 } });
  });

  it("weighs a Build a Basket with its empty basket, and falls back to the basket rate until that is weighed", async () => {
    const eligible = await payload.find({ collection: "products", where: { basketEligible: { equals: true } }, limit: 200, depth: 0, overrideAccess: true });
    for (const p of eligible.docs) await payload.update({ collection: "products", id: p.id, data: { shippable: true, perishable: false, shippingWeightLbs: 0.25 }, overrideAccess: true });
    const picks = (await payload.find({ collection: "products", where: { and: [{ basketEligible: { equals: true } }, { _status: { equals: "published" } }, { priceApproved: { equals: true } }, { premium: { equals: false } }, { exclusiveTo: { exists: false } }, { giftTypes: { contains: "sweet" } }] }, limit: 20, depth: 0, overrideAccess: true })).docs.slice(0, 5);
    const premium = (await payload.find({ collection: "products", where: { and: [{ basketEligible: { equals: true } }, { _status: { equals: "published" } }, { priceApproved: { equals: true } }, { premium: { equals: true } }, { exclusiveTo: { exists: false } }, { giftTypes: { contains: "sweet" } }] }, limit: 1, depth: 0, overrideAccess: true })).docs;
    const basketDraft: BasketDraft = {
      request: { kind: "custom", size: "small", giftType: "sweet", budgetCents: null, selections: [...picks, ...premium].map((p) => ({ productId: p.variants?.length ? `${p.id}:${p.variants[0].key}` : String(p.id), quantity: 1 })) },
      message: "",
      requests: "",
    };
    const on = await fresh();
    const unweighed = await priceBasket(payload, basketDraft, on, { now: NOW });
    if (!unweighed.ok) throw new Error(unweighed.error);
    expect(unweighed.shipping).toMatchObject({ cents: 1000, chargedBy: "rules", packing: { reason: "missing_weight", missing: ["Basket & packaging"] } });

    const gift = await payload.findGlobal({ slug: "gift-builder-settings", overrideAccess: true });
    await payload.updateGlobal({ slug: "gift-builder-settings", data: { sizes: (gift.sizes ?? []).map((s) => (s.code === "small" ? { ...s, shippingWeightLbs: 2.5 } : s)) }, overrideAccess: true });
    const boxed = await priceBasket(payload, basketDraft, on, { now: NOW });
    if (!boxed.ok) throw new Error(boxed.error);
    // 6 items × 0.25 lb + 2.5 lb basket = 4 lb: the Medium box.
    expect(boxed.shipping).toMatchObject({ cents: 1500, chargedBy: "box", packing: { box: { name: "Medium box" }, weightLbs: 4 } });
    const result = await reserveBasket(payload, { draft: basketDraft, form: { ...CONTACT, method: "ship", ...ADDRESS }, now: NOW }, on);
    if (!result.ok) throw new Error(result.error);
    expect((await findByToken(payload, "reservations", result.number, result.token))?.fulfillment).toMatchObject({ shippingCents: 1500, box: "Medium box, 16 × 10 × 16 in", weightLbs: 4 });

    await payload.updateGlobal({ slug: "shipping-settings", data: { chargeByBox: false }, overrideAccess: true });
  });
});

describe("staff permissions (OPS 01–02)", () => {
  it("hides orders, reservations and bags from the public", async () => {
    for (const collection of ["orders", "reservations", "carts"] as const) {
      await expect(payload.find({ collection, overrideAccess: false })).rejects.toThrow(FORBIDDEN);
    }
  });

  it("lets fulfillment staff move an order along but not touch payment or the snapshot", async () => {
    const order = (await payload.find({ collection: "orders", limit: 1, overrideAccess: true })).docs[0];
    const moved = await payload.update({ collection: "orders", id: order.id, data: { fulfillmentStatus: "ready", paymentStatus: "refunded", totals: { ...order.totals, totalCents: 1 } }, user: fulfillment, overrideAccess: false });
    expect(moved).toMatchObject({ fulfillmentStatus: "ready", paymentStatus: order.paymentStatus, totals: { totalCents: order.totals.totalCents } });

    const refunded = await payload.update({ collection: "orders", id: order.id, data: { paymentStatus: "refunded" }, user: manager, overrideAccess: false });
    expect(refunded.paymentStatus).toBe("refunded");
    const audit = await payload.find({ collection: "audit-log", where: { and: [{ target: { equals: "orders" } }, { targetId: { equals: String(order.id) } }] }, overrideAccess: true });
    expect(audit.docs.flatMap((d) => d.changes as { field: string }[]).map((c) => c.field)).toEqual(expect.arrayContaining(["fulfillmentStatus", "paymentStatus"]));
  });
});

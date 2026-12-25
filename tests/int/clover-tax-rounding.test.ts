/**
 * Orders and basket reservations through the real services against a Clover that works its total out
 * itself, rounding tax once per rate (D76). A cent of difference and the payment is refused, so
 * "paid" here means the page, the record, the charge and Clover all agree. No network.
 */
import type { Payload } from "payload";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Order, Product, Reservation } from "@/payload-types";
import { changeBag, findByToken, loadCheckoutContext, newCartToken, placeOrder, priceBagForCheckout, priceBasket, reserveBasket, type BasketDraft, type CheckoutContext } from "@/src/lib/checkout/service";
import { paymentPlan } from "@/src/lib/checkout/deposit";
import { newSubmission } from "@/src/lib/checkout/submission";
import { bagTaxViews, basketTaxViews } from "@/src/lib/checkout/tax-views";
import { CloverPaymentProvider, cloverConfigFrom } from "@/src/lib/payments/clover";
import { cardDeclined, createdOrder, FAKE_CLOVER_ENV, fakeClover, scriptedFetch } from "@/src/lib/payments/clover-fixtures";
import { entryKey, postEntry } from "@/src/lib/rewards/ledger";
import { joinMember, loadRewardsConfig } from "@/src/lib/rewards/members";

import { FORM, makeProduct, NOW, setupWorld, type World } from "./inventory-fixtures";

let w: World;
let payload: Payload;
let ctx: CheckoutContext;
let memberId: number;
let clover: ReturnType<typeof fakeClover>;
let exempt: number;
let meals: number;
const CARD = "clv_1TSTfixturetoken";
const SHIP = { method: "ship", shipLine1: "9 Ocean Ave", shipCity: "Plymouth", shipState: "MA", shipZip: "02360" };

type Item = { cents: number; taxClass?: number };
const items = (...cents: number[]): Item[] => cents.map((c) => ({ cents: c }));
const sum = (n: readonly number[]) => n.reduce((a, b) => a + b, 0);

let slot = 0;
const pickup = () => `2026-10-${String(6 + Math.floor(slot / 7)).padStart(2, "0")}|${String(11 + (slot++ % 7)).padStart(2, "0")}:00`;

async function product(item: Item, basketEligible = false): Promise<Product> {
  const p = await makeProduct(w, { stock: 50, priceCents: item.cents, basketEligible });
  return (await payload.update({
    collection: "products",
    id: p.id,
    data: { shippable: true, ...(item.taxClass ? { taxClass: item.taxClass } : {}), ...(basketEligible ? { giftTypes: ["sweet"] } : {}) },
    overrideAccess: true,
  })) as Product;
}

const withProvider = (): CheckoutContext => {
  clover = fakeClover();
  return { ...ctx, provider: new CloverPaymentProvider(cloverConfigFrom(FAKE_CLOVER_ENV), { fetch: clover.fetch }), chargeTimeoutMs: 5_000 };
};

/** Buys the items the way the checkout page does: the page's wallet amount is the total the form agrees to. */
async function buy(list: Item[], opts: { ship?: boolean; reward?: boolean } = {}): Promise<Order> {
  const live = withProvider();
  const token = newCartToken();
  for (const item of list) {
    const added = await changeBag(payload, token, { unitId: String((await product(item)).id), quantity: 1, mode: "add" }, live, NOW);
    if (!added.ok) throw new Error(added.error);
  }
  const { bag } = await priceBagForCheckout(payload, token, live, NOW);
  const option = ctx.rewards.config.options[0];
  const shippingCents = opts.ship ? 895 : 0;
  const view = bagTaxViews(bag, { method: opts.ship ? "ship" : "pickup", shippingCents, rules: live.shipTaxRules, rewards: [option] })[0];
  const shown = opts.reward ? view.wallet.byChoice!.cents[option.id] : view.wallet.cents;
  if (!opts.reward) expect(shown).toBe(bag.totalCents + shippingCents);
  const form = { ...FORM, ...(opts.ship ? SHIP : { pickup: pickup() }), ...(opts.reward ? { reward: option.id } : {}), cardToken: CARD, expectedCents: String(shown) };
  const result = await placeOrder(payload, { cartToken: token, form, submission: newSubmission("order"), memberId: opts.reward ? memberId : null, now: NOW }, live);
  if (!result.ok) throw new Error(result.error);
  const order = (await findByToken(payload, "orders", result.number, result.token)) as Order;
  expect(order.paymentStatus).toBe("paid");
  expect(order.totals.totalCents).toBe(shown);
  expect([...clover.orders.values()]).toEqual([shown]);
  expect(sum((order.lines as { taxCents: number }[]).map((l) => l.taxCents))).toBe(order.totals.taxCents);
  return order;
}

beforeAll(async () => {
  w = await setupWorld();
  payload = w.payload;
  const taxClass = async (name: string, rateBasisPoints: number) => (await payload.create({ collection: "tax-classes", data: { name, rateBasisPoints, approved: true }, overrideAccess: true })).id;
  exempt = await taxClass("Exempt", 0);
  meals = await taxClass("Meals", 700);
  await payload.updateGlobal({ slug: "rewards-settings", data: { enabled: true, pointsPerDollar: 1, welcomePoints: 0, rewards: [{ pointsRequired: 100, discountCents: 500 }], terms: "Points have no cash value." }, user: w.manager, overrideAccess: false });
  await payload.updateGlobal({ slug: "rewards-settings", data: { approved: true }, user: w.owner, overrideAccess: false });
  // Small baskets of up to 40 items, to go past Clover's 25-item limit.
  const gifts = await payload.findGlobal({ slug: "gift-builder-settings", overrideAccess: true });
  await payload.updateGlobal({ slug: "gift-builder-settings", data: { sizes: gifts.sizes!.map((s) => (s.code === "small" ? { ...s, maxItems: 40 } : s)) }, overrideAccess: true });
  ctx = await loadCheckoutContext(payload, { APP_ENV: "test" });
  const joined = await joinMember(payload, { name: "Mo Member", email: "mo@example.test", password: "Sweet-Treats-2026", agree: "yes" }, await loadRewardsConfig(payload), NOW);
  if (!joined.ok) throw new Error(joined.error);
  memberId = joined.member.id;
  await postEntry(payload, { memberId, kind: "adjust", points: 1000, key: entryKey.adjust(`rounding-${memberId}`), note: "test" });
});

afterEach(() => vi.restoreAllMocks());

describe("shop orders Clover accepts to the cent", () => {
  // [taxable subtotal, tax, line split]: the first two were paid before, the other four were refused.
  it.each<[number, number, number[]]>([
    [3140, 196, [1095, 2045]],
    [2498, 156, [999, 1499]],
    [3515, 220, [375, 295, 2095, 750]],
    [2094, 131, [1095, 999]],
    [1874, 117, [500, 999, 375]],
    [2190, 137, [1095, 1095]],
  ])("taxable subtotal %i: pickup and shipped", async (subtotalCents, taxCents, split) => {
    expect((await buy(items(...split))).totals).toMatchObject({ subtotalCents, taxCents, totalCents: subtotalCents + taxCents });
    expect((await buy(items(...split), { ship: true })).totals).toMatchObject({ subtotalCents, taxCents, shippingCents: 895, totalCents: subtotalCents + taxCents + 895 });
  });

  it("a reward: tax is rounded once on what is left after the discount", async () => {
    for (const split of [[1095, 1095], [500, 999, 375], [375, 295, 2095, 750]]) {
      const order = await buy(items(...split), { reward: true });
      const taxable = sum(split) - 500;
      expect(order.totals).toMatchObject({ discountCents: 500, taxCents: Math.floor((taxable * 625 + 5000) / 10000) });
    }
  });

  it("exempt lines and mixed rates", async () => {
    const order = await buy([...items(1095, 1095), { cents: 999, taxClass: exempt }, { cents: 1095, taxClass: meals }, { cents: 1095, taxClass: meals }]);
    expect(order.totals.taxCents).toBe(137 + 153);
    expect((order.lines as { taxCents: number }[]).map((l) => l.taxCents)).toEqual([69, 68, 0, 77, 76]);
  });

  it("a taxable line too small to get a cent of its own still counts", async () => {
    expect((await buy(items(1095, 5, 7))).totals.taxCents).toBe(69);
  });
});

describe("basket reservations Clover accepts to the cent", () => {
  async function reserve(list: Item[], form: Record<string, string>): Promise<Reservation> {
    const live = withProvider();
    const selections = [];
    for (const item of list) selections.push({ productId: String((await product(item, true)).id), quantity: 1 });
    const draft: BasketDraft = { request: { kind: "custom", size: "small", giftType: "sweet", budgetCents: null, selections }, message: "", requests: "" };
    const priced = await priceBasket(payload, draft, live, { now: NOW });
    if (!priced.ok) throw new Error(priced.error);
    const ship = form.method === "ship";
    const shippingCents = ship && priced.shipping.available ? priced.shipping.cents : 0;
    const view = basketTaxViews(priced, { method: ship ? "ship" : "pickup", shippingCents, rules: live.shipTaxRules, deposit: paymentPlan(priced.totalCents, live.deposit, false), allowPayInFull: true })[0];
    const result = await reserveBasket(payload, { draft, form: { ...FORM, ...form, cardToken: CARD, expectedCents: String(view.wallet.cents) }, submission: newSubmission("reservation"), now: NOW }, live);
    if (!result.ok) throw new Error(result.error);
    const r = (await findByToken(payload, "reservations", result.number, result.token)) as Reservation;
    expect(r).toMatchObject({ taxCents: view.basket.taxCents, totalCents: view.grandTotal, amountPaidCents: view.wallet.cents });
    expect([...clover.orders.values()]).toEqual([view.grandTotal]);
    return r;
  }

  // Contents plus $19.95 packaging. The first was paid before, the second was refused.
  it.each<[number, number, number[]]>([
    [15950, 997, [1995, 2095, 895, 1295, 2095, 999, 1295, 3286]],
    [12139, 759, [1495, 1495, 795, 1095, 1495, 999, 2770]],
  ])("taxable subtotal %i: deposit at pickup, and shipped in full", async (subtotal, taxCents, split) => {
    expect(await reserve(items(...split), { pickup: `2026-10-08|${subtotal === 15950 ? 11 : 12}:00`, payment: "deposit" })).toMatchObject({ taxCents, totalCents: subtotal + taxCents, paymentStatus: "deposit_paid" });
    expect(await reserve(items(...split), SHIP)).toMatchObject({ taxCents, paymentStatus: "paid_in_full" });
  });

  it("more than 24 lines, with exempt items and mixed rates among the folded ones", async () => {
    const list = Array.from({ length: 30 }, (_, i): Item => ({ cents: 395 + i * 7, ...(i % 5 === 1 ? { taxClass: exempt } : i % 5 === 3 ? { taxClass: meals } : {}) }));
    expect((await reserve(list, SHIP)).paymentStatus).toBe("paid_in_full");
    expect((clover.calls[0].body as { items: unknown[] }).items).toHaveLength(25);
  });
});

describe("a failed payment", () => {
  it("logs one line with our record number and Clover's reason, and no customer details", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const token = newCartToken();
    await changeBag(payload, token, { unitId: String((await product({ cents: 1000 })).id), quantity: 1, mode: "add" }, ctx, NOW);
    const { fetch } = scriptedFetch({ status: 200, body: createdOrder(1063, "ORDDECLINED") }, { status: 402, body: cardDeclined });
    const live = { ...ctx, provider: new CloverPaymentProvider(cloverConfigFrom(FAKE_CLOVER_ENV), { fetch }) };
    expect(await placeOrder(payload, { cartToken: token, form: { ...FORM, pickup: pickup(), cardToken: CARD }, now: NOW }, live)).toMatchObject({ ok: false });
    const { docs } = await payload.find({ collection: "orders", where: { "payment.providerOrderId": { equals: "ORDDECLINED" } }, overrideAccess: true });
    expect(spy.mock.calls).toEqual([[`[payment] ${docs[0].number}: Clover declined the payment (402 card_error card_declined); nothing was charged`]]);
  });
});

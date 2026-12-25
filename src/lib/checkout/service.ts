/**
 * Checkout services (D35, D36, D40): bag storage, order placement and basket reservations. Framework
 * free (takes the Payload instance, the cart token and "now"), so integration tests drive the
 * exact code the server actions run. Every price, tax, slot and rule is re-read here; nothing
 * from the browser is trusted beyond ids, quantities and contact details.
 *
 * Payment and status (D42): a record starts as "awaiting payment" and moves on only when the charge
 * is paid. Each charge attempt has its own provider idempotency key (record key + attempt number);
 * a provider error or timeout leaves the payment "unknown" for staff to reconcile and is never
 * retried automatically, so nobody is charged twice. A shop order with notes, or a reservation with
 * requests, goes to staff review once paid (A12).
 *
 * Stock (D40): placing an order or reserving a basket first holds every component for the customer
 * (all or nothing, expiring), then creates the record and charges. A paid result turns the holds
 * into sale movements, each component exactly once; a failed charge or an error releases them. If
 * the stock can't be taken after a successful payment, the paid record is kept and flagged for
 * staff, and nobody is charged again.
 */
import { parseGiftCard } from "./gift-card";
import crypto from "node:crypto";

import type { Payload } from "payload";

import type { Category, CheckoutSetting, Order, Product, Reservation, ShippingSetting } from "@/payload-types";

import { loadBuilderCatalogFrom } from "../catalog/builder-catalog";
import { GIFT_BASKET_CATEGORY } from "../catalog/gift-baskets";
import { previewStockEnabled } from "../catalog/preview";
import { catalogOf, resolveBasketSize, validateGift } from "../gifts";
import type { GiftRequest, Selection } from "../gifts/types";
import { query } from "../inventory/db";
import { holdStock, readUnit, releaseHolds } from "../inventory/ledger";
import { bagOwner, basketOwner, serializePlan } from "../inventory/records";
import { settleStock } from "../inventory/settle";
import type { PlanLine } from "../inventory/types";
import { bomOf, planFor } from "../inventory/units";
import { applyInventoryView, loadInventoryConfig, type InventoryConfig } from "../inventory/view";
import { getPaymentProvider, orderingState, type ChargeInput, type ChargeOrderDetails, type ChargeResult, type PaymentProvider } from "../payments";
import { CARD_TOKEN } from "../payments/clover";
import {
  basketSizeFromCode,
  basketSizeFromName,
  formatAddress,
  parseAddress,
  productShips,
  quoteShipping,
  ratesFrom,
  whyNoShipping,
  type FulfillmentMethod,
  type ShipItem,
  type ShippingAddress,
  type ShippingQuote,
  type ShippingRates,
} from "../shipping/rates";
import { packingNote, packingWeight, validWeight, type Packing } from "../shipping/boxes";
import { balanceOf, entryKey, NotEnoughPoints, postEntry, postedPoints } from "../rewards/ledger";
import { loadRewardsConfig } from "../rewards/members";
import { formatCents } from "../money";
import { pointsFor, rewardsState, totalsWithDiscount, type RewardOption, type RewardsConfig } from "../rewards/program";
import { priceCart, retaxCart, MAX_LINE_QUANTITY, type CartLine, type PricedCart } from "./cart";
import { paymentPlan, type DepositRule } from "./deposit";
import { nextSequence } from "./numbering";
import { accessUrlToken, assemblyInstructions, formatNumber, hashToken, idempotencyKey, type BasketComponent } from "./order";
import { formatSlot, isAvailableSlot, SHOP_TZ, type PickupSettings, type Slot } from "./pickup";
import { providerTaxFor, shipTaxRulesFrom, taxBasisFor, taxLabelFor, type ShipTaxRule, type TaxBasis } from "./ship-tax";
import { computeTax, resolveTaxClass, type TaxClass } from "./tax";
import { retaxBasket } from "./tax-views";
import { liveRaterFrom, shopFromAddress, type LiveRater } from "../shipping/live-rate";
import { shippoSettingFrom } from "../shipping/shippo";

export type CheckoutContext = {
  taxClasses: TaxClass[];
  defaultTaxClassId: string | null;
  packagingTaxClassId: string | null;
  /** Tax by ship-to state (D65). A shipped order to any other state pays no sales tax. */
  shipTaxRules: ShipTaxRule[];
  pickup: PickupSettings;
  reservationLeadHours: number;
  deposit: DepositRule;
  allowPayInFull: boolean;
  provider: PaymentProvider | null;
  /** How long to wait for the payment provider before treating the result as unknown. */
  chargeTimeoutMs: number;
  /** Holds and stock freshness (Settings → Inventory settings), plus the staging-only "assume stock" aid. */
  inventory: InventoryConfig & { assumeUnknown: boolean };
  /** The rewards program (D47): members earn and spend points only while it is active. */
  rewards: { config: RewardsConfig; active: boolean };
  /** Shipping rates (Settings → Shipping, D54). */
  shipping: ShippingRates;
  /** The id of the Gift baskets category: its products ship at the basket rate for their size. */
  basketCategoryId: string | null;
  /** Live Shippo prices for shipped orders (D67); null keeps the Settings → Shipping rules. */
  liveShipping?: LiveRater | null;
};

const relId = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === "object" ? String((v as { id: unknown }).id) : String(v));

const SOLD_OUT = "Some items in your bag aren't available any more. Please review your bag.";

export async function loadCheckoutContext(payload: Payload, env: Record<string, string | undefined> = process.env): Promise<CheckoutContext> {
  const [settings, classes, inventory, rewards, shipping, basketCategory, shipFrom] = await Promise.all([
    payload.findGlobal({ slug: "checkout-settings", depth: 0, overrideAccess: true }) as Promise<CheckoutSetting>,
    payload.find({ collection: "tax-classes", limit: 100, depth: 0, overrideAccess: true }),
    loadInventoryConfig(payload),
    loadRewardsConfig(payload),
    payload.findGlobal({ slug: "shipping-settings", depth: 0, overrideAccess: true }) as Promise<ShippingSetting>,
    payload.find({ collection: "categories", where: { slug: { equals: GIFT_BASKET_CATEGORY } }, limit: 1, depth: 0, overrideAccess: true }),
    shippoSettingFrom(env).kind === "on" ? shopFromAddress(payload).catch(() => null) : Promise.resolve(null),
  ]);
  const taxClasses = classes.docs.map((c) => ({ id: String(c.id), name: c.name, rateBasisPoints: c.rateBasisPoints, approved: Boolean(c.approved) }));
  const defaultTaxClassId = relId(settings.defaultTaxClass);
  return {
    taxClasses,
    defaultTaxClassId,
    packagingTaxClassId: relId(settings.packagingTaxClass),
    shipTaxRules: shipTaxRulesFrom(settings, resolveTaxClass(defaultTaxClassId, taxClasses, defaultTaxClassId)),
    pickup: {
      hours: (settings.pickupHours ?? []).map((h) => ({ weekday: Number(h.weekday), open: h.open, close: h.close })),
      slotMinutes: settings.slotMinutes ?? 60,
      leadTimeHours: settings.leadTimeHours ?? 24,
      daysAhead: settings.daysAhead ?? 14,
      closedDates: (settings.closedDates ?? []).map((d) => d.date),
    },
    reservationLeadHours: settings.reservationLeadHours ?? 48,
    deposit: {
      type: settings.depositType === "flat" ? "flat" : "percent",
      percentBasisPoints: settings.depositPercentBasisPoints ?? 2500,
      flatCents: settings.depositFlatCents ?? 0,
    },
    allowPayInFull: settings.allowPayInFull !== false,
    provider: getPaymentProvider(env),
    chargeTimeoutMs: Number(env.PAYMENT_TIMEOUT_MS) > 0 ? Number(env.PAYMENT_TIMEOUT_MS) : 30_000,
    inventory: { ...inventory, assumeUnknown: previewStockEnabled(env) },
    rewards: { config: rewards, active: rewardsState(rewards, env).active },
    shipping: ratesFrom(shipping),
    basketCategoryId: basketCategory.docs[0] ? String((basketCategory.docs[0] as Category).id) : null,
    liveShipping: liveRaterFrom(env, shipFrom),
  };
}

// ---------------------------------------------------------------- bag

export function newCartToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

async function findCart(payload: Payload, token: string | undefined) {
  if (!token) return null;
  const { docs } = await payload.find({ collection: "carts", where: { tokenHash: { equals: hashToken(token) } }, limit: 1, depth: 0, overrideAccess: true });
  return docs[0] ?? null;
}

export async function readCartLines(payload: Payload, token: string | undefined): Promise<CartLine[]> {
  const cart = await findCart(payload, token);
  return (cart?.lines ?? []).map((l) => ({ unitId: l.unitId, quantity: l.quantity }));
}

async function writeCartLines(payload: Payload, token: string, lines: CartLine[]) {
  const cart = await findCart(payload, token);
  const data = { lines: lines.map((l) => ({ unitId: l.unitId, quantity: l.quantity })) };
  if (cart) await payload.update({ collection: "carts", id: cart.id, data, overrideAccess: true });
  else await payload.create({ collection: "carts", data: { tokenHash: hashToken(token), ...data }, overrideAccess: true });
}

/** How stock is seen: other customers' holds subtracted, stale counts unknown, baskets from their parts. */
type StockView = { config: InventoryConfig; now: Date; exceptOwner: string | null };

async function loadProducts(payload: Payload, ids: string[], view: StockView): Promise<Product[]> {
  return (await loadProductsWithStock(payload, ids, view)).products;
}

/** The products as the shop sees them, and which of their units are sold without a stock count (D54). */
async function loadProductsWithStock(payload: Payload, ids: string[], view: StockView): Promise<{ products: Product[]; untracked: Set<string> }> {
  if (!ids.length) return { products: [], untracked: new Set() };
  const { docs } = await payload.find({
    collection: "products",
    // Products are staff-only over REST (A04, D42): the rules are stated here and the read overrides access.
    where: { and: [{ id: { in: ids } }, { _status: { equals: "published" } }, { channel: { not_equals: "hidden" } }] },
    limit: ids.length,
    depth: 0,
    overrideAccess: true,
  });
  const seen = await applyInventoryView(payload, docs as Product[], { now: view.now, exceptOwner: view.exceptOwner, config: view.config });
  return { products: seen.products, untracked: seen.untrackedUnits };
}

async function priceBagWith(payload: Payload, token: string | undefined, ctx: CheckoutContext, now: Date): Promise<{ bag: PricedCart; products: Product[]; untracked: Set<string> }> {
  const lines = await readCartLines(payload, token);
  const view: StockView = { config: ctx.inventory, now, exceptOwner: token ? bagOwner(hashToken(token)) : null };
  const { products, untracked } = await loadProductsWithStock(payload, [...new Set(lines.map((l) => l.unitId.split(":")[0]))], view);
  const bag = priceCart(lines, products, { previewStock: previewStockEnabled(), taxClasses: ctx.taxClasses, defaultTaxClassId: ctx.defaultTaxClassId });
  return { bag, products, untracked };
}

// ---------------------------------------------------------------- shipping (D54)

const relCategory = (p: Product) => relId(p.category);

/** What each bag line is for shipping: a gift basket at its size's rate, or a regular product at the flat rate. */
export function shipItemsOfBag(bag: Pick<PricedCart, "payable">, products: readonly Product[], basketCategoryId: string | null): ShipItem[] {
  const byId = new Map(products.map((p) => [String(p.id), p]));
  return bag.payable.flatMap((line): ShipItem[] => {
    const product = byId.get(line.productId);
    if (!product) return [];
    const shippable = productShips(product);
    // Weight per product (D60): every option of a product weighs the same.
    const weighed = { quantity: line.quantity, weightLbs: validWeight(product.shippingWeightLbs) };
    if (basketCategoryId && relCategory(product) === basketCategoryId) {
      return [{ title: line.title, shippable, ...weighed, kind: "basket" as const, size: basketSizeFromName(product.slug || product.title) }];
    }
    return [{ title: line.title, shippable, ...weighed, kind: "regular" as const }];
  });
}

/** The bag, priced, with what shipping would cost (the highest single rate, never a sum). */
export async function priceBagForCheckout(
  payload: Payload,
  token: string | undefined,
  ctx: CheckoutContext,
  now: Date = new Date(),
): Promise<{ bag: PricedCart; shipping: ShippingQuote }> {
  const { bag, products } = await priceBagWith(payload, token, ctx, now);
  return { bag, shipping: quoteShipping(shipItemsOfBag(bag, products, ctx.basketCategoryId), ctx.shipping) };
}

/** How the customer gets it: a pickup slot, or a checked address with the shipping charge. */
type Fulfillment =
  | { method: "pickup"; slot: Slot; shippingCents: 0; address: null }
  | { method: "ship"; slot: Slot; shippingCents: number; address: ShippingAddress; packing: Packing };

/** A shipped record still fills the required pickup columns: the day it was placed, labelled as shipped. */
function shippedPlaceholder(now: Date): Slot {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: SHOP_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return { date, start: "00:00", end: "00:00" };
}

function chooseFulfillment(
  ctx: CheckoutContext,
  now: Date,
  form: Record<string, unknown>,
  leadHours: number,
  shipping: ShippingQuote,
  customerName: string,
): { ok: true; value: Fulfillment } | { ok: false; error: string } {
  const method: FulfillmentMethod = form.method === "ship" ? "ship" : "pickup";
  if (method === "ship") {
    if (!shipping.available) return { ok: false, error: `${whyNoShipping(shipping)} Please choose pickup.` };
    const address = parseAddress(form, customerName);
    if (!address.ok) return address;
    return { ok: true, value: { method: "ship", slot: shippedPlaceholder(now), shippingCents: shipping.cents, address: address.address, packing: shipping.packing } };
  }
  const slot = pickSlot(ctx, now, form.pickup, leadHours);
  if (!slot) return { ok: false, error: "That pickup time is no longer available. Please choose another." };
  return { ok: true, value: { method: "pickup", slot, shippingCents: 0, address: null } };
}

/** A shipped order's charge from Shippo for its box, weight and ZIP (D67), or the rules' figure when there is none. */
async function withLiveShipping(ctx: CheckoutContext, f: Fulfillment): Promise<{ ok: true; value: Fulfillment } | { ok: false; error: string }> {
  if (f.method !== "ship" || !ctx.liveShipping) return { ok: true, value: f };
  const cents = await ctx.liveShipping(f.packing, { zip: f.address.zip, state: f.address.state }, ctx.shipping.boxes);
  if (cents === null) return { ok: false, error: NO_LIVE_RATE };
  return { ok: true, value: { ...f, shippingCents: cents } };
}

export const NO_LIVE_RATE = "We couldn't work out shipping to this address right now. Nothing was charged. Please check the ZIP code and try again, or choose pickup.";

/** The checkout page's live shipping figure for a ZIP (D67): what placeOrder will charge for this bag. */
export async function quoteLiveShipping(
  payload: Payload,
  token: string | undefined,
  ctx: CheckoutContext,
  to: { zip: string; state: string },
): Promise<{ cents: number; live: boolean } | { error: "not_shippable" | "no_rate" }> {
  const { shipping } = await priceBagForCheckout(payload, token, ctx);
  return liveQuoteFor(ctx, shipping, to);
}

/** The reserve page's live shipping figure for the basket being built (D67): what reserveBasket will charge. */
export async function quoteLiveBasketShipping(
  payload: Payload,
  draft: BasketDraft | null,
  ctx: CheckoutContext,
  to: { zip: string; state: string },
): Promise<{ cents: number; live: boolean } | { error: "not_shippable" | "no_rate" }> {
  if (!draft) return { error: "not_shippable" };
  const priced = await priceBasket(payload, draft, ctx);
  if (!priced.ok) return { error: "not_shippable" };
  return liveQuoteFor(ctx, priced.shipping, to);
}

async function liveQuoteFor(ctx: CheckoutContext, shipping: ShippingQuote, to: { zip: string; state: string }): Promise<{ cents: number; live: boolean } | { error: "not_shippable" | "no_rate" }> {
  if (!shipping.available) return { error: "not_shippable" };
  // Not set up (local, tests): the rules' figure. Set up: Shippo's, or none.
  if (!ctx.liveShipping) return { cents: shipping.cents, live: false };
  const live = await ctx.liveShipping(shipping.packing, to, ctx.shipping.boxes);
  return live === null ? { error: "no_rate" } : { cents: live, live: true };
}

const SHIPPED_LABEL = "Ships by mail (no pickup)";

function fulfillmentData(f: Fulfillment) {
  return {
    fulfillment: {
      method: f.method,
      shippingCents: f.shippingCents,
      shipTo: f.address ? { ...f.address } : {},
      // The box staff should pack (D60), or why they must choose one.
      ...(f.method === "ship" ? { box: packingNote(f.packing), weightLbs: packingWeight(f.packing) } : {}),
    },
    pickup: { date: f.slot.date, start: f.slot.start, end: f.slot.end, label: f.method === "ship" ? SHIPPED_LABEL : formatSlot(f.slot) },
  };
}

function fulfillmentNote(f: Fulfillment): string {
  return f.method === "ship" ? `Ship to ${formatAddress(f.address)}` : `Pickup ${formatSlot(f.slot)}`;
}

/** How this order is taxed (D65): from the checked ship-to address the customer submitted, never from a figure the page showed. */
export function taxBasisOf(ctx: Pick<CheckoutContext, "shipTaxRules">, f: { method: "pickup" } | { method: "ship"; address: Pick<ShippingAddress, "state"> }): TaxBasis {
  return taxBasisFor(f.method === "ship" ? { method: "ship", state: f.address.state } : { method: "pickup" }, ctx.shipTaxRules);
}

/**
 * The amount the page showed next to the Pay button (and in an Apple Pay or Google Pay sheet), when
 * it sent one. If the server's figure for the submitted address differs (say the ship-to state was
 * changed and the page's total didn't follow), nothing is charged and the customer is shown the
 * real figure. The server's figure is always the one charged; this only stops a surprise.
 */
function shownTotalMismatch(form: Record<string, unknown>, chargeCents: number): string | null {
  const raw = String(form.expectedCents ?? "").trim();
  if (!/^\d{1,9}$/.test(raw) || Number(raw) === chargeCents) return null;
  return `Your total is ${formatCents(chargeCents)} for this address (shipping depends on the ZIP code). Nothing was charged. Please check the total and pay again.`;
}

// ---------------------------------------------------------------- card token (D54)

/** The card token from the provider's browser fields, when the provider needs one. */
function cardSource(provider: PaymentProvider, form: Record<string, unknown>): { ok: true; source: string | undefined } | { ok: false; error: string } {
  if (!provider.needsCardToken) return { ok: true, source: undefined };
  const token = String(form.cardToken ?? "").trim();
  if (!CARD_TOKEN.test(token)) return { ok: false, error: "Please enter your card details." };
  return { ok: true, source: token };
}

/** Saves the provider's order id on the record as soon as it exists, so an unknown payment can be looked up. */
const rememberProviderOrder = (payload: Payload, collection: "orders" | "reservations", id: number | string, providerId: string) => async (providerOrderId: string) => {
  await payload.update({ collection, id, data: { payment: { provider: providerId, providerOrderId } } as never, overrideAccess: true });
};

export async function priceBag(payload: Payload, token: string | undefined, ctx: CheckoutContext, now: Date = new Date()): Promise<PricedCart> {
  return (await priceBagWith(payload, token, ctx, now)).bag;
}

/** Add, set or remove a bag line. Only purchasable units are accepted; quantities are clamped. */
export async function changeBag(
  payload: Payload,
  token: string,
  change: { unitId: string; quantity: number; mode: "add" | "set" },
  ctx: CheckoutContext,
  now: Date = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  const unitId = String(change.unitId).slice(0, 80);
  if (!/^\d+(:[\w-]{1,40})?$/.test(unitId)) return { ok: false, error: "That item couldn't be found." };
  const qty = Math.trunc(Number(change.quantity));
  const lines = await readCartLines(payload, token);
  const existing = lines.find((l) => l.unitId === unitId);
  const next = change.mode === "add" ? (existing?.quantity ?? 0) + Math.max(1, qty || 1) : qty;

  if (next <= 0) {
    await writeCartLines(payload, token, lines.filter((l) => l.unitId !== unitId));
    return { ok: true };
  }
  const products = await loadProducts(payload, [unitId.split(":")[0]], { config: ctx.inventory, now, exceptOwner: bagOwner(hashToken(token)) });
  const priced = priceCart([{ unitId, quantity: next }], products, {
    previewStock: previewStockEnabled(),
    taxClasses: ctx.taxClasses,
    defaultTaxClassId: ctx.defaultTaxClassId,
  });
  const line = priced.lines[0];
  if (!line || line.problem?.blocking) return { ok: false, error: "Sorry, that item isn't available to order online right now." };
  const quantity = Math.min(line.quantity, MAX_LINE_QUANTITY);
  await writeCartLines(payload, token, existing ? lines.map((l) => (l.unitId === unitId ? { unitId, quantity } : l)) : [...lines, { unitId, quantity }]);
  return { ok: true };
}

// ---------------------------------------------------------------- contact & pickup

export type ContactInput = { name: string; email: string; phone: string };

export function parseContact(input: Record<string, unknown>): { ok: true; contact: ContactInput } | { ok: false; error: string } {
  const name = String(input.name ?? "").trim().slice(0, 100);
  const email = String(input.email ?? "").trim().slice(0, 200);
  const phone = String(input.phone ?? "").trim().slice(0, 30);
  if (!name) return { ok: false, error: "Please enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Please enter a valid email address." };
  if (phone.replace(/\D/g, "").length < 10) return { ok: false, error: "Please enter a phone number we can reach you on." };
  return { ok: true, contact: { name, email, phone } };
}

function pickSlot(ctx: CheckoutContext, now: Date, raw: unknown, leadHours: number): Slot | null {
  const [date, start] = String(raw ?? "").split("|");
  if (!date || !start) return null;
  return isAvailableSlot(ctx.pickup, now, { date, start }, leadHours);
}

/** The URL token for a record is derived from its idempotency key, so a retried submit lands on the same page. */
function urlToken(kind: "order" | "reservation", key: string): string {
  return accessUrlToken(kind, key);
}

const PREFIX = { orders: "SP", reservations: "SPR" } as const;

/**
 * One above the highest number ever used (A02). Counting rows reused a number the moment the
 * owner deleted an early order, so every later checkout collided until it gave up. `bump` skips
 * ahead after a collision.
 */
async function nextNumber(payload: Payload, collection: "orders" | "reservations", bump = 0): Promise<string> {
  const prefix = PREFIX[collection];
  const [row] = await query(payload, `SELECT MAX(CAST(substr(number, :from) AS INTEGER)) AS highest FROM ${collection} WHERE number LIKE :like`, {
    from: prefix.length + 2,
    like: `${prefix}-%`,
  });
  const highest = row?.highest === null || row?.highest === undefined ? null : Number(row.highest);
  return formatNumber(prefix, nextSequence(highest, bump));
}

async function findByKey(payload: Payload, collection: "orders" | "reservations", key: string) {
  return (await payload.find({ collection, where: { idempotencyKey: { equals: key } }, limit: 1, depth: 0, overrideAccess: true })).docs[0] ?? null;
}

/** True when creating a record failed only because its number is already taken. */
export function isNumberCollision(e: unknown): boolean {
  const text = `${(e as Error)?.message ?? ""} ${JSON.stringify((e as { data?: unknown })?.data ?? "")}`.toLowerCase();
  return text.includes("number") && /unique|already|invalid/.test(text);
}

/**
 * Creates the record once per idempotency key with the next free number. If a simultaneous
 * duplicate submission won the race, its record is returned instead; if two different submissions
 * raced for the same number, the loser retries with a higher one. Any other error is raised.
 */
async function createOnce<T>(payload: Payload, collection: "orders" | "reservations", key: string, data: Record<string, unknown>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const existing = await findByKey(payload, collection, key);
    if (existing) return existing as T;
    const number = await nextNumber(payload, collection, attempt);
    try {
      return (await payload.create({ collection, data: { ...data, idempotencyKey: key, number } as never, overrideAccess: true })) as T;
    } catch (e) {
      const winner = await findByKey(payload, collection, key);
      if (winner) return winner as T;
      if (!isNumberCollision(e) || attempt >= 4) throw e;
    }
  }
}

export type PlaceResult = { ok: true; number: string; token: string } | { ok: false; error: string };

// ---------------------------------------------------------------- stock plan

/** What a bag takes from stock: a curated basket with contents takes its parts, never itself (INV 01). */
function planOfBag(payable: readonly { unitId: string; quantity: number }[], products: readonly Product[]): PlanLine[] {
  const byId = new Map(products.map((p) => [String(p.id), p]));
  return planFor(payable, (id) => bomOf(byId.get(id)));
}

/**
 * Stock that was never counted has nothing to hold or deduct: units marked "Always available (stock
 * not tracked)" (D54), and on staging everything uncounted. Any other uncounted unit stays in the
 * plan, so holding it fails and the customer is told it sold out.
 */
async function trackedOnly(payload: Payload, plan: PlanLine[], ctx: CheckoutContext, now: Date, untracked: ReadonlySet<string> = new Set()): Promise<PlanLine[]> {
  const kept: PlanLine[] = [];
  for (const line of plan) {
    const key = line.variantKey ? `${line.productId}:${line.variantKey}` : line.productId;
    const canSkip = ctx.inventory.assumeUnknown || untracked.has(key);
    if (!canSkip || (await readUnit(payload, line, { now, maxAgeMs: null }))?.known) kept.push(line);
  }
  return kept;
}

const holdFor = (ctx: CheckoutContext, now: Date) => ({ now, ttlMs: ctx.inventory.holdMinutes * 60_000, maxAgeMs: ctx.inventory.maxAgeMs });

// ---------------------------------------------------------------- charging (A05, D42)

type Chargeable = "orders" | "reservations";
const PENDING = { orders: "pending", reservations: "deposit_pending" } as const;

const ORDER_SOON = "Online payment is coming soon. Please call us to order.";
const RESERVE_SOON = "Online reservations are coming soon. Please call us to reserve a basket.";

/** What the customer is told when the provider didn't say whether the charge went through. */
const unknownPayment = (number: string) =>
  `We couldn't confirm your payment yet (reference ${number}). Please don't pay again: we'll check it and get in touch.`;

const UNKNOWN_NOTE = "Payment result unknown: check the payment provider before marking this paid or canceling it.";

/**
 * Asks the provider to charge, never throwing. A provider that throws, hangs past `timeoutMs` or
 * answers with something unexpected is "unknown": the customer may have been charged.
 */
export async function chargeSafely(provider: PaymentProvider, input: ChargeInput, timeoutMs: number): Promise<ChargeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      provider.charge(input),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer from the payment provider after ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
    if (result && (result.status === "paid" || result.status === "failed" || result.status === "unknown")) return result;
    return { status: "unknown", reference: "", message: "Unexpected answer from the payment provider" };
  } catch (e) {
    console.error(`[payment] ${input.reference}: ${(e as Error)?.message ?? "charge failed"}; payment left unknown for staff to reconcile`);
    return { status: "unknown", reference: "", message: (e as Error)?.message ?? "Charge failed" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Records that an attempt is about to be made and returns its number. A declined record gets a
 * new number (so a gateway can't replay the cached decline); a record still pending keeps its
 * number, so asking again after a crash is deduplicated by the gateway instead of charging twice.
 */
async function beginAttempt(
  payload: Payload,
  collection: Chargeable,
  record: { id: number | string; paymentStatus?: string | null; paymentAttempts?: number | null },
): Promise<number> {
  const before = record.paymentAttempts ?? 0;
  const attempt = record.paymentStatus === "failed" ? before + 1 : Math.max(before, 1);
  if (attempt !== before || record.paymentStatus !== PENDING[collection]) {
    await payload.update({ collection, id: record.id, data: { paymentAttempts: attempt, paymentStatus: PENDING[collection] } as never, overrideAccess: true });
  }
  return attempt;
}

/** A record from the same bag or basket whose payment result is still unknown blocks any new charge until staff reconcile it. */
async function findUnreconciled(payload: Payload, collection: Chargeable, owner: string): Promise<{ number: string } | null> {
  const { docs } = await payload.find({
    collection,
    where: { and: [{ stockOwner: { equals: owner } }, { paymentStatus: { equals: "unknown" } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  });
  return docs[0] ? { number: docs[0].number } : null;
}

// ---------------------------------------------------------------- rewards (D47)

/** The signed-in member a record is linked to (D75): kept whether or not the rewards program is active. */
const linkedMember = (memberId: number | null | undefined): number | null => (typeof memberId === "number" && Number.isSafeInteger(memberId) ? memberId : null);

/** Points a purchase earns: none for guests, or while the rewards program isn't active. */
const pointsToEarn = (ctx: CheckoutContext, memberId: number | null, eligibleCents: number): number =>
  memberId === null || !ctx.rewards.active ? 0 : pointsFor(eligibleCents, ctx.rewards.config.pointsPerDollar);

/** The member placing this, and the reward they chose, checked against today's program and their live balance. */
async function chooseReward(
  payload: Payload,
  ctx: CheckoutContext,
  memberId: number | null | undefined,
  raw: unknown,
  subtotalCents: number,
): Promise<{ ok: true; memberId: number | null; option: RewardOption | null } | { ok: false; error: string }> {
  const wanted = String(raw ?? "").trim();
  const member = linkedMember(memberId);
  if (!wanted || wanted === "none") return { ok: true, memberId: member, option: null };
  if (member === null) return { ok: false, error: "Please sign in again to use your points." };
  const option = ctx.rewards.active ? ctx.rewards.config.options.find((o) => o.id === wanted) : undefined;
  if (!option) return { ok: false, error: "That reward isn't available any more. Please choose again." };
  if (option.discountCents > subtotalCents) return { ok: false, error: "That reward is worth more than your order. Please choose a smaller one." };
  if ((await balanceOf(payload, member)) < option.pointsRequired) return { ok: false, error: "You don't have enough points for that reward any more." };
  return { ok: true, memberId: member, option };
}

const NOT_ENOUGH_POINTS = "You don't have enough points for that reward any more. Nothing was charged.";

// ---------------------------------------------------------------- shop orders

export async function placeOrder(
  payload: Payload,
  input: {
    cartToken: string | undefined;
    form: Record<string, unknown>;
    /**
     * The verified nonce of the form that was submitted (A11, D42). The server action always
     * passes it. It makes the idempotency key identify one submission: a double submit of the same
     * form is one order, the same bag submitted from a fresh form later is a new one.
     */
    submission?: string;
    /** The signed-in member, from the verified session cookie (D47). Never from the form. */
    memberId?: number | null;
    /** The customer's IP, passed to the payment provider (Clover asks for it). */
    clientIp?: string;
    now?: Date;
  },
  ctx: CheckoutContext,
): Promise<PlaceResult> {
  const now = input.now ?? new Date();
  const provider = ctx.provider;
  if (!provider) return { ok: false, error: ORDER_SOON };

  const { bag, products, untracked } = await priceBagWith(payload, input.cartToken, ctx, now);
  // The real tax answer, after pricing: a live provider only opens once the tax rates are approved (A05a).
  if (!orderingState(provider, bag.taxApproved).open) return { ok: false, error: ORDER_SOON };
  if (!bag.payable.length) return { ok: false, error: "Your bag is empty." };
  if (bag.blocking) return { ok: false, error: "Some items in your bag aren't available. Please review your bag." };

  const contact = parseContact(input.form);
  if (!contact.ok) return contact;
  const shippingQuote = quoteShipping(shipItemsOfBag(bag, products, ctx.basketCategoryId), ctx.shipping);
  const how = chooseFulfillment(ctx, now, input.form, ctx.pickup.leadTimeHours, shippingQuote, contact.contact.name);
  if (!how.ok) return how;
  const live = await withLiveShipping(ctx, how.value);
  if (!live.ok) return live;
  const fulfillment = live.value;
  const slot = fulfillment.slot;
  const notes = String(input.form.notes ?? "").trim().slice(0, 500);
  // The gift card (D73) is written on the card; unlike notes it never sends the order to staff review.
  const gift = parseGiftCard(input.form);
  if (!gift.ok) return gift;
  const card = cardSource(provider, input.form);
  if (!card.ok) return card;

  const reward = await chooseReward(payload, ctx, input.memberId, input.form.reward, bag.subtotalCents);
  if (!reward.ok) return reward;
  // Taxed for where it goes (D65): pickup and listed states as before, any other ship-to state untaxed.
  const taxBasis = taxBasisOf(ctx, fulfillment);
  const taxed = retaxCart(bag, taxBasis);
  // A reward comes off before tax, shared over the lines; tax is then worked out on what is left (D47).
  const priced = totalsWithDiscount(
    taxed.payable.map((l) => ({ amountCents: l.lineTotalCents, taxClass: l.taxClass })),
    reward.option?.discountCents ?? 0,
  );
  const redeemedPoints = reward.option?.pointsRequired ?? 0;
  const earnPoints = pointsToEarn(ctx, reward.memberId, priced.subtotalCents - priced.discountCents);

  const cartHash = hashToken(input.cartToken ?? "");
  const owner = bagOwner(cartHash);
  const key = idempotencyKey(
    "order",
    cartHash,
    bag.payable.map((l) => [l.unitId, l.quantity, l.unitPriceCents]),
    contact.contact,
    slot,
    notes,
    ...(gift.card ? [["gift", gift.card.to, gift.card.from, gift.card.message]] : []),
    ...(input.submission ? [input.submission] : []),
    ...(reward.memberId === null ? [] : [["member", reward.memberId, reward.option?.id ?? "", redeemedPoints, priced.discountCents]]),
    // Shipping is part of what was agreed (D54). Pickup orders keep their earlier keys.
    ...(fulfillment.method === "ship" ? [["ship", fulfillment.address, fulfillment.shippingCents]] : []),
  );
  const totalCents = priced.totalCents + fulfillment.shippingCents;
  const mismatch = shownTotalMismatch(input.form, totalCents);
  if (mismatch) return { ok: false, error: mismatch };
  const token = urlToken("order", key);

  // A payment from this bag whose result is unknown must be reconciled before anything is charged again.
  const unreconciled = await findUnreconciled(payload, "orders", owner);
  if (unreconciled) return { ok: false, error: unknownPayment(unreconciled.number) };

  // The same submission arriving again after it was paid: nothing to charge, and stock is only
  // touched if the first attempt stopped before taking it.
  const finished = (await findByKey(payload, "orders", key)) as Order | null;
  if (finished?.paymentStatus === "paid") {
    if (finished.stockStatus === "held") await settleStock(payload, "orders", finished, now);
    if (input.cartToken) await writeCartLines(payload, input.cartToken, []);
    return { ok: true, number: finished.number, token };
  }

  const plan = await trackedOnly(payload, planOfBag(bag.payable, products), ctx, now, untracked);
  const held = await holdStock(payload, { owner, plan, ...holdFor(ctx, now) });
  if (!held.ok) return { ok: false, error: SOLD_OUT };

  let order: Order | null = null;
  // For giving points back if something breaks before the provider is asked to charge.
  let redeemedAttempt: number | null = null;
  let charging = false;
  try {
    order = await createOnce<Order>(payload, "orders", key, {
      accessTokenHash: hashToken(token),
      testMode: provider.test,
      paymentStatus: "pending",
      paymentAttempts: 0,
      // Nothing is packed until the payment is paid (A14).
      fulfillmentStatus: "awaiting_payment",
      customer: contact.contact,
      ...fulfillmentData(fulfillment),
      notes,
      ...(gift.card ? { giftCard: gift.card } : {}),
      lines: taxed.payable.map((l, i) => ({
        unitId: l.unitId,
        title: l.title,
        option: l.optionLabel,
        sku: l.sku,
        cloverId: l.cloverId,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
        lineTotalCents: l.lineTotalCents,
        taxClass: l.taxClass ? { name: l.taxClass.name, rateBasisPoints: l.taxClass.rateBasisPoints, approved: l.taxClass.approved } : null,
        ...(priced.discountCents ? { discountCents: priced.perLineDiscount[i] } : {}),
        taxCents: priced.perLineTax[i],
      })),
      totals: {
        subtotalCents: priced.subtotalCents,
        discountCents: priced.discountCents,
        taxCents: priced.taxCents,
        shippingCents: fulfillment.shippingCents,
        totalCents,
        taxApproved: priced.taxApproved,
        taxLabel: taxLabelFor(taxBasis, priced.taxApproved),
      },
      rewards: { member: reward.memberId, redeemedPoints, earnPoints },
      stockOwner: owner,
      stockPlan: serializePlan(plan),
      stockStatus: plan.length ? "held" : "none",
    });
    if (order.paymentStatus === "unknown") return { ok: false, error: unknownPayment(order.number) };
    if (order.paymentStatus !== "paid") {
      if (plan.length && (order.stockStatus !== "held" || order.stockOwner !== owner)) {
        // A retry of an order whose earlier payment failed: its stock was released, so hold it again.
        order = await payload.update({ collection: "orders", id: order.id, data: { stockStatus: "held", stockOwner: owner, stockPlan: serializePlan(plan) }, overrideAccess: true });
      }
      const attempt = await beginAttempt(payload, "orders", order);
      // Points are spent before the charge, so two orders can't spend the same points. A declined
      // charge gives them back (see ../rewards/settle.ts); an unknown one keeps them until staff decide.
      const spend = order.rewards?.redeemedPoints ?? 0;
      const spender = relId(order.rewards?.member);
      if (spend > 0 && spender) {
        try {
          await postEntry(payload, { memberId: Number(spender), kind: "redeem", points: -spend, key: entryKey.redeem(order, attempt), orderId: order.id, reference: order.number }, now);
        } catch (e) {
          if (!(e instanceof NotEnoughPoints)) throw e;
          await payload.update({
            collection: "orders",
            id: order.id,
            data: { paymentStatus: "failed", ...(order.stockStatus === "held" ? { stockStatus: "released" as const } : {}) },
            overrideAccess: true,
          });
          await releaseHolds(payload, owner, now);
          return { ok: false, error: NOT_ENOUGH_POINTS };
        }
        redeemedAttempt = attempt;
      }
      charging = true;
      const charge = await chargeSafely(
        provider,
        {
          reference: order.number,
          amountCents: order.totals.totalCents,
          idempotencyKey: `${key}:${attempt}`,
          source: card.source,
          clientIp: input.clientIp,
          order: orderDetailsForProvider(order, fulfillment, taxBasis),
          onProviderOrder: rememberProviderOrder(payload, "orders", order.id, provider.id),
        },
        ctx.chargeTimeoutMs,
      );
      if (charge.status === "unknown") {
        // Keep the record, the hold and the bag. Staff reconcile it in the admin; no second charge until they do.
        await payload.update({
          collection: "orders",
          id: order.id,
          data: { paymentStatus: "unknown", payment: { provider: provider.id, reference: charge.reference, ...providerOrder(charge) }, stockNote: UNKNOWN_NOTE },
          overrideAccess: true,
        });
        return { ok: false, error: unknownPayment(order.number) };
      }
      order = await payload.update({
        collection: "orders",
        id: order.id,
        data: {
          paymentStatus: charge.status,
          payment: { provider: provider.id, reference: charge.reference, ...providerOrder(charge) },
          // On "paid" the `advanceWhenPaid` hook moves an order that is still awaiting payment to
          // preparing, or to staff review when the customer left notes (A12, A14). It reads the
          // record as saved, so an order staff cancelled while the charge was in flight stays cancelled.
          ...(charge.status !== "paid" && order.stockStatus === "held" ? { stockStatus: "released" as const } : {}),
        },
        overrideAccess: true,
      });
      if (charge.status !== "paid") {
        await releaseHolds(payload, owner, now);
        return { ok: false, error: provider.needsCardToken && charge.message ? `${charge.message} Your bag is saved.` : "The payment didn't go through. Your bag is saved — please try again." };
      }
      console.info(`[order] ${order.number} placed${order.testMode ? " (test)" : ""}`);
    }
  } catch (e) {
    // Any error: the customer's stock goes back on the shelf for others.
    await releaseHolds(payload, owner, now).catch(() => undefined);
    if (order && redeemedAttempt !== null && !charging) await returnPoints(payload, order, redeemedAttempt, now).catch(() => undefined);
    throw e;
  }

  // Paid. Take the stock; whatever happens now the paid order stays and nobody is charged again.
  await settleStock(payload, "orders", order, now);
  await releaseHolds(payload, owner, now);
  if (input.cartToken) await writeCartLines(payload, input.cartToken, []);
  return { ok: true, number: order.number, token };
}

const providerOrder = (charge: ChargeResult) => (charge.providerOrderId ? { providerOrderId: charge.providerOrderId } : {});

/** The order as the payment provider records it (a Clover order on Lody's account, D54). */
function orderDetailsForProvider(order: Order, f: Fulfillment, basis: TaxBasis): ChargeOrderDetails {
  type Line = { title: string; option?: string | null; quantity: number; lineTotalCents: number; discountCents?: number; taxCents?: number; taxClass?: { name?: string; rateBasisPoints?: number | null } | null };
  const lines = (order.lines as Line[]).map((l) => ({
    description: `${l.quantity} × ${l.title}${l.option ? ` (${l.option})` : ""}`,
    amountCents: l.lineTotalCents - (l.discountCents ?? 0),
    taxCents: l.taxCents ?? 0,
    taxName: l.taxClass?.name ?? "Sales Tax",
    taxRateBasisPoints: l.taxClass?.rateBasisPoints ?? null,
  }));
  return {
    email: order.customer.email,
    customerName: order.customer.name,
    phone: order.customer.phone,
    lines,
    shippingCents: f.shippingCents,
    fulfillmentNote: `${order.number}: ${fulfillmentNote(f)}`,
    customerNote: order.notes ?? undefined,
    shipTo: f.address,
    orderTotalCents: order.totals.totalCents,
    tax: providerTaxFor(basis),
  };
}

/** Gives back the points an attempt spent when it never reached the payment provider. */
async function returnPoints(payload: Payload, order: Order, attempt: number, now: Date) {
  const spent = await postedPoints(payload, entryKey.redeem(order, attempt));
  const member = relId(order.rewards?.member);
  if (!spent || spent >= 0 || !member) return;
  await postEntry(payload, { memberId: Number(member), kind: "restore", points: -spent, key: entryKey.restore(order, attempt), orderId: order.id, reference: order.number, note: "Checkout stopped before payment" }, now);
}

export async function findByToken<T extends "orders" | "reservations">(payload: Payload, collection: T, number: string, token: string | undefined) {
  if (!token || !/^SPR?-\d+$/.test(number)) return null;
  const { docs } = await payload.find({
    collection,
    where: { and: [{ number: { equals: number } }, { accessTokenHash: { equals: hashToken(token) } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  });
  return docs[0] ?? null;
}

// ---------------------------------------------------------------- basket reservations

export type BasketDraft = { request: Extract<GiftRequest, { kind: "custom" }>; message: string; requests: string };

export type PricedBasket = {
  ok: true;
  title: string;
  basketSizeIn: string;
  components: BasketComponent[];
  /** What the basket takes from stock, after any bill of materials. */
  plan: PlanLine[];
  packagingCents: number;
  contentsCents: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  taxApproved: boolean;
  /** The tax class of each line (contents, then packaging), for the rate shown at reserve (D56). */
  taxClasses: (TaxClass | null)[];
  /** The amount of each of those lines, so the basket can be taxed again for a ship-to state (D65). */
  taxAmounts: number[];
  /** Shipping for this basket (D54): the basket rate for its size, or why it can't ship. */
  shipping: ShippingQuote;
  /** Units sold without a stock count, which are neither held nor deducted (D54). */
  untracked: Set<string>;
};

/** One line per product with quantities added up, exactly as `validateGift` counts them. */
function mergeSelections(selections: readonly Selection[]): Selection[] {
  const merged = new Map<string, number>();
  for (const s of selections) merged.set(s.productId, (merged.get(s.productId) ?? 0) + s.quantity);
  return [...merged].filter(([, quantity]) => quantity > 0).map(([productId, quantity]) => ({ productId, quantity }));
}

/** Re-validates a basket with fresh prices and stock, and works out its tax (D36). */
export async function priceBasket(
  payload: Payload,
  draft: BasketDraft,
  ctx: CheckoutContext,
  opts: { now?: Date; exceptOwner?: string | null } = {},
): Promise<PricedBasket | { ok: false; error: string }> {
  const now = opts.now ?? new Date();
  const { settings, products, display } = await loadBuilderCatalogFrom(payload, { now, exceptOwner: opts.exceptOwner, config: ctx.inventory });
  const validation = validateGift(draft.request, settings, catalogOf(products));
  if (!validation.complete) {
    return { ok: false, error: validation.violations[0]?.message ?? "This basket isn't complete yet. Please go back and finish it." };
  }
  const priceOf = new Map(products.map((p) => [p.id, p.priceCents ?? 0]));
  const nameOf = new Map(display.map((d) => [d.id, d.title]));
  // Built from the merged selections the validation actually checked (A01), never from the raw
  // request: a crafted request can't make staff pack more than was validated and paid for.
  const components: BasketComponent[] = mergeSelections(draft.request.selections).map((s) => ({
    productId: s.productId,
    name: nameOf.get(s.productId) ?? s.productId,
    quantity: s.quantity,
    unitPriceCents: priceOf.get(s.productId) ?? 0,
  }));

  const { products: productDocs, untracked } = await loadProductsWithStock(payload, [...new Set(components.map((c) => c.productId.split(":")[0]))], {
    config: ctx.inventory,
    now,
    exceptOwner: opts.exceptOwner ?? null,
  });
  // A custom basket ships at its size's basket rate, and only if every item in it can ship (D54).
  const shipsById = new Map(productDocs.map((p) => [String(p.id), productShips(p)]));
  const weightById = new Map(productDocs.map((p) => [String(p.id), validWeight(p.shippingWeightLbs)]));
  const shipSize = basketSizeFromCode(draft.request.size);
  const sizeRule = settings.sizes.find((s) => s.code === draft.request.size);
  const shipping = quoteShipping(
    [
      ...components.map((c) => ({
        title: c.name,
        shippable: shipsById.get(c.productId.split(":")[0]) ?? false,
        quantity: c.quantity,
        weightLbs: weightById.get(c.productId.split(":")[0]) ?? null,
        kind: "basket" as const,
        size: shipSize,
      })),
      // The basket itself and its wrapping weigh something too (D60); same rate as its contents.
      { title: "Basket & packaging", shippable: true, quantity: 1, weightLbs: sizeRule?.shippingWeightLbs ?? null, kind: "basket" as const, size: shipSize },
    ],
    ctx.shipping,
  );
  const classOf = new Map(productDocs.map((p) => [String(p.id), resolveTaxClass(relId(p.taxClass), ctx.taxClasses, ctx.defaultTaxClassId)]));
  const packagingClass = resolveTaxClass(ctx.packagingTaxClassId, ctx.taxClasses, ctx.defaultTaxClassId);
  const taxLines = [
    ...components.map((c) => ({ amountCents: c.unitPriceCents * c.quantity, taxClass: classOf.get(c.productId.split(":")[0]) ?? null })),
    { amountCents: validation.totals.packagingCents, taxClass: packagingClass },
  ];
  const tax = computeTax(taxLines);
  const size = settings.sizes.find((s) => s.code === draft.request.size);
  const giftLabel = { sweet: "Sweet", savory: "Savory", sweet_savory: "Sweet & savory", sympathy: "Sympathy" }[draft.request.giftType];
  return {
    ok: true,
    title: `${giftLabel} basket — ${size?.label ?? draft.request.size}`,
    basketSizeIn: resolveBasketSize(settings, draft.request.size, draft.request.giftType),
    components,
    plan: planOfBag(components.map((c) => ({ unitId: c.productId, quantity: c.quantity })), productDocs),
    packagingCents: validation.totals.packagingCents,
    contentsCents: validation.totals.contentsCents,
    subtotalCents: validation.totals.totalCents,
    taxCents: tax.taxCents,
    totalCents: validation.totals.totalCents + tax.taxCents,
    taxApproved: tax.approved,
    taxClasses: taxLines.map((l) => l.taxClass),
    taxAmounts: taxLines.map((l) => l.amountCents),
    shipping,
    untracked,
  };
}

type ChargeOrderLine = { description: string; amountCents: number; taxCents: number; taxName: string; taxRateBasisPoints?: number | null };

/** Clover takes at most 25 items an order; one is kept for shipping. */
const CLOVER_MAX_LINES = 24;

/**
 * The basket as Clover order lines (D74, D76): one line per item plus the basket and packaging, each
 * at its own tax rate and with its share of the basket's tax. Clover works tax out itself, from the
 * taxable subtotal of each rate, so what must match ours is the amount sent at each rate. A very
 * large basket folds its last lines together, one folded line per rate, which keeps those subtotals.
 */
export function basketCloverLines(basket: Pick<PricedBasket, "title" | "basketSizeIn" | "components" | "taxClasses" | "taxAmounts">): ChargeOrderLine[] {
  const { perLine } = computeTax(basket.taxAmounts.map((amountCents, i) => ({ amountCents, taxClass: basket.taxClasses[i] ?? null })));
  const lines: ChargeOrderLine[] = basket.taxAmounts
    .map((amountCents, i) => {
      const c = basket.components[i];
      const taxClass = basket.taxClasses[i] ?? null;
      return {
        description: c ? `${c.quantity} × ${c.name}` : `${basket.title} (${basket.basketSizeIn}"): basket & packaging`,
        amountCents,
        taxCents: perLine[i],
        taxName: "Sales Tax",
        ...(taxClass ? { taxRateBasisPoints: taxClass.rateBasisPoints } : {}),
      };
    })
    .filter((l) => l.amountCents > 0);
  if (lines.length <= CLOVER_MAX_LINES) return lines;
  // Keep as many lines as possible on their own, leaving room for one folded line per rate.
  let keep = CLOVER_MAX_LINES - 1;
  while (keep > 0 && keep + foldByRate(lines.slice(keep)).length > CLOVER_MAX_LINES) keep -= 1;
  return [...lines.slice(0, keep), ...foldByRate(lines.slice(keep))];
}

/** Lines added together into one per tax rate, in the order the rates first appear. */
function foldByRate(lines: readonly ChargeOrderLine[]): ChargeOrderLine[] {
  const groups = new Map<number, ChargeOrderLine[]>();
  for (const l of lines) groups.set(l.taxRateBasisPoints ?? 0, [...(groups.get(l.taxRateBasisPoints ?? 0) ?? []), l]);
  return [...groups].map(([rate, group]) =>
    group.length === 1
      ? group[0]
      : {
          description: `${group.length} more basket items`,
          amountCents: group.reduce((n, l) => n + l.amountCents, 0),
          taxCents: group.reduce((n, l) => n + l.taxCents, 0),
          taxName: "Sales Tax",
          taxRateBasisPoints: rate,
        },
  );
}

export async function reserveBasket(
  payload: Payload,
  input: {
    draft: BasketDraft;
    form: Record<string, unknown>;
    /** The verified nonce of the submitted form (A11, D42); see {@link placeOrder}. */
    submission?: string;
    /** The signed-in member (D47): the basket shows in their account, and earns points once paid in full while rewards are active. */
    memberId?: number | null;
    /** The customer's IP, passed to the payment provider. */
    clientIp?: string;
    now?: Date;
  },
  ctx: CheckoutContext,
): Promise<PlaceResult> {
  const now = input.now ?? new Date();
  const provider = ctx.provider;
  if (!provider) return { ok: false, error: RESERVE_SOON };

  const contact = parseContact(input.form);
  if (!contact.ok) return contact;
  const shipRequested = input.form.method === "ship";
  // The pickup slot is checked first for pickup; a shipped basket is checked once the basket is priced.
  const pickupSlot = shipRequested ? null : pickSlot(ctx, now, input.form.pickup, ctx.reservationLeadHours);
  if (!shipRequested && !pickupSlot) return { ok: false, error: "That pickup time is no longer available. Please choose another." };
  // A shipped basket is paid in full: there is no pickup to pay the balance at (D54).
  const payInFull = shipRequested || input.form.payment === "full";
  if (payInFull && !shipRequested && !ctx.allowPayInFull) return { ok: false, error: "Please choose the deposit option." };
  const card = cardSource(provider, input.form);
  if (!card.ok) return card;

  // The owner is known before pricing so this customer's own earlier hold never blocks their retry.
  const owner = basketOwner(input.draft.request, contact.contact.email, pickupSlot ?? shippedPlaceholder(now));
  const priced = await priceBasket(payload, input.draft, ctx, { now, exceptOwner: owner });
  if (!priced.ok) return priced;
  // The real tax answer, after pricing (A05a).
  if (!orderingState(provider, priced.taxApproved).open) return { ok: false, error: RESERVE_SOON };
  const how = chooseFulfillment(ctx, now, input.form, ctx.reservationLeadHours, priced.shipping, contact.contact.name);
  if (!how.ok) return how;
  // Shipping priced live for the basket's box and weight (D67); the basket's own price is unchanged.
  const live = await withLiveShipping(ctx, how.value);
  if (!live.ok) return live;
  const fulfillment = live.value;
  // Taxed for where it goes (D65), exactly as the reserve page shows it.
  const taxBasis = taxBasisOf(ctx, fulfillment);
  const basket = retaxBasket(priced, taxBasis);
  const slot = fulfillment.slot;
  const grandTotalCents = basket.totalCents + fulfillment.shippingCents;

  const pay = paymentPlan(grandTotalCents, ctx.deposit, payInFull);
  const mismatch = shownTotalMismatch(input.form, pay.chargeNowCents);
  if (mismatch) return { ok: false, error: mismatch };
  const memberId = linkedMember(input.memberId);
  const earnPoints = pointsToEarn(ctx, memberId, basket.subtotalCents);
  const key = idempotencyKey(
    "reservation",
    input.draft,
    contact.contact,
    slot,
    payInFull,
    basket.totalCents,
    ...(input.submission ? [input.submission] : []),
    ...(memberId === null ? [] : [["member", memberId]]),
    ...(fulfillment.method === "ship" ? [["ship", fulfillment.address, fulfillment.shippingCents]] : []),
  );
  const token = urlToken("reservation", key);

  const unreconciled = await findUnreconciled(payload, "reservations", owner);
  if (unreconciled) return { ok: false, error: unknownPayment(unreconciled.number) };

  const finished = (await findByKey(payload, "reservations", key)) as Reservation | null;
  if (finished && finished.paymentStatus !== "deposit_pending" && finished.paymentStatus !== "failed") {
    if (finished.stockStatus === "held") await settleStock(payload, "reservations", finished, now);
    return { ok: true, number: finished.number, token };
  }

  const plan = await trackedOnly(payload, basket.plan, ctx, now, basket.untracked);
  const held = await holdStock(payload, { owner, plan, ...holdFor(ctx, now) });
  if (!held.ok) return { ok: false, error: "Some items in this basket have just sold out. Please go back and choose again." };

  let reservation: Reservation;
  try {
    reservation = await createOnce<Reservation>(payload, "reservations", key, {
      accessTokenHash: hashToken(token),
      testMode: provider.test,
      // Nothing is made until the deposit is paid; then requests are checked by staff first (GFT 06, A12, A14).
      reservationStatus: "awaiting_payment",
      paymentStatus: "deposit_pending",
      paymentAttempts: 0,
      customer: contact.contact,
      ...fulfillmentData(fulfillment),
      assembly: assemblyInstructions({ title: basket.title, basketSizeIn: basket.basketSizeIn, components: basket.components, message: input.draft.message, requests: input.draft.requests }),
      basket: { request: input.draft.request, title: basket.title, components: basket.components, packagingCents: basket.packagingCents, message: input.draft.message, requests: input.draft.requests },
      totalCents: grandTotalCents,
      taxCents: basket.taxCents,
      taxApproved: basket.taxApproved,
      taxLabel: taxLabelFor(taxBasis, basket.taxApproved),
      depositCents: pay.paidInFull ? grandTotalCents : pay.chargeNowCents,
      amountPaidCents: 0,
      balanceDueCents: grandTotalCents,
      rewards: { member: memberId, earnPoints },
      stockOwner: owner,
      stockPlan: serializePlan(plan),
      stockStatus: plan.length ? "held" : "none",
    });
    if (reservation.paymentStatus === "unknown") return { ok: false, error: unknownPayment(reservation.number) };
    if (reservation.paymentStatus === "deposit_pending" || reservation.paymentStatus === "failed") {
      if (plan.length && (reservation.stockStatus !== "held" || reservation.stockOwner !== owner)) {
        reservation = await payload.update({ collection: "reservations", id: reservation.id, data: { stockStatus: "held", stockOwner: owner, stockPlan: serializePlan(plan) }, overrideAccess: true });
      }
      // A retry charges the amount stored on the record, never one recomputed from today's settings (A05c).
      const chargeCents = reservation.depositCents;
      const paidInFull = chargeCents >= reservation.totalCents;
      const attempt = await beginAttempt(payload, "reservations", reservation);
      const charge = await chargeSafely(
        provider,
        {
          reference: reservation.number,
          amountCents: chargeCents,
          idempotencyKey: `${key}:${attempt}`,
          source: card.source,
          clientIp: input.clientIp,
          order: {
            email: reservation.customer.email,
            customerName: reservation.customer.name,
            phone: reservation.customer.phone,
            lines: basketCloverLines(basket),
            shippingCents: fulfillment.shippingCents,
            fulfillmentNote: `${reservation.number}: ${fulfillmentNote(fulfillment)}${paidInFull ? "" : `; balance ${formatCents(reservation.totalCents - chargeCents)} due at pickup`}`,
            customerNote: [input.draft.message && `Gift card: ${input.draft.message.replace(/\s+/g, " ")}`, input.draft.requests && `Requests: ${input.draft.requests}`].filter(Boolean).join(" | ") || undefined,
            shipTo: fulfillment.address,
            orderTotalCents: reservation.totalCents,
            tax: providerTaxFor(taxBasis),
          },
          onProviderOrder: rememberProviderOrder(payload, "reservations", reservation.id, provider.id),
        },
        ctx.chargeTimeoutMs,
      );
      if (charge.status === "unknown") {
        await payload.update({
          collection: "reservations",
          id: reservation.id,
          data: { paymentStatus: "unknown", payment: { provider: provider.id, reference: charge.reference, ...providerOrder(charge) }, stockNote: UNKNOWN_NOTE },
          overrideAccess: true,
        });
        return { ok: false, error: unknownPayment(reservation.number) };
      }
      reservation = await payload.update({
        collection: "reservations",
        id: reservation.id,
        data:
          charge.status === "paid"
            ? {
                paymentStatus: paidInFull ? "paid_in_full" : "deposit_paid",
                amountPaidCents: chargeCents,
                balanceDueCents: reservation.totalCents - chargeCents,
                payment: { provider: provider.id, reference: charge.reference, ...providerOrder(charge) },
                // `advanceWhenPaid` then confirms it, or sends it to staff review when there are requests (A12, A14).
              }
            : {
                paymentStatus: "failed",
                payment: { provider: provider.id, reference: charge.reference, ...providerOrder(charge) },
                ...(reservation.stockStatus === "held" ? { stockStatus: "released" as const } : {}),
              },
        overrideAccess: true,
      });
      if (charge.status !== "paid") {
        await releaseHolds(payload, owner, now);
        return { ok: false, error: provider.needsCardToken && charge.message ? charge.message : "The payment didn't go through. Please try again." };
      }
      console.info(`[reservation] ${reservation.number} reserved${reservation.testMode ? " (test)" : ""}`);
    }
  } catch (e) {
    await releaseHolds(payload, owner, now).catch(() => undefined);
    throw e;
  }

  await settleStock(payload, "reservations", reservation, now);
  await releaseHolds(payload, owner, now);
  return { ok: true, number: reservation.number, token };
}

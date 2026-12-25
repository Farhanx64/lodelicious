/**
 * Orders and basket reservations placed while signed in, with the rewards program off (D75): they are
 * linked to the member and listed in the account, and no points are worked out or posted.
 */
import type { Payload } from "payload";
import { beforeAll, describe, expect, it } from "vitest";

import type { Order, Reservation } from "@/payload-types";
import { loadCheckoutContext, placeOrder, reserveBasket, type BasketDraft } from "@/src/lib/checkout/service";
import { newSubmission } from "@/src/lib/checkout/submission";
import { balanceOf } from "@/src/lib/rewards/ledger";
import { customerStatus, joinMember, loadRewardsConfig, memberOrders, startPasswordReset, type MemberView } from "@/src/lib/rewards/members";
import { rewardsState } from "@/src/lib/rewards/program";

import { bagWith, FORM, makeProduct, NOW, setupWorld, type World } from "./inventory-fixtures";

let w: World;
let payload: Payload;
let draft: BasketDraft;
let counter = 0;

const LIVE = { APP_ENV: "production" };
const EXAMPLE = { enabled: true, pointsPerDollar: 5, welcomePoints: 50, programName: "Sweet Circle", terms: "Example terms.", rewards: [{ pointsRequired: 100, discountCents: 500 }] };

async function join(): Promise<MemberView> {
  const result = await joinMember(payload, { name: "Pat Member", email: `pat${++counter}@example.test`, password: "Sweet-Treats-2026" }, await loadRewardsConfig(payload), NOW, LIVE);
  if (!result.ok) throw new Error(result.error);
  return result.member;
}
const order = async (memberId: number | null, form: Record<string, unknown> = FORM) =>
  placeOrder(payload, { cartToken: await bagWith(w, (await makeProduct(w, { priceCents: 2000, stock: 50 })).id), form, submission: newSubmission("order"), memberId, now: NOW }, w.ctx);
const reserve = (memberId: number | null, payment: "deposit" | "full") =>
  reserveBasket(payload, { draft, form: { ...FORM, pickup: "2026-10-08|11:00", payment }, submission: newSubmission("reservation"), memberId, now: NOW }, w.ctx);
const placed = (r: { ok: boolean; number?: string; error?: string }) => {
  if (!r.ok) throw new Error(r.error);
  return r.number!;
};
const pointsRows = async () => (await payload.count({ collection: "reward-entries", overrideAccess: true })).totalDocs;

beforeAll(async () => {
  w = await setupWorld();
  payload = w.payload;
  const items = [];
  for (let i = 0; i < 6; i++) {
    const item = await makeProduct(w, { title: `Basket item ${i}`, stock: 50, priceCents: 300, basketEligible: true });
    items.push(await payload.update({ collection: "products", id: item.id, data: { giftTypes: ["sweet"] }, overrideAccess: true }));
  }
  draft = { request: { kind: "custom", size: "small", giftType: "sweet", budgetCents: null, selections: items.map((p) => ({ productId: String(p.id), quantity: 1 })) }, message: "", requests: "" };
  // As on live: switched on with example numbers, but not approved.
  await payload.updateGlobal({ slug: "rewards-settings", data: EXAMPLE, user: w.manager, overrideAccess: false });
  w.ctx = { ...w.ctx, rewards: (await loadCheckoutContext(payload, LIVE)).rewards };
});

describe("an unapproved program on the live store", () => {
  it("isn't active: joining asks for no terms and gives no points", async () => {
    expect(rewardsState(await loadRewardsConfig(payload), LIVE).active).toBe(false);
    expect(w.ctx.rewards.active).toBe(false);
    const member = await join();
    expect(member.pointsBalance).toBe(0);
    expect(await pointsRows()).toBe(0);
  });

  it("isn't named in the password reset email", async () => {
    const member = await join();
    const sent: { subject?: unknown; text?: unknown; html?: unknown }[] = [];
    const original = payload.sendEmail;
    payload.sendEmail = (async (m: { subject?: unknown }) => void sent.push(m)) as typeof payload.sendEmail;
    try {
      await startPasswordReset(payload, { email: member.email }, { ...LIVE, NEXT_PUBLIC_SITE_URL: "https://shop.example.test", EMAIL_FROM: "shop@example.test" }, NOW);
    } finally {
      payload.sendEmail = original;
    }
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0])).not.toMatch(/Sweet Circle|reward|points/i);
  });
});

describe("orders and reservations placed while signed in", () => {
  it("are linked and listed newest first, and post no points", async () => {
    const member = await join();
    const orderNumber = placed(await order(member.id));
    const deposit = placed(await reserve(member.id, "deposit"));
    const full = placed(await reserve(member.id, "full"));

    const o = (await payload.find({ collection: "orders", where: { number: { equals: orderNumber } }, depth: 0, overrideAccess: true })).docs[0] as Order;
    expect(o.rewards).toMatchObject({ member: member.id, redeemedPoints: 0, earnPoints: 0 });
    const list = await memberOrders(payload, member.id);
    expect(new Set(list.map((r) => r.number))).toEqual(new Set([orderNumber, deposit, full]));
    expect([...list].sort((x, y) => y.date.localeCompare(x.date))).toEqual(list);
    const r = (await payload.find({ collection: "reservations", where: { number: { equals: deposit } }, depth: 0, overrideAccess: true })).docs[0] as Reservation;
    expect(list.find((x) => x.number === deposit)).toMatchObject({ kind: "reservation", totalCents: r.totalCents, balanceDueCents: r.balanceDueCents });
    expect(r.balanceDueCents).toBeGreaterThan(0);
    expect(list.find((x) => x.number === full)).toMatchObject({ kind: "reservation", balanceDueCents: 0 });
    expect(await balanceOf(payload, member.id)).toBe(0);
    expect(await pointsRows()).toBe(0);
  });

  it("refuses a reward sent anyway", async () => {
    const member = await join();
    const [option] = w.ctx.rewards.config.options;
    expect(await order(member.id, { ...FORM, reward: option.id })).toMatchObject({ ok: false });
    expect(await pointsRows()).toBe(0);
  });

  it("are never matched by the email typed at checkout, or shown to someone else", async () => {
    const member = await join();
    const other = await join();
    placed(await order(null, { ...FORM, email: member.email }));
    placed(await order(other.id, { ...FORM, email: member.email }));
    expect(await memberOrders(payload, member.id)).toEqual([]);
    expect(await memberOrders(payload, other.id)).toHaveLength(1);
  });

  it("say Shipped, not Picked up, once a shipped record is completed", async () => {
    const paid = { paymentStatus: "paid" };
    expect(customerStatus({ ...paid, status: "completed", method: "ship" })).toBe("Shipped");
    expect(customerStatus({ ...paid, status: "ready", method: "ship" })).toBe("Ready to ship");
    expect(customerStatus({ ...paid, status: "completed", method: "pickup" })).toBe("Picked up");
    expect(customerStatus({ ...paid, status: "completed" })).toBe("Picked up");
    expect(customerStatus({ status: "completed", paymentStatus: "refunded", method: "ship" })).toBe("Refunded");

    const member = await join();
    const number = placed(await order(member.id));
    const [o] = (await payload.find({ collection: "orders", where: { number: { equals: number } }, depth: 0, overrideAccess: true })).docs;
    // Straight to the row: the method is frozen after checkout, and no status email is wanted here.
    await payload.db.updateOne({ collection: "orders", id: o.id, data: { ...o, fulfillmentStatus: "completed", fulfillment: { ...o.fulfillment, method: "ship" } } });
    expect(await memberOrders(payload, member.id)).toEqual([expect.objectContaining({ number, status: "Shipped" })]);
  });

  it("start earning once the program is approved, with no welcome points for members who joined before", async () => {
    const member = await join();
    await payload.updateGlobal({ slug: "rewards-settings", data: { approved: true }, user: w.owner, overrideAccess: false });
    const on = { ...w.ctx, rewards: (await loadCheckoutContext(payload, LIVE)).rewards };
    expect(on.rewards.active).toBe(true);
    const token = await bagWith(w, (await makeProduct(w, { priceCents: 2000, stock: 50 })).id);
    placed(await placeOrder(payload, { cartToken: token, form: FORM, submission: newSubmission("order"), memberId: member.id, now: NOW }, on));
    expect(await balanceOf(payload, member.id)).toBe(100);
  });
});

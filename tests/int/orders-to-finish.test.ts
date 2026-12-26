/**
 * "Orders to finish" on the staff dashboard (D77), against a real Payload: what is listed, each step,
 * who may do it, stale clicks and double taps, undo, and no second email. Nothing here can send.
 */
import type { Payload } from "payload";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Order, Reservation, User } from "@/payload-types";
import { advanceRecord, ordersToFinish, undoLast, undoOffer, unfinishedHref, type FinishItem } from "@/src/lib/dashboard/finish";
import type { FinishCollection } from "@/src/lib/dashboard/finish-steps";

import { getTestPayload } from "./payload-instance";

const session = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => session.headers }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { advanceOrder, undoOrder } from "@/app/(dashboard)/dashboard/actions";

let payload: Payload;
let owner: User;
let staff: User;
let viewer: User;
const mail: { to: string; subject: string }[] = [];
let down = false;
let seq = 0;
const PASSWORD = "test-password-123";

const SHIP_TO = { method: "ship", shippingCents: 895, shipTo: { name: "Pat", line1: "9 Ocean Ave", city: "Albany", state: "NY", zip: "12207" } };
const TRACKING = { carrier: "usps", tracking: "9400 1000 0000 0000 0000 00", note: "Thank you!", confirmed: true };

type Spec = { owed?: boolean; ship?: boolean; test?: boolean; note?: string; pay?: string; balance?: number; at?: string };

async function make(collection: FinishCollection, status: string, spec: Spec = {}): Promise<Order | Reservation> {
  const n = ++seq;
  down = spec.owed ?? false; // the confirmation goes out on create, unless email is down
  const orders = collection === "orders";
  const doc = await payload.create({
    collection,
    data: {
      number: `${orders ? "SP" : "SPR"}-${5000 + n}`,
      accessTokenHash: `hash-${n}`,
      idempotencyKey: `finish-${n}`,
      testMode: spec.test ?? false,
      paymentStatus: spec.pay ?? (orders ? "paid" : "paid_in_full"),
      customer: { name: `Customer ${n}`, email: `c${n}@example.test`, phone: "508-555-0100" },
      fulfillment: spec.ship ? SHIP_TO : { method: "pickup" },
      pickup: { date: "2026-10-06", start: "11:00", end: "12:00", label: spec.ship ? "Ships by mail" : "Tuesday, October 6, 11:00 AM–12:00 PM" },
      ...(spec.at ? { createdAt: spec.at } : {}),
      ...(orders
        ? {
            fulfillmentStatus: status,
            notes: spec.note ?? "",
            lines: ["Fudge box", "Turtles", "Bark", "Taffy"].map((title, i) => ({ title, option: i === 0 ? "Dark" : null, quantity: i + 1, lineTotalCents: 1000 })),
            totals: { subtotalCents: 4000, taxCents: 250, totalCents: 4250 },
          }
        : {
            reservationStatus: status,
            basket: { title: "Sweet basket — Small", requests: spec.note ?? "", components: [] },
            totalCents: 10000,
            taxCents: 588,
            depositCents: 2500,
            amountPaidCents: 10000 - (spec.balance ?? 0),
            balanceDueCents: spec.balance ?? 0,
          }),
    } as never,
    overrideAccess: true,
  });
  down = false;
  mail.length = 0; // the confirmation emails
  return doc as Order | Reservation;
}

const read = async (collection: FinishCollection, id: number) => (await payload.findByID({ collection, id, depth: 0, overrideAccess: true })) as unknown as Record<string, unknown> & { updatedAt: string; emails: Record<string, string | null> };
const item = async (collection: FinishCollection, id: number, user = owner): Promise<FinishItem> => {
  const found = (await ordersToFinish(payload, user, { limit: 500 })).items.find((i) => i.collection === collection && i.id === id);
  if (!found) throw new Error("not listed");
  return found;
};
/** What the browser sends when the button on this card is tapped. */
const click = (i: FinishItem, extra: Record<string, unknown> = {}) => ({ collection: i.collection, id: i.id, from: i.status, version: i.version, ...extra });
const step = async (collection: FinishCollection, id: number, extra: Record<string, unknown> = {}, user: User = owner) => advanceRecord(payload, user, click(await item(collection, id, user), extra));
const statusOf = async (collection: FinishCollection, id: number) => (await read(collection, id))[collection === "orders" ? "fulfillmentStatus" : "reservationStatus"];
const audits = async (collection: FinishCollection, id: number) => (await payload.find({ collection: "audit-log", where: { and: [{ target: { equals: collection } }, { targetId: { equals: String(id) } }, { action: { equals: "update" } }] }, sort: "id", depth: 0, overrideAccess: true })).docs;

beforeAll(async () => {
  payload = await getTestPayload();
  const user = async (email: string, roles: User["roles"], permissions?: User["permissions"]) =>
    ({ ...(await payload.create({ collection: "users", data: { email, password: PASSWORD, roles, ...(permissions ? { permissions } : {}) }, overrideAccess: true })), collection: "users" }) as User;
  owner = await user("lody@example.test", ["owner"]);
  staff = await user("staff@example.test", ["fulfillment"]);
  viewer = await user("viewer@example.test", ["fulfillment"], ["reviews"]);
  payload.sendEmail = async (message) => {
    if (down) throw new Error("connection refused");
    mail.push(message as never);
  };
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

beforeEach(() => {
  mail.length = 0;
  down = false;
  session.headers = new Headers();
});

describe("what is listed", () => {
  it("paid and unfinished from both collections, oldest first; nothing unpaid, finished or refunded", async () => {
    const expected: string[] = [];
    let hour = 0;
    const at = () => `2026-01-01T${String(hour++).padStart(2, "0")}:00:00.000Z`;
    for (const status of ["staff_review", "preparing", "ready", "shipped"]) {
      expected.push((await make("orders", status, { at: at() })).number);
      expected.push((await make("reservations", status, { at: at(), pay: "deposit_paid" })).number);
    }
    expected.push((await make("reservations", "confirmed", { at: at() })).number);
    const hidden: string[] = [];
    for (const status of ["completed", "canceled"]) for (const c of ["orders", "reservations"] as const) hidden.push((await make(c, status, { at: at() })).number);
    for (const pay of ["pending", "failed", "unknown", "refunded"]) hidden.push((await make("orders", "preparing", { at: at(), pay })).number);
    for (const pay of ["deposit_pending", "failed", "unknown", "refunded"]) hidden.push((await make("reservations", "preparing", { at: at(), pay })).number);

    const list = await ordersToFinish(payload, owner);
    expect(list.items.map((i) => i.number)).toEqual(expected);
    expect(list.items.some((i) => hidden.includes(i.number))).toBe(false);
    expect(list).toMatchObject({ total: 9, toPack: 5 }); // staff_review and preparing in both, and confirmed
  });

  it("is bounded, says how many there are, and links to the same records in the admin", async () => {
    const list = await ordersToFinish(payload, owner, { limit: 3 });
    expect(list.items).toHaveLength(3);
    expect(list.total).toBe(9);
    const q = new URL(unfinishedHref("reservations"), "https://x.test").searchParams;
    expect(Object.fromEntries(q)).toEqual({
      "where[and][0][paymentStatus][in][0]": "deposit_paid",
      "where[and][0][paymentStatus][in][1]": "paid_in_full",
      "where[and][1][reservationStatus][not_in][0]": "completed",
      "where[and][1][reservationStatus][not_in][1]": "canceled",
      sort: "createdAt",
    });
  });

  it("says who, what, where, how long, the note while it is unpacked, and the balance", async () => {
    const order = await make("orders", "staff_review", { note: "No nuts please", ship: true });
    expect(await item("orders", order.id)).toMatchObject({
      href: `/admin/collections/orders/${order.id}`,
      what: "1 × Fudge box (Dark), 2 × Turtles, 3 × Bark, and 1 more",
      where: "Ships to NY",
      statusText: "Needs a look first",
      note: "No nuts please",
      days: 0,
      test: false,
      emails: [],
    });
    const basket = await make("reservations", "ready", { pay: "deposit_paid", balance: 7500, note: "Blue bow" });
    expect(await item("reservations", basket.id)).toMatchObject({ what: "Sweet basket — Small", where: "Pickup: Tuesday, October 6, 11:00 AM–12:00 PM", balanceDueCents: 7500, note: "" });
  });

  it("marks test orders, and leaves them out of the To pack count", async () => {
    const before = (await ordersToFinish(payload, owner)).toPack;
    const test = await make("orders", "preparing", { test: true });
    expect((await item("orders", test.id)).test).toBe(true);
    expect((await ordersToFinish(payload, owner)).toPack).toBe(before);
  });
});

describe("each step, through the same hooks as the admin", () => {
  it.each(["orders", "reservations"] as const)("%s for pickup: review, preparing, ready (emails once), done (no email)", async (collection) => {
    const { id } = await make(collection, "staff_review", { note: "Read me" });
    expect(await step(collection, id)).toMatchObject({ ok: true, message: expect.stringContaining("No email was sent") });
    expect(await statusOf(collection, id)).toBe("preparing");
    expect(mail).toHaveLength(0);

    expect((await item(collection, id)).emails).toEqual(["customer_ready"]);
    expect(await step(collection, id)).toMatchObject({ ok: false, error: expect.stringMatching(/confirm/) });
    expect(await statusOf(collection, id)).toBe("preparing");
    expect(await step(collection, id, { confirmed: true })).toMatchObject({ ok: true, message: expect.stringContaining("Sent to the customer: the ready-for-pickup email.") });
    expect(await statusOf(collection, id)).toBe("ready");
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toMatch(/ready/i);

    expect(await step(collection, id)).toMatchObject({ ok: true });
    expect(await statusOf(collection, id)).toBe("completed");
    expect(mail).toHaveLength(1);
    await expect(item(collection, id)).rejects.toThrow("not listed");

    const field = collection === "orders" ? "fulfillmentStatus" : "reservationStatus";
    const entries = await audits(collection, id);
    expect(entries.map((e) => e.changes)).toEqual([
      [{ field, before: "staff_review", after: "preparing" }],
      [{ field, before: "preparing", after: "ready" }],
      [{ field, before: "ready", after: "completed" }],
    ]);
    expect(entries.every((e) => e.user === owner.id)).toBe(true);
  });

  it.each([["orders", "preparing"], ["reservations", "confirmed"]] as const)("%s shipped: needs the form, saves tracking and the note, emails once, then delivered", async (collection, from) => {
    const { id } = await make(collection, from, { ship: true });
    expect(await step(collection, id, { confirmed: true })).toEqual({ ok: false, error: "Choose the carrier." });
    expect(await step(collection, id, { ...TRACKING, tracking: "<b>" })).toMatchObject({ ok: false });
    expect(await statusOf(collection, id)).toBe(from);
    expect(await step(collection, id, TRACKING, staff)).toMatchObject({ ok: true });
    expect(await read(collection, id)).toMatchObject({ trackingCarrier: "usps", trackingNumber: "9400100000000000000000", customerMessage: "Thank you!" });
    expect(await statusOf(collection, id)).toBe("shipped");
    expect(mail.map((m) => m.subject)).toEqual([expect.stringMatching(/shipped/)]);
    expect((await item(collection, id)).step?.label).toBe("Delivered, all done");
    expect(await step(collection, id)).toMatchObject({ ok: true });
    expect(await statusOf(collection, id)).toBe("completed");
    expect(mail).toHaveLength(1);
  });

  it("completing a reservation leaves the balance and payment as they are", async () => {
    const { id } = await make("reservations", "ready", { pay: "deposit_paid", balance: 7500 });
    expect(await step("reservations", id)).toMatchObject({ ok: true });
    expect(await read("reservations", id)).toMatchObject({ reservationStatus: "completed", paymentStatus: "deposit_paid", balanceDueCents: 7500, amountPaidCents: 2500 });
  });

  it("says so when the email could not be sent", async () => {
    const { id } = await make("orders", "preparing");
    down = true;
    expect(await step("orders", id, { confirmed: true })).toMatchObject({ ok: true, message: expect.stringContaining("Not sent: the ready-for-pickup email.") });
    expect(await statusOf("orders", id)).toBe("ready");
  });
});

describe("who may do it", () => {
  it("without the orders permission: sees the list, can't change anything", async () => {
    const { id } = await make("orders", "preparing");
    const card = await item("orders", id, viewer);
    expect(await advanceRecord(payload, viewer, click(card, { confirmed: true }))).toMatchObject({ ok: false, error: expect.stringMatching(/permission/) });
    expect(await undoLast(payload, viewer, click(card))).toMatchObject({ ok: false, error: expect.stringMatching(/permission/) });
    expect(await undoOffer(payload, viewer)).toBeNull();
    expect(await statusOf("orders", id)).toBe("preparing");
  });

  it("the server actions go by the session cookie: signed out is refused, signed in works", async () => {
    const { id } = await make("orders", "staff_review");
    const body = click(await item("orders", id));
    for (const action of [advanceOrder, undoOrder]) expect(await action({ ...body, user: owner })).toMatchObject({ ok: false, error: expect.stringMatching(/signed out/) });
    expect(await statusOf("orders", id)).toBe("staff_review");
    const { token } = await payload.login({ collection: "users", data: { email: "staff@example.test", password: PASSWORD } });
    session.headers = new Headers({ Authorization: `JWT ${token}` });
    expect(await advanceOrder(body)).toMatchObject({ ok: true });
    expect((await audits("orders", id)).at(-1)?.user).toBe(staff.id);
  });

  it("refuses anything malformed", async () => {
    const { id } = await make("orders", "staff_review");
    const good = click(await item("orders", id));
    for (const bad of [{ collection: "users" }, { id: "1 OR 1=1" }, { id: -1 }, { from: "x'; --" }, { version: "now" }, { version: { a: 1 } }]) {
      expect(await advanceRecord(payload, owner, { ...good, ...bad })).toMatchObject({ ok: false });
    }
    expect(await advanceOrder(null)).toMatchObject({ ok: false });
    expect(await statusOf("orders", id)).toBe("staff_review");
  });
});

describe("stale clicks and double taps", () => {
  it("refuses a click from a page that is out of date, or for a record no longer paid", async () => {
    const { id } = await make("orders", "preparing");
    const old = click(await item("orders", id), { confirmed: true });
    await payload.update({ collection: "orders", id, data: { fulfillmentStatus: "canceled" }, user: owner, overrideAccess: false });
    expect(await advanceRecord(payload, owner, old)).toMatchObject({ ok: false, error: expect.stringMatching(/changed since the page loaded/) });
    expect(await statusOf("orders", id)).toBe("canceled");
    expect(mail).toHaveLength(0);

    const other = await make("orders", "preparing");
    const paid = click(await item("orders", other.id), { confirmed: true });
    await payload.update({ collection: "orders", id: other.id, data: { paymentStatus: "refunded" }, user: owner, overrideAccess: false });
    expect(await advanceRecord(payload, owner, { ...paid, version: (await read("orders", other.id)).updatedAt })).toMatchObject({ ok: false });
  });

  it.each(["orders", "reservations"] as const)("%s: several taps at once make one change, one audit entry and one email", async (collection) => {
    const { id } = await make(collection, "preparing");
    const tap = click(await item(collection, id), { confirmed: true });
    const results = await Promise.all([1, 2, 3, 4].map(() => advanceRecord(payload, owner, tap)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await advanceRecord(payload, owner, tap)).toMatchObject({ ok: false }); // and later
    expect(await statusOf(collection, id)).toBe("ready");
    expect(await audits(collection, id)).toHaveLength(1);
    expect(mail).toHaveLength(1);
  });
});

describe("undo", () => {
  const back = async (user = owner) => {
    const offer = await undoOffer(payload, user);
    if (!offer) throw new Error("no offer");
    return { offer, result: await undoLast(payload, user, { ...offer }) };
  };

  it.each(["orders", "reservations"] as const)("%s: returns to the status before, keeps the email marker, and redoing it sends nothing", async (collection) => {
    const { id, number } = await make(collection, "preparing");
    await step(collection, id, { confirmed: true });
    const sentAt = (await read(collection, id)).emails.readySentAt;
    expect(sentAt).toBeTruthy();
    const { offer, result } = await back();
    expect(offer).toMatchObject({ collection, id, number, from: "ready", to: "preparing", emailed: true });
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("can't be taken back") });
    expect(await statusOf(collection, id)).toBe("preparing");
    expect((await read(collection, id)).emails.readySentAt).toBe(sentAt);
    expect(await undoOffer(payload, owner)).toBeNull(); // an undo isn't itself undone

    expect(await item(collection, id)).toMatchObject({ emails: [], alreadyEmailed: true });
    expect(await step(collection, id)).toMatchObject({ ok: true, message: expect.stringContaining("No email was sent") });
    expect(mail).toHaveLength(1);
  });

  it("brings a reservation back to Confirmed, and a finished order back to the list", async () => {
    const basket = await make("reservations", "confirmed");
    await step("reservations", basket.id, { confirmed: true });
    await back();
    expect(await statusOf("reservations", basket.id)).toBe("confirmed");

    const { id } = await make("orders", "preparing", { ship: true });
    await step("orders", id, TRACKING);
    await step("orders", id);
    const { offer } = await back();
    expect(offer).toMatchObject({ from: "completed", to: "shipped", emailed: false });
    expect((await item("orders", id)).status).toBe("shipped");
    expect(mail.filter((m) => /shipped/.test(m.subject))).toHaveLength(1);
  });

  it("isn't offered once someone else changed the status, for another person, or after a day", async () => {
    const { id } = await make("orders", "staff_review");
    await step("orders", id);
    const offer = await undoOffer(payload, owner);
    expect(offer).toMatchObject({ id, to: "staff_review" });
    expect(await undoOffer(payload, staff)).not.toMatchObject({ id });
    expect(await undoOffer(payload, owner, new Date(Date.now() + 25 * 3_600_000))).toBeNull();
    await step("orders", id, { confirmed: true }, staff);
    expect(await undoOffer(payload, owner)).toBeNull();
    expect(await undoLast(payload, owner, { ...offer })).toMatchObject({ ok: false });
    expect(await statusOf("orders", id)).toBe("ready");
  });

  it("can't be aimed at another status or record, and two taps undo once", async () => {
    const { id } = await make("orders", "staff_review");
    const other = await make("orders", "ready");
    await step("orders", id);
    const offer = (await undoOffer(payload, owner))!;
    expect(await undoLast(payload, owner, { ...offer, id: other.id, from: "ready", version: other.updatedAt })).toMatchObject({ ok: false });
    const taps = await Promise.all([1, 2].map(() => undoLast(payload, owner, { ...offer, to: "completed" })));
    expect(taps.filter((r) => r.ok)).toHaveLength(1);
    expect(await statusOf("orders", id)).toBe("staff_review");
  });

  it("isn't offered when going back would itself email the customer", async () => {
    const { id } = await make("orders", "preparing");
    down = true;
    await step("orders", id, { confirmed: true }); // ready, but the email failed
    await step("orders", id);
    down = false;
    expect(await statusOf("orders", id)).toBe("completed");
    expect(await undoOffer(payload, owner)).toBeNull();
    expect(mail).toHaveLength(0);
  });
});

describe.each([
  ["orders", "order confirmation", /order .* confirmed/i],
  ["reservations", "reservation confirmation", /reserv/i],
] as const)("a confirmation that never went out: %s", (collection, name, subject) => {
  const toCustomer = (doc: Order | Reservation) => mail.filter((m) => m.to === doc.customer.email).map((m) => m.subject);
  const marker = async (id: number) => (await read(collection, id)).emails;

  it.each([
    ["staff_review", false, "preparing", []],
    ["preparing", false, "ready", ["customer_ready"]],
    ["ready", false, "completed", []],
    ["shipped", true, "completed", []],
    ["preparing", true, "shipped", ["customer_shipped"]],
  ] as const)("%s (ships: %s) to %s: warns, needs a confirm, and names every email sent", async (from, ship, to, also) => {
    // A record already ready or shipped may owe that email as well; give it its marker, as if it had gone out.
    const doc = await make(collection, from, { ship, owed: true });
    if (from === "ready" || from === "shipped") await payload.db.updateOne({ collection, id: doc.id, data: { emails: { [from === "ready" ? "readySentAt" : "shippedSentAt"]: new Date().toISOString() } }, req: undefined as never });
    expect((await marker(doc.id)).confirmationSentAt ?? null).toBeNull();
    expect((await item(collection, doc.id)).emails).toEqual(["customer", ...also]);

    const form = to === "shipped" ? { ...TRACKING, confirmed: undefined } : {};
    expect(await step(collection, doc.id, form)).toMatchObject({ ok: false, error: expect.stringMatching(/confirm/) });
    expect(await statusOf(collection, doc.id)).toBe(from);
    expect(mail).toHaveLength(0);

    const result = await step(collection, doc.id, { ...form, confirmed: true });
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining(`Sent to the customer: the ${name}`) });
    if (also.length) expect(result).toMatchObject({ message: expect.stringMatching(/ and the (ready-for-pickup|shipped) email\.$/) });
    expect(await statusOf(collection, doc.id)).toBe(to);
    expect(toCustomer(doc)).toHaveLength(1 + also.length);
    expect(toCustomer(doc)[0]).toMatch(subject);
    expect((await marker(doc.id)).confirmationSentAt).toBeTruthy();
    // It went out with this change, so undo says it can't be taken back.
    expect(await undoOffer(payload, owner)).toMatchObject({ id: doc.id, emailed: true });
  });

  it("says what was not sent, and undo is not offered while a save would send it", async () => {
    const doc = await make(collection, "staff_review", { owed: true });
    down = true;
    expect(await step(collection, doc.id, { confirmed: true })).toMatchObject({ ok: true, message: expect.stringContaining(`Not sent: the ${name}.`) });
    down = false;
    expect(await statusOf(collection, doc.id)).toBe("preparing");
    const now = await item(collection, doc.id);
    expect(now.emails).toEqual(["customer", "customer_ready"]);
    expect(await undoOffer(payload, owner)).toBeNull();
    expect(await undoLast(payload, owner, click(now))).toMatchObject({ ok: false });
    expect(await statusOf(collection, doc.id)).toBe("preparing");
    expect(mail).toHaveLength(0);
  });
});

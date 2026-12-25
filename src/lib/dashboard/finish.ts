/**
 * The server side of "Orders to finish" (D77): the list, the next-step button and Undo.
 *
 * Every status change is a normal `payload.update` as the signed-in person with access checks on, so
 * the audit log, emails, points, stock rules and Clover hooks run exactly as they do in the admin.
 *
 * Stale clicks and double taps: each button carries the status and `updatedAt` the page showed. Just
 * before the update, one conditional UPDATE moves `updatedAt` on only if both are still true, so of
 * two taps, tabs or people, one goes ahead and the others are told to look again. (Payload's own
 * update can't be made conditional; the email markers are claimed the same way, D44.)
 */
import type { Payload, Where } from "payload";

import type { AuditLog, Order, Reservation, User } from "@/payload-types";

import { can } from "../../access/roles";
import { dueEmails, MARKER } from "../email/due";
import { runBatch } from "../inventory/db";
import { CUSTOMER_EMAILS, daysWaiting, emailOutcome, FINISH_COLLECTIONS, FINISHED_STATUSES, nextStep, PAID_STATUSES, parseShipDetails, STATUS_FIELD, statusWords, TO_PACK_STATUSES, type CustomerEmail, type FinishCollection, type Step } from "./finish-steps";

export const FINISH_LIMIT = 50;
/** How long the dashboard offers to undo someone's last change. */
const UNDO_HOURS = 24;

type Doc = Order | Reservation;

export type FinishItem = {
  collection: FinishCollection;
  id: number;
  number: string;
  href: string;
  test: boolean;
  customer: string;
  what: string;
  where: string;
  status: string;
  statusText: string;
  days: number;
  /** The customer's note or requests, until it is packed. */
  note: string;
  balanceDueCents: number;
  step: Step | null;
  /** Every email this step sends the customer now, including a confirmation that never went out. */
  emails: CustomerEmail[];
  /** This step's email already went out, so doing it again sends nothing. */
  alreadyEmailed: boolean;
  ship: { carrier: string; tracking: string; note: string };
  /** What the page showed, sent back with the click. */
  version: string;
};

export type UndoOffer = { collection: FinishCollection; id: number; number: string; from: string; to: string; toText: string; fromText: string; emailed: boolean; version: string };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const statusOf = (collection: FinishCollection, doc: Doc): string => String((doc as unknown as Record<string, unknown>)[STATUS_FIELD[collection]] ?? "");
const ships = (doc: Doc): boolean => doc.fulfillment?.method === "ship";
const isPaid = (collection: FinishCollection, doc: Doc): boolean => PAID_STATUSES[collection].includes(String(doc.paymentStatus));

function whatOf(collection: FinishCollection, doc: Doc): string {
  if (collection === "reservations") return str(((doc as Reservation).basket as { title?: string } | null)?.title) || "Gift basket";
  const lines = Array.isArray((doc as Order).lines) ? ((doc as Order).lines as { title?: string; option?: string | null; quantity?: number }[]) : [];
  const shown = lines.slice(0, 3).map((l) => `${Number(l.quantity ?? 1)} × ${str(l.title) || "Item"}${str(l.option) ? ` (${str(l.option)})` : ""}`);
  return [...shown, ...(lines.length > 3 ? [`and ${lines.length - 3} more`] : [])].join(", ") || "Order";
}

const noteOf = (collection: FinishCollection, doc: Doc): string =>
  collection === "orders" ? str((doc as Order).notes) : str(((doc as Reservation).basket as { requests?: string } | null)?.requests);

/**
 * Every email saving `doc` with this status would send its customer. The email hook decides from the
 * saved record, so any save also sends a confirmation still owed, whatever the step is about.
 */
function customerEmailsFor(collection: FinishCollection, doc: Doc, status: string): CustomerEmail[] {
  const due = dueEmails(collection, { ...(doc as object), [STATUS_FIELD[collection]]: status });
  return CUSTOMER_EMAILS.filter((e) => due.includes(e));
}
const sentAt = (doc: Doc, email: CustomerEmail): string => doc.emails?.[MARKER[email]] ?? "";

function toItem(collection: FinishCollection, doc: Doc, now: Date): FinishItem {
  const status = statusOf(collection, doc);
  const step = nextStep(status, ships(doc));
  const state = str(doc.fulfillment?.shipTo?.state);
  return {
    collection,
    id: Number(doc.id),
    number: doc.number,
    href: `/admin/collections/${collection}/${doc.id}`,
    test: Boolean(doc.testMode),
    customer: str(doc.customer?.name) || "No name",
    what: whatOf(collection, doc),
    where: ships(doc) ? `Ships to ${state || "the customer"}` : `Pickup: ${str(doc.pickup?.label) || `${str(doc.pickup?.date)} ${str(doc.pickup?.start)}`.trim() || "time not set"}`,
    status,
    statusText: statusWords(status),
    days: daysWaiting(doc.createdAt, now),
    note: TO_PACK_STATUSES.includes(status) ? noteOf(collection, doc) : "",
    balanceDueCents: collection === "reservations" ? Math.max(0, Number((doc as Reservation).balanceDueCents ?? 0)) : 0,
    step,
    emails: step ? customerEmailsFor(collection, doc, step.to) : [],
    alreadyEmailed: Boolean(step?.email && sentAt(doc, step.email)),
    ship: { carrier: str(doc.trackingCarrier), tracking: str(doc.trackingNumber), note: str(doc.customerMessage) },
    version: doc.updatedAt,
  };
}

const unfinished = (collection: FinishCollection): Where => ({
  and: [{ paymentStatus: { in: PAID_STATUSES[collection] } }, { [STATUS_FIELD[collection]]: { not_in: FINISHED_STATUSES } }],
});

/** The same filter as a Payload admin list. */
export function unfinishedHref(collection: FinishCollection): string {
  const q = new URLSearchParams();
  PAID_STATUSES[collection].forEach((s, i) => q.set(`where[and][0][paymentStatus][in][${i}]`, s));
  FINISHED_STATUSES.forEach((s, i) => q.set(`where[and][1][${STATUS_FIELD[collection]}][not_in][${i}]`, s));
  q.set("sort", "createdAt");
  return `/admin/collections/${collection}?${q}`;
}

export type FinishList = { items: FinishItem[]; total: number; toPack: number };

/** Paid and unfinished, oldest first, from both collections; at most `limit` in all. */
export async function ordersToFinish(payload: Payload, user: User, opts: { now?: Date; limit?: number } = {}): Promise<FinishList> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? FINISH_LIMIT;
  const parts = await Promise.all(
    FINISH_COLLECTIONS.map(async (collection) => {
      const [found, pack] = await Promise.all([
        payload.find({ collection, where: unfinished(collection), sort: "createdAt", limit, depth: 0, user, overrideAccess: false }),
        payload.count({
          collection,
          where: { and: [{ paymentStatus: { in: PAID_STATUSES[collection] } }, { [STATUS_FIELD[collection]]: { in: TO_PACK_STATUSES } }, { testMode: { not_equals: true } }] },
          user,
          overrideAccess: false,
        }),
      ]);
      return { rows: (found.docs as Doc[]).map((doc) => ({ at: doc.createdAt, item: toItem(collection, doc, now) })), total: found.totalDocs, toPack: pack.totalDocs };
    }),
  );
  return {
    items: parts.flatMap((p) => p.rows).sort((a, b) => a.at.localeCompare(b.at)).slice(0, limit).map((r) => r.item),
    total: parts.reduce((n, p) => n + p.total, 0),
    toPack: parts.reduce((n, p) => n + p.toPack, 0),
  };
}

// ---------------------------------------------------------------- the buttons

export type FinishResult = { ok: true; message: string } | { ok: false; error: string };

const SIGNED_OUT = "You're signed out. Sign in again, then try once more.";
const NOT_ALLOWED = "You don't have permission to update orders. The owner can turn it on in Staff accounts.";
const STALE = "This order changed since the page loaded, so nothing was done. Check it and try again.";
const FAILED = "That didn't save. Please try again, or open the order.";

type Target = { collection: FinishCollection; id: number; from: string; version: string };

function parseTarget(raw: Record<string, unknown>): Target | null {
  const collection = FINISH_COLLECTIONS.find((c) => c === raw.collection);
  const { from, version } = raw;
  if (!collection || !/^[1-9]\d{0,11}$/.test(String(raw.id ?? ""))) return null;
  if (typeof from !== "string" || !/^[a-z_]{1,30}$/.test(from)) return null;
  if (typeof version !== "string" || !/^\d{4}-\d\d-\d\dT[\d:.]{8,15}Z$/.test(version)) return null;
  return { collection, id: Number(raw.id), from, version };
}

/** Everything both buttons check first. */
async function open(payload: Payload, user: User | null, raw: Record<string, unknown>): Promise<{ ok: true; user: User; target: Target; doc: Doc } | { ok: false; error: string }> {
  if (!user) return { ok: false, error: SIGNED_OUT };
  if (!can(user as Parameters<typeof can>[0], "orders")) return { ok: false, error: NOT_ALLOWED };
  const target = parseTarget(raw);
  if (!target) return { ok: false, error: "Something was missing from that request. Reload the page and try again." };
  const doc = (await payload.findByID({ collection: target.collection, id: target.id, depth: 0, user, overrideAccess: false, disableErrors: true })) as Doc | null;
  if (!doc) return { ok: false, error: "That order can't be found any more." };
  return { ok: true, user, target, doc };
}

/** True when this caller may go ahead: the record is still exactly as the page showed it. */
async function claim(payload: Payload, t: Target, now: Date): Promise<boolean> {
  const column = t.collection === "orders" ? "fulfillment_status" : "reservation_status";
  // Always a new value, even within the same millisecond or with a clock that is behind.
  const next = new Date(Math.max(now.getTime(), Date.parse(t.version) + 1)).toISOString();
  const [result] = await runBatch(payload, [
    { sql: `UPDATE ${t.collection} SET updated_at = :next WHERE id = :id AND ${column} = :from AND updated_at = :version`, args: { next, id: t.id, from: t.from, version: t.version } },
  ]);
  return result.rowsAffected === 1;
}

async function save(payload: Payload, user: User, t: Target, data: Record<string, unknown>): Promise<Doc | null> {
  try {
    await payload.update({ collection: t.collection, id: t.id, data: data as never, depth: 0, user, overrideAccess: false });
    // Read again: the email markers are written after the save.
    return (await payload.findByID({ collection: t.collection, id: t.id, depth: 0, user, overrideAccess: false })) as Doc;
  } catch (e) {
    console.error(`[dashboard] ${t.collection} ${t.id}: status change failed: ${e instanceof Error ? e.name : "unknown error"}`);
    return null;
  }
}

/** Does the record's next step. A save that would email the customer anything needs `confirmed`; shipping needs the form. */
export async function advanceRecord(payload: Payload, user: User | null, raw: Record<string, unknown>, now = new Date()): Promise<FinishResult> {
  const opened = await open(payload, user, raw);
  if (!opened.ok) return opened;
  const { target, doc } = opened;
  if (!isPaid(target.collection, doc) || statusOf(target.collection, doc) !== target.from || doc.updatedAt !== target.version) return { ok: false, error: STALE };
  const step = nextStep(target.from, ships(doc));
  if (!step) return { ok: false, error: "There's nothing left to do on this one." };

  const data: Record<string, unknown> = { [STATUS_FIELD[target.collection]]: step.to };
  if (step.kind === "ship") {
    const details = parseShipDetails(raw);
    if (!details.ok) return details;
    Object.assign(data, details.value);
  }
  const expected = customerEmailsFor(target.collection, doc, step.to);
  if (expected.length && raw.confirmed !== true) return { ok: false, error: "This emails the customer, so please confirm it first." };

  if (!(await claim(payload, target, now))) return { ok: false, error: STALE };
  const saved = await save(payload, opened.user, target, data);
  if (!saved) return { ok: false, error: FAILED };
  // What happened, from the markers: the ones set by this save, and the ones still empty.
  const sent = CUSTOMER_EMAILS.filter((e) => !sentAt(doc, e) && sentAt(saved, e));
  const missed = expected.filter((e) => !sentAt(saved, e));
  return { ok: true, message: `${doc.number}: ${statusWords(step.to)}. ${emailOutcome(target.collection, sent, missed)}` };
}

// ---------------------------------------------------------------- undo

type StatusChange = { collection: FinishCollection; before: string; after: string };

function statusChangeIn(entry: Pick<AuditLog, "target" | "changes">): StatusChange | null {
  const collection = FINISH_COLLECTIONS.find((c) => c === entry.target);
  if (!collection || !Array.isArray(entry.changes)) return null;
  const change = (entry.changes as { field?: string; before?: unknown; after?: unknown }[]).find((c) => c.field === STATUS_FIELD[collection]);
  return change ? { collection, before: String(change.before ?? ""), after: String(change.after ?? "") } : null;
}

const latest = async (payload: Payload, where: Where) =>
  // Staff without "system" can't read the audit log; here it only answers "what did you just do?".
  (await payload.find({ collection: "audit-log", where, sort: "-id", limit: 20, depth: 0, overrideAccess: true })).docs;

/**
 * This person's last status change, if it can be undone: it is a step the buttons make, nobody has
 * changed the status since, and going back wouldn't itself send the customer anything. Read from the audit
 * log, so it survives a reload and nothing the browser sends decides what the status goes back to.
 */
export async function undoOffer(payload: Payload, user: User | null, now = new Date()): Promise<UndoOffer | null> {
  if (!user || !can(user as Parameters<typeof can>[0], "orders")) return null;
  const since = new Date(now.getTime() - UNDO_HOURS * 3_600_000).toISOString();
  const mine = (await latest(payload, { and: [{ user: { equals: user.id } }, { target: { in: [...FINISH_COLLECTIONS] } }, { createdAt: { greater_than: since } }] })).find((e) => statusChangeIn(e));
  if (!mine) return null;
  const { collection, before, after } = statusChangeIn(mine)!;
  const onRecord = (await latest(payload, { and: [{ target: { equals: collection } }, { targetId: { equals: mine.targetId } }] })).find((e) => statusChangeIn(e));
  if (onRecord?.id !== mine.id) return null;
  const doc = (await payload.findByID({ collection, id: mine.targetId, depth: 0, user, overrideAccess: false, disableErrors: true })) as Doc | null;
  if (!doc || !isPaid(collection, doc) || statusOf(collection, doc) !== after) return null;
  const step = nextStep(before, ships(doc));
  if (step?.to !== after) return null;
  if (customerEmailsFor(collection, doc, before).length) return null;
  return {
    collection,
    id: Number(doc.id),
    number: doc.number,
    from: after,
    to: before,
    fromText: statusWords(after),
    toText: statusWords(before),
    // Any customer email since that change (the audit entry is written just before the emails go).
    emailed: CUSTOMER_EMAILS.some((e) => Date.parse(sentAt(doc, e)) >= Date.parse(mine.createdAt)),
    version: doc.updatedAt,
  };
}

/** Puts the record back to the status it had before this person's last change. Never clears an email marker. */
export async function undoLast(payload: Payload, user: User | null, raw: Record<string, unknown>, now = new Date()): Promise<FinishResult> {
  const opened = await open(payload, user, raw);
  if (!opened.ok) return opened;
  const { target } = opened;
  const offer = await undoOffer(payload, opened.user, now);
  if (!offer || offer.collection !== target.collection || offer.id !== target.id || offer.from !== target.from || offer.version !== target.version) {
    return { ok: false, error: "That can't be undone any more because the order has changed. Open the order to fix its status." };
  }
  if (!(await claim(payload, target, now))) return { ok: false, error: STALE };
  if (!(await save(payload, opened.user, target, { [STATUS_FIELD[target.collection]]: offer.to }))) return { ok: false, error: FAILED };
  return { ok: true, message: `${offer.number} is back to: ${offer.toText}.${offer.emailed ? " The email already sent can't be taken back." : ""}` };
}

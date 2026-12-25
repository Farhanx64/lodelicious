/**
 * Finds records that owe an email and sends it (D44). The body of `scripts/send-pending-emails.ts`, kept in
 * `src/lib` so a test can run it against a test database.
 */
import type { Payload, Where } from "payload";

import type { EnvLike } from "../app-env";
import type { EmailKind, RecordKind } from "./due";
import { sendDueEmails } from "./notify";

const BATCH = 200;

/**
 * The retry job emails a customer only about a record that changed in the last 72 hours (D78). After a
 * long outage, a confirmation or "has shipped" email weeks late would confuse more than help. Staff
 * alerts have no limit: a missed one is still work to do. Saving the record in the admin still sends
 * whatever it owes, which is how staff send a late one on purpose.
 */
export const CUSTOMER_RETRY_MS = 72 * 60 * 60_000;
const CUSTOMER_KINDS: readonly EmailKind[] = ["customer", "customer_ready", "customer_shipped"];

/** The customer emails this record is now too old to get from the retry job. */
export function staleKinds(updatedAt: string | null | undefined, now: Date): readonly EmailKind[] {
  const changed = Date.parse(updatedAt ?? "");
  return Number.isFinite(changed) && now.getTime() - changed <= CUSTOMER_RETRY_MS ? [] : CUSTOMER_KINDS;
}

const empty = (field: string): Where => ({ [`emails.${field}`]: { exists: false } });

/** Records that might owe an email. The exact decision is `dueEmails`, applied again to each record. */
function candidates(collection: RecordKind): Where {
  if (collection === "inquiries") return { or: [empty("confirmationSentAt"), empty("staffNotifiedAt")] };
  const paid = collection === "orders" ? ["paid"] : ["deposit_paid", "paid_in_full"];
  const status = { paymentStatus: { in: paid } };
  const statusField = collection === "orders" ? "fulfillmentStatus" : "reservationStatus";
  const pickup: Where = { or: [{ "fulfillment.method": { equals: "pickup" } }, { "fulfillment.method": { exists: false } }] };
  return {
    or: [
      { and: [status, { or: [empty("confirmationSentAt"), empty("staffNotifiedAt")] }] },
      { and: [{ paymentStatus: { equals: "unknown" } }, empty("unknownNotifiedAt")] },
      { and: [status, { stockStatus: { equals: "needs_attention" } }, empty("attentionNotifiedAt")] },
      // Status emails (D64).
      { and: [status, { [statusField]: { equals: "ready" } }, pickup, empty("readySentAt")] },
      { and: [status, { [statusField]: { equals: "shipped" } }, empty("shippedSentAt")] },
    ],
  };
}

export type PendingReport = { records: number; sent: number; failed: number };

export async function sendPendingEmails(payload: Payload, opts: { env?: EnvLike; now?: Date } = {}): Promise<PendingReport> {
  const report: PendingReport = { records: 0, sent: 0, failed: 0 };
  for (const collection of ["orders", "reservations", "inquiries"] as const) {
    const { docs } = await payload.find({ collection, where: candidates(collection), limit: BATCH, depth: 0, sort: "createdAt", overrideAccess: true });
    for (const doc of docs) {
      const r = await sendDueEmails(payload, collection, doc, { ...opts, skip: staleKinds(doc.updatedAt, opts.now ?? new Date()) });
      if (r.sent.length || r.failed.length) report.records++;
      report.sent += r.sent.length;
      report.failed += r.failed.length;
    }
  }
  return report;
}

/**
 * "Orders to finish" on the staff dashboard (D77): what each paid, unfinished order or reservation
 * needs next. Pure and framework free, so the page and the server work from the same rules.
 *
 * It only uses statuses the two collections already have. Orders go staff_review → preparing → ready
 * or shipped → completed; reservations are the same with "confirmed" (paid, not started) as well.
 */
export type FinishCollection = "orders" | "reservations";
export const FINISH_COLLECTIONS = ["orders", "reservations"] as const;

export const STATUS_FIELD = { orders: "fulfillmentStatus", reservations: "reservationStatus" } as const;
export const PAID_STATUSES: Record<FinishCollection, string[]> = { orders: ["paid"], reservations: ["deposit_paid", "paid_in_full"] };
/** Nothing left to do. (A refund is a payment status, so refunded records are already left out by "paid".) */
export const FINISHED_STATUSES = ["completed", "canceled"];
/** Paid and still in the shop's hands. A paid record should never stay "awaiting payment", but if one does it needs a look too. */
export const TO_PACK_STATUSES = ["awaiting_payment", "staff_review", "confirmed", "preparing"];

/** The emails a customer can get from a save (the email code's own kinds, D44, D64). Staff alerts are not listed. */
export const CUSTOMER_EMAILS = ["customer", "customer_ready", "customer_shipped"] as const;
export type CustomerEmail = (typeof CUSTOMER_EMAILS)[number];

export function emailName(collection: FinishCollection, email: CustomerEmail): string {
  if (email === "customer") return collection === "orders" ? "order confirmation" : "reservation confirmation";
  return email === "customer_ready" ? "ready-for-pickup email" : "shipped email";
}

/** What tapping the button sends, in words. A confirmation is only ever owed because it failed to go out before. */
export function emailWarning(collection: FinishCollection, emails: readonly CustomerEmail[]): string {
  const step = emails.find((e) => e !== "customer");
  const confirmation = emails.includes("customer") ? `sends the ${emailName(collection, "customer")} they never got.` : "";
  if (!step) return confirmation && `This ${confirmation}`;
  return `This sends the customer the ${emailName(collection, step)}.${confirmation && ` It also ${confirmation}`}`;
}

/** What the save did send, and what it should have sent but didn't. */
export function emailOutcome(collection: FinishCollection, sent: readonly CustomerEmail[], missed: readonly CustomerEmail[]): string {
  const names = (list: readonly CustomerEmail[]) => list.map((e) => `the ${emailName(collection, e)}`).join(" and ");
  if (!sent.length && !missed.length) return "No email was sent.";
  return [sent.length ? `Sent to the customer: ${names(sent)}.` : "", missed.length ? `Not sent: ${names(missed)}. Open the record to check, or call them.` : ""].filter(Boolean).join(" ");
}

export type StepKind = "start" | "ready" | "ship" | "done";
export type Step = {
  kind: StepKind;
  to: "preparing" | "ready" | "shipped" | "completed";
  label: string;
  /** The email this status sends the customer the first time (D64). */
  email: Exclude<CustomerEmail, "customer"> | null;
};

const START: Step = { kind: "start", to: "preparing", label: "Looks good, start preparing", email: null };
const READY: Step = { kind: "ready", to: "ready", label: "Ready for pickup", email: "customer_ready" };
const SHIP: Step = { kind: "ship", to: "shipped", label: "Mark shipped", email: "customer_shipped" };
const PICKED_UP: Step = { kind: "done", to: "completed", label: "Picked up, all done", email: null };
const DELIVERED: Step = { kind: "done", to: "completed", label: "Delivered, all done", email: null };

/** The one next step, or null when there is nothing left to do. */
export function nextStep(status: string, ships: boolean): Step | null {
  switch (status) {
    case "awaiting_payment":
    case "staff_review":
      return START;
    case "confirmed":
    case "preparing":
      return ships ? SHIP : READY;
    case "ready":
      return ships ? SHIP : PICKED_UP;
    case "shipped":
      return ships ? DELIVERED : PICKED_UP;
    default:
      return null;
  }
}

const STATUS_WORDS: Record<string, string> = {
  awaiting_payment: "Paid, needs a look",
  staff_review: "Needs a look first",
  confirmed: "Confirmed, not started",
  preparing: "Preparing",
  ready: "Ready, waiting for pickup",
  shipped: "Shipped, on its way",
  completed: "All done",
  canceled: "Canceled",
};
export const statusWords = (status: string): string => STATUS_WORDS[status] ?? status;

const SHOP_TZ = "America/New_York";
const day = (d: Date) => Date.parse(`${d.toLocaleDateString("en-CA", { timeZone: SHOP_TZ })}T00:00:00Z`);

/** Whole calendar days in the shop's time zone since it was placed. */
export function daysWaiting(createdAt: string, now: Date): number {
  return Math.max(0, Math.round((day(now) - day(new Date(createdAt))) / 86_400_000));
}
export const waitingWords = (days: number): string => (days === 0 ? "Placed today" : `Waiting ${days} day${days === 1 ? "" : "s"}`);

export const NOTE_MAX = 600;
export const CARRIERS = [
  { value: "usps", label: "USPS" },
  { value: "ups", label: "UPS" },
  { value: "fedex", label: "FedEx" },
  { value: "other", label: "Other" },
] as const;
export type CarrierValue = (typeof CARRIERS)[number]["value"];

export type ShipDetails = { trackingCarrier: CarrierValue; trackingNumber: string; customerMessage: string };

/** Checks the "Mark shipped" form. The number is needed except for "Other" (a local drop-off has none). */
export function parseShipDetails(raw: { carrier?: unknown; tracking?: unknown; note?: unknown }): { ok: true; value: ShipDetails } | { ok: false; error: string } {
  const carrier = CARRIERS.find((c) => c.value === raw.carrier)?.value;
  if (!carrier) return { ok: false, error: "Choose the carrier." };
  const typed = typeof raw.tracking === "string" ? raw.tracking.trim() : "";
  const number = typed.replace(/[\s-]/g, "").toUpperCase();
  if (!number && (typed || carrier !== "other")) return { ok: false, error: "Enter the tracking number from the label." };
  if (number && !/^[A-Z0-9]{6,40}$/.test(number)) return { ok: false, error: "That tracking number doesn't look right. Use only the letters and numbers on the label." };
  const note = (typeof raw.note === "string" ? raw.note : "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim();
  if (note.length > NOTE_MAX) return { ok: false, error: `Keep the note to ${NOTE_MAX} characters.` };
  return { ok: true, value: { trackingCarrier: carrier, trackingNumber: number, customerMessage: note } };
}

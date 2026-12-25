"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { advanceOrder, undoOrder } from "@/app/(dashboard)/dashboard/actions";
import type { FinishItem, FinishResult, UndoOffer } from "@/src/lib/dashboard/finish";
import { CARRIERS, emailWarning, NOTE_MAX, parseShipDetails, waitingWords } from "@/src/lib/dashboard/finish-steps";
import { formatCents } from "@/src/lib/money";

const button = "inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-base font-semibold disabled:cursor-wait disabled:opacity-60";
const primary = `${button} bg-coastal-deep text-white hover:opacity-90`;
const quiet = `${button} border border-gold bg-paper text-ink hover:bg-ivory`;
const input = "min-h-11 w-full rounded-lg border border-ink-soft bg-paper px-3 py-2 text-base";

/** Taps this soon after a button appears are the second half of a double tap on the one it replaced. */
const DOUBLE_TAP_MS = 600;

type Send = (work: () => Promise<FinishResult>) => Promise<void>;

/**
 * Paid orders and reservations still to finish, one next step each (D77). The server decides the step
 * and checks every click again; this only shows it, asks before a customer is emailed, and says what
 * happened in one place that takes focus, because the card itself may be gone.
 */
export function OrdersToFinish({ items, undo, canUpdate }: { items: FinishItem[]; undo: UndoOffer | null; canUpdate: boolean }) {
  const [result, setResult] = useState<FinishResult | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const message = useRef<HTMLDivElement>(null);

  const send: Send = async (work) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      setResult(await work());
    } catch {
      setResult({ ok: false, error: "We couldn't reach the shop's server. Reload the page to see whether it saved." });
    } finally {
      running.current = false;
      setBusy(false);
      message.current?.focus();
    }
  };

  return (
    <>
      <div ref={message} tabIndex={-1} role="status" aria-live="polite" className="scroll-mt-4 rounded-xl focus:outline-none">
        {result && <p className={`mb-3 rounded-xl border bg-paper p-4 font-semibold ${result.ok ? "border-success text-success" : "border-error text-error"}`}>{result.ok ? result.message : result.error}</p>}
      </div>

      {canUpdate && undo && <Undo key={`${undo.number}-${undo.version}`} undo={undo} busy={busy} send={send} />}

      {items.length === 0 ? (
        <p className="rounded-2xl border border-line bg-paper p-6 text-lg shadow-sm">All caught up. There are no paid orders waiting.</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            // A new status or version is a new card, so nothing half-open carries over to the next step.
            <Card key={`${item.collection}-${item.id}-${item.version}`} item={item} canUpdate={canUpdate} busy={busy} send={send} />
          ))}
        </ul>
      )}
    </>
  );
}

/** Ignores the second tap of a double tap that lands on a button that has only just appeared. */
function useSettled(shown: unknown) {
  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
  }, [shown]);
  return () => performance.now() - since.current > DOUBLE_TAP_MS;
}

function Undo({ undo, busy, send }: { undo: UndoOffer; busy: boolean; send: Send }) {
  const settled = useSettled(undo.version);
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-ivory p-4">
      <p className="min-w-0 flex-1 basis-56">
        Your last change: <strong>{undo.number}</strong>, {undo.fromText}.
        {undo.emailed && <span className="block text-sm">Undo changes the status only. The email already sent can&rsquo;t be taken back.</span>}
      </p>
      <button
        type="button"
        className={quiet}
        disabled={busy}
        onClick={() => settled() && void send(() => undoOrder({ collection: undo.collection, id: undo.id, from: undo.from, version: undo.version }))}
      >
        Undo<span className="sr-only"> the last change to {undo.number}</span>
      </button>
    </div>
  );
}

function Card({ item, canUpdate, busy, send }: { item: FinishItem; canUpdate: boolean; busy: boolean; send: Send }) {
  const { step } = item;
  const [asking, setAsking] = useState(false);
  const settled = useSettled(asking);
  const titleId = useId();
  const main = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (asking) panel.current?.focus();
    else if (returnFocus.current) main.current?.focus();
    returnFocus.current = asking;
  }, [asking]);

  // Emails, the shipping form and taking a balance are asked about first; the rest is one tap.
  const asks = step !== null && (item.emails.length > 0 || step.kind === "ship" || (step.kind === "done" && item.balanceDueCents > 0));
  const go = (extra: Record<string, unknown> = {}) => void send(() => advanceOrder({ collection: item.collection, id: item.id, from: item.status, version: item.version, ...extra }));
  const warning = emailWarning(item.collection, item.emails);
  const name = <span className="sr-only">, {item.number}</span>;

  return (
    <li aria-labelledby={titleId} className={`flex min-w-0 flex-col rounded-2xl border bg-paper p-4 shadow-sm ${item.test ? "border-dashed border-error" : "border-line"}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h3 id={titleId} className="flex items-center gap-2 text-2xl font-semibold">
          <Link href={item.href} className="inline-flex min-h-11 items-center">
            {item.number}
          </Link>
          {item.test && <strong className="rounded bg-error px-2 py-0.5 font-sans text-sm text-white">TEST</strong>}
        </h3>
        <p className={`text-sm ${item.days >= 3 ? "font-semibold text-error" : "text-ink-soft"}`}>{waitingWords(item.days)}</p>
      </div>
      {item.test && <p className="mb-1 text-sm font-semibold text-error">Test order: no money was paid. Don&rsquo;t pack it.</p>}
      <p className="text-lg font-semibold break-words">{item.customer}</p>
      <p className="break-words">{item.what}</p>
      <p>{item.where}</p>
      <p className="mt-2">
        <span className="text-ink-soft">Status: </span>
        <strong>{item.statusText}</strong>
      </p>
      {item.balanceDueCents > 0 && <p className="mt-1 font-semibold text-error">Balance due {formatCents(item.balanceDueCents)}</p>}
      {item.note && (
        <div className="mt-3 rounded-lg border-l-4 border-gold bg-ivory p-3">
          <p className="text-sm font-semibold">Customer&rsquo;s note</p>
          <p className="break-words whitespace-pre-line">{item.note}</p>
        </div>
      )}

      {canUpdate && step && (
        <div className="mt-auto pt-4">
          {!asking ? (
            <>
              <button ref={main} type="button" className={`${primary} w-full`} disabled={busy} onClick={() => settled() && (asks ? setAsking(true) : go())}>
                {step.label}
                {name}
              </button>
              {warning && <p className="mt-1 text-center text-sm text-ink-soft">{warning} You&rsquo;ll be asked to confirm.</p>}
              {item.alreadyEmailed && <p className="mt-1 text-center text-sm text-ink-soft">The customer already got the {step.kind === "ship" ? "shipped" : "ready-for-pickup"} email. It won&rsquo;t be sent again.</p>}
            </>
          ) : (
            <div ref={panel} tabIndex={-1} role="group" aria-label={`${step.label}, ${item.number}`} className="rounded-xl border border-gold bg-ivory p-3 focus:outline-none">
              {step.kind === "ship" ? (
                <ShipForm item={item} busy={busy} onSend={(details) => settled() && go({ ...details, confirmed: true })} onCancel={() => setAsking(false)} />
              ) : (
                <>
                  {warning && <p className="mb-3">{warning}</p>}
                  <BalanceInEmail item={item} />
                  {step.kind === "done" && item.balanceDueCents > 0 && (
                    <p className="mb-3">
                      <strong>Balance due {formatCents(item.balanceDueCents)}.</strong> Has it been paid? This doesn&rsquo;t record the payment: do that on the reservation.
                    </p>
                  )}
                  {item.emails.includes("customer_ready") && (
                    <>
                      {item.balanceDueCents > 0 && <p className="mb-3 font-semibold">Balance due {formatCents(item.balanceDueCents)} at pickup.</p>}
                      {item.ship.note && <p className="mb-3 text-sm break-words whitespace-pre-line">Your note goes with it: {item.ship.note}</p>}
                    </>
                  )}
                  <Choices busy={busy} yes={item.emails.length === 0 ? "Yes, all done" : step.kind === "done" ? "Yes, all done and email" : "Yes, email the customer"} onYes={() => settled() && go({ confirmed: true })} onCancel={() => setAsking(false)} name={item.number} />
                </>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** A late reservation confirmation states the balance as it is on the record now, so staff check it first. */
function BalanceInEmail({ item }: { item: FinishItem }) {
  if (item.balanceDueCents <= 0 || !item.emails.includes("customer")) return null;
  return (
    <p className="mb-3 rounded-lg border border-error bg-paper p-3">
      <strong>The confirmation will say Balance due {formatCents(item.balanceDueCents)}.</strong> If that&rsquo;s wrong,{" "}
      <Link href={item.href} className="underline">
        correct the amounts on {item.number}
      </Link>{" "}
      first.
    </p>
  );
}

function Choices({ busy, yes, onYes, onCancel, name }: { busy: boolean; yes: string; onYes?: () => void; onCancel: () => void; name: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <button type={onYes ? "button" : "submit"} className={`${primary} grow`} disabled={busy} onClick={onYes}>
        {busy ? "Saving…" : yes}
        <span className="sr-only">, {name}</span>
      </button>
      <button type="button" className={quiet} disabled={busy} onClick={onCancel}>
        Not yet
      </button>
    </div>
  );
}

function ShipForm({ item, busy, onSend, onCancel }: { item: FinishItem; busy: boolean; onSend: (details: { carrier: string; tracking: string; note: string }) => void; onCancel: () => void }) {
  const id = useId();
  const [carrier, setCarrier] = useState(item.ship.carrier);
  const [error, setError] = useState("");
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const details = { carrier, tracking: String(form.get("tracking") ?? ""), note: String(form.get("note") ?? "") };
    // The server checks this again; here it keeps a typing mistake next to the form.
    const checked = parseShipDetails(details);
    setError(checked.ok ? "" : checked.error);
    if (checked.ok) onSend(details);
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label htmlFor={`${id}-carrier`} className="mb-1 block text-sm font-semibold">
          Carrier
        </label>
        <select id={`${id}-carrier`} required value={carrier} onChange={(e) => setCarrier(e.target.value)} className={input}>
          <option value="">Choose one</option>
          {CARRIERS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-tracking`} className="mb-1 block text-sm font-semibold">
          Tracking number{carrier === "other" ? " (optional)" : ""}
        </label>
        <input id={`${id}-tracking`} name="tracking" required={carrier !== "other"} maxLength={64} defaultValue={item.ship.tracking} autoComplete="off" autoCapitalize="characters" spellCheck={false} className={input} />
      </div>
      <div>
        <label htmlFor={`${id}-note`} className="mb-1 block text-sm font-semibold">
          Note for the customer (optional)
        </label>
        <textarea id={`${id}-note`} name="note" rows={2} maxLength={NOTE_MAX} defaultValue={item.ship.note} className={input} />
      </div>
      <p className="text-sm">
        {emailWarning(item.collection, item.emails)}{" "}
        {item.emails.includes("customer_shipped") ? "The shipped email has the tracking number and your note." : "They already got the shipped email, so changes here aren't emailed."}
      </p>
      <BalanceInEmail item={item} />
      <p role="alert" className="font-semibold text-error empty:hidden">
        {error}
      </p>
      <Choices busy={busy} yes={item.emails.length ? "Mark shipped and email" : "Mark shipped, no email"} onCancel={onCancel} name={item.number} />
    </form>
  );
}

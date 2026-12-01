"use client";

import { GIFT_CARD_LIMITS } from "@/src/lib/checkout/gift-card";

import { useFormValues } from "./ActionForm";
import { label, roundField } from "./styles";

/**
 * The optional gift card on checkout (D73): To, From and a message written on the card that goes
 * with the order. Folded away until the customer opens it; open again after an error if anything
 * was filled in.
 */
export function GiftCardFields({ id }: { id: string }) {
  const values = useFormValues();
  const filled = Boolean(values.giftTo || values.giftFrom || values.giftMessage);
  return (
    <details className="mb-6 rounded-2xl border border-gold bg-ivory p-4" open={filled || undefined}>
      <summary className="cursor-pointer font-semibold">Add a gift card (free)</summary>
      <p className="mt-2 mb-3 text-sm text-ink-soft">We&rsquo;ll hand-write your message on a card and tuck it in with your gift.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-to`} className={label}>
            To
          </label>
          <input id={`${id}-to`} name="giftTo" maxLength={GIFT_CARD_LIMITS.to} defaultValue={values.giftTo} autoComplete="off" className={roundField} />
        </div>
        <div>
          <label htmlFor={`${id}-from`} className={label}>
            From
          </label>
          <input id={`${id}-from`} name="giftFrom" maxLength={GIFT_CARD_LIMITS.from} defaultValue={values.giftFrom} autoComplete="off" className={roundField} />
        </div>
      </div>
      <label htmlFor={`${id}-message`} className={`${label} mt-3`}>
        Message <span className="font-normal text-ink-soft">(up to {GIFT_CARD_LIMITS.message} characters)</span>
      </label>
      <textarea id={`${id}-message`} name="giftMessage" maxLength={GIFT_CARD_LIMITS.message} rows={3} defaultValue={values.giftMessage} className={roundField} />
    </details>
  );
}

/** The optional "Notes for the shop" box on checkout. Keeps its text after an error. */
export function NotesField({ id }: { id: string }) {
  const values = useFormValues();
  return (
    <>
      <label htmlFor={id} className={label}>
        Notes for the shop (optional)
      </label>
      <textarea id={id} name="notes" maxLength={500} rows={3} defaultValue={values.notes} className={roundField} />
    </>
  );
}

/**
 * The deposit / pay-in-full choice on the reservation form. The amounts are formatted by the
 * server page; this only remembers which option was picked across an error.
 */
export function PaymentChoice({
  depositLabel,
  chargeNowText,
  balanceDueText,
  fullText,
}: {
  depositLabel: string;
  chargeNowText: string;
  balanceDueText: string;
  /** Present only when paying in full is allowed. */
  fullText?: string;
}) {
  const values = useFormValues();
  const full = values.payment === "full" && fullText !== undefined;
  return (
    <fieldset className="mb-4">
      <legend className="mb-3 text-base font-semibold text-ink">How much to pay now</legend>
      <label className="mb-2 flex min-h-11 gap-3 rounded-lg border border-ink-soft p-3 has-checked:border-coastal-deep has-checked:bg-coastal-pale">
        <input type="radio" name="payment" value="deposit" defaultChecked={!full} className="mt-1 size-5 accent-coastal-deep" />
        <span>
          Pay the {depositLabel.toLowerCase()} now: <strong>{chargeNowText}</strong>
          <span className="block text-sm text-ink-soft">{balanceDueText} due at pickup</span>
        </span>
      </label>
      {fullText !== undefined && (
        <label className="flex min-h-11 gap-3 rounded-lg border border-ink-soft p-3 has-checked:border-coastal-deep has-checked:bg-coastal-pale">
          <input type="radio" name="payment" value="full" defaultChecked={full} className="mt-1 size-5 accent-coastal-deep" />
          <span>
            Pay in full now: <strong>{fullText}</strong>
          </span>
        </label>
      )}
    </fieldset>
  );
}

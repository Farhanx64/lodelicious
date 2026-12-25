"use client";

import Link from "next/link";

import { useFormValues } from "./ActionForm";
import { label, roundField } from "./styles";

/** Email, name and phone. Inside an ActionForm they keep what the customer typed after an error. */
export function ContactFields({
  prefix,
  member,
  signInNext,
}: {
  prefix: string;
  /** The signed-in member, whose details fill the form first (D47); what the customer typed wins after an error. */
  member?: { name: string; email: string; phone: string } | null;
  /** Where signing in from here comes back to. Guests see the offer; an account is never needed (D75). */
  signInNext?: string;
}) {
  const values: Record<string, string | undefined> = { ...(member ? { name: member.name, email: member.email, phone: member.phone } : {}), ...useFormValues() };
  return (
    <fieldset className="mb-6">
      <legend className="mb-3 text-base font-semibold text-ink">Contact</legend>
      {member ? (
        <p className="mb-3 text-sm text-ink-soft">You&rsquo;re signed in, so this will show in your account.</p>
      ) : (
        signInNext && (
          <p className="mb-3 text-sm">
            Have an account? <Link href={`/account?next=${encodeURIComponent(signInNext)}`} className="underline">Sign in</Link> to keep this with your orders.
          </p>
        )
      )}
      <div className="mb-3">
        <label htmlFor={`${prefix}-email`} className={label}>
          Email address
        </label>
        <input id={`${prefix}-email`} name="email" type="email" autoComplete="email" required maxLength={200} defaultValue={values.email} className={roundField} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-3 sm:grid-cols-2">
        <div className="mb-3">
          <label htmlFor={`${prefix}-name`} className={label}>
            Name
          </label>
          <input id={`${prefix}-name`} name="name" autoComplete="name" required maxLength={100} defaultValue={values.name} className={roundField} />
        </div>
        <div className="mb-3">
          <label htmlFor={`${prefix}-phone`} className={label}>
            Phone
          </label>
          <input id={`${prefix}-phone`} name="phone" type="tel" autoComplete="tel" required maxLength={30} defaultValue={values.phone} className={roundField} />
        </div>
      </div>
    </fieldset>
  );
}

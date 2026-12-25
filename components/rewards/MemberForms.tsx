"use client";

import Link from "next/link";

import { detailsAction, forgotAction, joinAction, passwordAction, resetAction, signInAction } from "@/app/(frontend)/account/actions";
import { ActionForm, useFormValues } from "@/components/checkout/ActionForm";
import { field, label } from "@/components/checkout/styles";

const PASSWORD_HINT = "At least 12 characters. Under 16, mix three of: lowercase, capitals, numbers, symbols. A few unrelated words works well.";

function Input({
  id,
  name,
  text,
  type = "text",
  autoComplete,
  required = true,
  maxLength,
  hint,
  keep = true,
  start,
}: {
  id: string;
  name: string;
  text: string;
  type?: string;
  autoComplete?: string;
  required?: boolean;
  maxLength?: number;
  hint?: string;
  /** Show the member's previous entry after an error. Never for passwords. */
  keep?: boolean;
  /** What the field starts with; the member's last entry wins after an error. */
  start?: string;
}) {
  const values = useFormValues();
  return (
    <div className="mb-4">
      <label htmlFor={id} className={label}>
        {text}
        {!required && <span className="font-normal text-ink-soft"> (optional)</span>}
      </label>
      {hint && (
        <p id={`${id}-hint`} className="mb-1 text-sm text-ink-soft">
          {hint}
        </p>
      )}
      <input
        id={id}
        name={name}
        type={type}
        autoComplete={autoComplete}
        required={required}
        maxLength={maxLength}
        defaultValue={keep ? (values[name] ?? start) : undefined}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className={field}
      />
    </div>
  );
}

function Next({ next }: { next?: string }) {
  return next ? <input type="hidden" name="next" value={next} /> : null;
}

export function SignInForm({ next }: { next?: string }) {
  return (
    <ActionForm action={signInAction} submitLabel="Sign in" pendingLabel="Signing in…">
      <Next next={next} />
      <Input id="signin-email" name="email" text="Email" type="email" autoComplete="email" maxLength={200} />
      <Input id="signin-password" name="password" text="Password" type="password" autoComplete="current-password" maxLength={200} keep={false} />
      <p className="mb-4 text-sm">
        <Link href="/account/forgot">Forgotten your password?</Link>
      </p>
    </ActionForm>
  );
}

/** `programName`: the rewards program being joined, with its terms to agree to; null while there isn't one (D75). */
export function JoinForm({ next, programName }: { next?: string; programName: string | null }) {
  return (
    <ActionForm action={joinAction} submitLabel={programName ? `Join ${programName}` : "Create account"} pendingLabel="Creating your account…">
      <Next next={next} />
      <Input id="join-name" name="name" text="Name" autoComplete="name" maxLength={100} />
      <Input id="join-email" name="email" text="Email" type="email" autoComplete="email" maxLength={200} />
      <Input id="join-phone" name="phone" text="Phone" type="tel" autoComplete="tel" required={false} maxLength={30} hint="We fill it in at checkout for you." />
      <Input id="join-password" name="password" text="Password" type="password" autoComplete="new-password" maxLength={128} hint={PASSWORD_HINT} keep={false} />
      {programName && (
        <div className="mb-4 flex items-start gap-3">
          <input id="join-agree" name="agree" type="checkbox" value="yes" required className="mt-1 size-5 shrink-0" />
          <label htmlFor="join-agree">
            I agree to the <Link href="/rewards#terms">{programName} terms</Link>.
          </label>
        </div>
      )}
    </ActionForm>
  );
}

export function ForgotForm() {
  return (
    <ActionForm action={forgotAction} submitLabel="Email me a link" pendingLabel="Sending…">
      <Input id="forgot-email" name="email" text="Email" type="email" autoComplete="email" maxLength={200} />
    </ActionForm>
  );
}

export function ResetForm({ token }: { token: string }) {
  return (
    <ActionForm action={resetAction} submitLabel="Save new password" pendingLabel="Saving…">
      <input type="hidden" name="token" value={token} />
      <Input id="reset-password" name="password" text="New password" type="password" autoComplete="new-password" maxLength={128} hint={PASSWORD_HINT} keep={false} />
    </ActionForm>
  );
}

/** A member's own name and phone (D75). */
export function DetailsForm({ name, phone }: { name: string; phone: string }) {
  return (
    <ActionForm action={detailsAction} submitLabel="Save details" pendingLabel="Saving…">
      <Input id="details-name" name="name" text="Name" autoComplete="name" maxLength={100} start={name} />
      <Input id="details-phone" name="phone" text="Phone" type="tel" autoComplete="tel" required={false} maxLength={30} hint="We fill it in at checkout for you." start={phone} />
    </ActionForm>
  );
}

export function PasswordForm({ email }: { email: string }) {
  return (
    <ActionForm action={passwordAction} submitLabel="Change password" pendingLabel="Saving…">
      {/* Tells a password manager which account the new password belongs to. */}
      <input type="text" name="username" autoComplete="username" defaultValue={email} readOnly hidden />
      <Input id="password-current" name="current" text="Current password" type="password" autoComplete="current-password" maxLength={200} keep={false} />
      <Input id="password-new" name="password" text="New password" type="password" autoComplete="new-password" maxLength={128} hint={PASSWORD_HINT} keep={false} />
    </ActionForm>
  );
}

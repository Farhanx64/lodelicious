"use server";

import config from "@payload-config";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getPayload, type Payload } from "payload";

import { echoFormValues, type FormState } from "@/src/lib/checkout/form-state";
import { TOO_MANY_ATTEMPTS } from "@/src/lib/rate-limit";
import { isRateLimited } from "@/src/lib/rate-limit-server";
import { changePassword, endAllSessions, finishPasswordReset, joinMember, signIn, startPasswordReset, updateDetails, type MemberView } from "@/src/lib/rewards/members";
import { currentMember, endMemberSession, rewardsPayload, startMemberSession } from "@/src/lib/rewards/session";
import { adoptGuestList } from "@/src/lib/wishlist/session";

/** Only the member's own entries are echoed after an error, never a password (A13). */
const failed = (error: string, form: FormData, fields: string[] = ["name", "email", "phone", "next"]): FormState => ({ error, values: echoFormValues(form, fields) });

/** Where to go after signing in: a path on this site only. */
function nextPath(value: FormDataEntryValue | null): string {
  const path = typeof value === "string" ? value : "";
  return /^\/(?![/\\])[\w\-/?=&.%]*$/.test(path) && path.length < 200 ? path : "/account";
}

/** Signs this browser in, and moves what it saved as a guest onto the member's wish list (D75). */
async function openAccount(payload: Payload, member: MemberView): Promise<void> {
  await startMemberSession(member);
  await adoptGuestList(payload, member.id);
}

export async function joinAction(_prev: FormState, form: FormData): Promise<FormState> {
  if (await isRateLimited("memberJoin")) return failed(TOO_MANY_ATTEMPTS, form);
  const { payload, program } = await rewardsPayload();
  const result = await joinMember(payload, Object.fromEntries(form), program);
  if (!result.ok) return failed(result.error, form);
  await openAccount(payload, result.member);
  revalidatePath("/", "layout");
  redirect(nextPath(form.get("next")));
}

export async function signInAction(_prev: FormState, form: FormData): Promise<FormState> {
  if (await isRateLimited("memberSignIn")) return failed(TOO_MANY_ATTEMPTS, form, ["email", "next"]);
  const payload = await getPayload({ config });
  const result = await signIn(payload, Object.fromEntries(form));
  if (!result.ok) return failed(result.error, form, ["email", "next"]);
  await openAccount(payload, result.member);
  revalidatePath("/", "layout");
  redirect(nextPath(form.get("next")));
}

export async function signOutAction(): Promise<void> {
  await endMemberSession();
  revalidatePath("/", "layout");
  redirect("/account");
}

/** Signs out on every device: a lost phone, or a shared computer left signed in. */
export async function signOutEverywhereAction(): Promise<void> {
  const member = await currentMember();
  if (member) await endAllSessions(await getPayload({ config }), member.id);
  await endMemberSession();
  revalidatePath("/", "layout");
  redirect("/account");
}

export async function forgotAction(_prev: FormState, form: FormData): Promise<FormState> {
  if (await isRateLimited("memberReset")) return failed(TOO_MANY_ATTEMPTS, form, ["email"]);
  const payload = await getPayload({ config });
  const result = await startPasswordReset(payload, Object.fromEntries(form));
  if (!result.ok) return failed(result.error, form, ["email"]);
  redirect("/account/forgot?sent=1");
}

export async function resetAction(_prev: FormState, form: FormData): Promise<FormState> {
  if (await isRateLimited("memberReset")) return failed(TOO_MANY_ATTEMPTS, form, ["token"]);
  const payload = await getPayload({ config });
  const result = await finishPasswordReset(payload, Object.fromEntries(form));
  if (!result.ok) return failed(result.error, form, ["token"]);
  await openAccount(payload, result.member);
  revalidatePath("/", "layout");
  redirect("/account");
}

/** A member changes their own name and phone (D75). Whose account it is comes only from the session. */
export async function detailsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const fields = ["name", "phone"];
  if (await isRateLimited("memberProfile")) return failed(TOO_MANY_ATTEMPTS, form, fields);
  const member = await currentMember();
  if (!member) redirect("/account");
  const result = await updateDetails(await getPayload({ config }), member.id, Object.fromEntries(form));
  if (!result.ok) return failed(result.error, form, fields);
  revalidatePath("/", "layout");
  redirect("/account?saved=details");
}

/** A member chooses a new password (D75): every other session ends, and this browser gets a new one. */
export async function passwordAction(_prev: FormState, form: FormData): Promise<FormState> {
  if (await isRateLimited("memberPassword")) return failed(TOO_MANY_ATTEMPTS, form, []);
  const member = await currentMember();
  if (!member) redirect("/account");
  const result = await changePassword(await getPayload({ config }), member.id, Object.fromEntries(form));
  if (!result.ok) return failed(result.error, form, []);
  await startMemberSession(result.member);
  revalidatePath("/", "layout");
  redirect("/account?saved=password");
}

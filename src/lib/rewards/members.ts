/**
 * Members (D47, D75): joining, signing in, changing details, password resets and what the account page
 * shows. Accounts work whether or not the rewards program is active; points move only while it is.
 * Framework free (takes the Payload instance and "now"), so the integration tests drive the code the
 * server actions run. Cookies live in ./session.ts.
 *
 * Messages never say whether an email has an account, except when joining with one that already
 * does (the usual trade-off: the alternative is a sign-up that silently does nothing).
 */
import crypto from "node:crypto";

import type { Payload } from "payload";

import type { Member, RewardsSetting, StoreSetting } from "@/payload-types";

import type { EnvLike } from "../app-env";
import { isPreviewEnv } from "../app-env";
import { senderFor } from "../email/config";
import { siteUrl } from "../email/notify";
import { sendEmail } from "../email/send";
import { memberPasswordReset } from "../email/templates";
import { passwordProblem } from "../password-policy";
import { decoyHash, hashPassword, hashResetToken, looksLikeEmail, newResetToken, normaliseEmail, RESET_MINUTES, verifyPassword } from "./credentials";
import { entryKey, ENTRY_LABELS, postEntry, type EntryKind } from "./ledger";
import { DEFAULT_PROGRAM_NAME, rewardsState, type RewardsConfig } from "./program";

export const MAX_FAILED_SIGN_INS = 5;
export const LOCK_MINUTES = 15;

export const SIGN_IN_FAILED = "That email and password don't match an account, or the account is paused for a few minutes after too many tries.";

export async function loadRewardsConfig(payload: Payload): Promise<RewardsConfig> {
  const s = (await payload.findGlobal({ slug: "rewards-settings", depth: 0, overrideAccess: true })) as RewardsSetting;
  return {
    enabled: Boolean(s.enabled),
    approved: Boolean(s.approved),
    programName: s.programName?.trim() || DEFAULT_PROGRAM_NAME,
    pointsPerDollar: typeof s.pointsPerDollar === "number" ? s.pointsPerDollar : null,
    welcomePoints: typeof s.welcomePoints === "number" ? s.welcomePoints : 0,
    options: (s.rewards ?? []).map((r, i) => ({ id: r.id ?? String(i), pointsRequired: r.pointsRequired, discountCents: r.discountCents })),
    terms: s.terms?.trim() ?? "",
  };
}

/** What the storefront may know about a signed-in member. */
export type MemberView = { id: number; name: string; email: string; phone: string; pointsBalance: number; sessionVersion: number };

const view = (m: Member): MemberView => ({
  id: m.id,
  name: m.name,
  email: m.email,
  phone: m.phone ?? "",
  pointsBalance: Number(m.pointsBalance ?? 0),
  sessionVersion: Number(m.sessionVersion ?? 0),
});

async function findByEmail(payload: Payload, email: string): Promise<Member | null> {
  const { docs } = await payload.find({ collection: "members", where: { email: { equals: email } }, limit: 1, depth: 0, overrideAccess: true, showHiddenFields: true });
  return (docs[0] as Member | undefined) ?? null;
}

/** The member a session names, if it is still valid: the account is open and the session wasn't ended by a password change. */
export async function memberForSession(payload: Payload, claims: { memberId: number; version: number } | null): Promise<MemberView | null> {
  if (!claims) return null;
  const m = (await payload.findByID({ collection: "members", id: claims.memberId, depth: 0, overrideAccess: true, showHiddenFields: true }).catch(() => null)) as Member | null;
  if (!m || m.status !== "active" || Number(m.sessionVersion ?? 0) !== claims.version) return null;
  return view(m);
}

export type JoinResult = { ok: true; member: MemberView } | { ok: false; error: string };

/** The details members type themselves, checked the same way on joining and on editing. */
function readDetails(form: Record<string, unknown>): { ok: true; name: string; phone: string } | { ok: false; error: string } {
  const name = String(form.name ?? "").trim().slice(0, 100);
  const phone = String(form.phone ?? "").trim().slice(0, 30);
  if (!name) return { ok: false, error: "Please enter your name." };
  if (phone && phone.replace(/\D/g, "").length < 10) return { ok: false, error: "Please enter a full phone number, or leave it empty." };
  return { ok: true, name, phone };
}

/**
 * Creates an account. Only while the rewards program is active does it ask for agreement to the
 * program's terms and post welcome points (D75); someone who joined without it gets none later.
 */
export async function joinMember(payload: Payload, form: Record<string, unknown>, config: RewardsConfig, now: Date = new Date(), env: EnvLike = process.env): Promise<JoinResult> {
  const rewards = rewardsState(config, env).active;
  const details = readDetails(form);
  if (!details.ok) return details;
  const { name, phone } = details;
  const email = normaliseEmail(form.email);
  const password = String(form.password ?? "");
  if (!looksLikeEmail(email)) return { ok: false, error: "Please enter a valid email address." };
  const problem = passwordProblem(password);
  if (problem) return { ok: false, error: problem };
  if (rewards && form.agree !== "yes" && form.agree !== "on") return { ok: false, error: `Please confirm you agree to the ${config.programName} terms.` };

  if (await findByEmail(payload, email)) return { ok: false, error: "There's already an account with this email. Sign in, or reset your password if you've forgotten it." };
  let member: Member;
  try {
    member = (await payload.create({
      collection: "members",
      data: {
        name,
        email,
        phone,
        status: "active",
        passwordHash: await hashPassword(password),
        // Not 0: SQLite can give a deleted member's id to the next one, and the old cookie must not open the new account.
        sessionVersion: crypto.randomInt(1, 2 ** 31),
        failedSignIns: 0,
        termsAcceptedAt: rewards ? now.toISOString() : null,
        lastSignInAt: now.toISOString(),
      },
      overrideAccess: true,
    })) as Member;
  } catch (e) {
    // Two sign-ups with the same email at once: the unique index lets one through.
    if (await findByEmail(payload, email)) return { ok: false, error: "There's already an account with this email. Sign in, or reset your password if you've forgotten it." };
    throw e;
  }
  const welcome = rewards && config.welcomePoints > 0 ? config.welcomePoints : 0;
  if (welcome > 0) await postEntry(payload, { memberId: member.id, kind: "welcome", points: welcome, key: entryKey.welcome(member) }, now);
  return { ok: true, member: { ...view(member), pointsBalance: welcome } };
}

const isLocked = (m: Member, now: Date): boolean => !!m.lockedUntil && new Date(m.lockedUntil).getTime() > now.getTime();

/** Counts a wrong password, and pauses the account after too many in a row. */
async function countFailedPassword(payload: Payload, member: Member, now: Date): Promise<void> {
  const failed = Number(member.failedSignIns ?? 0) + 1;
  const lock = failed >= MAX_FAILED_SIGN_INS;
  await payload.update({
    collection: "members",
    id: member.id,
    data: { failedSignIns: lock ? 0 : failed, lockedUntil: lock ? new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString() : member.lockedUntil },
    overrideAccess: true,
  });
}

/** Stores a new password, ends every session and clears any pause or unused reset link. */
async function setPassword(payload: Payload, member: Member, password: string, now: Date): Promise<MemberView> {
  const updated = (await payload.update({
    collection: "members",
    id: member.id,
    data: {
      passwordHash: await hashPassword(password),
      sessionVersion: Number(member.sessionVersion ?? 0) + 1,
      resetTokenHash: null,
      resetExpiresAt: null,
      failedSignIns: 0,
      lockedUntil: null,
      lastSignInAt: now.toISOString(),
    },
    overrideAccess: true,
    showHiddenFields: true,
  })) as Member;
  return view(updated);
}

export type SignInResult = { ok: true; member: MemberView } | { ok: false; error: string };

export async function signIn(payload: Payload, form: Record<string, unknown>, now: Date = new Date()): Promise<SignInResult> {
  const email = normaliseEmail(form.email);
  const password = String(form.password ?? "").slice(0, 200);
  const member = looksLikeEmail(email) ? await findByEmail(payload, email) : null;
  if (!member || member.status !== "active") {
    await verifyPassword(password, await decoyHash());
    return { ok: false, error: SIGN_IN_FAILED };
  }
  const locked = isLocked(member, now);
  // The password is checked even while locked, so a locked account answers as slowly as any other.
  const matches = await verifyPassword(password, member.passwordHash);
  if (locked) return { ok: false, error: SIGN_IN_FAILED };
  if (!matches) {
    await countFailedPassword(payload, member, now);
    return { ok: false, error: SIGN_IN_FAILED };
  }
  const updated = (await payload.update({
    collection: "members",
    id: member.id,
    data: { failedSignIns: 0, lockedUntil: null, lastSignInAt: now.toISOString() },
    overrideAccess: true,
    showHiddenFields: true,
  })) as Member;
  return { ok: true, member: view(updated) };
}

/** Ends every session of this member (signing out everywhere). */
export async function endAllSessions(payload: Payload, memberId: number): Promise<void> {
  const m = (await payload.findByID({ collection: "members", id: memberId, depth: 0, overrideAccess: true, showHiddenFields: true }).catch(() => null)) as Member | null;
  if (!m) return;
  await payload.update({ collection: "members", id: memberId, data: { sessionVersion: Number(m.sessionVersion ?? 0) + 1 }, overrideAccess: true });
}

// ---------------------------------------------------------------- a member's own changes

/** A member changes their own name and phone. The email is how they sign in, so the shop changes that. */
export async function updateDetails(payload: Payload, memberId: number, form: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }> {
  const details = readDetails(form);
  if (!details.ok) return details;
  await payload.update({ collection: "members", id: memberId, data: { name: details.name, phone: details.phone }, overrideAccess: true });
  return { ok: true };
}

export const WRONG_PASSWORD = "Your current password isn't right, or the account is paused for a few minutes after too many tries.";

/**
 * A signed-in member chooses a new password (D75). It needs the current one, and wrong tries count
 * towards the same pause as signing in, so a browser left signed in can't be used to guess it. Every
 * session ends; the caller starts a new one for this browser from the returned member.
 */
export async function changePassword(payload: Payload, memberId: number, form: Record<string, unknown>, now: Date = new Date()): Promise<SignInResult> {
  const member = (await payload.findByID({ collection: "members", id: memberId, depth: 0, overrideAccess: true, showHiddenFields: true })) as Member;
  const password = String(form.password ?? "");
  const problem = passwordProblem(password);
  if (problem) return { ok: false, error: problem };
  const matches = await verifyPassword(String(form.current ?? "").slice(0, 200), member.passwordHash);
  if (isLocked(member, now)) return { ok: false, error: WRONG_PASSWORD };
  if (!matches) {
    await countFailedPassword(payload, member, now);
    return { ok: false, error: WRONG_PASSWORD };
  }
  return { ok: true, member: await setPassword(payload, member, password, now) };
}

// ---------------------------------------------------------------- password reset

export const RESET_SENT = "If there's an account with that email, we've sent it a link to choose a new password. The link works for an hour.";

/**
 * Emails a reset link when the address has an open account. The answer is the same either way. The
 * link needs the site's address (NEXT_PUBLIC_SITE_URL); away from the live store it falls back to the
 * local development address.
 */
export async function startPasswordReset(payload: Payload, form: Record<string, unknown>, env: EnvLike = process.env, now: Date = new Date()): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const email = normaliseEmail(form.email);
  if (!looksLikeEmail(email)) return { ok: false, error: "Please enter a valid email address." };
  const member = await findByEmail(payload, email);
  if (!member || member.status !== "active") return { ok: true, message: RESET_SENT };
  const base = siteUrl(env) ?? (isPreviewEnv(env) ? "http://localhost:3000" : null);
  if (!base) {
    console.error("[rewards] password reset not sent: NEXT_PUBLIC_SITE_URL is not set");
    return { ok: true, message: RESET_SENT };
  }
  const token = newResetToken();
  await payload.update({
    collection: "members",
    id: member.id,
    data: { resetTokenHash: hashResetToken(token), resetExpiresAt: new Date(now.getTime() + RESET_MINUTES * 60_000).toISOString() },
    overrideAccess: true,
  });
  const store = (await payload.findGlobal({ slug: "store-settings", depth: 0, overrideAccess: true })) as StoreSetting;
  const config = await loadRewardsConfig(payload);
  const { from, replyTo } = senderFor(env, store);
  const rendered = memberPasswordReset({
    name: member.name,
    // "Your … account": the shop's name while there is no program to name (D75).
    programName: rewardsState(config, env).active ? config.programName : store.name,
    link: `${base}/account/reset?token=${encodeURIComponent(token)}`,
    minutes: RESET_MINUTES,
    store: { name: store.name, street: store.street, locality: store.locality, phone: store.phone, email: store.email },
  });
  await sendEmail(payload, { ...rendered, to: member.email, from, replyTo, label: "member_password_reset", ref: `member ${member.id}` });
  return { ok: true, message: RESET_SENT };
}

export const RESET_LINK_INVALID = "This link has expired or was already used. Please ask for a new one.";

/** Sets a new password from a reset link. Ends every other session and clears any lock. */
export async function finishPasswordReset(payload: Payload, form: Record<string, unknown>, now: Date = new Date()): Promise<SignInResult> {
  const token = String(form.token ?? "");
  if (!/^[\w-]{20,100}$/.test(token)) return { ok: false, error: RESET_LINK_INVALID };
  const { docs } = await payload.find({ collection: "members", where: { resetTokenHash: { equals: hashResetToken(token) } }, limit: 1, depth: 0, overrideAccess: true, showHiddenFields: true });
  const member = docs[0] as Member | undefined;
  if (!member || member.status !== "active" || !member.resetExpiresAt || new Date(member.resetExpiresAt).getTime() <= now.getTime()) return { ok: false, error: RESET_LINK_INVALID };
  const password = String(form.password ?? "");
  const problem = passwordProblem(password);
  if (problem) return { ok: false, error: problem };
  return { ok: true, member: await setPassword(payload, member, password, now) };
}

// ---------------------------------------------------------------- account page

export type HistoryRow = { id: number; date: string; kind: EntryKind; label: string; points: number; reference: string | null };

/** The member's points history, newest first. Staff notes are not shown. */
export async function memberHistory(payload: Payload, memberId: number, limit = 25): Promise<HistoryRow[]> {
  const { docs } = await payload.find({ collection: "reward-entries", where: { member: { equals: memberId } }, sort: "-id", limit, depth: 0, overrideAccess: true });
  return docs.map((d) => ({ id: d.id, date: d.createdAt, kind: d.kind as EntryKind, label: ENTRY_LABELS[d.kind as EntryKind] ?? d.kind, points: d.points, reference: d.reference ?? null }));
}

export type MemberOrderRow = {
  kind: "order" | "reservation";
  number: string;
  date: string;
  totalCents: number;
  /** Still to pay at pickup on a basket reserved with a deposit; 0 otherwise. */
  balanceDueCents: number;
  status: string;
};

const STATUS: Record<string, string> = {
  awaiting_payment: "Awaiting payment",
  staff_review: "Being checked",
  confirmed: "Confirmed",
  preparing: "Being prepared",
  ready: "Ready for pickup",
  shipped: "Shipped",
  completed: "Picked up",
  canceled: "Canceled",
};
/** A shipped record is never "picked up" or "ready for pickup". */
const SHIP_STATUS: Record<string, string> = { ...STATUS, ready: "Ready to ship", completed: "Shipped" };

/** What the member reads for a record's status: refunded first, then where it is, worded for how it leaves the shop. */
export function customerStatus(r: { status: string; paymentStatus: string; method?: string | null }): string {
  if (r.paymentStatus === "refunded") return "Refunded";
  return (r.method === "ship" ? SHIP_STATUS : STATUS)[r.status] ?? r.status;
}

/**
 * The member's paid or refunded shop orders and basket reservations, newest first (no private links:
 * those are in the confirmation emails). Only records placed while signed in: never matched by email.
 */
export async function memberOrders(payload: Payload, memberId: number, limit = 10): Promise<MemberOrderRow[]> {
  const shared = { sort: "-createdAt", limit, depth: 0, overrideAccess: true } as const;
  const [orders, reservations] = await Promise.all([
    payload.find({ collection: "orders", where: { and: [{ "rewards.member": { equals: memberId } }, { paymentStatus: { in: ["paid", "refunded"] } }] }, ...shared }),
    payload.find({ collection: "reservations", where: { and: [{ "rewards.member": { equals: memberId } }, { paymentStatus: { in: ["deposit_paid", "paid_in_full", "refunded"] } }] }, ...shared }),
  ]);
  const rows: MemberOrderRow[] = [
    ...orders.docs.map((o) => ({
      kind: "order" as const,
      number: o.number,
      date: o.createdAt,
      totalCents: o.totals.totalCents,
      balanceDueCents: 0,
      status: customerStatus({ status: o.fulfillmentStatus, paymentStatus: o.paymentStatus, method: o.fulfillment?.method }),
    })),
    ...reservations.docs.map((r) => ({
      kind: "reservation" as const,
      number: r.number,
      date: r.createdAt,
      totalCents: r.totalCents,
      balanceDueCents: r.paymentStatus === "deposit_paid" && r.reservationStatus !== "canceled" ? Math.max(0, r.balanceDueCents ?? 0) : 0,
      status: customerStatus({ status: r.reservationStatus, paymentStatus: r.paymentStatus, method: r.fulfillment?.method }),
    })),
  ];
  return rows.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

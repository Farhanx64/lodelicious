import "server-only";

import config from "@payload-config";
import { cookies } from "next/headers";
import { getPayload } from "payload";
import { cache } from "react";

import { issueSession, readSession, SESSION_DAYS } from "./credentials";
import { loadRewardsConfig, memberForSession, type MemberView } from "./members";
import { rewardsState } from "./program";

/** The member's session cookie (D47): signed, httpOnly, separate from the bag and from the staff admin's cookie. */
const MEMBER = "sp_member";
const secure = process.env.NODE_ENV === "production";

export async function rewardsPayload() {
  const payload = await getPayload({ config });
  const program = await loadRewardsConfig(payload);
  return { payload, program, state: rewardsState(program) };
}

export async function startMemberSession(member: Pick<MemberView, "id" | "sessionVersion">): Promise<void> {
  (await cookies()).set(MEMBER, issueSession(member.id, member.sessionVersion, new Date()), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export async function endMemberSession(): Promise<void> {
  (await cookies()).delete(MEMBER);
}

/**
 * The signed-in member, or null. Accounts are open whether or not the rewards program is active (D75);
 * anything about points must check `state.active` itself. Read once per page view; no cookie, no query.
 */
export const currentMember = cache(async (): Promise<MemberView | null> => {
  const claims = readSession((await cookies()).get(MEMBER)?.value, new Date());
  return claims ? memberForSession(await getPayload({ config }), claims) : null;
});

"use server";

import config from "@payload-config";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getPayload } from "payload";

import type { User } from "@/payload-types";
import { advanceRecord, undoLast, type FinishResult } from "@/src/lib/dashboard/finish";

/**
 * The "Orders to finish" buttons (D77). Who is asking comes from the session cookie on every call, never
 * from the page; the permission and everything the browser sends are checked again in finish.ts.
 */
async function run(work: typeof advanceRecord, input: unknown): Promise<FinishResult> {
  const payload = await getPayload({ config });
  const { user } = await payload.auth({ headers: await headers() });
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const result = await work(payload, user?.collection === "users" ? (user as User) : null, raw);
  revalidatePath("/dashboard");
  return result;
}

export async function advanceOrder(input: unknown): Promise<FinishResult> {
  return run(advanceRecord, input);
}

export async function undoOrder(input: unknown): Promise<FinishResult> {
  return run(undoLast, input);
}

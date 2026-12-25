import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { JoinForm } from "@/components/rewards/MemberForms";
import { DraftNotice, EarnRate } from "@/components/rewards/Program";
import { resolvePolicy } from "@/src/lib/policies";
import { loadPolicyPage } from "@/src/lib/policies-data";
import { formatPoints } from "@/src/lib/rewards/program";
import { currentMember, rewardsPayload } from "@/src/lib/rewards/session";

export const metadata: Metadata = { title: "Create an account", robots: { index: false } };

export default async function JoinPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  if (await currentMember()) redirect("/account");
  const [{ program, state }, policies, query] = await Promise.all([rewardsPayload(), loadPolicyPage(), searchParams]);
  const next = typeof query.next === "string" && query.next.startsWith("/") && !query.next.startsWith("//") ? query.next : undefined;
  // Linked only once the owner has approved it (D39); nothing is said about a policy that isn't there.
  const privacy = resolvePolicy("privacy", policies.stored, policies.env);

  return (
    <div className="mx-auto w-[min(100%-2rem,28rem)]">
      {state.draft && <DraftNotice />}
      <h1 className="mb-2 text-[clamp(1.75rem,5vw,2.5rem)]">{state.active ? `Join ${program.programName}` : "Create an account"}</h1>
      <div className="mb-6">
        {state.active ? (
          <>
            <EarnRate program={program} />
            {program.welcomePoints > 0 && <p className="mt-2">You start with {formatPoints(program.welcomePoints)}.</p>}
          </>
        ) : (
          <p>See your orders in one place, keep your wishlist on any device, and check out faster. It&rsquo;s free, and you never need an account to order.</p>
        )}
      </div>
      <JoinForm next={next} programName={state.active ? program.programName : null} />
      {privacy?.view === "approved" && (
        <p className="mt-4 text-sm text-ink-soft">
          How we look after your details: <Link href="/policies/privacy" className="underline">{privacy.title}</Link>.
        </p>
      )}
      <p className="mt-6 border-t border-line pt-6">
        Already have an account? <Link href={next ? `/account?next=${encodeURIComponent(next)}` : "/account"} className="underline">Sign in</Link>.
      </p>
    </div>
  );
}

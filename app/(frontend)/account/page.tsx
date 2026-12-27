import type { Metadata } from "next";
import Link from "next/link";

import { secondaryButton } from "@/components/checkout/styles";
import { DetailsForm, PasswordForm, SignInForm } from "@/components/rewards/MemberForms";
import { DraftNotice, RewardList } from "@/components/rewards/Program";
import { formatCents } from "@/src/lib/money";
import { memberHistory, memberOrders, type MemberView } from "@/src/lib/rewards/members";
import { formatPoints, nextReward, type RewardsConfig } from "@/src/lib/rewards/program";
import { currentMember, rewardsPayload } from "@/src/lib/rewards/session";
import { savedProductIds } from "@/src/lib/wishlist/session";

import { signOutAction, signOutEverywhereAction } from "./actions";

export const metadata: Metadata = { title: "Account", robots: { index: false } };

const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });

const SAVED: Record<string, string> = {
  details: "Your details are saved.",
  password: "Your password is changed. Any other device that was signed in has been signed out.",
};

/** Points, rewards and history: only while the rewards program is active (D75). */
async function RewardsSections({ member, program }: { member: MemberView; program: RewardsConfig }) {
  const { payload } = await rewardsPayload();
  const history = await memberHistory(payload, member.id);
  const upcoming = nextReward(program.options, member.pointsBalance);
  return (
    <>
      <section aria-labelledby="points" className="mb-8 border border-gold bg-paper p-5">
        <h2 id="points" className="mb-1 text-xl">
          Your points
        </h2>
        <p className="mb-2 font-display text-4xl text-gold-text">{member.pointsBalance.toLocaleString("en-US")}</p>
        {upcoming ? (
          <p>
            {formatPoints(upcoming.pointsToGo)} to go until {formatCents(upcoming.option.discountCents)} off.
          </p>
        ) : (
          <p>You can use any reward. Choose one at checkout.</p>
        )}
      </section>

      <section aria-labelledby="rewards" className="mb-8">
        <h2 id="rewards" className="mb-3 text-2xl">
          Rewards
        </h2>
        <RewardList program={program} balance={member.pointsBalance} />
        <p className="mt-3 text-sm">
          <Link href="/rewards">How {program.programName} works</Link>
        </p>
      </section>

      <section aria-labelledby="history" className="mb-8">
        <h2 id="history" className="mb-3 text-2xl">
          Points history
        </h2>
        {history.length === 0 ? (
          <p>No points yet. Sign in before you check out and they&rsquo;ll appear here once your order is paid.</p>
        ) : (
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">Your points history, newest first</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="py-2 pr-3 font-semibold">
                  Date
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  What
                </th>
                <th scope="col" className="py-2 text-right font-semibold">
                  Points
                </th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id} className="border-b border-line align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">{date(h.date)}</td>
                  <td className="py-2 pr-3">
                    {h.label}
                    {h.reference && h.kind !== "adjust" && <span className="block text-sm text-ink-soft">{h.reference}</span>}
                  </td>
                  <td className="py-2 text-right whitespace-nowrap">{h.points > 0 ? `+${h.points.toLocaleString("en-US")}` : h.points.toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; saved?: string | string[] }> }) {
  const [{ payload, program, state }, member, query] = await Promise.all([rewardsPayload(), currentMember(), searchParams]);
  const next = typeof query.next === "string" && query.next.startsWith("/") && !query.next.startsWith("//") ? query.next : undefined;

  if (!member) {
    const join = next ? `/account/join?next=${encodeURIComponent(next)}` : "/account/join";
    return (
      <div className="mx-auto w-[min(100%-2rem,28rem)]">
        {state.draft && <DraftNotice />}
        <h1 className="mb-2 text-[clamp(1.75rem,5vw,2.5rem)]">Sign in</h1>
        <p className="mb-6">
          {state.active
            ? `Sign in to your ${program.programName} account to see your points and use them at checkout.`
            : "Sign in to see your orders and your wishlist."}{" "}
          You don&rsquo;t need an account to order.
        </p>
        <SignInForm next={next} />
        <p className="mt-6 border-t border-line pt-6">
          New here? <Link href={join} className="underline">Create a free account</Link>
          {state.active ? (
            <>
              {" "}
              and start earning points. <Link href="/rewards">How {program.programName} works</Link>.
            </>
          ) : (
            "."
          )}
        </p>
      </div>
    );
  }

  const [orders, wishlist] = await Promise.all([memberOrders(payload, member.id), savedProductIds()]);
  const saved = typeof query.saved === "string" && Object.hasOwn(SAVED, query.saved) ? SAVED[query.saved] : null;

  return (
    <div className="mx-auto w-[min(100%-2rem,44rem)]">
      {state.draft && <DraftNotice />}
      <h1 className="mb-2 text-[clamp(1.75rem,5vw,2.5rem)]">Hi, {member.name.split(" ")[0]}</h1>
      <p className="mb-6 break-words text-ink-soft">{member.email}</p>
      {saved && (
        <p role="status" className="mb-6 border-l-4 border-gold bg-paper p-4">
          {saved}
        </p>
      )}

      {state.active && <RewardsSections member={member} program={program} />}

      <section aria-labelledby="orders" className="mb-8">
        <h2 id="orders" className="mb-3 text-2xl">
          Your orders
        </h2>
        {orders.length === 0 ? (
          <p>
            Nothing here yet. Orders and custom baskets you place while signed in will show here. <Link href="/shop" className="underline">Browse the shop</Link>.
          </p>
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line">
              {orders.map((o) => (
                <li key={o.number} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
                  <span>
                    <strong>{o.number}</strong>{" "}
                    <span className="text-ink-soft">
                      · {o.kind === "reservation" ? "Custom basket · " : ""}
                      {date(o.date)}
                    </span>
                  </span>
                  <span>
                    {o.status} · {formatCents(o.totalCents)}
                    {o.balanceDueCents > 0 && <span className="block text-sm text-ink-soft">{formatCents(o.balanceDueCents)} due at pickup</span>}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-ink-soft">Each order&rsquo;s details are in its confirmation email.</p>
          </>
        )}
      </section>

      <section aria-labelledby="saved" className="mb-8">
        <h2 id="saved" className="mb-3 text-2xl">
          Your wishlist
        </h2>
        <p>
          {wishlist.length > 0 ? (
            <Link href="/wishlist" className="underline">
              See your {wishlist.length} saved {wishlist.length === 1 ? "product" : "products"}
            </Link>
          ) : (
            "Tap the heart on a product to save it here."
          )}
        </p>
      </section>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 border-t border-line pt-8 md:grid-cols-2">
        <section aria-labelledby="details">
          <h2 id="details" className="mb-3 text-2xl">
            Your details
          </h2>
          <DetailsForm name={member.name} phone={member.phone} />
        </section>
        <section aria-labelledby="password">
          <h2 id="password" className="mb-3 text-2xl">
            Password
          </h2>
          <PasswordForm email={member.email} />
          <p className="mt-3 text-sm text-ink-soft">Changing it signs you out on every other device.</p>
        </section>
      </div>
      <p className="mt-8 text-sm text-ink-soft">
        To change your email or close your account, <Link href="/contact" className="underline">contact the shop</Link>.
      </p>

      <div className="mt-6 flex flex-wrap gap-3 border-t border-line pt-6">
        <form action={signOutAction}>
          <button type="submit" className={secondaryButton}>
            Sign out
          </button>
        </form>
        <form action={signOutEverywhereAction}>
          <button type="submit" className={secondaryButton}>
            Sign out on all devices
          </button>
        </form>
      </div>
    </div>
  );
}

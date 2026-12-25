import config from "@payload-config";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPayload } from "payload";

import { OrdersToFinish } from "@/components/dashboard/OrdersToFinish";
import type { User } from "@/payload-types";
import { can } from "@/src/access/roles";
import { ordersToFinish, undoOffer, unfinishedHref } from "@/src/lib/dashboard/finish";
import { dashboardStats } from "@/src/lib/dashboard/stats";
import { formatCents } from "@/src/lib/money";

/** A Payload admin list, filtered: `list("orders", { "where[paymentStatus][equals]": "paid" })`. */
function list(collection: string, filters: Record<string, string> = {}): string {
  const q = new URLSearchParams(filters).toString();
  return `/admin/collections/${collection}${q ? `?${q}` : ""}`;
}

const PAID = { "where[paymentStatus][equals]": "paid" };

const card = "block rounded-2xl border border-line bg-paper p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-gold hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2";

/**
 * Staff dashboard (owner, 2026-12-01: simple cards, every card opens its list; plain bar charts
 * instead of the 3D scene). Signed-in admin users only; everyone else goes to the admin login.
 */
export default async function DashboardPage() {
  const payload = await getPayload({ config });
  const { user } = await payload.auth({ headers: await headers() });
  // Staff only: a signed-in rewards member is not a staff account.
  if (!user || user.collection !== "users") redirect("/admin/login?redirect=%2Fdashboard");

  const [stats, finish, undo] = await Promise.all([dashboardStats(payload), ordersToFinish(payload, user as User), undoOffer(payload, user as User)]);
  // Money is shown only with the "See sales figures" permission (D72); counts are for everyone.
  const sales = can(user as Parameters<typeof can>[0], "sales");
  const tiles = [
    ...(sales ? [{ label: "Sales, last 30 days", value: formatCents(stats.revenue30Cents), href: list("orders", PAID) }] : []),
    { label: "Paid orders", value: String(stats.orders30), href: list("orders", PAID) },
    ...(sales ? [{ label: "Average order", value: formatCents(stats.averageCents), href: list("orders", PAID) }] : []),
    { label: "To pack", value: String(finish.toPack), href: "#orders-to-finish" },
  ];

  // Daily chart: money with the sales permission, otherwise the number of orders.
  const daily = stats.days.map((d) => ({ label: d.label, value: sales ? d.revenueCents : d.orders, text: sales ? formatCents(d.revenueCents) : `${d.orders} order${d.orders === 1 ? "" : "s"}` }));
  const dailyMax = Math.max(1, ...daily.map((d) => d.value));
  const statusMax = Math.max(1, ...stats.statuses.map((s) => s.count));
  const productMax = Math.max(1, ...stats.topProducts.map((p) => p.quantity));

  return (
    <main className="mx-auto w-[min(100%-2rem,80rem)] py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <p className="text-sm tracking-[0.2em] text-gold-text uppercase">Lodelicious</p>
          <h1 className="font-display text-[clamp(2rem,5vw,3rem)] leading-tight">Shop dashboard</h1>
        </div>
        <nav className="flex flex-wrap gap-2 text-sm" aria-label="Admin">
          {[
            ["Orders", "/admin/collections/orders"],
            ["Reservations", "/admin/collections/reservations"],
            ["Inquiries", "/admin/collections/inquiries"],
            ["Products", "/admin/collections/products"],
            ["Store details", "/admin/globals/store-settings"],
          ].map(([label, href], i) => (
            <Link
              key={href}
              className={i === 0 ? "rounded-full bg-coastal-deep px-4 py-2 text-white hover:opacity-90" : "rounded-full border border-gold bg-paper px-4 py-2 hover:bg-ivory"}
              href={href}
            >
              {label}
            </Link>
          ))}
          {/* Payload's sign-out page: ends the session and returns to the login form. Never prefetched,
              or merely showing the dashboard would sign the person out. */}
          <Link prefetch={false} className="rounded-full border border-line bg-paper px-4 py-2 text-ink-soft hover:bg-ivory" href="/admin/logout">
            Sign out
          </Link>
        </nav>
      </header>

      <section id="orders-to-finish" aria-labelledby="orders-to-finish-title" className="mb-8 scroll-mt-4">
        <h2 id="orders-to-finish-title" className="font-display text-2xl">
          Orders to finish
        </h2>
        <p className="mb-3 text-ink-soft">
          {finish.total === 0 ? "Paid orders and basket reservations show up here." : `${finish.total} paid and not finished, oldest first. ${finish.toPack} to pack.`}
        </p>
        <OrdersToFinish items={finish.items} undo={undo} canUpdate={can(user as Parameters<typeof can>[0], "orders")} />
        {finish.total > finish.items.length && (
          <p className="mt-3">
            Showing the oldest {finish.items.length} of {finish.total}. See all:{" "}
            <Link href={unfinishedHref("orders")} className="inline-flex min-h-11 items-center underline">
              orders
            </Link>{" "}
            or{" "}
            <Link href={unfinishedHref("reservations")} className="inline-flex min-h-11 items-center underline">
              reservations
            </Link>
          </p>
        )}
      </section>

      <section className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Last 30 days">
        {tiles.map((t) => (
          <Link key={t.label} href={t.href} className={`${card} p-4`}>
            <p className="text-sm text-ink-soft">{t.label}</p>
            <p className="font-display text-3xl font-semibold">{t.value}</p>
            <p className="mt-1 text-xs text-gold-text">View →</p>
          </Link>
        ))}
      </section>

      <Link href={list("orders", PAID)} className={`${card} mb-6`}>
        <div className="mb-4">
          <h2 className="font-display text-2xl">{sales ? "Sales by day" : "Orders by day"}</h2>
          <p className="text-sm text-ink-soft">Last 30 days · best day {daily.reduce((a, b) => (b.value > a.value ? b : a), daily[0])?.text}</p>
        </div>
        {/* One rose bar per day, rounded at the top, on a baseline; hover shows the day and figure. */}
        <div className="flex h-40 items-end gap-[2px] border-b border-line" aria-hidden="true">
          {daily.map((d) => (
            <div
              key={d.label}
              title={`${d.label}: ${d.text}`}
              className="min-w-0 flex-1 rounded-t bg-coastal-deep transition-opacity hover:opacity-70"
              style={{ height: `${d.value ? Math.max(4, (d.value / dailyMax) * 100) : 0}%` }}
            />
          ))}
        </div>
        <div className="mt-2 flex justify-between text-xs text-ink-soft" aria-hidden="true">
          <span>{daily[0]?.label}</span>
          <span>{daily[daily.length - 1]?.label}</span>
        </div>
        <table className="sr-only">
          <caption>{sales ? "Sales by day, last 30 days" : "Paid orders by day, last 30 days"}</caption>
          <tbody>
            {daily.map((d) => (
              <tr key={d.label}>
                <th scope="row">{d.label}</th>
                <td>{d.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Link>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-line bg-paper p-5 shadow-sm">
          <h2 className="mb-3 font-display text-2xl">Orders by status</h2>
          <ul className="space-y-1">
            {stats.statuses.map((s) => (
              <li key={s.key}>
                <Link href={list("orders", { "where[fulfillmentStatus][equals]": s.key })} className="block rounded-xl px-2 py-2 hover:bg-ivory">
                  <span className="flex justify-between gap-3 text-sm">
                    <span>{s.label}</span>
                    <span className="font-semibold">{s.count}</span>
                  </span>
                  <span className="mt-1 block h-2 rounded-full bg-linen" aria-hidden="true">
                    <span className="block h-2 rounded-full bg-coastal-deep" style={{ width: `${(s.count / statusMax) * 100}%` }} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-2xl border border-line bg-paper p-5 shadow-sm">
          <h2 className="mb-3 font-display text-2xl">Best sellers</h2>
          {stats.topProducts.length === 0 ? (
            <p className="text-ink-soft">No paid orders in the last 30 days.</p>
          ) : (
            <ol className="space-y-1">
              {stats.topProducts.map((p, i) => (
                <li key={p.name}>
                  <Link href={list("products", { search: p.name })} className="block rounded-xl px-2 py-2 hover:bg-ivory">
                    <span className="flex justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate">
                        <span className="mr-2 text-gold-text">{i + 1}.</span>
                        {p.name}
                      </span>
                      <span className="shrink-0 text-ink-soft">
                        {p.quantity} sold{sales ? ` · ${formatCents(p.revenueCents)}` : ""}
                      </span>
                    </span>
                    <span className="mt-1 block h-2 rounded-full bg-linen" aria-hidden="true">
                      <span className="block h-2 rounded-full bg-gold" style={{ width: `${(p.quantity / productMax) * 100}%` }} />
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
    </main>
  );
}

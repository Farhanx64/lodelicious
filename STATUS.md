# Project status

Last updated: 2026-11-11 · card payments through Clover's embedded form, shipping and untracked stock (D54, built against fixtures); hosting ported to Cloudflare Workers, D1 and R2, verified under local emulation only (D51); member rewards, built switched off (D47); the admin reorganized by task (D45). `main` is at 51da35c (PR #10), which
includes checkout hardening, the Clover sync worker against a fake and transactional emails to the console.

**Stack:** Payload 3.90.2 + Next.js 16.3.6. **Hosting plan: Cloudflare** (Workers through OpenNext,
D1, R2), decided 2026-11-11 (D51); it replaces the cPanel Node app of D9 and D14. The port is built
and passes under local emulation; nothing is deployed yet. Local development, tests and the staging
preview still run on Node 24 with a SQLite file. Replaces the first
WooCommerce build (commit 5c36c77, kept in history). SKU IQ replaced by an in-house Clover sync
(D10). Storefront design: the SOUSET-PINK mood board (D31).

## Where we left off

**Wishlist and member accounts (D75, 2026-12-25, PR open, not deployed):**
- Hearts on products and a real `/wishlist`, for guests (cookie) and members (database).
- Accounts work while the rewards program is off: join, sign in, reset password, orders and reservations, own
  details and password. Nothing about points shows or is posted until the owner approves the program.
- Needs the migration `20261225_075239_wishlist_items` on D1 **before** the deploy.
- Password reset emails go through the same email sending as everything else, so they need it working.

**Search, round 2 (D69, 2026-11-22, PR open):**
- New pages: 10 occasion and holiday pages (including Thanksgiving, Easter, Father's Day, Halloween and Hanukkah), 3 service-area pages (`/gifts/…`) and 5 category pages (`/shop/category/…`), all in the sitemap and the footer.
- Product pages: unique descriptions, a short FAQ, "Pairs well with" and occasion links.
- Photo sizes are WebP. Run `scripts/media-webp.ts` against R2 once after deploy: on a phone the home page photos go from 5.2 MB to 0.5 MB.
- Customer product reviews, approved by staff in /admin → Website → Product reviews, with rating markup only from approved reviews. Needs the migration `20261122_070816_product_reviews` on D1.

**Built (on `main` or the integration branch):**
- **Admin:**
  - Every product, price, stock count, photo, basket rule, setting, policy, order, reservation and
    inquiry is editable in /admin.
  - Staff roles: owner, manager and fulfillment. Only the owner approves policies (D39).
  - Changes are audited.
  - Grouped by task (D45): Orders, Catalog, Inventory, Website, Settings, Staff, System. Orders and
    reservations open on a plain summary in dollars; their stored snapshot is on a Record data tab.
- **Catalog:**
  - 80 products (76 published, 4 Cape Cod drafts) in 7 categories, reconciled against Lody's cards
    and her Clover export. Clover's price wins (D25).
  - 9 curated gift baskets, inquiry-only, with unapproved prices from the 2026-09-22 public Clover
    listing (D38).
  - Each product has an in-store reserve (D26).
  - An unapproved price is never shown: customers see "Price to be confirmed" (D41, audit A06).
- **Storefront pages:** home, shop, product pages, Gift Baskets, Baby Gifts, Build a Basket, Events
  (chocolate fountain), About, Contact, policies, bag, checkout and confirmations. SOUSET-PINK design
  (D31); mood-board placeholder photos on staging only (D32); Shop Favorites layout choice (D33);
  branded error and not-found pages.
- **Ordering:** bag → checkout → order for pickup, and custom baskets reserved with a deposit (D34–D36),
  with test payments only. Tax: 6.25% on all products, approved by Lody (D34).
- **Inquiries (D37):** /contact, product pages, Baby Gifts and Build a Basket send inquiries to
  /admin → Orders → Inquiries. /events shows a live fountain estimate ($250 + $8.50 × guests). Nothing
  is booked or charged, and no email is sent yet.
- **Policies (D39):** five policies in /admin → Website → Policies. The live site shows only text Lody
  has approved; staging shows drafts (built only from confirmed facts) with a banner.
- **Security and robustness (D41):** see `docs/audit-2026-10-06.md` for the full list.
  - `APP_ENV` must be exactly `production` live; anything else unset or unknown is treated as live.
  - The first owner account is locked to `FIRST_OWNER_EMAIL` or created by `scripts/create-owner.ts`.
  - Security headers, a Secure login cookie, a CSRF allowlist, GraphQL off, and unapproved photos not
    served live.
  - Per-IP rate limits on every form, and a cart purge script.
  - Password policy (12+ characters) and a 15 MB photo upload limit.
  - Forms keep the customer's entries after an error, and focus moves to the error.
- **Inventory (D40):** stock ledger with one movement per component per sale, expiring checkout
  holds (15 min), oversell-proof atomic sales, staff counts and adjustments in /admin → Inventory → Stock adjustments,
  explicit restock (never automatic on cancel or refund), an optional stale-count limit, a component
  list for curated baskets (empty until Lody supplies contents) and a Clover outbox (nothing sends
  yet).
- **Checkout hardening (D42):** products and categories are staff-only over the API; payments
  are safe for a real provider (tax gate, per-attempt key, unknown state on timeouts, never a second
  charge); one order per form submission; orders and reservations wait for payment, and notes send
  them to staff review; deletes are audited; SQLite busy timeout 5 s.
- **Clover sync worker (D43):** push (outbox → Clover) and pull (Clover counts → website) jobs
  with locks, backoff, checkpoints and health lines in `/ops/system-check`. Tested against a fake
  adapter only; the real HTTP adapter is a refusing stub until verified on Lody's sandbox.
- **Emails (D44):** order, reservation and inquiry confirmations plus staff notifications, each
  sent exactly once and never blocking an order. Console only: nothing is sent until Lody picks a
  sending service.
- **Checks:** see the latest milestone entry below for counts. CI also fails if the schema and
  migrations drift apart.

**What a customer can do today:**
- **Live site:** browse, and send inquiries. Nothing can be bought yet, for two reasons:
  1. Stock is uncounted, so every product shows "Currently unavailable".
  2. There is no payment provider in production, so checkout and reservations show "call to order".
- **Staging:** with `APP_ENV=staging` and `PREVIEW_ASSUME_STOCK=true`, checkout and basket
  reservations run end to end with a **test payment**, and no money moves.

**Waiting on Lody** (details in "Unresolved inputs" below and `docs/clover-sync-needs.md`; the same questions as a Word checklist to send her: `docs/questions-for-lody.docx`):
1. **Clover stock:** stock counts; split the Dark/Milk bars and the two Princess box styles; add the
   ceramics, bassinet and fudges to Clover; say which teddy the card shows.
2. **Clover access:** an inventory-only API token for the sync (milestone 5). Later, the ecommerce
   keys and her approval of Clover's fees (milestone 6).
3. **Pickup and deposits:** pickup hours, notice periods, closed dates after Jan 2028 (the seed adds
   Dec 25, Jan 1 and Labor Day until then) and the basket deposit amount.
4. **Policies:** write and approve the five policies (each staging draft lists exactly what she must
   decide).
5. **Gift baskets:** approve each price, say what each basket contains (its component list) and
   send photos. Decide on a verifiable nut-free basket.
6. **Chocolate fountain:** whether it is taxable, the deposit basis and balance due, cancellation
   wording, service area, minimum guests and extensions.
7. **Store settings:** the DoorDash link and her "Our story" text.
8. **Photos:** her own photos to replace the placeholders; photos and allergen info for the 49
   products added from Clover.
9. **Home page:** 8–12 Shop Favorites ticked.
10. **Design:** acceptance of the gold-text contrast deviation (D31).

**Next build, in recommended order (everything left needs Lody or credentials):**
1. **Clover sandbox:** with Lody's inventory-only sandbox token, verify the points listed in D43
   (absolute vs delta stock updates, idempotency, response shape), then run push and pull with
   `CLOVER_DRY_RUN=1`, then for real on sandbox. Per-option Clover IDs need a small migration once
   Lody splits the shared items.
2. **Email sending:** built on Cloudflare Email Service (D64), with ready-for-pickup and shipped
   emails. Switch on with `EMAIL_TRANSPORT=cloudflare` and `EMAIL_SEND_LIVE=1` once Lody approves.
3. **Milestone 6:** Clover embedded payments behind `src/lib/payments` (the service is already safe
   for a real provider, D42), then USPS rates once packing data and credentials exist.
4. **Browser pass** at 390 px and 200% text over the new pages and forms, then staging review with
   Lody.

## Deploying (live or staging)

Hosting is Cloudflare (D51). The ordered commands, including creating the D1 database and R2 bucket
and moving the existing database and photos, are in `docs/cloudflare-go-live.md`. In short:

1. `wrangler.jsonc` `"vars"`: `APP_ENV` is `production` (or `staging`), and `NEXT_PUBLIC_SITE_URL` is
   the exact https origin (comma-separate to add www). The admin then logs in only from that address.
   `npm run cf:deploy` builds with `APP_ENV=production`, which bakes in the HSTS header.
2. Secrets: `npx wrangler secret put PAYLOAD_SECRET`. Before the site is reachable with an empty
   user table, also set `FIRST_OWNER_EMAIL`, or create the owner with `OWNER_EMAIL` /
   `OWNER_PASSWORD` and `DEPLOY_TARGET=cloudflare CLOUDFLARE_ENV=remote npx payload run scripts/create-owner.ts`.
3. `npm run cf:migrate:remote`, then `npm run cf:deploy`. Run the catalog seed only on an empty
   database (`SEED_FORCE=1` overrides the guard on a live database that already has products).
4. Scheduled jobs are Cron Triggers in `wrangler.jsonc`, nothing to set up by hand:
   - `release-expired-holds` every 5 minutes (expires holds, reconciles late payments)
   - `send-pending-emails` every 10 minutes
   - `purge-carts` daily
   - `clover-push` and `clover-pull` are not scheduled; add their lines in `wrangler.jsonc` and
     `cloudflare-worker.mjs` only once the Clover sync is verified (D43)
   Count stock in /admin → Inventory → Stock adjustments, not on the product form.
5. Log in and open `/ops/system-check`: every line, including `APP_ENV` and each binding, must pass.
6. The Workers Paid plan is required: the Worker is about 4.7 MB compressed (`npm run cf:size`),
   over the free plan's 3 MB.
7. Photos uploaded on Cloudflare are not resized (D51); upload them about 1500 px wide.

Not yet done for real (needs the Cloudflare account): login, creating D1 and R2, the data move,
the first deploy and the domain. On a Node host the old steps still work (`npm run migrate`,
`npm run build`, `npm run serve`, the scripts from cron).

## Milestones

| # | Milestone | State |
| --- | --- | --- |
| 1 | Project setup | **Done** (rebuilt on Payload) |
| 2 | Gift-builder rules engine (presentations, counts, premium caps, budget, repeats, fit) | **Done** |
| 3 | Catalog + storefront (products from reviewed source records, pages, search/filters) | **Done** on the integration branch: Gift Baskets (D38), Events and Contact with inquiries (D37), and policies (D39). Content still depends on Lody |
| 4 | Cart, checkout, order snapshots, staff assembly views | **Done (test payments)**: bag, checkout, orders, basket reservations with deposits (D34–D36). Hardened from the audit (D41, D42) |
| 5 | Inventory: BOM, atomic reservations, expiring holds, outbox, Clover sync | **Website half done** (D40): ledger, holds, atomic sales, BOM, restock, stale stock, outbox. Clover push/pull worker built against a fake (D43); the live sync needs Lody's stock counts, an inventory-only token and sandbox verification |
| 6 | Clover embedded payments, USPS rates, fixture-tested until credentials exist | **Emails built, console only** (D44). Payments and USPS not started: need Clover ecommerce keys, fee approval, USPS credentials and a sending service |

## Pay on the site, shipping, untracked stock — 2026-11-11 (D54)

- **Clover card payments, built against fixtures:** Clover's embedded card fields on checkout and
  reserve (no redirect, no card data on our servers), then a Clover order with the line items, tax,
  shipping and pickup/ship note, paid with the token. Idempotent per attempt; unknown results are
  looked up by the 5-minute job. Switched on only by the `CLOVER_ECOMM_*` settings; live stays "call
  to order" until they are set. Needs a sandbox run and one real test order (see D54).
- **Shipping:** Settings → Shipping. $8.95 flat, baskets $10 / $15 / $20 / $25 by size, pickup free,
  one charge per order (the highest). Build a Basket can ship (paid in full).
- **Always available (stock not tracked):** on by default; uncounted products can be bought. A count wins.
- **Order alert email:** Store details, default Lodeliciousorderss@gmail.com.
- Migration `checkout_shipping_payments`. Screenshots: `docs/screenshots/d54-*`.

## Member rewards — 2026-10-14 (D47)

- **Built, switched off.** Rewards members (separate from staff accounts), a points ledger, points earned
  on paid orders and fully paid reservations, a fixed amount off a shop order (before tax) paid for with
  points, and staff points adjustments. Pages: `/rewards`, `/account` (sign in / dashboard),
  `/account/join`, `/account/forgot`, `/account/reset`; checkout offers a signed-in member's rewards.
- **Nothing shows on the live site** until Lody fills in Rewards → Rewards program (earn rate, rewards, terms),
  switches it on and approves it. Staging shows it as a draft once switched on.
- Migration `member_rewards`. Password reset emails go through D44, so they're console-only for now.
- **Checks:** **758 tests pass** (68 files). Typecheck and lint clean; all 16 migrations apply to an empty
  production database with no schema drift; the production build passes. Checked in headless Chrome at
  390 px and 1280 px: no horizontal scroll on the new pages or checkout.
- **Open for Lody (D47):** run a program or not; earn rate, rewards and welcome points; terms; in-store
  earning; deposits; her accountant on discounts and tax.

## Admin reorganized — 2026-10-08 (D45)

- **Sidebar:** seven groups in the order staff use them: Orders, Catalog, Inventory, Website,
  Settings, Staff, System. Gift builder rules and the Inventory global joined Settings; Store details,
  Home page, Policies and Photos form Website; the Clover outbox, sync jobs and source records moved
  to System. Clearer names (Basket reservations, Photos, Staff accounts, Stock history, Checkout holds,
  Clover outbox, Store details, Inventory settings); slugs and APIs are unchanged.
- **Edit screens:** orders and reservations use tabs (summary, stock, record data) with a dollar
  summary of what was bought; every cents field shows dollars as staff type; Store details, Policies
  and Gift builder rules use tabs; the store's hours, closed-day names and time zone say they are
  display only (audit A07). Every list has a one-line description.
- **No schema change:** no migration, and the drift check reports nothing to do.
- **Checks:** **720 tests pass** (65 files). Typecheck and lint clean; migrations apply to an empty
  production database with no schema drift; the production build passes.

## Checkout hardening, Clover worker and emails — 2026-10-07/08 (D42–D44)

- **Checkout hardening (D42):** the six remaining audit findings (A04, A05, A11, A12, A14, A20)
  plus the SQLite busy timeout. Migration `checkout_hardening` adds `payment_attempts`.
- **Clover worker (D43):** no schema change. Matches by `cloverId` only; pull adds unsent website
  deltas before applying Clover's count and never echoes back. Options (pink/blue, styles) are
  skipped and reported until they get their own Clover IDs.
- **Emails (D44):** migration `email_settings` adds sent markers and a staff notification address
  (Store settings). Console mode marks emails as sent, so connecting a real service later won't
  email old orders. The SMTP adapter is a stub that refuses to start.
- **Checks:** **720 tests pass** (65 files). Typecheck and lint clean; all 15 migrations apply to
  an empty production database with no schema drift; the production build passes. A secret scan of
  the code, the full git history and the browser bundle found no keys, tokens or passwords.
- **Open questions for Lody** are listed in D42, D43 and D44: dietary review before payment, who
  reconciles unknown payments, Clover read frequency and item splits, the sending service, the From
  domain and the staff address.

## Milestone 3 finished, plus audit fixes — 2026-10-06/07 (D37–D41)

- **How it was built:** parallel agents in separate worktrees, merged one by one into
  `integration/2026-10-06`, with the full CI chain after each wave.
- **Gift Baskets (D38):** 9 curated baskets seeded create-only from the basket chart and the
  2026-09-22 public Clover prices. They are inquiry-only with unapproved prices and no photos, and
  never get a packaging fee (tests at engine and bag level). The "Medium Nut Free" basket is left out:
  the title is not a verified claim.
- **Inquiries, Events and Contact (D37):**
  - An `inquiries` collection with topics, staff review statuses and frozen customer fields.
  - An `event-settings` global with the fountain terms.
  - The fountain estimate is recomputed on the server.
  - A honeypot, idempotent double submits, and numbering that survives deletes.
- **Policies (D39):**
  - A `policies` global, owner approval, and drafts on staging only.
  - Staff-only API read, so drafts are never public.
  - Checkout and reserve link to the pickup and cancellation policies.
- **Audit (`docs/audit-2026-10-06.md`):** a read-only review found 0 critical, 4 high, 11 medium and
  8 low issues.
  - Fixed in D41: A01, A03, A06, A09, A10, A13, A15, A18, A19, A22; A07, A08, A16 and A23 partly
    (see the doc).
  - Fixed by the integrator: A17 (phone menu), plus the footer part of A18.
  - A02 (numbering) and the service side of A01 are fixed in the inventory work (D40).
  - The rest are scheduled under "Next build".
- **Footer:** links to gift baskets, the fountain, contact and policies, with 24 px link targets.
- **Inventory (D40):** see "Where we left off". Built on single libsql write batches, because
  Payload transactions are off for SQLite. Conditions are in the SQL, and a failed condition rolls
  back the whole batch. Stock fields on the product form are read-only, and a hook pins live stock
  so a stale draft or version can never write old numbers back.
- **Checks (all three waves merged):** **616 tests pass** (58 files, up from 232). Typecheck and
  lint are clean. All 13 migrations apply to an empty production database with no schema drift.
  The production build passes.
- **Known caveats:**
  - SQLite's busy timeout is short, so a cron batch could make a customer write fail. Set
    `busyTimeout` before launch.
  - Holds belong to a bag, not to an order, so a late payment can use a newer checkout's hold. The
    newer order is then flagged for staff, never oversold.
  - The open questions for Lody are in D40.

## Milestone 1 — completed

- App skeleton on the pasto-hair pattern: `server.js` for Passenger/LiteSpeed, `payload.config.ts` with private `DATA_DIR`, `/healthz`.
- Collections: `users` (roles owner/manager/fulfillment; first account forced to owner), `media` (alt text required, "approved for launch" flag), `source-records` (51 observations, evidence immutable, audited review), `audit-log` (append-only, hook-written), `sync-jobs` (lock + checkpoint for restartable jobs). Global: `store-settings` (confirmed address/phone/email/hours/closures as defaults, audited).
- `src/lib`: integer-cent money, CSV parser, runtime system check, audit diff, idempotent source import.
- `npm run seed:sources`, `npm run doctor`, `/ops/system-check` (owner/manager only).
- Initial migration (`migrations/20260925_182201_initial.ts`).
- Storefront shell: black/cream/gold tokens (AA contrast), bundled OFL fonts, skip link, staging banner, footer from `store-settings`.
- CI: install, types, typecheck, lint, tests, migration-on-empty-DB, build.

## Milestone 4 — bag, checkout, basket reservations — 2026-10-05 (D34–D36)

- **Shop products:**
  - Product pages have "Add to bag".
  - The bag (/cart) re-prices every time.
  - Checkout takes contact details and a pickup time, then places a test order and shows a
    confirmation page with a private link.
  - /admin → Orders holds the immutable snapshots.
- **Custom baskets:**
  - "Reserve this basket" leads to /reserve, where the customer pays a deposit (or the full amount,
    if allowed) and picks a pickup time.
  - A confirmation page follows, and /admin → **Reservations** holds the assembly instructions,
    deposit and balance due.
  - Deposit type and value, pay-in-full and notice period are all set in /admin.
- **Admin settings:**
  - Tax classes; the seeded 6.25% applies to all products and is approved (D34).
  - Pickup hours, slot length, notice, days ahead and closed dates.
- **Live site:** payments are test-only, so ordering is closed there until Clover is connected.
  There is no stock movement yet (milestone 5) and no order emails yet.
- **Checks:**
  - 232 tests pass.
  - The browser flow covers product → bag → checkout → confirmation, a wrong link → 404, and
    builder → reserve → deposit → confirmation.
  - The live site shows no order buttons.
  - No overflow at 390 px or with 200% text.

## Shop Favorites layouts — 2026-10-04 (D33)

- **Layout choice:** /admin → Home page lets Lody pick a slider (the default), a 2 × 2 grid or a
  3 × 2 grid.
- **Slider controls:** it auto-plays, with Pause/Play and arrows. It stops on hover or focus, and for
  people who prefer reduced motion.
- **Checks:**
  - 204 tests pass.
  - Browser checks cover auto-play, pause, focus hold, arrows and reduced motion.
  - No overflow in any layout at 390 px or with 200% text.

## Mood-board photos as placeholders — 2026-10-03 (D32)

- **Photo strip:** the original five-box strip now holds the board's flowers, truffles and gift boxes.
  The top keeps the drawn awning.
- **Editing:** everything is editable in /admin → Home page.
- **Staging only:** the photos are seeded unapproved, so the live site shows the bow panels until
  Lody approves or replaces them.
- **Tests:** 200 pass.

## Exact mood-board match — SOUSET-PINK, 2026-10-03 (D31)

- **Board match:**
  - Board-sampled palette.
  - SOUSET-PINK lockup with a gold bow.
  - The board's nav bar with four icons.
  - A scalloped awning hero.
  - A five-photo strip (admin-editable, with placeholders).
  - New About and coming-soon pages for account, wishlist and bag.
- **Accessibility:** gold text is below WCAG AA by client decision. This is recorded in D31 and needs
  Lody's acceptance.
- **Checks:**
  - 197 tests pass.
  - No horizontal scroll at 390 px or with 200% text.
  - The phone menu works by keyboard.

## Re-theme to Lody's mood board — 2026-10-03 (superseded by D31)

- Ivory, linen and blush surfaces, with gold headings, nav, prices and buttons.
- Double gold frames on products, basket choices and the Baby White panel.
- Coastal-blue band and footer at the bottom (D30). AA contrast is enforced by
  `tests/theme-contrast.test.ts`.
- "Our story" footer column, editable in Store settings and hidden until Lody writes it (migration
  `store_story`).
- 193 tests pass. No horizontal scroll at 390 px or with 200% text, and focus outlines are visible.

## Lody's answers + Clover export — 2026-09-30

- **Clover export imported** as evidence (`data/source/clover-export-2026-09-30.csv`, 105 items, X001–X105). The 14 matching website products carry their Clover ID. The export has **no stock counts and no SKUs**.
- **Clover price wins** (D25): Dr. Seuss Book $6.25 and Greeting Cards $2.95. The teddy is unresolved because there are two Clover teddies.
- **49 Clover sweets and gifts added as products** (D29): Clover price, "Photo coming soon", allergens "unknown", not in custom gifts yet. Left out for now: coffee, drinks, gelato, ice-cream truck, Dubai cups, savory, OMNIYA.
- **In-store reserve** (D26): each product has a "Keep for in-store" number (default 1), and the website sells only what is above it.
- **Extra Large off** (D27): sizes have an "Offered to customers" switch, and Extra Large is off in the defaults and in existing databases.
- **Local delivery = DoorDash** (D28): the product "Local delivery" flag was removed. The DoorDash link goes in Store settings, and the home page and footer show it.
- Migration `clover_reserve_sizes_doordash`. 180 tests pass. Catalog: 71 products (67 published, 4 Cape Cod drafts).

## Milestone 3 (part 2) — Build a Basket, 2026-09-26

- `/build-a-basket`: gift type → size (item range, basket size, packaging, premium cap) → optional budget (budget rule shown first; "needs at least $X" / smaller-size suggestions) → item picker with reasons for unavailable items → gift message and requests (not guarantees). Live summary (items, premium, contents, packaging, total, budget left) announced to screen readers; "Review my basket" re-validates on the server with fresh data (`checkBasket` server action → `validateGift`). No cart yet (milestone 4): a valid basket tells the customer to call.
- Staging-only `PREVIEW_ASSUME_STOCK=true` lets Lody try the builder before stock is counted (ignored in production; the page says it's a preview).
- Large sympathy now shows the chart's 16" basket (count overrides carry a basket size; migration `sympathy_basket_size`).
- Staging is `noindex` (robots.txt + meta) so shared preview links stay out of search.
- Docs: `docs/preview-and-sharing.md` (free tunnel preview; Namecheap staging), `docs/clover-sync-needs.md` (sync status + what Lody must provide).

Browser test (Playwright, preview stock): small basket, $100 budget → "$80.05 for contents"; 2nd premium item blocked with reason; 6 items = $62.00 + $19.95 = $81.95, budget left $18.05; server check agrees; $60 budget → "$21.95 over your budget"; mobile 390 px and 200% text: no horizontal scroll, every input labelled. 169 tests pass.

Content gap found: **Extra large can't be completed** — it needs 18 distinct items and the catalog has ~14 sweet items; **Savory has no products at all**. The builder says so instead of failing.

## Milestone 3 (part 1) — 2026-09-26

- **Logo** from `Sticker_2.5_inch.pdf` → header, home hero, favicon and apple icon (D21).
- **Catalog in /admin**: `products` (drafts + 25 versions; tabs for details, price, availability & stock with pink/blue-style options, gift builder, allergens, fulfillment, records) and `categories`; owner/manager edit, fulfillment read-only; changes audited; prices shown as dollars in lists.
- **22 products seeded** from Lody's product zip: 15 from her product cards (prices, descriptions, photos), 3 baby ceramics (pink/blue options, assumed unapproved prices, per-shape photos), 4 Cape Cod Provisions fudge flavors as drafts (from the allergen chart; no price/photo). 6 categories, 24 photos. Seed is create-only (D24).
- **Allergen chart** transcribed per product (nut-free / vegan / notes); store-wide allergy notice editable in Store settings.
- **Baby line**: white wicker bassinet = Baby White container (no rattle); ceramics split into bowl/shoes/block presentations with pink/blue variants (engine: `VARIANT_REQUIRED` / `UNKNOWN_VARIANT`).
- **Storefront**: Home (favorites), Shop (category filter + search), product pages (options, allergens), Baby Gifts. Supplier photos are staging-only (D20). Everything shows "Currently unavailable" until stock is counted.
- **Reliability fixes**: schema push disabled, `npm run migrate` verifies every migration (D23); audit diff no longer logs null-vs-missing as a change.
- **Reconciliation**: `docs/reconciliation.md` lists every card price that differs from the screenshot/Clover/DoorDash.

| Check | Result |
| --- | --- |
| `npm test` | 17 files, **155 tests pass** (incl. catalog seed idempotency, admin-edit survives re-seed, drafts hidden, fulfillment blocked, fractional cents rejected) |
| typecheck, lint, build | Clean |
| Fresh DB: `npm run seed:catalog` twice | 73 source records, 6 categories, 24 media, 22 products; second run creates nothing |
| `migrate:check` on an unmigrated DB | exits 1 (as intended); after `npm run migrate` exits 0 |
| Storefront HTTP | `/`, `/shop`, filters, search, product pages, `/baby-gifts`, `/icon.png` 200; draft product 404; 18 published products listed |
| Accessibility (1280 & 390 px) | 1 h1 per page, no images without alt, no broken images, skip link first, no horizontal scroll incl. 200% text (two reflow bugs found and fixed) |
| Third-party requests | None |
| Server memory (RSS) | ~197 MB after storefront + admin use |

Screenshots: `docs/screenshots/m3-*` (home, shop, product, baby gifts × desktop/mobile; admin product list and editor).

## Milestone 2 — completed

- `src/lib/gifts/` (no framework imports; integer cents):
  - `validateGift` — one server-authoritative check for preview, add-to-cart and checkout. Returns `valid` (no rule broken) and `complete` (ready for the cart), totals (items, premium, contents, packaging, total, remaining budget, fit used) and explainable violations.
  - `checkProduct` / `checkForPicker` — why a product can't be chosen (in-store only, hidden, inquiry only, exclusive to Baby White, price not confirmed, stock unknown/stale/out, wrong gift type/category, already chosen, premium limit, over budget). Customers see "Currently unavailable" for stock/approval causes, never internal detail.
  - `assessFeasibility` — cheapest valid fill for a size/type/budget; suggests the minimum budget and smaller sizes that fit.
  - `defaults.ts` + `parseSettings` — PRD/chart defaults and validation of admin edits.
- Admin **Gift builder → Gift builder rules** (`gift-builder-settings` global): sizes, fees, premium caps, fit capacity, count exceptions (large sympathy 13–16), special presentations (Cowboy, Baby White: inquiry; filled ceramics: disabled), customer budget notice. Owner/manager edit; every save validated by the engine and audited. Migration `20260925_184633_gift_builder_settings`.
- CI on Node 24; decisions D14–D18 recorded.

## Milestone 2 test results (2026-09-25)

| Check | Result |
| --- | --- |
| `npm test` | 13 files, **125 tests pass** (79 new for gift rules incl. 6 Payload integration) |
| Mutation: remove the sympathy 13–16 override | 4 tests fail |
| Mutation: premium cap off by one | 5 tests fail |
| Mutation: charge packaging on curated/special | 3 tests fail (first attempt survived → fixed by routing specials through `packagingFor` and adding direct tests) |
| Performance: 2,000-product catalog, 20-item gift | well under the 50 ms/validation guard (PRD target p95 < 1 s) |
| HTTP (production `server.js`): anonymous read / write of rules | 200 / 403 |
| HTTP: owner saves min 15 > max 14 | 400 "Basket size 3: minimum (15) is above maximum (14)" |
| HTTP: owner changes small packaging to 2095 | 200; audit entry with before/after |
| Migration on existing milestone-1 DB | Applied on rerun; first run silently applied nothing (not reproduced) → README now requires `migrate:status` check |
| `npm ci` with npm 10 and 11 | Both install a valid tree |
| typecheck, lint, build | Clean |

Screenshot: `docs/screenshots/m2-admin-gift-rules.png`.

## Milestone 1 test results (2026-09-25)

| Check | Result |
| --- | --- |
| `npm test` (vitest) | 7 files, **46 tests pass** (unit + Payload integration on throwaway SQLite) |
| Mutation check: give fulfillment price rights | 4 tests fail as expected (then reverted) |
| `npm run typecheck`, `npm run lint` | Clean |
| `npm run build` (webpack) | Passes |
| `payload migrate` on an empty DB, `NODE_ENV=production` | Creates all 16 tables |
| `npm run seed:sources` twice | 51 created, then 51 unchanged, 0 conflicts |
| `server.js` production run, heap capped at 768 MB | `/`, `/admin`, `/healthz` 200; `/api/source-records` 403 anonymous; `/ops/system-check` 404 anonymous |
| First-register via API submitting `fulfillment` | Account created as `owner` |
| `/ops/system-check` as owner | Correctly fails `DATA_DIR private` for the local relative path; rest pass |
| Resident memory (RSS) after admin + storefront use | ~215 MB |
| Keyboard: first Tab → skip link (1280 and 390 wide) | Pass |
| Horizontal scroll at 390px, and at 200% text on 1280px and 390px | None (footer reflow fixed during QA) |
| Third-party requests from storefront | None |

Screenshots (home shell since replaced by `m3-*`):
`m1-admin-dashboard.png`, `m1-admin-source-records.png`.

## Unresolved inputs (blocking only the affected feature)

- **Stock counts in Clover**: the export has none. Also: split the shared Phillips bar and Princess items, add the ceramics, bassinet and fudges to Clover, and say which teddy the card shows (`docs/clover-sync-needs.md`).
- Clover API access for the in-house sync (inventory-only token Lody creates) — needed by milestone 5.
- DoorDash page link for local delivery.
- **Rewards program (D47):** whether to run one, the earn rate, rewards, welcome points and terms (built, off).
- Pickup hours, notice periods, closed dates after Jan 2028; basket deposit amount (D36).
- Policy terms for all five policies (D39): each staging draft lists what is still open.
- Curated gift baskets: prices, contents (component list), photos; the nut-free basket (D38).
- Chocolate fountain: taxability, deposit basis and balance due, cancellation, service area, minimum guests, extensions (D37).
- "Our story" text for the footer, in her own words (Store settings).
- Her own photos for the home-page photo strip (Home page settings), and acceptance of the gold-text contrast deviation (D31).
- Photos, descriptions, allergen info and basket eligibility for the 49 products added from Clover.
- Corrected price form for items without a card (almonds, bark, tulips, cherries, pretzels, Dubai items, macarons, curated baskets).
- Price conflict: screenshot P01–P03 ($5.95) equal DoorDash prices while P13/P15 are $4.25; observed DoorDash gaps are 30–40%, not the stated 3%.
- Physical fit: only basket sizes are known; per-product sizes are not, so fit limits will be staff-configurable counts.
- OMNIYA: confirm it is not one of the in-store-only Lebanese chocolates.
- **Savory products**: Lody will name them later (cheese, salami). Extra Large stays off until there is enough variety (D27).
- **Stock counts** for every product (and each pink/blue option) — nothing is purchasable until entered.
- Ceramic prices (bowl/block $14.95, shoes $19.95) and whether they are empty-container prices; item counts for filled ceramics.
- Publishing rights for supplier photos (bassinet, planters).
- Price differences in `docs/reconciliation.md`: the Clover price now wins (D25). Only the teddy is still open.
- Cape Cod Provisions fudge: prices, sizes, photos (4 drafts waiting).
- Allergen data for Lodelicious-bagged items (raisins, gummy bears, Swedish candy) and add-ons.
- Sympathy packaging and premium caps: assumed equal to the standard size (D15) — confirm with Lody.
- Cowboy / Baby White: price, premium cap, and whether chosen items are charged on top of the base price (D18).
- Product categories for Baby White choices (defaults "candy", "chocolate") must match milestone-3 product categories.
- All other PRD "Remaining inputs" (cowboy/Baby White prices, ceramic basis, scheduling cutoffs, shipping data, fountain terms, policies).

## Next concrete step

Merge the wave-3 PR. Then everything left needs Lody or credentials: Clover sandbox verification,
an email sending service, Clover payments and USPS. See "Next build" at the top.

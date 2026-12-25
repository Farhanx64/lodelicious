/**
 * Clover ecommerce answers for tests (D54), shaped after Clover's published examples. Nothing here
 * came from a real account; ids and keys are made up.
 */
export const FAKE_CLOVER_ENV = {
  CLOVER_ECOMM_ENVIRONMENT: "sandbox",
  CLOVER_ECOMM_PUBLIC_KEY: "pub_test_0000000000000000",
  CLOVER_ECOMM_PRIVATE_TOKEN: "priv_test_1111111111111111111111",
} as const;

export const createdOrder = (amount: number, id = "ORD123ABC456") => ({
  id,
  object: "order",
  amount,
  amount_paid: 0,
  currency: "usd",
  status: "created",
  livemode: false,
});

export const paidOrder = (amount: number, id = "ORD123ABC456", charge = "CHG789XYZ") => ({
  id,
  object: "order",
  amount,
  amount_paid: amount,
  currency: "usd",
  status: "paid",
  charge,
  livemode: false,
});

export const partiallyPaidOrder = (amount: number, paid: number, id = "ORD123ABC456", charge = "CHG789XYZ") => ({
  ...paidOrder(amount, id, charge),
  amount_paid: paid,
  status: "partially_paid",
});

export const cardDeclined = {
  error: { type: "card_error", code: "card_declined", decline_code: "do_not_honor", message: "The card was declined." },
};

export const serverError = { error: { type: "api_error", code: "processing_error", message: "Internal error" } };

export type RecordedCall = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** A scripted stand-in for `fetch`: answers in order, records every call. */
export function scriptedFetch(...answers: ({ status: number; body: unknown } | "network-error")[]) {
  const calls: RecordedCall[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected Clover call ${init.method} ${url}`);
    if (next === "network-error") throw new Error("socket hang up");
    return { status: next.status, json: async () => next.body };
  };
  return { fetch, calls };
}

type FakeItem = { amount: number; quantity: number; description: string; tax_rates?: { name: string; rate: number }[] };

/**
 * What Clover totals an order to, as far as we can tell from the live store's orders (D76): the
 * amounts at each tax rate are added up, taxed and rounded half-up once. Written on its own, in
 * Clover's rate units (6.25% = 625000), so it checks our tax code instead of repeating it.
 */
export function fakeCloverTotal(items: readonly FakeItem[]): number {
  const byRate = new Map<number, number>();
  let total = 0;
  for (const i of items) {
    const amount = i.amount * i.quantity;
    total += amount;
    for (const t of i.tax_rates ?? []) byRate.set(t.rate, (byRate.get(t.rate) ?? 0) + amount);
  }
  for (const [rate, amount] of byRate) total += Math.floor((amount * rate + 5_000_000) / 10_000_000);
  return total;
}

/** A stand-in for Clover that totals each order itself, refuses what Clover refuses, and pays. */
export function fakeClover() {
  const calls: RecordedCall[] = [];
  const orders = new Map<string, number>();
  const refuse = (message: string) => ({ status: 400, json: async () => ({ error: { type: "invalid_request_error", message } }) });
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method, headers: init.headers, body });
    const paying = /\/v1\/orders\/([\w-]+)\/pay$/.exec(url);
    if (paying) {
      const total = orders.get(paying[1]);
      if (total === undefined) return refuse("No such order");
      const answer = body.amount !== undefined && body.amount < total ? partiallyPaidOrder(total, body.amount, paying[1]) : paidOrder(total, paying[1]);
      return { status: 200, json: async () => answer };
    }
    const items = body.items as FakeItem[];
    if (items.length > 25) return refuse("Too many items");
    if (items.some((i) => i.description.length > 100)) return refuse("Description length exceeds maximum allowable value.");
    const id = `ORDFAKE${String(orders.size + 1).padStart(4, "0")}`;
    orders.set(id, fakeCloverTotal(items));
    return { status: 200, json: async () => createdOrder(orders.get(id)!, id) };
  };
  return { fetch, calls, orders };
}

/**
 * The `detail` of the `paymentMethod` event Clover's Apple Pay button fires on `window` (D59),
 * shaped after the example on Clover's "Clover iframe features: Apple Pay" page (Clover spells it
 * `tokenRecieved`). Made up; the token's `clv_` prefix is assumed and must be confirmed live.
 */
/**
 * What Clover's SDK hands the Google Pay element's `paymentMethod` listener after its frame tokenizes
 * (`{ card, token, customer: { email, billingInfo } }`, D63). Made up; the `clv_` prefix is assumed.
 */
export const googlePayPaymentMethod = (token = "clv_1TSTgooglepaytoken") => ({
  card: { brand: "VISA", last4: "4242", exp_month: "12", exp_year: "2030" },
  token,
  customer: { email: "ann@example.test", billingInfo: { cardNetwork: "VISA", cardDetails: "4242" } },
});

export const applePayPaymentMethod = (id = "clv_1TSTapplepaytoken") => ({
  tokenRecieved: {
    id,
    wallet: { address_zip: "02703", address_country: "US", exp_month: "12", exp_year: "2030", last4: "4242", first6: "424242" },
  },
  customerEmail: "ann@example.test",
  status: "success",
});

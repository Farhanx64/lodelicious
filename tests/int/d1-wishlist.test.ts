/** The wish list's own SQL on emulated D1 (D75): `json_each`, the upsert and the limit, including a full list. */
import type { Payload } from "payload";
import { afterAll, beforeAll, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";

import { LIST_FULL, memberSavedIds, mergeIntoMember, removeForMember, saveForMember, visibleIds } from "../../src/lib/wishlist/service";

let proxy: Awaited<ReturnType<typeof getPlatformProxy>>;
let payload: Payload;

beforeAll(async () => {
  proxy = await getPlatformProxy({ persist: false });
  const d1 = (proxy.env as { D1: { exec(sql: string): Promise<unknown> } }).D1;
  payload = { db: { client: d1 } } as unknown as Payload;
  await d1.exec("CREATE TABLE products (id integer PRIMARY KEY, _status text, channel text)");
  await d1.exec("CREATE TABLE wishlist_items (id integer PRIMARY KEY, member_id integer, product_id integer REFERENCES products(id), updated_at text NOT NULL, created_at text NOT NULL)");
  await d1.exec("CREATE UNIQUE INDEX member_product_idx ON wishlist_items (member_id, product_id)");
  await d1.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 150) INSERT INTO products SELECT i, CASE WHEN i = 7 THEN 'draft' ELSE 'published' END, 'online' FROM n");
});

afterAll(async () => {
  await proxy?.dispose();
});

it("reads, saves, merges and removes on D1, with a list as long as it can be", async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  expect(await visibleIds(payload, hundred)).toEqual(hundred.filter((i) => i !== 7));

  expect(await saveForMember(payload, 1, 120)).toEqual({ ok: true });
  expect(await saveForMember(payload, 1, 120)).toEqual({ ok: true });
  await mergeIntoMember(payload, 1, [120, ...hundred, 9999]);
  const saved = await memberSavedIds(payload, 1);
  // 120 was there first; the newest 99 of the guest's list fill the rest, in the guest's order.
  expect(saved).toEqual([...hundred.slice(0, 99).filter((i) => i !== 7), 120]);
  expect(await saveForMember(payload, 1, 130)).toEqual({ ok: false, error: LIST_FULL });
  await removeForMember(payload, 1, 120);
  expect(await saveForMember(payload, 1, 130)).toEqual({ ok: true });
  expect(await memberSavedIds(payload, 2)).toEqual([]);
});

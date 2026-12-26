/**
 * The account and wish list server actions end to end (D75), with a real Payload instance and a
 * stand-in browser: `visitor` holds the cookies, everything behind the actions runs for real.
 * The rewards program is off here, as on the live store; tests/int/rewards.test.ts has it on.
 */
import type { Payload } from "payload";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type SetOptions = { httpOnly?: boolean; sameSite?: string };
const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), options: new Map<string, unknown>() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name) } : undefined),
    set: (name: string, value: string, options: SetOptions) => {
      browser.jar.set(name, value);
      browser.options.set(name, options);
    },
    delete: (name: string) => void browser.jar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { detailsAction, joinAction, passwordAction, signInAction, signOutAction } from "@/app/(frontend)/account/actions";
import { changeWishlist } from "@/app/(frontend)/wishlist/actions";
import type { Member, Product } from "@/payload-types";
import { ACTION_LIMITS, processLimiter, TOO_MANY_ATTEMPTS } from "@/src/lib/rate-limit";
import { WRONG_PASSWORD } from "@/src/lib/rewards/members";
import { currentMember } from "@/src/lib/rewards/session";
import { LIST_FULL, NOT_AVAILABLE } from "@/src/lib/wishlist/service";
import { savedProductIds } from "@/src/lib/wishlist/session";

import { makeProduct, setupWorld, type World } from "./inventory-fixtures";

const PASSWORD = "Sweet-Treats-2026";
const NEW_PASSWORD = "Another-Good-Pass-9";
const START = { error: null };

let w: World;
let payload: Payload;
let a: Product, b: Product, c: Product;

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
const save = (id: number | string) => changeWishlist(START, form({ product: String(id), want: "save" }));
const remove = (id: number | string) => changeWishlist(START, form({ product: String(id), want: "remove" }));
const join = (email: string, extra: Record<string, string> = {}) => joinAction(START, form({ name: "Pat Member", email, password: PASSWORD, ...extra }));
const signIn = (email: string, password = PASSWORD) => signInAction(START, form({ email, password }));
const rows = async (memberId: number) => (await payload.find({ collection: "wishlist-items", where: { member: { equals: memberId } }, sort: "id", limit: 200, depth: 0, overrideAccess: true })).docs;
/** Runs `run` as another browser, then comes back to this one. */
async function elsewhere<T>(jar: Map<string, string>, run: () => Promise<T>): Promise<T> {
  const mine = browser.jar;
  browser.jar = jar;
  try {
    return await run();
  } finally {
    browser.jar = mine;
  }
}

beforeAll(async () => {
  w = await setupWorld();
  payload = w.payload;
  [a, b, c] = [await makeProduct(w, { title: "Fudge" }), await makeProduct(w, { title: "Truffles" }), await makeProduct(w, { title: "Mints" })];
});

beforeEach(() => {
  browser.jar = new Map();
  processLimiter().clear();
});

describe("a guest's wish list", () => {
  it("adds, removes and never repeats a product, in an httpOnly cookie", async () => {
    expect(await save(a.id)).toEqual({ error: null });
    expect(await save(b.id)).toEqual({ error: null });
    expect(await save(a.id)).toEqual({ error: null });
    expect(await savedProductIds()).toEqual([b.id, a.id]);
    expect(browser.jar.get("sp_wishlist")).toBe(`${b.id}.${a.id}`);
    expect(browser.options.get("sp_wishlist")).toMatchObject({ httpOnly: true, sameSite: "lax" });
    expect(await remove(b.id)).toEqual({ error: null });
    expect(await savedProductIds()).toEqual([a.id]);
    await remove(a.id);
    expect(browser.jar.has("sp_wishlist")).toBe(false);
  });

  it("refuses ids that aren't products a customer can see", async () => {
    const draft = await makeProduct(w, { title: "Draft" });
    await payload.update({ collection: "products", id: draft.id, data: { _status: "draft" }, overrideAccess: true });
    const hidden = await makeProduct(w, { title: "Hidden", channel: "hidden" });
    for (const bad of ["", "abc", "0", "999999", `${a.id}:pink`, draft.id, hidden.id]) expect(await save(bad)).toEqual({ error: NOT_AVAILABLE });
    expect(browser.jar.has("sp_wishlist")).toBe(false);
  });

  it("stops at 100 products, and survives a made-up cookie", async () => {
    browser.jar.set("sp_wishlist", Array.from({ length: 100 }, (_, i) => 5000 + i).join("."));
    expect(await save(a.id)).toEqual({ error: LIST_FULL });
    browser.jar.set("sp_wishlist", `<script>.${a.id}.-3.${a.id}.424242`);
    expect(await savedProductIds()).toEqual([a.id]);
  });

  it("hides a product while it is unpublished, and shows it again after", async () => {
    await save(a.id);
    await save(c.id);
    await payload.update({ collection: "products", id: c.id, data: { _status: "draft" }, overrideAccess: true });
    expect(await savedProductIds()).toEqual([a.id]);
    await payload.update({ collection: "products", id: c.id, data: { _status: "published" }, overrideAccess: true });
    expect(await savedProductIds()).toEqual([c.id, a.id]);
  });

  it("is rate limited", async () => {
    for (let i = 0; i < ACTION_LIMITS.wishlist.limit; i++) await remove(a.id);
    expect(await save(a.id)).toEqual({ error: TOO_MANY_ATTEMPTS });
  });
});

describe("accounts while the rewards program is off", () => {
  it("joins without any terms, signs in and out, and posts no points", async () => {
    await expect(join("off@example.test")).rejects.toThrow("REDIRECT /account");
    const member = (await currentMember())!;
    expect(member).toMatchObject({ email: "off@example.test", pointsBalance: 0 });
    const stored = (await payload.findByID({ collection: "members", id: member.id, overrideAccess: true })) as Member;
    expect(stored.termsAcceptedAt ?? null).toBeNull();
    expect((await payload.count({ collection: "reward-entries", overrideAccess: true })).totalDocs).toBe(0);

    await expect(signOutAction()).rejects.toThrow("REDIRECT /account");
    expect(await currentMember()).toBeNull();
    expect(await signIn("off@example.test", "not-the-password-1A")).toMatchObject({ error: expect.any(String), values: { email: "off@example.test" } });
    await expect(signIn("off@example.test")).rejects.toThrow("REDIRECT /account");
    expect((await currentMember())?.id).toBe(member.id);
  });

  it("lets a member change their name and phone, and nothing else", async () => {
    await expect(join("details@example.test")).rejects.toThrow("REDIRECT");
    const member = (await currentMember())!;
    await expect(detailsAction(START, form({ name: " Pat Renamed ", phone: "(508) 555-0123", email: "stolen@example.test", pointsBalance: "999", status: "closed" }))).rejects.toThrow("REDIRECT /account?saved=details");
    expect(await currentMember()).toMatchObject({ id: member.id, name: "Pat Renamed", phone: "(508) 555-0123", email: "details@example.test", pointsBalance: 0 });
    expect(await detailsAction(START, form({ name: "Pat", phone: "123" }))).toMatchObject({ error: expect.stringContaining("phone"), values: { name: "Pat", phone: "123" } });
    expect(await detailsAction(START, form({ name: "  ", phone: "" }))).toMatchObject({ error: "Please enter your name." });
    expect(await currentMember()).toMatchObject({ name: "Pat Renamed" });
    browser.jar.clear();
    await expect(detailsAction(START, form({ name: "Nobody" }))).rejects.toThrow("REDIRECT /account");
  });

  it("changes the password with the current one, ends every other session and keeps this one", async () => {
    await expect(join("password@example.test")).rejects.toThrow("REDIRECT");
    const phone = new Map<string, string>();
    await elsewhere(phone, async () => {
      await expect(signIn("password@example.test")).rejects.toThrow("REDIRECT");
      expect(await currentMember()).not.toBeNull();
    });
    const change = (current: string, password: string) => passwordAction(START, form({ current, password }));
    expect(await change("wrong-password-1A", NEW_PASSWORD)).toEqual({ error: WRONG_PASSWORD, values: {} });
    expect(await change(PASSWORD, "short")).toMatchObject({ error: expect.stringContaining("12") });
    await elsewhere(phone, async () => expect(await currentMember()).not.toBeNull());

    await expect(change(PASSWORD, NEW_PASSWORD)).rejects.toThrow("REDIRECT /account?saved=password");
    expect(await currentMember()).toMatchObject({ email: "password@example.test" });
    await elsewhere(phone, async () => {
      expect(await currentMember()).toBeNull();
      expect(await signIn("password@example.test")).toMatchObject({ error: expect.any(String) });
      await expect(signIn("password@example.test", NEW_PASSWORD)).rejects.toThrow("REDIRECT");
    });
  });

  it("pauses password changes after five wrong tries, like signing in", async () => {
    await expect(join("guess@example.test")).rejects.toThrow("REDIRECT");
    for (let i = 0; i < 5; i++) expect(await passwordAction(START, form({ current: "wrong-password-1A", password: NEW_PASSWORD }))).toMatchObject({ error: WRONG_PASSWORD });
    processLimiter().clear();
    expect(await passwordAction(START, form({ current: PASSWORD, password: NEW_PASSWORD }))).toMatchObject({ error: WRONG_PASSWORD });
  });
});

describe("a member's wish list", () => {
  it("takes over the guest list on joining, clears the cookie, and has no repeats after signing in again", async () => {
    await save(a.id);
    await save(b.id);
    await expect(join("list@example.test")).rejects.toThrow("REDIRECT");
    const member = (await currentMember())!;
    expect(browser.jar.has("sp_wishlist")).toBe(false);
    expect(await savedProductIds()).toEqual([b.id, a.id]);

    await expect(signOutAction()).rejects.toThrow("REDIRECT");
    expect(await savedProductIds()).toEqual([]);
    await save(a.id);
    await save(c.id);
    await expect(signIn("list@example.test")).rejects.toThrow("REDIRECT");
    expect(await savedProductIds()).toEqual([c.id, b.id, a.id]);
    expect(await rows(member.id)).toHaveLength(3);
    expect(browser.jar.has("sp_wishlist")).toBe(false);

    await save(a.id);
    expect(await rows(member.id)).toHaveLength(3);
    await remove(b.id);
    expect(await savedProductIds()).toEqual([c.id, a.id]);
  });

  it("never reads or changes another member's list", async () => {
    await expect(join("ann@example.test")).rejects.toThrow("REDIRECT");
    const ann = (await currentMember())!;
    await save(a.id);
    const bob = new Map<string, string>();
    await elsewhere(bob, async () => {
      await expect(join("bob@example.test")).rejects.toThrow("REDIRECT");
      expect(await savedProductIds()).toEqual([]);
      // Naming another member in the form changes nothing: only the session says whose list it is.
      await changeWishlist(START, form({ product: String(a.id), want: "remove", member: String(ann.id), memberId: String(ann.id) }));
      await changeWishlist(START, form({ product: String(b.id), want: "save", member: String(ann.id), memberId: String(ann.id) }));
      expect(await savedProductIds()).toEqual([b.id]);
      // A tampered session is no session.
      bob.set("sp_member", bob.get("sp_member")!.replace(/^./, "X"));
      expect(await savedProductIds()).toEqual([]);
    });
    expect(await savedProductIds()).toEqual([a.id]);
    expect((await rows(ann.id)).map((r) => r.product)).toEqual([a.id]);
  });

  it("can't be reached through the API, even by staff", async () => {
    for (const user of [undefined, w.owner]) {
      await expect(payload.find({ collection: "wishlist-items", user, overrideAccess: false })).rejects.toThrow(/not allowed/i);
      await expect(payload.create({ collection: "wishlist-items", data: { product: a.id }, user, overrideAccess: false })).rejects.toThrow(/not allowed/i);
    }
  });

  it("never stops a member or a product being deleted, and a reused id starts with nothing", async () => {
    await expect(join("gone@example.test")).rejects.toThrow("REDIRECT");
    const gone = (await currentMember())!;
    const doomed = await makeProduct(w, { title: "Doomed" });
    await save(doomed.id);
    await save(a.id);
    await payload.delete({ collection: "products", id: doomed.id, user: w.owner, overrideAccess: false });
    expect(await savedProductIds()).toEqual([a.id]);
    const oldCookie = browser.jar.get("sp_member")!;
    await payload.delete({ collection: "members", id: gone.id, user: w.owner, overrideAccess: false });
    expect(await rows(gone.id)).toEqual([]);

    browser.jar = new Map();
    await expect(join("next@example.test")).rejects.toThrow("REDIRECT");
    expect((await currentMember())!.id).toBe(gone.id); // SQLite hands the id on
    expect(await savedProductIds()).toEqual([]);
    browser.jar = new Map([["sp_member", oldCookie]]);
    expect(await currentMember()).toBeNull();
  });
});

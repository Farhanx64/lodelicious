/**
 * Per-employee permissions (D72): the role is a preset, the owner ticks what each person may do,
 * and nobody but the owner can change permissions or roles.
 */
import type { Payload } from "payload";
import { beforeAll, describe, expect, it } from "vitest";

import type { User } from "@/payload-types";
import { can, presetFor, ROLE_PRESETS } from "@/src/access/roles";

import { getTestPayload } from "./payload-instance";

let payload: Payload;
let owner: User;
let manager: User;
let staff: User;

const make = (email: string, roles: User["roles"], permissions?: User["permissions"]) =>
  payload.create({ collection: "users", data: { email, password: "test-password-123", roles, ...(permissions ? { permissions } : {}) }, overrideAccess: true });
const fresh = async (u: User) => payload.findByID({ collection: "users", id: u.id, overrideAccess: true });

beforeAll(async () => {
  payload = await getTestPayload();
  owner = await make("lody@example.test", ["owner"]);
  manager = await make("faisal@example.test", ["manager"]);
  staff = await make("staff@example.test", ["fulfillment"]);
});

describe("role presets reproduce access before D72", () => {
  it("a new account starts with its role's permissions", async () => {
    expect([...(await fresh(staff)).permissions!].sort()).toEqual([...ROLE_PRESETS.fulfillment].sort());
    expect([...(await fresh(manager)).permissions!].sort()).toEqual([...ROLE_PRESETS.manager].sort());
  });

  it("fulfillment: orders, labels, inquiries, reviews and sales only", () => {
    const f = { roles: ["fulfillment" as const], permissions: null };
    for (const p of ["orders", "labels", "inquiries", "reviews", "sales"] as const) expect(can(f, p)).toBe(true);
    for (const p of ["payments", "catalog", "stock", "website", "settings", "rewards", "system"] as const) expect(can(f, p)).toBe(false);
  });

  it("the owner can do everything whatever is ticked; non-staff nothing", () => {
    expect(can({ roles: ["owner"], permissions: [] }, "payments")).toBe(true);
    expect(can({ roles: [], permissions: ["catalog"] }, "catalog")).toBe(false);
    expect(can(null, "orders")).toBe(false);
  });

  it("presets combine across roles", () => {
    expect(presetFor(["fulfillment", "manager"])).toEqual(presetFor(["manager"]));
  });
});

describe("the owner customises permissions", () => {
  it("a ticked permission is enforced: catalog on for fulfillment staff", async () => {
    const helper = await make("helper@example.test", ["fulfillment"], [...ROLE_PRESETS.fulfillment, "catalog"]);
    const cat = await payload.create({ collection: "categories", data: { name: "Helper made" }, user: helper, overrideAccess: false });
    expect(cat.name).toBe("Helper made");
  });

  it("an unticked permission is refused: a manager without catalog can't add categories", async () => {
    const m2 = await make("m2@example.test", ["manager"], ROLE_PRESETS.manager.filter((p) => p !== "catalog"));
    await expect(payload.create({ collection: "categories", data: { name: "Nope" }, user: m2, overrideAccess: false })).rejects.toThrow();
  });

  it("taking a permission away works on the next request (read from the database, not the token)", async () => {
    const t = await make("temp@example.test", ["manager"]);
    await payload.update({ collection: "users", id: t.id, data: { permissions: ["orders"] }, user: owner, overrideAccess: false });
    const reloaded = await fresh(t);
    await expect(payload.create({ collection: "categories", data: { name: "Gone" }, user: reloaded, overrideAccess: false })).rejects.toThrow();
  });

  it("changing the role moves untouched permissions to the new preset, but keeps customised ones", async () => {
    const a = await make("a@example.test", ["fulfillment"]);
    await payload.update({ collection: "users", id: a.id, data: { roles: ["manager"] }, user: owner, overrideAccess: false });
    expect([...(await fresh(a)).permissions!].sort()).toEqual([...ROLE_PRESETS.manager].sort());

    const b = await make("b@example.test", ["fulfillment"], ["orders"]);
    await payload.update({ collection: "users", id: b.id, data: { roles: ["manager"] }, user: owner, overrideAccess: false });
    expect((await fresh(b)).permissions).toEqual(["orders"]);
  });
});

describe("no escalation", () => {
  it("staff can't change their own permissions or roles", async () => {
    const before = await fresh(staff);
    await payload.update({ collection: "users", id: staff.id, data: { permissions: [...ROLE_PRESETS.manager], roles: ["owner"] }, user: before, overrideAccess: false }).catch(() => null);
    const after = await fresh(staff);
    expect(after.roles).toEqual(["fulfillment"]);
    expect([...after.permissions!].sort()).toEqual([...ROLE_PRESETS.fulfillment].sort());
  });

  it("a manager can't change anyone's permissions", async () => {
    await payload.update({ collection: "users", id: staff.id, data: { permissions: ["catalog"] }, user: manager, overrideAccess: false }).catch(() => null);
    expect((await fresh(staff)).permissions).not.toContain("catalog");
  });

  it("only the owner creates staff accounts", async () => {
    await expect(
      payload.create({ collection: "users", data: { email: "x@example.test", password: "test-password-123", roles: ["owner"] }, user: manager, overrideAccess: false }),
    ).rejects.toThrow();
  });
});

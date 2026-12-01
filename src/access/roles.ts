/**
 * Staff roles (PRD OPS 01).
 *
 * - owner: Lody. Full administration, including staff accounts.
 * - manager: Faisal. Orders, approved business changes, prices and refunds.
 * - fulfillment: other staff. Orders and assembly only; never prices, refunds or settings.
 *
 * Per-employee permissions (D72): each staff account has a list of permissions the owner ticks in
 * Staff accounts → Permissions. The role is a preset: a new account starts with its role's
 * defaults, which reproduce exactly what that role could do before D72. The owner always has
 * everything; staff accounts, roles and permissions stay owner-only whatever is ticked.
 */
import type { Access, FieldAccess, PayloadRequest } from "payload";

export const ROLES = ["owner", "manager", "fulfillment"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  { value: "orders", label: "Update orders and reservations (status, ready, shipped, notes)" },
  { value: "labels", label: "Buy shipping labels" },
  { value: "inquiries", label: "Answer inquiries" },
  { value: "reviews", label: "Manage reviews" },
  { value: "sales", label: "See sales figures on the dashboard" },
  { value: "payments", label: "Change payment status and refunds" },
  { value: "catalog", label: "Edit products, prices, categories and photos" },
  { value: "stock", label: "Count and adjust stock" },
  { value: "website", label: "Edit website content (home page, store details, policies drafts)" },
  { value: "settings", label: "Change shop settings (checkout, shipping, tax, gift builder, events, inventory, rewards)" },
  { value: "rewards", label: "Adjust members and reward points" },
  { value: "system", label: "See the staff list, audit log and system pages" },
] as const;
export type Permission = (typeof PERMISSIONS)[number]["value"];
const ALL = PERMISSIONS.map((p) => p.value);

/** What each role could do before D72; a new account (or a role change) starts from these. */
export const ROLE_PRESETS: Record<Role, readonly Permission[]> = {
  owner: ALL,
  manager: ALL,
  fulfillment: ["orders", "labels", "inquiries", "reviews", "sales"],
};

/** The union of the presets of `roles`. */
export function presetFor(roles: readonly Role[] | null | undefined): Permission[] {
  const set = new Set<Permission>();
  for (const r of roles ?? []) for (const p of ROLE_PRESETS[r] ?? []) set.add(p);
  return ALL.filter((p) => set.has(p));
}

type MaybeUser = { roles?: Role[] | null; permissions?: string[] | null } | null | undefined;

/**
 * True when `user` may do `permission`. The owner may do everything. An account saved before D72
 * (no permissions list) gets its role's preset, so nobody loses or gains access by the upgrade.
 */
export function can(user: MaybeUser, permission: Permission): boolean {
  if (!user) return false;
  if (hasRole(user, "owner")) return true;
  if (!hasRole(user, ...ROLES)) return false;
  const list = Array.isArray(user.permissions) ? user.permissions : presetFor(user.roles);
  return list.includes(permission);
}

/** Collection/global access: staff with `permission`. */
export const allow =
  (permission: Permission): Access =>
  ({ req }) =>
    can(req.user as MaybeUser, permission);
/** Field access: staff with `permission`. */
export const allowField =
  (permission: Permission): FieldAccess =>
  ({ req }) =>
    can(req.user as MaybeUser, permission);

export function hasRole(user: MaybeUser, ...roles: Role[]): boolean {
  return Boolean(user?.roles?.some((r) => roles.includes(r)));
}

/** Price changes and refunds: Lody and Faisal only. */
export function canManageCommerce(user: MaybeUser): boolean {
  return hasRole(user, "owner", "manager");
}

export const isOwner: Access = ({ req }) => hasRole(req.user as MaybeUser, "owner");
// Boolean-only so it also satisfies `access.admin`, which cannot return a query.
export const isStaff = ({ req }: { req: PayloadRequest }): boolean => hasRole(req.user as MaybeUser, ...ROLES);
export const isCommerceManager: Access = ({ req }) => canManageCommerce(req.user as MaybeUser);
export const commerceField: FieldAccess = ({ req }) => canManageCommerce(req.user as MaybeUser);
export const ownerField: FieldAccess = ({ req }) => hasRole(req.user as MaybeUser, "owner");
export const nobody: Access = () => false;
export const anyone: Access = () => true;

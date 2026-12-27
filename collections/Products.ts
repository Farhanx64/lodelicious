import type { CollectionConfig, Field } from "payload";

import { isStaff, allow } from "../src/access/roles";
import { centsComponents } from "../src/fields/money";
import { auditCollection, auditDelete } from "../src/hooks/audit";
import { checkComponents, noteExplicitStock, pinLiveStock, showLiveStock } from "../src/hooks/product-stock";
import { clearWishlistRows } from "../src/hooks/wishlist";
import { slugField } from "../src/fields/slug";
import { GIFT_BASKET_CATEGORY } from "../src/lib/catalog/gift-baskets";
import { GIFT_TYPES, SPECIAL_CODES } from "../src/lib/gifts/types";

const cents = (name: string, label: string, description?: string): Field => ({
  name,
  label,
  type: "number",
  min: 0,
  admin: {
    step: 1,
    description: description ?? "In cents (1295 = $12.95).",
    components: centsComponents,
  },
  validate: (value: number | null | undefined) =>
    value === null || value === undefined || Number.isSafeInteger(value) ? true : "Enter whole cents (1295 for $12.95)",
});

const whole = (name: string, label: string, defaultValue?: number, description?: string): Field => ({
  name,
  label,
  type: "number",
  min: 0,
  ...(defaultValue !== undefined ? { defaultValue } : {}),
  admin: { step: 1, ...(description ? { description } : {}) },
  validate: (value: number | null | undefined) =>
    value === null || value === undefined || Number.isSafeInteger(value) ? true : "Enter a whole number",
});

const STOCK_NOTE = "Set by counts, sales and syncs. To change it, record a count or an adjustment under Inventory → Stock adjustments.";

const countedQuantity = (name: string, label: string): Field => ({ ...whole(name, label), admin: { step: 1, readOnly: true, description: STOCK_NOTE } }) as Field;

const stockState = (options: { label: string; value: string }[]): Field => ({
  name: "stockState",
  label: "Stock status",
  type: "select",
  required: true,
  defaultValue: "unknown",
  options,
  admin: { readOnly: true, description: STOCK_NOTE },
});

const countedAt = (description: string): Field => ({ name: "stockCountedAt", label: "Last counted", type: "date", admin: { readOnly: true, description, date: { pickerAppearance: "dayAndTime" } } });

/**
 * Everything sold or used in gifts. Lody and Faisal add, edit, publish, unpublish and delete
 * products in /admin; fulfillment staff can view but not change them. Drafts keep unfinished
 * products off the storefront, and version history keeps every earlier state.
 */
export const Products: CollectionConfig = {
  slug: "products",
  labels: { singular: "Product", plural: "Products" },
  admin: {
    useAsTitle: "title",
    defaultColumns: ["title", "category", "priceCents", "stockState", "stockQuantity", "_status"],
    group: "Catalog",
    description: "Everything sold in the shop or used in gifts. Drafts and products set to Hidden never appear on the website. Change stock under Inventory → Stock adjustments.",
    listSearchableFields: ["title", "brand", "sku"],
  },
  versions: { drafts: true, maxPerDoc: 25 },
  access: {
    // Staff only (A04, D42). Anonymous REST would otherwise return hidden-channel products,
    // assembly notes, exact stock and unapproved prices. The storefront never reads through this
    // rule: every server read states its own `where` (published, not hidden) and passes
    // overrideAccess: true. Do not add a public read back without field-level care.
    read: isStaff,
    create: allow("catalog"),
    update: allow("catalog"),
    delete: allow("catalog"),
  },
  hooks: {
    beforeOperation: [noteExplicitStock],
    beforeChange: [pinLiveStock, checkComponents],
    afterRead: [showLiveStock],
    afterChange: [
      auditCollection([
        "title",
        "priceCents",
        "priceApproved",
        "channel",
        "stockState",
        "stockQuantity",
        "onlineReserve",
        "alwaysAvailable",
        "variants",
        "components",
        "premium",
        "giftTypes",
        "basketEligible",
        "taxClass",
        "shippable",
        "perishable",
        "shippingWeightLbs",
        "maxPerGift",
        "fitUnits",
        "_status",
      ]),
    ],
    beforeDelete: [clearWishlistRows("product_id")],
    afterDelete: [auditDelete(["title", "priceCents", "channel", "_status"])],
  },
  fields: [
    {
      type: "tabs",
      tabs: [
        {
          label: "Details",
          fields: [
            { name: "title", type: "text", required: true },
            {
              type: "row",
              fields: [
                { name: "category", type: "relationship", relationTo: "categories", required: true },
                { name: "brand", type: "text", admin: { description: "Supplier brand as printed, e.g. Phillips Chocolates." } },
                { name: "sizeLabel", label: "Size / pack", type: "text", admin: { description: "e.g. 7 oz, 9 pieces" } },
              ],
            },
            { name: "shortDescription", label: "Short description", type: "textarea", admin: { description: "One or two sentences for product cards." } },
            { name: "description", type: "textarea" },
            {
              name: "images",
              type: "array",
              labels: { singular: "Image", plural: "Images" },
              admin: { description: "The first image is the main photo." },
              fields: [{ name: "image", type: "upload", relationTo: "media", required: true }],
            },
          ],
        },
        {
          label: "Price & tax",
          fields: [
            cents("priceCents", "Price"),
            {
              name: "priceApproved",
              label: "Price approved",
              type: "checkbox",
              defaultValue: false,
              admin: { description: "Only approved prices can be bought. Source-observed prices start unapproved." },
            },
            { name: "priceSource", label: "Price source", type: "text", admin: { description: "Where the price came from, e.g. owner product card 2026-09-26." } },
            {
              name: "taxClass",
              label: "Tax class",
              type: "relationship",
              relationTo: "tax-classes",
              admin: { description: "Leave empty to use the default tax class (Settings → Checkout & reservations)." },
            },
          ],
        },
        {
          label: "Availability & stock",
          fields: [
            {
              name: "channel",
              type: "select",
              required: true,
              defaultValue: "online",
              options: [
                { label: "Sold online", value: "online" },
                { label: "In store only (visible, not purchasable online)", value: "in_store_only" },
                { label: "Inquiry only", value: "inquiry_only" },
                { label: "Hidden", value: "hidden" },
              ],
            },
            {
              type: "row",
              fields: [
                stockState([
                  { label: "Counted", value: "known" },
                  { label: "Unknown (see Always available below)", value: "unknown" },
                ]),
                countedQuantity("stockQuantity", "Quantity on hand"),
                whole("lowStockThreshold", "Low-stock label at or below", 3),
                whole(
                  "onlineReserve",
                  "Keep for in-store",
                  1,
                  "Online sales stop when this many are left (applies to each option). 0 sells the last one.",
                ),
              ],
            },
            countedAt("When stock was last counted against the shelf or Clover. Stock older than the limit in Settings → Inventory settings is treated as unknown."),
            {
              name: "alwaysAvailable",
              label: "Always available (stock not tracked)",
              type: "select",
              defaultValue: "store_default",
              options: [
                { label: "Use the store default (Settings → Inventory settings)", value: "store_default" },
                { label: "Yes: can be bought while stock is not counted", value: "yes" },
                { label: "No: only once stock is counted", value: "no" },
              ],
              admin: {
                description:
                  "For products you don't count. While this product (or option) has never been counted, \"Yes\" lets customers buy it with no stock limit. Once a count exists, from Clover or Stock adjustments, the count decides.",
              },
            },
            {
              name: "variants",
              type: "array",
              labels: { singular: "Option", plural: "Options" },
              admin: {
                description:
                  "Colours or styles sold separately (e.g. pink / blue, window / classic box). Each option has its own stock and may override the price.",
              },
              fields: [
                {
                  type: "row",
                  fields: [
                    { name: "key", type: "text", required: true, admin: { description: "Short code, e.g. pink" } },
                    { name: "label", type: "text", required: true },
                    cents("priceCents", "Price override", "Leave empty to use the product price."),
                  ],
                },
                {
                  type: "row",
                  fields: [
                    stockState([
                      { label: "Counted", value: "known" },
                      { label: "Unknown", value: "unknown" },
                    ]),
                    countedQuantity("stockQuantity", "Quantity on hand"),
                    { name: "image", type: "upload", relationTo: "media" },
                  ],
                },
                { type: "row", fields: [countedAt("When this option was last counted.")] },
              ],
            },
          ],
        },
        {
          label: "Gift builder",
          fields: [
            { name: "basketEligible", type: "checkbox", defaultValue: false, label: "Can be chosen inside a custom gift" },
            {
              name: "giftTypes",
              label: "Gift types",
              type: "select",
              hasMany: true,
              options: [
                { label: "Sweet", value: "sweet" },
                { label: "Savory", value: "savory" },
                { label: "Sweet & savory", value: "sweet_savory" },
                { label: "Sympathy", value: "sympathy" },
              ] satisfies { label: string; value: (typeof GIFT_TYPES)[number] }[],
            },
            {
              name: "premium",
              type: "checkbox",
              defaultValue: false,
              admin: {
                description:
                  "Only for verified Phillips Chocolate, OMNIYA Delicacy or Swiss Chocolate products (never fudge). Counts toward the premium limit.",
              },
            },
            {
              type: "row",
              fields: [
                whole("maxPerGift", "Max per gift", 1, "1 unless sold in multiples or assortments."),
                whole("fitUnits", "Fit units", 1, "Space it takes in a basket; 1 until measured."),
                {
                  name: "exclusiveTo",
                  label: "Exclusive to",
                  type: "select",
                  options: SPECIAL_CODES.map((value) => ({ label: value.replace(/_/g, " "), value })),
                  admin: { description: "Only included with this presentation (e.g. the baby blanket)." },
                },
              ],
            },
            { name: "assemblyNotes", label: "Assembly notes", type: "textarea", admin: { description: "Staff-only notes for packing." } },
          ],
        },
        {
          label: "Basket contents",
          // Only for curated baskets, or when contents are already filled in. The category's slug comes from the
          // hidden `categorySlug` field below, so the tab follows a category change once the product is saved.
          admin: {
            condition: (data) => data?.categorySlug === GIFT_BASKET_CATEGORY || (Array.isArray(data?.components) && data.components.length > 0),
            description:
              "Only for ready-made (curated) baskets. Leave empty for everything else. A basket with contents is sold from its components: each one is deducted once when the basket sells, and the basket's own stock is never used. Without contents, the basket's own stock is deducted.",
          },
          fields: [
            {
              name: "components",
              label: "Components (bill of materials)",
              type: "array",
              labels: { singular: "Component", plural: "Components" },
              admin: {
                description:
                  "Empty until Lody supplies the exact contents of each basket. Each component is a product (a chocolate, a container, ribbon or packaging) tracked in its own stock. A basket with contents can't also have options.",
              },
              fields: [
                {
                  type: "row",
                  fields: [
                    { name: "product", type: "relationship", relationTo: "products", required: true },
                    { name: "variantKey", label: "Option", type: "text", admin: { description: "The component's option code (e.g. pink), if it has options." } },
                    { name: "quantity", type: "number", required: true, min: 1, defaultValue: 1, admin: { step: 1, description: "Units of this component in one basket." } },
                  ],
                },
              ],
            },
          ],
        },
        {
          label: "Allergens & dietary",
          fields: [
            {
              type: "row",
              fields: [
                {
                  name: "nutFree",
                  label: "Nut-free",
                  type: "select",
                  required: true,
                  defaultValue: "unknown",
                  options: [
                    { label: "Unknown", value: "unknown" },
                    { label: "Yes", value: "yes" },
                    { label: "No", value: "no" },
                    { label: "Not guaranteed", value: "not_guaranteed" },
                  ],
                },
                {
                  name: "vegan",
                  type: "select",
                  required: true,
                  defaultValue: "unknown",
                  options: [
                    { label: "Unknown", value: "unknown" },
                    { label: "Yes", value: "yes" },
                    { label: "No", value: "no" },
                  ],
                },
              ],
            },
            { name: "allergenNotes", label: "Allergen notes", type: "textarea" },
            {
              name: "dietarySource",
              label: "Dietary source",
              type: "text",
              admin: { description: "Where this information came from. Never infer allergens from a product name." },
            },
          ],
        },
        {
          label: "Fulfillment",
          fields: [
            {
              type: "row",
              fields: [
                { name: "pickup", type: "checkbox", defaultValue: true, label: "Pickup" },
                { name: "shippable", type: "checkbox", defaultValue: false, label: "Can ship" },
                { name: "perishable", type: "checkbox", defaultValue: false, label: "Perishable / prepared" },
              ],
            },
            {
              name: "shippingWeightLbs",
              label: "Shipping weight (lbs)",
              type: "number",
              min: 0,
              admin: {
                step: 0.01,
                description:
                  "Optional. The packed weight of one of this item in pounds, decimals allowed (1.5 = 1 lb 8 oz). Checkout uses it to pick the shipping box (Settings → Shipping). For a ready-made basket, the whole basket. Leave empty if not weighed yet: an order with any unweighed item uses the standard shipping rates.",
              },
              validate: (value: number | null | undefined) =>
                value === null || value === undefined || (Number.isFinite(value) && value > 0) ? true : "Enter a weight above 0, or leave it empty",
            },
            {
              ...whole("packedWeightOz", "Packed weight (oz, not used)"),
              admin: { step: 1, description: "Not used for shipping. Enter Shipping weight (lbs) above instead." },
            } as Field,
          ],
        },
        {
          label: "Codes & sources",
          fields: [
            {
              type: "row",
              fields: [
                { name: "sku", label: "SKU", type: "text", unique: true, index: true },
                { name: "cloverId", label: "Clover ID", type: "text", index: true },
              ],
            },
            {
              name: "sourceRecords",
              label: "Source records",
              type: "relationship",
              relationTo: "source-records",
              hasMany: true,
              admin: { description: "The observed source rows this product was reconciled from." },
            },
          ],
        },
      ],
    },
    // Sidebar
    slugField("title"),
    {
      name: "featured",
      label: "Featured",
      type: "checkbox",
      defaultValue: false,
      admin: { position: "sidebar", description: "Show in Shop Favorites on the home page." },
    },
    {
      // Not stored: the category's slug for staff, so the admin can show the "Basket contents" tab only where it belongs.
      name: "categorySlug",
      type: "text",
      virtual: true,
      admin: { hidden: true },
      hooks: {
        afterRead: [
          async ({ data, req, findMany }) => {
            if (findMany || !req.user) return undefined;
            const category = (data as { category?: unknown } | undefined)?.category;
            if (category && typeof category === "object") return (category as { slug?: string | null }).slug ?? undefined;
            if (category === null || category === undefined) return undefined;
            const found = await req.payload.findByID({ collection: "categories", id: category as number, depth: 0, overrideAccess: true }).catch(() => null);
            return found?.slug ?? undefined;
          },
        ],
      },
    },
  ],
};

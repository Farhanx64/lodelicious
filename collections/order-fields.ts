import type { Field, FieldAccess } from "payload";

import { allowField } from "../src/access/roles";
import { centsComponents } from "../src/fields/money";

/** Snapshot fields: written once by checkout, never editable afterwards (PRD OPS 02). */
export const frozen: { update: FieldAccess } = { update: () => false };

export const customerFields: Field = {
  name: "customer",
  type: "group",
  access: frozen,
  fields: [
    {
      type: "row",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "email", type: "email", required: true },
        { name: "phone", type: "text", required: true },
      ],
    },
  ],
};

export const pickupFields: Field = {
  name: "pickup",
  type: "group",
  access: frozen,
  fields: [
    {
      type: "row",
      fields: [
        { name: "date", type: "text", required: true, index: true },
        { name: "start", type: "text", required: true },
        { name: "end", type: "text", required: true },
      ],
    },
    { name: "label", label: "Time slot", type: "text" },
  ],
};

/**
 * Pickup or shipping (D54). A shipped record has no pickup time: its `pickup` group holds the day
 * it was placed with "Ships by mail" as the label, because those columns are required.
 */
export const fulfillmentFields: Field = {
  name: "fulfillment",
  label: "Pickup or shipping",
  type: "group",
  access: frozen,
  fields: [
    {
      type: "row",
      fields: [
        {
          name: "method",
          type: "select",
          defaultValue: "pickup",
          index: true,
          options: [
            { label: "Pickup in the shop", value: "pickup" },
            { label: "Ship by mail", value: "ship" },
          ],
        },
        { name: "shippingCents", label: "Shipping charged", type: "number", defaultValue: 0, min: 0, admin: { components: centsComponents } },
      ],
    },
    {
      type: "row",
      admin: { condition: (data) => data?.fulfillment?.method === "ship" },
      fields: [
        {
          name: "box",
          label: "Box to pack",
          type: "text",
          admin: { readOnly: true, description: "Picked by checkout from the order's weight (Settings → Shipping → Boxes, D60)." },
        },
        { name: "weightLbs", label: "Order weight (lbs)", type: "number", admin: { readOnly: true, description: "Quantity × each item's shipping weight. Empty when an item had no weight." } },
      ],
    },
    {
      name: "shipTo",
      label: "Ship to",
      type: "group",
      admin: { condition: (data) => data?.fulfillment?.method === "ship" },
      fields: [
        { type: "row", fields: [{ name: "name", type: "text" }, { name: "line1", label: "Street address", type: "text" }, { name: "line2", label: "Apt, suite (optional)", type: "text" }] },
        { type: "row", fields: [{ name: "city", type: "text" }, { name: "state", type: "text" }, { name: "zip", label: "ZIP", type: "text" }] },
      ],
    },
  ],
};

export const identityFields: Field[] = [
  // The page title already shows the number, so the field itself sits in the sidebar.
  { name: "number", type: "text", required: true, unique: true, index: true, access: frozen, admin: { position: "sidebar" } },
  { name: "accessTokenHash", type: "text", required: true, access: { read: () => false, update: () => false }, admin: { hidden: true } },
  { name: "idempotencyKey", type: "text", required: true, unique: true, index: true, access: { update: () => false }, admin: { hidden: true } },
  {
    name: "testMode",
    label: "Test order",
    type: "checkbox",
    defaultValue: false,
    access: frozen,
    admin: {
      description: "Placed with the test payment on staging — no money moved. Never pack or ship a test order.",
      position: "sidebar",
      components: { Cell: "@/components/admin/TestOrderCell#TestOrderCell" },
    },
  },
];

/**
 * How many times checkout has asked the payment provider for this record (D42). Each attempt
 * after a decline uses a new provider idempotency key (`<record key>:<attempt>`); a retry that
 * follows an unknown result never charges again until staff reconcile it.
 */
export const paymentAttempts: Field = {
  name: "paymentAttempts",
  label: "Payment attempts",
  type: "number",
  defaultValue: 0,
  min: 0,
  access: frozen,
  admin: { position: "sidebar", readOnly: true, description: "Set by checkout." },
};

export const paymentReference: Field = {
  name: "payment",
  type: "group",
  access: frozen,
  admin: { position: "sidebar" },
  fields: [
    { name: "provider", type: "text" },
    { name: "reference", type: "text" },
    {
      name: "providerOrderId",
      label: "Clover order",
      type: "text",
      admin: { description: "The order on Lody's Clover account (D54). Look it up there before marking an unknown payment paid or failed." },
    },
  ],
};

/** Payment state may be changed only by Lody and Faisal (PRD OPS 01: refunds). */
export const paymentStatusAccess = { update: allowField("payments") };

/**
 * Where the record stands with the shelf (D40). Written by checkout, never by customers. A
 * record that was paid but whose stock could not be taken is flagged `needs_attention` and kept:
 * staff fix the stock, then mark it resolved. Cancelling never restocks.
 */
export const stockStatusField: Field = {
  name: "stockStatus",
  label: "Stock",
  type: "select",
  defaultValue: "none",
  index: true,
  access: { update: allowField("payments") },
  options: [
    { label: "Not tracked (placed before stock tracking)", value: "none" },
    { label: "Held while paying", value: "held" },
    { label: "Taken from stock", value: "committed" },
    { label: "Needs attention: paid, but stock could not be taken", value: "needs_attention" },
    { label: "Released (payment did not complete)", value: "released" },
    { label: "Resolved by staff", value: "resolved" },
  ],
  admin: {
    position: "sidebar",
    description: "Set by checkout. If this says Needs attention, the order is paid and kept: check the shelf and the stock count, then mark it Resolved. Cancelling an order never puts stock back.",
  },
};

/** The detail behind the stock status, shown on the record's Stock tab. */
export const stockDetailFields: Field[] = [
  { name: "stockOwner", type: "text", access: frozen, admin: { hidden: true } },
  { name: "stockNote", label: "Stock note", type: "textarea", access: frozen, admin: { readOnly: true, description: "Why this needs attention. Empty when nothing went wrong." } },
  {
    name: "stockPlan",
    label: "Taken from stock",
    type: "json",
    access: frozen,
    admin: { readOnly: true, description: "The components this takes from stock (a basket with contents takes its parts, not itself). Use it when putting cancelled stock back." },
  },
];

export const staffNotesField: Field = { name: "staffNotes", label: "Staff notes", type: "textarea", admin: { description: "Internal. Never shown to customers." } };

/** Description of the tab that holds the raw snapshot an order or reservation was saved with. */
export const RECORD_DATA_NOTE = "Exactly what was saved when the customer checked out. Read-only; the first tab shows the same information in plain form.";

const sentAt = (name: string, label: string): Field => ({ name, label, type: "date", access: frozen, admin: { readOnly: true, date: { pickerAppearance: "dayAndTime" } } });

/**
 * Which emails have gone out (D44, D64). Written only by `src/lib/email/notify.ts`, which claims a marker with
 * one conditional UPDATE before sending, so a repeated save, a staff edit or a retry never sends twice. A
 * marker left empty means "not sent yet": the retry script sends it. Orders and (since 2026-12-02)
 * basket reservations also record the "shipped" email.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- both collections now share the same markers; callers still name theirs
export function orderEmailFields(_collection: "orders" | "reservations"): Field {
  return {
    name: "emails",
    label: "Emails sent",
    type: "group",
    access: frozen,
    admin: { position: "sidebar", description: "Set by the system when an email is sent. Empty means not sent yet." },
    fields: [
      sentAt("confirmationSentAt", "Customer confirmation"),
      sentAt("staffNotifiedAt", "Staff told of new paid record"),
      sentAt("unknownNotifiedAt", "Staff told payment is unknown"),
      sentAt("attentionNotifiedAt", "Staff told stock needs attention"),
      sentAt("readySentAt", "Customer told it is ready for pickup"),
      sentAt("shippedSentAt", "Customer told it has shipped"),
    ],
  };
}

/** Carriers a shipped order can name (D64); the email links to the carrier's tracking page. */
export const TRACKING_CARRIERS = [
  { label: "USPS", value: "usps" },
  { label: "UPS", value: "ups" },
  { label: "FedEx", value: "fedex" },
  { label: "Other", value: "other" },
] as const;

/**
 * A personal note from the shop, added to the customer's next status email (ready for pickup or
 * shipped), for an apology, a delay or a thank-you (2026-12-02). Staff write it before saving the status.
 */
export const customerMessageField: Field = {
  name: "customerMessage",
  label: "Note for the customer",
  type: "textarea",
  maxLength: 600,
  admin: { description: "Optional. Added to the customer's Ready for pickup or Shipped email, so write it before saving that status." },
};

/** Tracking for a shipped order (D64). Staff fill these in before saving the order as Shipped. */
export const trackingFields: Field = {
  type: "row",
  admin: { condition: (data) => data?.fulfillment?.method === "ship" || data?.fulfillmentStatus === "shipped" },
  fields: [
    {
      name: "trackingCarrier",
      label: "Carrier",
      type: "select",
      options: [...TRACKING_CARRIERS],
      admin: { description: "Fill in before saving Shipped: the shipped email links to this carrier's tracking page." },
    },
    {
      name: "trackingNumber",
      label: "Tracking number",
      type: "text",
      maxLength: 64,
      admin: { description: "As printed on the label. Optional; without it the email says the parcel is on its way." },
    },
  ],
};

/** The Shippo label for a shipped order (D66). Set only by the label endpoints; staff use the button above it. */
export const shippingLabelFields: Field[] = [
  {
    name: "labelTool",
    type: "ui",
    admin: { condition: (data) => data?.fulfillment?.method === "ship", components: { Field: "@/components/admin/ShippingLabel#ShippingLabel" } },
  },
  {
    name: "shippingLabel",
    label: "Shipping label",
    type: "group",
    access: frozen,
    admin: { condition: (data) => !!data?.shippingLabel?.labelUrl },
    fields: [
      { name: "shipmentId", type: "text", admin: { hidden: true } },
      { name: "transactionId", type: "text", admin: { hidden: true } },
      {
        type: "row",
        fields: [
          { name: "service", label: "Service", type: "text", admin: { readOnly: true } },
          { name: "costCents", label: "Postage paid", type: "number", admin: { readOnly: true, components: centsComponents } },
          { name: "labelTrackingNumber", label: "Label tracking number", type: "text", admin: { readOnly: true } },
        ],
      },
      { name: "labelUrl", label: "Label PDF", type: "text", admin: { readOnly: true } },
      {
        type: "row",
        fields: [
          { name: "test", label: "Test label (not real postage)", type: "checkbox", admin: { readOnly: true } },
          { name: "boughtAt", label: "Bought", type: "date", admin: { readOnly: true, date: { pickerAppearance: "dayAndTime" } } },
        ],
      },
    ],
  },
];

export const inquiryEmailFields: Field = {
  name: "emails",
  label: "Emails sent",
  type: "group",
  access: frozen,
  admin: { position: "sidebar", description: "Set by the system when an email is sent. Empty means not sent yet." },
  fields: [sentAt("confirmationSentAt", "Customer receipt"), sentAt("staffNotifiedAt", "Staff notified")],
};

/**
 * The rewards member who placed this record, and its points (D47). Frozen at checkout: earning,
 * returning and taking back points all use these numbers, never today's settings.
 */
export function rewardsFields(collection: "orders" | "reservations"): Field {
  return {
    name: "rewards",
    label: "Rewards",
    type: "group",
    access: frozen,
    admin: { position: "sidebar", description: "Set by checkout when a signed-in member placed this. Points move when the payment is paid, fails or is refunded." },
    fields: [
      { name: "member", type: "relationship", relationTo: "members", index: true, admin: { readOnly: true } },
      ...(collection === "orders"
        ? [{ name: "redeemedPoints", label: "Points spent", type: "number" as const, admin: { readOnly: true } }]
        : []),
      {
        name: "earnPoints",
        label: collection === "orders" ? "Points to earn when paid" : "Points to earn when paid in full",
        type: "number",
        admin: { readOnly: true },
      },
    ],
  };
}

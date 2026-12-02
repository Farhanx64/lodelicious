import type { CollectionConfig } from "payload";

import { isOwner, isStaff, nobody, allow } from "../src/access/roles";
import { centsComponents } from "../src/fields/money";
import { auditCollection, auditDelete } from "../src/hooks/audit";
import { advanceWhenPaid } from "../src/hooks/payment-status";
import { settleRewardsAfterChange } from "../src/hooks/rewards";
import { printPaidToClover } from "../src/hooks/clover-print";
import { sendRecordEmails } from "../src/hooks/send-emails";
import { guardStockStatus, releaseHoldOnCancel } from "../src/hooks/stock-status";
import { labelEndpoints } from "../src/lib/shipping/label-endpoints";

import {
  RECORD_DATA_NOTE,
  customerFields,
  frozen,
  fulfillmentFields,
  identityFields,
  orderEmailFields,
  paymentAttempts,
  paymentReference,
  paymentStatusAccess,
  pickupFields,
  shippingLabelFields,
  rewardsFields,
  staffNotesField,
  stockDetailFields,
  stockStatusField,
  trackingFields,
  customerMessageField,
} from "./order-fields";

/**
 * Shop orders (D35). Created only by checkout through the Local API; the lines and totals are an
 * immutable snapshot, so later catalog edits never change what a customer bought (PRD OPS 02).
 * Payment and fulfillment are tracked separately.
 */
export const Orders: CollectionConfig = {
  slug: "orders",
  labels: { singular: "Order", plural: "Orders" },
  admin: {
    useAsTitle: "number",
    group: "Orders",
    description: "Shop orders, for pickup or shipping. An order marked TEST was placed with the test payment: never pack it.",
    defaultColumns: ["number", "testMode", "customer.name", "fulfillment.method", "pickup.label", "fulfillmentStatus", "paymentStatus", "stockStatus", "totals.totalCents"],
    listSearchableFields: ["number", "customer.name", "customer.email"],
  },
  defaultSort: "-createdAt",
  endpoints: labelEndpoints,
  access: { read: isStaff, create: nobody, update: allow("orders"), delete: isOwner },
  hooks: {
    beforeChange: [guardStockStatus, advanceWhenPaid("orders")],
    afterChange: [auditCollection(["paymentStatus", "fulfillmentStatus", "stockStatus", "staffNotes"]), releaseHoldOnCancel("fulfillmentStatus"), settleRewardsAfterChange("orders"), sendRecordEmails("orders"), printPaidToClover("orders")],
    afterDelete: [auditDelete(["number", "paymentStatus", "fulfillmentStatus", "stockStatus", "testMode"])],
  },
  fields: [
    ...identityFields,
    {
      type: "row",
      fields: [
        {
          name: "fulfillmentStatus",
          label: "Fulfillment status",
          type: "select",
          required: true,
          defaultValue: "awaiting_payment",
          options: [
            { label: "Awaiting payment (do not pack)", value: "awaiting_payment" },
            { label: "Needs staff review", value: "staff_review" },
            { label: "Preparing", value: "preparing" },
            { label: "Ready for pickup", value: "ready" },
            { label: "Shipped", value: "shipped" },
            { label: "Completed", value: "completed" },
            { label: "Canceled", value: "canceled" },
          ],
          admin: {
            description:
              "The customer is emailed once when this status is saved as Ready for pickup (pickup orders) or Shipped (with the carrier and tracking number below, so fill those in first).",
          },
        },
        {
          name: "paymentStatus",
          label: "Payment status",
          type: "select",
          required: true,
          defaultValue: "pending",
          access: paymentStatusAccess,
          options: [
            { label: "Pending payment", value: "pending" },
            { label: "Paid", value: "paid" },
            { label: "Failed", value: "failed" },
            { label: "Unknown: check with the payment provider", value: "unknown" },
            { label: "Refunded", value: "refunded" },
          ],
        },
      ],
    },
    {
      type: "tabs",
      tabs: [
        {
          label: "Order",
          fields: [
            customerFields,
            fulfillmentFields,
            ...shippingLabelFields,
            trackingFields,
            customerMessageField,
            pickupFields,
            { name: "summary", type: "ui", admin: { components: { Field: "@/components/admin/RecordSummary#OrderSummary" } } },
            { name: "notes", label: "Customer notes", type: "textarea", access: frozen },
            {
              // D73: the card that goes with the order, as the customer wrote it at checkout.
              name: "giftCard",
              label: "Gift card",
              type: "group",
              access: frozen,
              admin: { description: "Write this on the card that goes with the order." },
              fields: [
                { name: "to", label: "To", type: "text", access: frozen },
                { name: "from", label: "From", type: "text", access: frozen },
                { name: "message", label: "Message", type: "textarea", access: frozen },
              ],
            },
            staffNotesField,
          ],
        },
        { label: "Stock", fields: stockDetailFields },
        {
          label: "Record data",
          admin: { description: RECORD_DATA_NOTE },
          fields: [
            { name: "lines", label: "Items", type: "json", required: true, access: frozen, admin: { description: "What was bought, at the prices charged." } },
            {
              name: "totals",
              type: "group",
              access: frozen,
              fields: [
                {
                  type: "row",
                  fields: [
                    { name: "subtotalCents", label: "Subtotal", type: "number", required: true, admin: { components: centsComponents } },
                    { name: "discountCents", label: "Reward discount", type: "number", defaultValue: 0, admin: { components: centsComponents, description: "Taken off before tax (D47)." } },
                    { name: "taxCents", label: "Tax", type: "number", required: true, admin: { components: centsComponents } },
                    { name: "shippingCents", label: "Shipping", type: "number", defaultValue: 0, admin: { components: centsComponents, description: "Not taxed (D34, D54)." } },
                    { name: "totalCents", label: "Total", type: "number", required: true, admin: { components: centsComponents } },
                  ],
                },
                { name: "taxApproved", label: "Tax rate approved", type: "checkbox", admin: { description: "Unticked: the tax was an estimate from an unapproved tax class." } },
                {
                  name: "taxLabel",
                  label: "Tax shown as",
                  type: "text",
                  admin: { description: 'How the tax was described to the customer (D65), e.g. "Tax (MA 6.25%)" or "No sales tax (ships to NY)". Empty on orders placed before D65.' },
                },
              ],
            },
          ],
        },
      ],
    },
    // Sidebar
    stockStatusField,
    paymentReference,
    paymentAttempts,
    rewardsFields("orders"),
    orderEmailFields("orders"),
  ],
};

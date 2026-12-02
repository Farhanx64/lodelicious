import { describe, expect, it } from "vitest";

import { cloverDescription, CLOVER_DESCRIPTION_MAX } from "../payments/clover";
import { basketCloverLines } from "./service";
import { computeTax } from "./tax";

const MA = { id: "1", name: "Sales Tax", rateBasisPoints: 625, approved: true };
// SPR-1002 (2026-12-01): Clover refused it ("Description length exceeds…"); as one line its tax came out a cent off.
const components = [
  ["Turtles 9pc Assortment Box", 2795],
  ["Swedish Candy Bag", 1495],
  ["Cape Cod Chocolate Sea Salt Caramel Fudge", 1095],
  ["Cape Cod Penuche Fudge (no nuts)", 1095],
  ["Cape Cod Provisions Chocolate Fudge", 1095],
  ["Vegan Bark", 1795],
  ["Chocolate Pretzels — Milk chocolate", 795],
].map(([name, cents], i) => ({ productId: String(i), name: String(name), quantity: 1, unitPriceCents: Number(cents) }));
const amounts = [...components.map((c) => c.unitPriceCents), 1995];
const basket = { title: "Sweet basket — Small", basketSizeIn: "12", components, taxClasses: amounts.map(() => MA), taxAmounts: amounts };

describe("a basket as Clover order lines", () => {
  it("sends one line per item plus packaging, with tax that adds up to ours exactly", () => {
    const lines = basketCloverLines(basket);
    expect(lines).toHaveLength(8);
    expect(lines.reduce((n, l) => n + l.taxCents, 0)).toBe(computeTax(amounts.map((a) => ({ amountCents: a, taxClass: MA }))).taxCents);
    expect(lines.every((l) => l.taxRateBasisPoints === 625)).toBe(true);
    expect(lines[0].description).toBe("1 × Turtles 9pc Assortment Box");
    expect(lines.at(-1)!.description).toContain("basket & packaging");
  });

  it("never sends a description Clover refuses", () => {
    expect(cloverDescription("x".repeat(300)).length).toBe(CLOVER_DESCRIPTION_MAX);
    expect(cloverDescription("  2 ×   Fudge ")).toBe("2 × Fudge");
  });

  it("folds a very large basket into Clover's 25 items (with shipping)", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ productId: String(i), name: `Item ${i}`, quantity: 1, unitPriceCents: 100 + i }));
    const amts = many.map((c) => c.unitPriceCents);
    const lines = basketCloverLines({ ...basket, components: many, taxClasses: amts.map(() => MA), taxAmounts: amts });
    expect(lines).toHaveLength(24);
    expect(lines.reduce((n, l) => n + l.amountCents, 0)).toBe(amts.reduce((n, a) => n + a, 0));
    expect(lines.at(-1)!.description).toBe("7 more basket items");
  });
});

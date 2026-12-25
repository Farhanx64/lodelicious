/** Tax is rounded once per rate, as Clover does, and shared over the lines to the cent (D76). */
import { describe, expect, it } from "vitest";

import { fakeCloverTotal } from "../payments/clover-fixtures";
import { totalsWithDiscount } from "../rewards/program";
import { basketCloverLines, type PricedBasket } from "./service";
import { computeTax, taxFor, type TaxClass } from "./tax";
import { retaxBasket } from "./tax-views";

const MA: TaxClass = { id: "1", name: "Sales Tax", rateBasisPoints: 625, approved: true };
const MEALS: TaxClass = { id: "2", name: "Meals", rateBasisPoints: 700, approved: true };
const EXEMPT: TaxClass = { id: "3", name: "Exempt", rateBasisPoints: 0, approved: true };

const at = (taxClass: TaxClass | null, ...amounts: number[]) => amounts.map((amountCents) => ({ amountCents, taxClass }));
const sum = (n: readonly number[]) => n.reduce((a, b) => a + b, 0);

/** Taxable subtotals seen on the live store: [subtotal, tax rounded once, the old per-line sum, a line split]. */
const LIVE: [number, number, number, number[]][] = [
  [3140, 196, 196, [1095, 2045]],
  [2498, 156, 156, [999, 1499]],
  [15950, 997, 997, [1995, 2095, 895, 1295, 2095, 999, 1295, 3286, 1995]],
  [3515, 220, 219, [375, 295, 2095, 750]],
  [2094, 131, 130, [1095, 999]],
  [1874, 117, 116, [500, 999, 375]],
  [2190, 137, 136, [1095, 1095]],
  [12139, 759, 757, [1495, 1495, 795, 1095, 1495, 999, 2770, 1995]],
];

describe("tax rounded once per rate (D76)", () => {
  it.each(LIVE)("taxable subtotal %i: tax %i", (subtotal, tax, perLineSum, split) => {
    expect(sum(split)).toBe(subtotal);
    expect(sum(split.map((a) => taxFor(a, MA)))).toBe(perLineSum); // what we charged before
    const result = computeTax(at(MA, ...split));
    expect(result.taxCents).toBe(tax);
    expect(sum(result.perLine)).toBe(tax);
  });

  it("gives the leftover cents to the largest remainders, ties to the earlier line", () => {
    expect(computeTax(at(MA, 1095, 1095)).perLine).toEqual([69, 68]); // 68.4375 each, 137 in all
    expect(computeTax(at(MA, 1095, 999)).perLine).toEqual([69, 62]); // 68.4375 and 62.4375: the same remainder
    expect(computeTax(at(MA, 1095, 1000)).perLine).toEqual([68, 63]); // 68.4375 and 62.5: the later line's is larger
  });

  it("a one-line order is exactly as before", () => {
    for (let cents = -5; cents <= 5000; cents++) expect(computeTax(at(MA, cents)).taxCents).toBe(taxFor(cents, MA));
  });

  it("exempt, unclassed, zero and negative lines get nothing and change nothing", () => {
    const lines = [...at(EXEMPT, 999), ...at(MA, 1095, 0, -300), ...at(null, 450), ...at(MA, 1095)];
    const { perLine, taxCents, approved } = computeTax(lines);
    expect(perLine).toEqual([0, 69, 0, 0, 0, 68]);
    expect(taxCents).toBe(137);
    expect(approved).toBe(false); // the line with no class
    expect(computeTax([])).toEqual({ taxCents: 0, approved: true, perLine: [] });
  });

  it("rounds each rate on its own; two classes at the same rate are one rate", () => {
    const mixed = computeTax([...at(MA, 1095), ...at(MEALS, 1095), ...at(MA, 1095), ...at(MEALS, 1095)]);
    expect(mixed.taxCents).toBe(137 + 153); // 2190 at 6.25% and at 7%
    expect(mixed.perLine).toEqual([69, 77, 68, 76]);
    expect(computeTax([...at(MA, 1095), ...at({ ...MA, id: "9", name: "Other" }, 1095)]).taxCents).toBe(137);
  });

  it("random orders: shares add up, stay within a cent of the exact tax, and match rounding once per rate", () => {
    let seed = 20261225;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const classes = [MA, MA, MA, MEALS, EXEMPT, null];
    for (let round = 0; round < 5000; round++) {
      const lines = Array.from({ length: 1 + random(30) }, () => ({ amountCents: random(12) === 0 ? 0 : random(6000), taxClass: classes[random(classes.length)] }));
      const { taxCents, perLine } = computeTax(lines);
      const once = [625, 700].map((rate) => Math.floor((sum(lines.filter((l) => l.taxClass?.rateBasisPoints === rate).map((l) => l.amountCents)) * rate + 5000) / 10000));
      expect(taxCents).toBe(sum(once));
      expect(sum(perLine)).toBe(taxCents);
      lines.forEach((l, i) => {
        const exact = l.amountCents * (l.taxClass?.rateBasisPoints ?? 0);
        expect(Number.isInteger(perLine[i]) && Math.abs(perLine[i] * 10000 - exact) < 10000).toBe(true);
      });
      // The same with a reward taken off first.
      const discounted = totalsWithDiscount(lines, random(1500));
      expect(sum(discounted.perLineTax)).toBe(discounted.taxCents);
      expect(discounted.taxCents).toBe(computeTax(lines.map((l, i) => ({ ...l, amountCents: l.amountCents - discounted.perLineDiscount[i] }))).taxCents);
    }
  });
});

describe("a basket's Clover lines total what we charge", () => {
  const basketOf = (lines: { amountCents: number; taxClass: TaxClass | null }[]) => {
    const tax = computeTax(lines);
    const subtotalCents = sum(lines.map((l) => l.amountCents));
    const components = lines.slice(0, -1).map((l, i) => ({ productId: String(i), name: `Item ${i}`, quantity: 1, unitPriceCents: l.amountCents }));
    return { title: "Sweet basket", basketSizeIn: "12", components, taxClasses: lines.map((l) => l.taxClass), taxAmounts: lines.map((l) => l.amountCents), subtotalCents, taxCents: tax.taxCents, totalCents: subtotalCents + tax.taxCents } as PricedBasket;
  };
  const cloverTotal = (b: PricedBasket) =>
    fakeCloverTotal(basketCloverLines(b).map((l) => ({ amount: l.amountCents, quantity: 1, description: l.description, tax_rates: l.taxRateBasisPoints ? [{ name: "Sales Tax", rate: l.taxRateBasisPoints * 1000 }] : [] })));

  it.each(LIVE)("taxable subtotal %i", (_subtotal, tax, _old, split) => {
    const b = basketOf(at(MA, ...split));
    expect(sum(basketCloverLines(b).map((l) => l.taxCents))).toBe(tax);
    expect(cloverTotal(b)).toBe(b.totalCents);
    const shipped = retaxBasket(b, { kind: "state", state: "MA", rateBasisPoints: 625, cloverTaxName: "Sales Tax" });
    expect(shipped).toMatchObject({ taxCents: tax, totalCents: b.totalCents });
  });

  it("more than 24 lines fold per rate, never mixing taxed, differently taxed and exempt amounts", () => {
    const lines = Array.from({ length: 40 }, (_, i) => ({ amountCents: 395 + i * 7, taxClass: [MA, EXEMPT, MA, MEALS][i % 4] }));
    const b = basketOf(lines);
    const sent = basketCloverLines(b);
    expect(sent).toHaveLength(24);
    expect(sent.slice(-3).map((l) => l.taxRateBasisPoints).sort()).toEqual([0, 625, 700]);
    expect(sum(sent.map((l) => l.amountCents))).toBe(b.subtotalCents);
    expect(sum(sent.map((l) => l.taxCents))).toBe(b.taxCents);
    expect(cloverTotal(b)).toBe(b.totalCents);
  });
});

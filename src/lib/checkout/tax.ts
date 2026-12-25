/**
 * Sales tax from owner-set tax classes (D34). Rates are basis points (625 = 6.25%), and
 * nothing counts as approved until every class used is approved.
 *
 * Tax is rounded once per rate, not once per line (D76): Clover taxes the whole taxable subtotal and
 * rounds once, and an order whose total differs from Clover's by even a cent is never charged. Always
 * go through `computeTax`; adding up `taxFor` line by line brings the difference back.
 */
import { assertCents, sumCents, type Cents } from "../money";

export type TaxClass = { id: string; name: string; rateBasisPoints: number; approved: boolean };

export type TaxableLine = { amountCents: Cents; taxClass: TaxClass | null };

export type TaxResult = {
  taxCents: Cents;
  /** False if any line has no class or an unapproved one: show "estimated" and block live orders. */
  approved: boolean;
  perLine: Cents[];
};

/** Tax on one amount, rounded half-up. For a whole order use `computeTax`, never a sum of these. */
export function taxFor(amountCents: Cents, taxClass: Pick<TaxClass, "rateBasisPoints"> | null): Cents {
  assertCents(amountCents);
  if (!taxClass || amountCents <= 0) return 0;
  return Math.floor((amountCents * taxClass.rateBasisPoints + 5000) / 10000);
}

/**
 * The tax on an order: for each distinct rate, that rate's taxable amounts are added up, taxed and
 * rounded half-up once; the rates are then added together. `perLine` shares each rate's tax out in
 * whole cents: every line gets its rounded-down tax, and the cents left over go to the lines with
 * the largest remainders (ties to the earlier line), so the shares always add up to `taxCents`.
 * Exempt lines and lines of zero or less get nothing. Integer arithmetic only.
 */
export function computeTax(lines: readonly TaxableLine[]): TaxResult {
  const perLine: Cents[] = lines.map(() => 0);
  const byRate = new Map<number, number[]>();
  lines.forEach((l, i) => {
    assertCents(l.amountCents);
    const rate = l.taxClass?.rateBasisPoints ?? 0;
    if (rate > 0 && l.amountCents > 0) byRate.set(rate, [...(byRate.get(rate) ?? []), i]);
  });
  for (const [rateBasisPoints, indexes] of byRate) {
    const raw = (i: number) => lines[i].amountCents * rateBasisPoints;
    for (const i of indexes) perLine[i] = Math.floor(raw(i) / 10000);
    const rateTax = taxFor(sumCents(indexes.map((i) => lines[i].amountCents)), { rateBasisPoints });
    const left = rateTax - sumCents(indexes.map((i) => perLine[i]));
    const byRemainder = [...indexes].sort((a, b) => (raw(b) % 10000) - (raw(a) % 10000) || a - b);
    for (const i of byRemainder.slice(0, left)) perLine[i] += 1;
  }
  return {
    taxCents: sumCents(perLine),
    approved: lines.every((l) => l.taxClass?.approved === true),
    perLine,
  };
}

/** A product's own class, else the default class. */
export function resolveTaxClass(classId: string | null | undefined, classes: readonly TaxClass[], defaultId: string | null): TaxClass | null {
  return classes.find((c) => c.id === classId) ?? classes.find((c) => c.id === defaultId) ?? null;
}

/** 625 basis points → "6.25%"; 700 → "7%". */
export function formatRate(rateBasisPoints: number): string {
  return `${(rateBasisPoints / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

/**
 * The note behind checkout's tax info button (D56): the rate or rates actually applied to these
 * lines, from the owner's tax classes, never a figure typed into the page. Shipping is never taxed (D34, D54).
 */
export function describeTax(classes: readonly (TaxClass | null)[], approved: boolean): string {
  const taxed = new Map<number, TaxClass>();
  for (const c of classes) if (c && c.rateBasisPoints > 0 && !taxed.has(c.rateBasisPoints)) taxed.set(c.rateBasisPoints, c);
  const rates = [...taxed.values()].sort((a, b) => a.rateBasisPoints - b.rateBasisPoints);
  let text: string;
  if (rates.length === 0) text = "No sales tax applies to the items in this order.";
  else if (rates.length === 1) text = `${rates[0].name.includes(formatRate(rates[0].rateBasisPoints)) ? rates[0].name : `${rates[0].name} ${formatRate(rates[0].rateBasisPoints)}`} on taxable items.`;
  else text = `Sales tax on taxable items, at ${rates.map((c) => formatRate(c.rateBasisPoints)).join(" or ")} depending on the item.`;
  text += " Shipping isn't taxed.";
  if (!approved) text += " The tax is an estimate until the shop confirms its tax settings.";
  return text;
}

import type { Product } from "@/payload-types";

import { priceCart } from "../checkout/cart";
import { previewStockEnabled } from "./preview";
import { sellableUnits } from "./product";

/** The options of a product that can go in the bag now, for the add-to-bag buttons. The bag re-checks everything at checkout. */
export function bagOptions(product: Product): { unitId: string; label: string | null; priceCents: number }[] {
  return priceCart(
    sellableUnits(product).map((u) => ({ unitId: u.id, quantity: 1 })),
    [product],
    { previewStock: previewStockEnabled(), taxClasses: [], defaultTaxClassId: null },
  ).payable.map((l) => ({ unitId: l.unitId, label: l.optionLabel, priceCents: l.unitPriceCents }));
}

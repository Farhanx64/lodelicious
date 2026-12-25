import type { Metadata } from "next";
import Link from "next/link";

import { AvailabilityNote } from "@/components/catalog/ProductCard";
import { ProductImage } from "@/components/catalog/ProductImage";
import { primaryButton, secondaryButton } from "@/components/checkout/styles";
import { AddSavedToBag } from "@/components/wishlist/AddSavedToBag";
import { RemoveSaved, SavedCount } from "@/components/wishlist/Wishlist";
import type { Product } from "@/payload-types";
import { bagOptions } from "@/src/lib/catalog/bag-options";
import { PRICE_ON_REQUEST, priceLabel } from "@/src/lib/catalog/product";
import { listProductsByIds } from "@/src/lib/catalog/queries";
import { publishableProductImages } from "@/src/lib/media";
import { currentMember } from "@/src/lib/rewards/session";
import { savedProductIds } from "@/src/lib/wishlist/session";

export const metadata: Metadata = { title: "Wishlist", robots: { index: false } };

function SavedProduct({ product }: { product: Product }) {
  const price = priceLabel(product);
  const isPrice = product.priceApproved && price !== PRICE_ON_REQUEST;
  const options = bagOptions(product);
  return (
    <li className="flex gap-4 py-5">
      <ProductImage media={publishableProductImages(product.images)[0]} size="thumb" decorative className="size-24 shrink-0 border border-gold sm:size-32" />
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-xl leading-snug font-medium tracking-normal break-words normal-case">
          <Link href={`/shop/${product.slug}`}>{product.title}</Link>
        </h2>
        {product.sizeLabel && <p className="text-sm text-ink-soft">{product.sizeLabel}</p>}
        <div className="mt-1 mb-3 flex flex-wrap items-baseline gap-x-4">
          <p className={isPrice ? "font-semibold text-gold-text" : "text-sm text-ink-soft"}>{price}</p>
          <AvailabilityNote product={product} />
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {options.length === 1 ? (
            <AddSavedToBag unitId={options[0].unitId} title={product.title} />
          ) : (
            <Link href={`/shop/${product.slug}`} className={secondaryButton}>
              {options.length > 1 ? "Choose an option" : "View product"}
              <span className="sr-only">: {product.title}</span>
            </Link>
          )}
          <RemoveSaved productId={product.id} title={product.title} />
        </div>
      </div>
    </li>
  );
}

export default async function WishlistPage() {
  const [ids, member] = await Promise.all([savedProductIds(), currentMember()]);
  const products = await listProductsByIds(ids);

  return (
    <div className="mx-auto w-[min(100%-2rem,44rem)]">
      <h1 className="mb-2 text-[clamp(1.75rem,5vw,2.5rem)]">Wishlist</h1>
      <SavedCount count={products.length} />
      {products.length > 0 ? (
        <ul className="divide-y divide-line border-y border-line">
          {products.map((p) => (
            <SavedProduct key={p.id} product={p} />
          ))}
        </ul>
      ) : (
        <>
          <p className="mb-6">Tap the heart on anything you like in the shop and it will be here when you come back.</p>
          <p className="flex flex-wrap gap-3">
            <Link href="/shop" className={primaryButton}>
              Browse the shop
            </Link>
            <Link href="/gift-baskets" className={secondaryButton}>
              See gift baskets
            </Link>
          </p>
        </>
      )}
      {!member && (
        <p className="mt-8 text-sm text-ink-soft">
          {products.length > 0 ? "This list is saved on this device. " : "Already saved some? "}
          <Link href="/account?next=/wishlist" className="underline">Sign in</Link> or <Link href="/account/join?next=/wishlist" className="underline">create a free account</Link>
          {products.length > 0 ? " to keep it and see it anywhere." : " to see your list anywhere."}
        </p>
      )}
    </div>
  );
}

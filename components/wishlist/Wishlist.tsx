"use client";

import { createContext, useActionState, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { WishlistState } from "@/app/(frontend)/wishlist/actions";

type WishlistAction = (prev: WishlistState, form: FormData) => Promise<WishlistState>;

const WishlistContext = createContext<{ saved: ReadonlySet<number>; action: WishlistAction } | null>(null);

/**
 * What this visitor has saved (D75), given once by the layout, so a product card anywhere can show its
 * heart without every page passing the list down. The save action comes with it.
 */
export function WishlistProvider({ ids, action, children }: { ids: readonly number[]; action: WishlistAction; children: React.ReactNode }) {
  const value = useMemo(() => ({ saved: new Set(ids), action }), [ids, action]);
  return <WishlistContext value={value}>{children}</WishlistContext>;
}

export function HeartIcon({ filled, className = "size-[22px]" }: { filled: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10Z" />
    </svg>
  );
}

/** The heart on a product card or page. Outside the storefront layout there is nothing to save to, so it isn't shown. */
export function WishlistButton({ productId, title, look }: { productId: number; title: string; look: "card" | "page" }) {
  const list = useContext(WishlistContext);
  if (!list) return null;
  return <SaveForm productId={productId} title={title} look={look} saved={list.saved.has(productId)} action={list.action} />;
}

function SaveForm({ productId, title, look, saved, action }: { productId: number; title: string; look: "card" | "page"; saved: boolean; action: WishlistAction }) {
  const [state, run, pending] = useActionState<WishlistState, FormData>(action, { error: null });
  // Shows the choice at once; the server's answer (the layout's new list) then confirms or undoes it.
  const shown = pending ? !saved : saved;
  const onCard = look === "card";
  return (
    // On a card the form sits above the title link, whose clickable area covers the whole card.
    <form action={run} className={onCard ? "absolute top-1.5 right-1.5 z-10 flex flex-col items-end sm:top-2.5 sm:right-2.5" : "mb-6"}>
      <input type="hidden" name="product" value={productId} />
      <input type="hidden" name="want" value={saved ? "remove" : "save"} />
      <button
        type="submit"
        aria-pressed={shown}
        // The name stays the same in both states: aria-pressed says whether it is saved.
        aria-label={`Save to wishlist: ${title}`}
        aria-disabled={pending || undefined}
        onClick={(event) => {
          if (pending) event.preventDefault();
        }}
        className={
          onCard
            ? "inline-flex size-11 cursor-pointer items-center justify-center rounded-full border border-line bg-paper/95 text-coastal-deep hover:border-coastal-deep"
            : "inline-flex min-h-11 cursor-pointer items-center gap-2 text-coastal-deep hover:underline"
        }
      >
        <HeartIcon filled={shown} />
        {!onCard && <span>{shown ? "Saved to wishlist" : "Save to wishlist"}</span>}
      </button>
      {state.error && !pending && (
        <p role="alert" className={`text-sm text-error ${onCard ? "mt-1 max-w-44 border border-error bg-paper p-2" : "mt-1"}`}>
          {state.error}
        </p>
      )}
    </form>
  );
}

/** "Remove" on the wish list page. */
export function RemoveSaved({ productId, title }: { productId: number; title: string }) {
  const list = useContext(WishlistContext);
  if (!list) return null;
  return <RemoveForm productId={productId} title={title} action={list.action} />;
}

function RemoveForm({ productId, title, action }: { productId: number; title: string; action: WishlistAction }) {
  const [state, run, pending] = useActionState<WishlistState, FormData>(action, { error: null });
  return (
    <form action={run}>
      <input type="hidden" name="product" value={productId} />
      <input type="hidden" name="want" value="remove" />
      <button
        type="submit"
        aria-disabled={pending || undefined}
        onClick={(event) => {
          if (pending) event.preventDefault();
        }}
        className="min-h-11 cursor-pointer px-3 text-sm underline"
      >
        {pending ? "Removing…" : "Remove"}
        <span className="sr-only"> {title}</span>
      </button>
      {state.error && !pending && (
        <p role="alert" className="text-sm text-error">
          {state.error}
        </p>
      )}
    </form>
  );
}

/**
 * "3 products saved", said aloud when it changes. Removing a product takes its button off the page, so
 * focus moves here instead of being lost.
 */
export function SavedCount({ count }: { count: number }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [first] = useState(count);
  const before = useRef(first);
  useEffect(() => {
    if (count < before.current) ref.current?.focus();
    before.current = count;
  }, [count]);
  return (
    <p ref={ref} role="status" tabIndex={-1} className="mb-6 text-ink-soft outline-offset-4">
      {count === 0 ? "You haven\u2019t saved anything yet." : `${count} ${count === 1 ? "product" : "products"} saved`}
    </p>
  );
}

"use client";

import { useActionState, useEffect, useSyncExternalStore } from "react";

import { addToBag, type FormState } from "@/app/(frontend)/cart/actions";
import { primaryButton } from "@/components/checkout/styles";
import { BAG_ADDED_EVENT } from "@/src/lib/checkout/receipt";

const noSubscribe = () => () => {};

/** Adds one of a saved product to the bag, staying on the wish list when JavaScript is on (like AddToBag, D58). */
export function AddSavedToBag({ unitId, title }: { unitId: string; title: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addToBag, { error: null });
  const interactive = useSyncExternalStore(noSubscribe, () => true, () => false);
  useEffect(() => {
    if (state.added) window.dispatchEvent(new Event(BAG_ADDED_EVENT));
  }, [state]);
  const words = pending ? "Adding…" : "Add to bag";
  return (
    <form action={action}>
      {interactive && <input type="hidden" name="stay" value="1" />}
      <input type="hidden" name="unitId" value={unitId} />
      <input type="hidden" name="quantity" value="1" />
      <button
        type="submit"
        aria-disabled={pending || undefined}
        // Visible words first, so the accessible name contains them (WCAG 2.5.3).
        aria-label={`${words}: ${title}`}
        onClick={(event) => {
          if (pending) event.preventDefault();
        }}
        className={primaryButton}
      >
        {words}
      </button>
      {state.added && !pending && <p className="mt-1 text-sm text-success">Added to your bag.</p>}
      {state.error && !pending && (
        <p role="alert" className="mt-1 text-sm text-error">
          {state.error}
        </p>
      )}
    </form>
  );
}

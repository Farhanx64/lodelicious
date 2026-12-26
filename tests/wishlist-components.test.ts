/** Hearts, the header count and the join form (D75), as the server renders them. */
import { type ComponentProps, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(frontend)/account/actions", () => ({ detailsAction: vi.fn(), forgotAction: vi.fn(), joinAction: vi.fn(), passwordAction: vi.fn(), resetAction: vi.fn(), signInAction: vi.fn() }));

import { ProductCard } from "@/components/catalog/ProductCard";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { JoinForm } from "@/components/rewards/MemberForms";
import { WishlistProvider } from "@/components/wishlist/Wishlist";
import type { Product } from "@/payload-types";

const product = { id: 21, title: "Maple Fudge", slug: "maple-fudge", category: 8, channel: "online", priceCents: 500, priceApproved: true, stockState: "unknown", nutFree: "unknown", vegan: "unknown", images: [], updatedAt: "", createdAt: "" } as unknown as Product;
const card = createElement(ProductCard, { product });
const inShop = (ids: number[], children: ReactNode) => renderToStaticMarkup(createElement(WishlistProvider, { ids, action: async () => ({ error: null }) } as unknown as ComponentProps<typeof WishlistProvider>, children));

describe("the heart on a product card", () => {
  it("is a real button named after the product, above the card's link, saying whether it is saved", () => {
    const off = inShop([], card);
    const button = /<button[^>]*>/.exec(off)![0];
    expect(button).toContain('type="submit"');
    expect(button).toContain('aria-label="Save to wishlist: Maple Fudge"');
    expect(button).toContain('aria-pressed="false"');
    expect(button).toContain("size-11");
    expect(off).toMatch(/<form[^>]*class="absolute[^"]*z-10/);
    expect(off).toContain('name="want" value="save"');

    const on = inShop([4, 21], card);
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain('name="want" value="remove"');
  });

  it("isn't shown where there is no list to save to", () => {
    expect(renderToStaticMarkup(card)).not.toContain("<button");
  });
});

describe("the header's wishlist count", () => {
  it("shows and says how many are saved, and nothing when none are", () => {
    const header = (savedCount: number) => renderToStaticMarkup(createElement(SiteHeader, { staging: false, storeName: "Lodelicious", savedCount }));
    expect(header(2)).toContain('aria-label="Wishlist, 2 items"');
    expect(header(2)).toMatch(/data-saved-count="true"[^>]*>2</);
    expect(header(0)).toContain('aria-label="Wishlist"');
    expect(header(0)).not.toContain("data-saved-count");
  });
});

describe("the join form", () => {
  it("asks for agreement only when there is a rewards program to agree to", () => {
    const plain = renderToStaticMarkup(createElement(JoinForm, { programName: null }));
    expect(plain).toContain("Create account");
    expect(plain).not.toMatch(/agree|terms|reward|points/i);
    const rewards = renderToStaticMarkup(createElement(JoinForm, { programName: "Sweet Circle" }));
    expect(rewards).toContain('name="agree"');
    expect(rewards).toContain("Join Sweet Circle");
  });
});

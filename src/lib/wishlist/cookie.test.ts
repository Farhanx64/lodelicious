/** The guest wish list cookie (D75): whatever a browser sends, only a short list of product ids comes out. */
import { describe, expect, it } from "vitest";

import { MAX_SAVED, parseProductId, parseSaved, serializeSaved } from "./cookie";

describe("the guest wish list cookie", () => {
  it("round-trips ids in order", () => {
    expect(parseSaved(serializeSaved([9, 3, 21]))).toEqual([9, 3, 21]);
    expect(parseSaved(undefined)).toEqual([]);
    expect(parseSaved("")).toEqual([]);
  });

  it("drops anything that isn't a product id, and repeats", () => {
    expect(parseSaved("5.abc.-1.0.007.1e3.5.12 .3;DROP TABLE.8")).toEqual([5, 8]);
    expect(parseSaved("99999999999999999999")).toEqual([]);
    expect(parseSaved('{"ids":[1,2]}')).toEqual([]);
  });

  it("keeps at most 100 ids and ignores an oversized cookie", () => {
    const many = Array.from({ length: 150 }, (_, i) => i + 1);
    expect(parseSaved(many.join("."))).toHaveLength(MAX_SAVED);
    expect(serializeSaved(many).split(".")).toHaveLength(MAX_SAVED);
    expect(parseSaved("1.".repeat(5000))).toEqual([]);
  });

  it("reads a product id from a form only as a plain whole number", () => {
    expect(parseProductId("42")).toBe(42);
    for (const bad of ["", "0", "-4", "4.2", " 4", "4:pink", "0x10", null, undefined, 42]) expect(parseProductId(bad)).toBeNull();
  });
});

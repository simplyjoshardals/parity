import { describe, expect, it } from "vitest";
import { MAX_SET_SIZE, createRng, deriveSeed, pickRecordSet } from "../src/rng.js";

const IDS = Array.from({ length: 50 }, (_, index) => `id-${index}`);

describe("createRng", () => {
  it("repeats for the same seed and differs for another", () => {
    const a = Array.from({ length: 5 }, createRng(42));
    const b = Array.from({ length: 5 }, createRng(42));
    const c = Array.from({ length: 5 }, createRng(43));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("stays in [0, 1)", () => {
    const next = createRng(1);
    for (let i = 0; i < 10_000; i += 1) {
      const value = next();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("deriveSeed", () => {
  it("is stable and depends on every part", () => {
    expect(deriveSeed(1, 2, 3)).toBe(deriveSeed(1, 2, 3));
    expect(deriveSeed(1, 2, 3)).not.toBe(deriveSeed(1, 3, 2));
    expect(deriveSeed(1, 2, 3)).not.toBe(deriveSeed(2, 2, 3));
  });
});

describe("pickRecordSet", () => {
  it("returns 1 to 4 distinct ids from the pool, and uses every size", () => {
    const next = createRng(9);
    const sizes = new Set<number>();
    for (let i = 0; i < 2_000; i += 1) {
      const picked = pickRecordSet(IDS, next);
      sizes.add(picked.length);
      expect(picked.length).toBeGreaterThanOrEqual(1);
      expect(picked.length).toBeLessThanOrEqual(MAX_SET_SIZE);
      expect(new Set(picked).size).toBe(picked.length);
      for (const id of picked) expect(IDS).toContain(id);
    }
    expect([...sizes].sort()).toEqual([1, 2, 3, 4]);
  });

  it("is repeatable for the same seed", () => {
    const first = Array.from(
      { length: 20 },
      (
        (next) => () =>
          pickRecordSet(IDS, next)
      )(createRng(5)),
    );
    const second = Array.from(
      { length: 20 },
      (
        (next) => () =>
          pickRecordSet(IDS, next)
      )(createRng(5)),
    );
    expect(first).toEqual(second);
  });

  it("never asks for more ids than the pool has", () => {
    const next = createRng(3);
    for (let i = 0; i < 200; i += 1) {
      const picked = pickRecordSet(["a", "b"], next);
      expect(picked.length).toBeLessThanOrEqual(2);
      expect(new Set(picked).size).toBe(picked.length);
    }
    expect(pickRecordSet([], next)).toEqual([]);
  });

  it("does not always return ids in ascending order (the unordered control depends on it)", () => {
    const next = createRng(11);
    let unsorted = 0;
    for (let i = 0; i < 500; i += 1) {
      const picked = pickRecordSet(IDS, next);
      if (picked.join() !== [...picked].sort().join()) unsorted += 1;
    }
    expect(unsorted).toBeGreaterThan(50);
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import { stageFit } from "./stageFit";

/** inside the column (its 2px ring room taken off), at the picture's usual height */
const SMALL = [136, 376] as const; // 1100×700
const LARGE = [192, 566] as const; // 1440×900
const COUNTS = Array.from({ length: 16 }, (_, i) => i + 1);

describe("stageFit", () => {
  it.each([["1100×700", SMALL], ["1440×900", LARGE]] as const)("1 to 16 cameras all fit at %s, none too small to press", (_, [w, h]) => {
    for (const n of COUNTS) {
      const f = stageFit(n, w, h);
      const rows = Math.ceil(n / f.cols);
      expect(f.tier, `${n}`).toBe("compact");
      expect(rows * f.h + (rows - 1) * f.gap, `${n}: height`).toBeLessThanOrEqual(h);
      expect(f.cols * f.w + (f.cols - 1) * f.gap, `${n}: width`).toBeLessThanOrEqual(w);
      expect(f.h, `${n}: a tile`).toBeGreaterThanOrEqual(24);
      expect(Math.abs(f.w / f.h - 16 / 9), `${n}: shape`).toBeLessThan(0.05);
    }
  });

  it("more cameras never make a tile larger", () => {
    for (const [w, h] of [SMALL, LARGE]) {
      const heights = COUNTS.map((n) => stageFit(n, w, h).h);
      expect(heights).toEqual([...heights].sort((a, b) => b - a));
    }
  });

  it("takes the columns that make the largest tile", () => {
    expect(stageFit(4, ...SMALL)).toMatchObject({ cols: 1, w: 136, h: 76 });
    expect(stageFit(4, ...LARGE)).toMatchObject({ cols: 1, w: 192, h: 108 });
    expect(stageFit(6, ...SMALL)).toMatchObject({ cols: 1, w: 100, h: 56 });
    expect(stageFit(12, ...SMALL)).toMatchObject({ cols: 2, w: 64, h: 36, gap: 8 });
    expect(stageFit(12, ...LARGE)).toMatchObject({ cols: 2, h: 51 });
  });

  it("three side by side stand closer", () => {
    expect(stageFit(12, 136, 112)).toMatchObject({ tier: "compact", cols: 3, h: 24, gap: 4 });
  });

  it("when even the smallest don't fit, the densest grid that can still be pressed scrolls", () => {
    expect(stageFit(16, 136, 136)).toEqual({ tier: "overflow", cols: 3, w: 42, h: 24, gap: 4 });
    expect(stageFit(40, 192, 136)).toMatchObject({ tier: "overflow", cols: 4, h: 24 });
    expect(stageFit(3, 30, 20)).toMatchObject({ tier: "overflow", cols: 1 });
  });
});

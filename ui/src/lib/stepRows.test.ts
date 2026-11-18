import { describe, expect, it } from "vitest";
import { stepRows } from "./stepRows";

describe("stepRows (parent spec §5.3)", () => {
  it("Drops: sections and a tall music row lit; cuts and motion dim and short; cameras one line", () => {
    expect(stepRows("drops")).toEqual({
      sections: { lit: true, size: "tall" },
      music: { lit: true, size: "tall" },
      cuts: { lit: false, size: "short" },
      motion: { lit: false, size: "short" },
      cameras: { lit: false, size: "line" },
    });
  });

  it("Cuts: cuts tall and lit, cameras lit in full, music short, motion short and dim", () => {
    expect(stepRows("cuts")).toEqual({
      sections: { lit: true, size: "tall" },
      music: { lit: true, size: "short" },
      cuts: { lit: true, size: "tall" },
      motion: { lit: false, size: "short" },
      cameras: { lit: true, size: "tall" },
    });
  });

  it("Motion: motion tall and lit, cuts short and dim, cameras one line", () => {
    expect(stepRows("motion")).toEqual({
      sections: { lit: true, size: "tall" },
      music: { lit: true, size: "short" },
      cuts: { lit: false, size: "short" },
      motion: { lit: true, size: "tall" },
      cameras: { lit: false, size: "line" },
    });
  });

  it("Export: sections, cuts and motion dim and short, music lit and tall, cameras one line", () => {
    expect(stepRows("export")).toEqual({
      sections: { lit: false, size: "short" },
      music: { lit: true, size: "tall" },
      cuts: { lit: false, size: "short" },
      motion: { lit: false, size: "short" },
      cameras: { lit: false, size: "line" },
    });
  });

  it("Clips: sections and music lit, the rest dim, cameras one line", () => {
    const r = stepRows("clips");
    expect(r.sections.lit && r.music.lit).toBe(true);
    expect([r.cuts.lit, r.motion.lit, r.cameras.lit]).toEqual([false, false, false]);
    expect(r.cameras.size).toBe("line");
  });
});

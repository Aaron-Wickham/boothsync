// @vitest-environment node
import { expect, it } from "vitest";
import { nextStamp } from "./stamp";
import { undoSide } from "./history";

it("hands out strictly rising numbers, however fast it is asked", () => {
  const got = Array.from({ length: 1000 }, () => nextStamp());
  for (let i = 1; i < got.length; i++) expect(got[i]).toBeGreaterThan(got[i - 1]);
});

it("two steps made in the same millisecond still have an order (U9)", () => {
  const map = nextStamp();
  const edit = nextStamp();
  const clips = nextStamp();
  // with Date.now() these three tie and the edit always wins; the newest must
  expect(undoSide({ mapUndo: map, mapRedo: null, editUndo: edit, editRedo: null, clipsUndo: clips })).toBe("clips");
  expect(undoSide({ mapUndo: clips, mapRedo: null, editUndo: map, editRedo: null, clipsUndo: edit })).toBe("map");
});

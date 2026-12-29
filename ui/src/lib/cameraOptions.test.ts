// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Project } from "../api/types";
import { MOTIONS, PRESET_ROLES, roleLabel, roleOptions } from "./cameraOptions";

const proj = (roles: string[]) => ({ cameras: roles.map((role) => ({ role })) }) as unknown as Project;

describe("cameraOptions", () => {
  it("lists presets in order", () => {
    expect(PRESET_ROLES.map(([v]) => v)).toEqual(["wide", "decks", "dj_face", "crowd", "booth", "behind_dj", "other"]);
    expect(MOTIONS).toEqual([
      ["fixed", "Fixed (tripod or stand)"],
      ["mobile", "Handheld or moving"],
      ["gimbal", "Gimbal or stabilized"],
    ]);
  });
  it("labels presets and custom roles", () => {
    expect(roleLabel("dj_face")).toBe("DJ face");
    expect(roleLabel("Bar")).toBe("Bar");
  });
  it("adds a custom role once", () => {
    const opts = roleOptions(proj(["Behind the bar", "Behind the bar", "wide"]));
    expect(opts.slice(0, PRESET_ROLES.length)).toEqual(PRESET_ROLES);
    expect(opts.slice(PRESET_ROLES.length)).toEqual([["Behind the bar", "Behind the bar"]]);
  });
});

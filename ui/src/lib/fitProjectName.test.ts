import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitProjectName } from "./fitProjectName";

/** the name's height in each of the bar's three states */
let heights: { plain: number; long: number; longest: number };
let bar: HTMLElement;
let name: HTMLElement;
beforeEach(() => {
  bar = document.createElement("header");
  name = document.createElement("span");
  bar.append(name);
  vi.spyOn(name, "offsetHeight", "get").mockImplementation(() => heights[(bar.dataset.name as "long" | undefined) ?? "plain"]);
});
afterEach(() => document.documentElement.style.removeProperty("--appbar-h"));
const barH = () => document.documentElement.style.getPropertyValue("--appbar-h");

describe("a project's name in the app bar", () => {
  it("up to two lines is as designed", () => {
    heights = { plain: 32, long: 28, longest: 28 };
    fitProjectName(bar, name);
    expect(bar.dataset.name).toBeUndefined();
    expect(barH()).toBe("");
  });
  it("longer: small type, then the steps' icons go, and only then is the bar taller", () => {
    heights = { plain: 64, long: 42, longest: 28 };
    fitProjectName(bar, name);
    expect(bar.dataset.name).toBe("long");
    heights = { plain: 96, long: 70, longest: 42 };
    fitProjectName(bar, name);
    expect(bar.dataset.name).toBe("longest");
    expect(barH()).toBe("");
    heights = { plain: 160, long: 112, longest: 84 };
    fitProjectName(bar, name);
    expect(barH()).toBe("92px");
  });
  it("a shorter name puts it all back", () => {
    heights = { plain: 160, long: 112, longest: 84 };
    fitProjectName(bar, name);
    heights = { plain: 16, long: 14, longest: 14 };
    fitProjectName(bar, name);
    expect(bar.dataset.name).toBeUndefined();
    expect(barH()).toBe("");
  });
});

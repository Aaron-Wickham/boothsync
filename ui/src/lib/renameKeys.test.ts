import { beforeEach, describe, expect, it } from "vitest";
import { renameStoredKeys } from "./renameKeys";

describe("renameStoredKeys", () => {
  beforeEach(() => localStorage.clear());

  it("moves multicut: keys to boothsync:", () => {
    localStorage.setItem("multicut:tour:drops", "1");
    localStorage.setItem("multicut:view:p1", "cuts");
    localStorage.setItem("multicut:layout:edit", '{"a":1}');
    localStorage.setItem("multicut.timeline.cameras.p1", "4");
    localStorage.setItem("other", "kept");
    localStorage.setItem("multicutter", "not ours");
    expect(renameStoredKeys(localStorage)).toBe(4);
    expect(localStorage.getItem("boothsync.timeline.cameras.p1")).toBe("4");
    expect(localStorage.getItem("multicutter")).toBe("not ours");
    expect(localStorage.getItem("boothsync:tour:drops")).toBe("1");
    expect(localStorage.getItem("boothsync:view:p1")).toBe("cuts");
    expect(localStorage.getItem("boothsync:layout:edit")).toBe('{"a":1}');
    expect(localStorage.getItem("multicut:tour:drops")).toBeNull();
    expect(localStorage.getItem("multicut:layout:edit")).toBeNull();
    expect(localStorage.getItem("other")).toBe("kept");
  });

  it("keeps a boothsync: value that is already there", () => {
    localStorage.setItem("boothsync:view:p1", "cameras");
    localStorage.setItem("multicut:view:p1", "cuts");
    expect(renameStoredKeys(localStorage)).toBe(0);
    expect(localStorage.getItem("boothsync:view:p1")).toBe("cameras");
    expect(localStorage.getItem("multicut:view:p1")).toBeNull();
  });

  it("does nothing the second time", () => {
    localStorage.setItem("multicut:tour:t1", "1");
    renameStoredKeys(localStorage);
    expect(renameStoredKeys(localStorage)).toBe(0);
    expect(localStorage.getItem("boothsync:tour:t1")).toBe("1");
  });

  it("leaves everything as it is when storage throws", () => {
    const broken = { get length(): number { throw new Error("denied"); } } as unknown as Storage;
    expect(renameStoredKeys(broken)).toBe(0);
    expect(renameStoredKeys(undefined)).toBe(0);
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import detail from "./detail.ts?raw";
import live from "./liveColour.ts?raw";

// Nothing here can compile a shader, and one that doesn't leaves the app without color. It went wrong once:
// a change of spelling renamed the output where it is declared and not where it is used.
describe("the shaders' output has one name", () => {
  const shaders = [detail, live].flatMap((file) => file.match(/`#version 300 es[^`]*`/g) ?? []);
  it("finds them", () => expect(shaders.length).toBeGreaterThan(2));
  it.each(shaders.filter((s) => /\bout vec4 colou?r;/.test(s)))("%#", (s) => {
    const name = /\bout vec4 (\w+);/.exec(s)![1];
    expect(new Set(s.replace(/\/\/.*$/gm, "").match(/\bcolou?r\b/g))).toEqual(new Set([name]));
  });
});

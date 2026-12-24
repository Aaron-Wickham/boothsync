/** Two rules nothing else catches: pictures are icons, never typed characters, and text sizes are type tokens. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const code = import.meta.glob<string>("../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
// vitest hands CSS modules over empty: the names come from the glob, the text from disk
const styles = Object.fromEntries(Object.keys(import.meta.glob("../**/*.css")).map((f) => [f, readFileSync(new URL(f, import.meta.url), "utf8")]));

const GLYPH = /[▶■✓✎↺⟲›‹▾▸⋯ⓘ▲＋⇠⇢↶↷]/u;
/** Comments become spaces, so line numbers hold. */
const strip = (s: string, line = true) => {
  const out = s.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  return line ? out.replace(/(^|[^:"'`])\/\/.*$/gm, "$1") : out;
};
const hits = (files: [string, string][], rule: RegExp) =>
  files.flatMap(([f, s]) => s.split("\n").flatMap((l, i) => (rule.test(l) ? [`${f}:${i + 1}: ${l.trim().slice(0, 120)}`] : [])));

describe("one design language", () => {
  it("reads the files it checks", () => {
    expect(Object.keys(code).length).toBeGreaterThan(100);
    expect(Object.values(styles).join("").length).toBeGreaterThan(10_000);
  });

  it("no typed icon glyph in a component or a string: use <Icon>", () => {
    const files = Object.entries(code)
      .filter(([f]) => !/\.test\.tsx?$/.test(f))
      .map(([f, s]): [string, string] => [f, strip(s)]);
    expect(hits(files, GLYPH)).toEqual([]);
  });

  it("no typed icon glyph in CSS, `content` included", () => {
    expect(hits(Object.entries(styles).map(([f, s]) => [f, strip(s, false)]), GLYPH)).toEqual([]);
  });

  it("no raw px font size outside tokens.css: use a --type- or --fs- token", () => {
    const files = Object.entries(styles)
      .filter(([f]) => !f.endsWith("/tokens.css"))
      .map(([f, s]): [string, string] => [f, strip(s, false)]);
    expect(hits(files, /font-size:\s*[\d.]+px/)).toEqual([]);
  });
});

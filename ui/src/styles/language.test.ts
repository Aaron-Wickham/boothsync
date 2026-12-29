// @vitest-environment node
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

/** Full-bleed timeline rows and the thin lines between them (a rounded cut or section would leave gaps in its lane),
 * and two whose radius is on another rule: the divider's bar, and a table row's first and last cells. */
const SQUARE_OK = [/^\.lane-head\b/, /^\.song(:|\.selected)/, /^\.part(:|\.selected)/, /^\.motion-cut\b/, /song-boundary.*::after$/, /^\.lane-grip:.*::before$/, /^\.ws-divider-[vh]:.*::after$/];
const STATE = /:hover|\.(selected|on|current|sel|active)\b|\[aria-(selected|checked|pressed|expanded|current)[^\]]*\]|\[data-current\]/;

/** Rules that paint a background on a hovered or picked element that no rule gives a border-radius. */
function squareHighlights(): string[] {
  const rules = Object.entries(styles).flatMap(([f, css]) =>
    [...strip(css, false).matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) => sel.split(/,(?![^(]*\))/).map((s) => ({ f, sel: s.trim().replace(/\s+/g, " "), body }))),
  );
  /** the classes (and pseudo-element) of the element a selector paints */
  const target = (sel: string): { classes: string[]; pseudo: string } => {
    const last = sel.replace(/:not\([^)]*\)/g, "").split(/[\s>+~]+/).at(-1)!;
    return { classes: last.match(/\.[\w-]+/g) ?? [], pseudo: last.match(/::[\w-]+/)?.[0] ?? "" };
  };
  const rounded = rules.filter((r) => /border-radius:\s*(?!0\s*(;|$))/.test(r.body));
  const round = rounded.map((r) => target(r.sel));
  const exact = new Set(rounded.map((r) => r.sel));
  return rules
    .filter((r) => STATE.test(r.sel) && /background(-color)?:\s*(?!none|transparent)/.test(r.body) && !/border-radius/.test(r.body))
    .filter((r) => !exact.has(r.sel.replace(new RegExp(STATE, "g"), "")))
    .filter((r) => {
      const t = target(r.sel);
      return !round.some((b) => b.classes.length > 0 && b.pseudo === t.pseudo && b.classes.every((c) => t.classes.includes(c)));
    })
    .filter((r) => !SQUARE_OK.some((ok) => ok.test(r.sel)))
    .map((r) => `${r.f}: ${r.sel}`);
}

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

  it("one apostrophe, the straight one", () => {
    expect(hits(Object.entries(code).map(([f, s]): [string, string] => [f, strip(s)]).filter(([f]) => !/language\.test/.test(f)), /\u2019/)).toEqual([]);
  });

  it("says color, not colour, wherever people read it (code names keep theirs)", () => {
    // words: a capital, or a space on either side, inside quotes or between tags
    const word = /(?:["'`>][^"'`<>]*\s|["'`>])Colour(?:s|ed)?(?![\w-])|["'`>][^"'`<>=]*\scolour(?:s|ed)?(?=[\s.,?!'"`<…])[^"'`<>=]*["'`<]/;
    const files = Object.entries(code)
      .filter(([f]) => !/\.test\.tsx?$/.test(f) && !f.includes("/api/"))
      .map(([f, s]): [string, string] => [f, strip(s)]);
    expect(hits(files, word)).toEqual([]);
  });

  it("uses American spelling wherever people read it (code names and saved values keep theirs)", () => {
    // a word by itself is a value ("cancelled", "centre"): with a capital, or others round it, it is read
    const w = "(?:re-)?(?:analys(?:e[ds]?|ing)|cancell(?:ed|ing)|licences?|gr[e]y(?:s|ed)?|cent(?:re[sd]?|ring)|(?:max|min)imis\\w+|stabilis\\w+|towards|favourites?|neighbours?|labell\\w+|recognis\\w+|organis\\w+|normalis\\w+|synchronis\\w+)";
    const cap = "(?:Re-)?(?:Analys(?:e[ds]?|ing)|Cancell(?:ed|ing)|Licences?|Gr[e]y|Cent(?:re|ring)|(?:Max|Min)imis\\w+|Stabilis\\w+|Towards|Favourites?|Neighbours?|Labell\\w+|Recognis\\w+|Organis\\w+|Normalis\\w+|Synchronis\\w+)";
    const word = new RegExp(`["'\`>]${cap}(?![\\w-])|"[^"]*(?:\\s${w}(?![\\w-])|(?<![\\w-])${w}\\s)[^"]*"|\`[^\`]*\\s${w}(?=[\\s.,?!…\`])[^\`]*\``);
    const files = Object.entries(code)
      .filter(([f]) => !/\.test\.tsx?$/.test(f) && !f.includes("/api/"))
      .map(([f, s]): [string, string] => [f, strip(s)]);
    expect(word.test('text: "Looks flat and gr' + 'ey, like log"') && word.test('head: "Cancel' + 'led"') && !word.test('status === "cancel' + 'led"')).toBe(true);
    expect(hits(files, word).filter((l) => !/: className=/.test(l))).toEqual([]);
  });

  it("a timing token brings its own easing: one more after it and the browser drops the whole transition", () => {
    const again = /var\(--t-(?:fast|med|slow)\) +(?:linear|ease|step|cubic-bezier)/;
    expect(again.test("transition: width var(--t-med) linear")).toBe(true);
    expect(hits(Object.entries(styles).map(([f, s]) => [f, strip(s, false)]), again)).toEqual([]);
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

  it("no square corners: whatever lights up on hover or when picked has a radius", () => {
    expect(squareHighlights()).toEqual([]);
  });

  it("a focus ring is never square: the global rule rounds any element with no radius of its own", () => {
    expect(styles["./app.css"]).toMatch(/:where\(:focus-visible\) \{ border-radius: var\(--r-sm\); \}/);
  });

  it("a line under a menu item wraps, whatever row the menu opens from", () => {
    expect(styles["./app.css"]).toMatch(/\.menu-note \{ display: block; white-space: normal;/);
  });

  it("menus opened on the timeline sit over its lanes", () => {
    expect(styles["./app.css"]).toMatch(/\.ws-extras \{[^}]*z-index: var\(--z-menu\)/);
  });

  it("a tick box is the app's white, never the Mac's blue", () => {
    expect(styles["./app.css"]).toMatch(/input\[type="checkbox"\] \{ accent-color: var\(--accent\); \}/);
  });

  it("the DJ history path keeps a readable width: its buttons go under it", () => {
    expect(styles["./music.css"]).toMatch(/\.tracklist-history \.input \{ flex: 1 1 260px; \}/);
  });

  it("an error naming a long path wraps inside its panel", () => {
    expect(styles["./app.css"]).toMatch(/\.field-error \{[^}]*overflow-wrap: anywhere/);
  });
});

/** Fixed once each, by looking at the screen: nothing else notices these rules go. */
describe("rules a picture caught", () => {
  const app = Object.entries(styles).find(([f]) => f.endsWith("app.css"))![1];
  it("the room sound's drawing fills its tile, and a mic icon in it stays an icon", () => expect(app).toMatch(/\.room-wave svg:not\(\.icon\) \{[^}]*width: 100%/));
  it("a long clip name wraps in the jobs list instead of pushing the bar out", () => expect(app).toMatch(/\.job-row \.job-title \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere/));
});

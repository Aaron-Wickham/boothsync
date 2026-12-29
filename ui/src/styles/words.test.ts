// @vitest-environment node
/** American words wherever people read them, found by reading the code as a program: a sentence over several lines,
 * the end of a template and text on a line of its own count too. `language.test.ts` has the quick rules. */
import { readFileSync } from "node:fs";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

const app = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.*", "!../**/*.d.ts"], { query: "?raw", import: "default", eager: true });
// outside this folder the names come from the glob and the text from disk
const disk = (names: string[]) => Object.fromEntries(names.map((f) => [f, readFileSync(new URL(f, import.meta.url), "utf8")]));
const desktop = disk(Object.keys(import.meta.glob("../../../desktop/src/**/*.{js,html}")));
const site = disk(Object.keys(import.meta.glob("../../../site/*.{js,html}")));

const BRITISH =
  /(?<![\w\-/.#$`])(?:re-)?(?:colour(?:s|ed|ing|less)?|analys(?:e[ds]?|ing)|cancell(?:ed|ing)|licences?|gr[e]y(?:s|ed)?|centre[sd]?|(?:max|min)imis\w+|stabilis\w+|towards|favourites?|neighbours?|labell\w+|recognis\w+|organis\w+|normalis\w+|synchronis\w+)(?![\w\-/=([`]|\.\w)/i;

/** Names and values, never read: class names, ids, imports and what a value is compared with. */
const SILENT = /^(className|id|key|htmlFor|d|dataSpace|type|name|href|src|rel)$/;

type Node = { type: string; start: number; [key: string]: unknown };
const isNode = (x: unknown): x is Node => typeof (x as Node | null)?.type === "string";

/** Written for the graphics chip, and an error only the console sees (`liveColour`: "colour 404"). */
const UNREAD = /\buniform (?:vec|sampler|float)|^colour 0$/;

/** The texts of a file with their lines. A template is one text, with 0 for what is filled in. A word by itself is a value
 * ("cancelled"); with others round it, or a capital, it is read. */
function texts(file: string, code: string): [number, string][] {
  const { program, errors } = parseSync(file, code);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  const out: [number, string][] = [];
  const add = (n: Node, text: string, alone = false) => {
    const t = text.replace(/\s+/g, " ").trim();
    if (alone || t.includes(" ") || /^[A-Z]/.test(t)) out.push([code.slice(0, n.start).split("\n").length, t]);
  };
  const walk = (n: Node): void => {
    if (/^(Import|ExportAll)Declaration$/.test(n.type) || /^TS(?!(As|NonNull|Satisfies)Expression)/.test(n.type)) return;
    if (n.type === "JSXAttribute" && SILENT.test(String((n.name as Node).name))) return;
    if (n.type === "JSXText") return add(n, String(n.value), true);
    if (n.type === "Literal" && typeof n.value === "string") return add(n, n.value);
    if (n.type === "TemplateLiteral") add(n, (n.quasis as { value: { cooked: string } }[]).map((q) => q.value.cooked).join("0"));
    for (const v of Object.values(n)) (Array.isArray(v) ? v : [v]).filter(isNode).forEach(walk);
  };
  walk(program as unknown as Node);
  return out;
}

/** What a page shows: its text and the words of its attributes, without its scripts and styles. */
const page = (html: string): [number, string][] =>
  html
    .replace(/<!--[\s\S]*?-->|<(script|style|pre)\b[\s\S]*?<\/\1>/g, (c) => c.replace(/[^\n]/g, " "))
    .split("\n")
    .flatMap((l, i): [number, string][] => [l.replace(/<[^>]*>/g, " "), ...[...l.matchAll(/\b(?:alt|title|content|aria-label)="([^"]*)"/g)].map((m) => m[1])].map((t) => [i + 1, t]));

const british = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([f, s]) =>
    (f.endsWith(".html") ? page(s) : texts(f, s)).filter(([, t]) => BRITISH.test(t) && !UNREAD.test(t)).map(([line, t]) => `${f}:${line}: ${t.slice(0, 120)}`),
  );

describe("American words", () => {
  it.each([
    ["the app's screens and what it says of the engine's answers", app, 150],
    ["the app's menus, windows and messages", desktop, 10],
    ["the website", site, 3],
  ])("%s", (_, files, least) => {
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(least);
    expect(british(files)).toEqual([]);
  });

  it.each([
    ["<p>\n  Its colour\n  is on\n</p>", true],
    ["<p>\n  colour\n</p>", true],
    ["const a = `${n} colours`;", true],
    ["const a = `${n} left, ${m} cancelled`;", true],
    ['const a = "Colour";', true],
    ['const a = "colour";', false],
    ["const a = `/api/${id}/colour/cube`;", false],
    ['<i className="btn colour" />', false],
    ["// its colour is on", false],
  ])("%s", (code, seen) => {
    expect(texts("a.tsx", code).some(([, t]) => BRITISH.test(t))).toBe(seen);
  });
});

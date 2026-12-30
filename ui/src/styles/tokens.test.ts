// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const css = read("./tokens.css");
const fontsCss = read("./fonts.css");
const appCss = read("./app.css");
const uiCss = read("./ui.css");

const raw: Record<string, string> = {};
for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) raw[m[1]] = m[2].trim().replace(/\s+/g, " ");

type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;

// Resolve a token to RGB: hex, var() one level, or color-mix(in oklab, A p%, B) approximated in sRGB.
function rgb(name: string, depth = 0): RGB | null {
  const v = raw[name];
  if (!v || depth > 2) return null;
  return value(v, depth);
}
function value(v: string, depth: number): RGB | null {
  if (/^#[0-9a-f]{6}$/i.test(v)) return hex(v);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) return rgb(ref[1], depth + 1);
  return null;
}
const get = (name: string): RGB => {
  const c = rgb(name);
  if (!c) throw new Error(`cannot resolve ${name}`);
  return c;
};

function lum([r, g, b]: RGB) {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function ratio(a: RGB, b: RGB) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function hue([r, g, b]: RGB) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  if (d === 0) return 0;
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return (h * 60 + 360) % 360;
}
const hueDiff = (a: RGB, b: RGB) => {
  const d = Math.abs(hue(a) - hue(b));
  return Math.min(d, 360 - d);
};

describe("Booth tokens", () => {
  test("muted words on an out-of-date panel still read (4.5:1), on every panel surface", () => {
    const o = Number(raw["--stale-opacity"]);
    for (const s of ["--surface", "--surface-2", "--surface-3"]) {
      const under = get(s);
      const seen = get("--text-muted").map((c, i) => c * o + under[i] * (1 - o)) as RGB;
      expect(ratio(seen, under), s).toBeGreaterThanOrEqual(4.5);
    }
    expect(appCss).toContain(".side-body.dim { opacity: var(--stale-opacity); }");
  });
  test("Booth values", () => {
    const expected: Record<string, string> = {
      "--bg": "#070708", "--surface": "#111113", "--surface-2": "#18181B", "--surface-3": "#232327",
      "--border": "#26262B", "--border-strong": "#3A3A41", "--control-edge": "#6E6E77", "--text": "#F2F2F0", "--text-muted": "#A1A1A8",
      "--accent": "#F2F2F0", "--accent-ink": "#070708", "--danger": "#FF6B6B", "--rec": "#FF3B30",
      "--st-ok": "#5FD38D", "--st-review": "#E9E46A", "--st-failed": "#FF6B6B", "--st-running": "var(--text)",
      "--wave-low": "#2F6BFF", "--wave-mid": "#FF9A3C", "--wave-high": "#F2F2F0",
      "--r-sm": "6px", "--r-ctl": "8px", "--r-md": "11px", "--r-lg": "16px", "--r-pill": "999px",
      "--font-ui": '"Geist", system-ui, -apple-system, sans-serif',
      "--fs-sm": "13px", "--fs-xs": "12px", "--fs-lg": "16px", "--fs-xl": "22px",
      "--ctl-h": "32px", "--btn-h-lg": "40px",
      "--z-menu": "30", "--z-popover": "40", "--z-dialog": "50", "--z-toast": "60",
      "--disabled-opacity": "0.6",
    };
    for (const [k, v] of Object.entries(expected)) expect(raw[k]?.toLowerCase(), k).toBe(v.toLowerCase());
  });

  test("text pairs pass AA", () => {
    expect(ratio(get("--text"), get("--bg"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(get("--text-muted"), get("--surface-2"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(get("--accent-ink"), get("--accent"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(get("--danger"), get("--surface"))).toBeGreaterThanOrEqual(4.5);
  });

  test("status text on a badge passes AA", () => {
    for (const s of ["ok", "review", "manual", "offline", "failed"]) {
      const c = get(`--st-${s}`);
      expect(ratio(c, get("--surface-3")), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("camera colors read on surface", () => {
    for (let i = 1; i <= 6; i++) expect(ratio(get(`--cam-${i}`), get("--surface")), `cam-${i}`).toBeGreaterThanOrEqual(3);
  });

  test("the accent is black and white, so no status color can be taken for it", () => {
    // Synced Up's brand: the accent is the text colour, with no hue; every status keeps one
    expect(get("--accent")).toEqual(get("--text"));
    for (const s of ["ok", "review", "manual", "failed"]) expect(get(`--st-${s}`), s).not.toEqual(get("--accent"));
  });

  test("the Sections row reads at whole-set zoom: each kind stands off the lane and the next one, and its name reads", () => {
    const steps = ["--bg", "--sec-breakdown", "--sec-ends", "--sec-body", "--sec-build"].map(get);
    for (let i = 1; i < steps.length; i++) expect(ratio(steps[i], steps[i - 1]), `step ${i}`).toBeGreaterThanOrEqual(1.2);
    for (const s of steps) expect(ratio(get("--text"), s)).toBeGreaterThanOrEqual(4.5);
    expect(css).toMatch(/--sec-drop: color-mix\(in srgb, var\(--rec\) 48%, var\(--bg\)\)/);
  });

  test("the ruler holds the playhead's head, then the times, then the ticks: none covers another", () => {
    const px = (name: string) => Number(css.match(new RegExp(`${name}: (\\d+)px`))![1]);
    expect(px("--playhead-head-h") + 2 * px("--playhead-ring") + px("--fs-xs") + px("--tick-h")).toBeLessThanOrEqual(px("--ruler-h"));
  });

  test("manual and failed are told apart", () => {
    const manual = get("--st-manual");
    const failed = get("--st-failed");
    expect(hueDiff(manual, failed) >= 25 || ratio(manual, failed) >= 1.4).toBe(true);
  });

  test("app.css uses no literal colors, z-indexes or 0.45", () => {
    const body = appCss.replace(/\/\*[\s\S]*?\*\//g, "");
    // colour keywords inside var() / color-mix() arguments are token plumbing
    let bare = body;
    for (let i = 0; i < 4; i++) bare = bare.replace(/(?:var|color-mix)\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "");
    expect(bare.match(/#[0-9a-fA-F]{3,8}\b/g), "hex").toBeNull();
    expect(bare.match(/\brgba?\(/g), "rgb()").toBeNull();
    expect(bare.match(/\b(?:white|black)\b(?!-)/g), "named color").toBeNull();
    expect(body.match(/z-index:\s*\d/g), "z-index literal").toBeNull();
    expect(body.match(/opacity:\s*0?\.45\b/g), "0.45").toBeNull();
    expect(body.match(/color-mix\(in oklab, var\(--accent\) 14%, var\(--surface\)\)/g), "selected mix").toBeNull();
    expect(body.match(/border-radius:\s*50%/g), "circle radius").toBeNull();
  });

  test("each app.css rule that primitives own or that was duplicated lives once", () => {
    // join selector lines that wrap before their "{", then read each rule's selector list
    const flat = appCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/,\s*\n\s*/g, ", ");
    const rules = flat.split("\n").filter((l) => l.includes("{")).flatMap((l) => l.slice(0, l.indexOf("{")).split(",").map((x) => x.trim()));
    const count = (sel: string) => rules.filter((r) => r === sel).length;
    for (const sel of [".inspector", ".tile-box .slate", ".shot.locked::after", ".btn:disabled", ".switch:disabled", ".segmented", ".icon-btn", ".overlay"]) expect(count(sel), sel).toBeLessThanOrEqual(1);
    expect(count(".btn:disabled"), ".btn:disabled").toBe(0);
    expect(count(".switch:disabled"), ".switch:disabled").toBe(0);
  });

  test("dimmed timeline rows: content graphics at 0.6 or more, head text by color, never opacity", () => {
    expect(Number(raw["--row-dim-opacity"])).toBeGreaterThanOrEqual(0.6);
    const flat = appCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/,\s*\n\s*/g, ", ");
    const heads = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].includes(".tl-heads") && m[1].includes('[data-lit="false"]'));
    expect(heads.length).toBeGreaterThan(0);
    for (const m of heads) {
      expect(m[2], m[1].trim()).not.toMatch(/opacity/);
      expect(m[2], m[1].trim()).toMatch(/color:\s*var\(--text-muted\)/);
    }
    // a dimmed row's text still reads: --text-muted at full opacity on the lane background
    expect(ratio(get("--text-muted"), get("--bg"))).toBeGreaterThanOrEqual(4.5);
  });

  test("the timeline's rows are one height on every step: nothing sizes a row by step", () => {
    for (const [name, px] of Object.entries({ "--ruler-h": 28, "--song-row-h": 28, "--part-row-h": 24, "--master-lane-h": 56, "--edit-lane-h": 32, "--motion-lane-h": 24, "--lane-h": 28, "--row-folded-h": 20, "--lane-head-w": 160 })) {
      expect(raw[name], name).toBe(`${px}px`);
      expect(appCss, `${name} set again`).not.toContain(`${name}:`);
    }
  });

  test("control edges read against every surface they sit on (WCAG 1.4.11: 3:1)", () => {
    for (const on of ["--bg", "--surface", "--surface-2", "--surface-3"]) expect(ratio(get("--control-edge"), get(on)), on).toBeGreaterThanOrEqual(3);
    const flat = (appCss + uiCss).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (sel: string) => [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? "";
    // a switch is known by its shape, so it carries it
    expect(rule(".switch-track")).toMatch(/var\(--control-edge\)/);
    // a field is a fill at rest, with words in it or beside it; its edge shows under the pointer and while typing
    expect(rule(".input")).toMatch(/background: var\(--surface-3\)/);
    expect(rule(".input:hover:not(:disabled), .tracklist-field:hover")).toMatch(/var\(--control-edge\)/);
    // everything else is known by its words or its picture: no edge at rest (DESIGN §8)
    for (const sel of [".btn", ".segmented", ".choice-tile", ".ui-tile", ".ladder-pill", ".panel"]) {
      expect(rule(sel), sel).not.toBe("");
      expect(rule(sel), sel).not.toMatch(/border: 1px|control-edge/);
    }
    // and the words on them read: on the fill at rest, on the lit fill, and under the pointer
    for (const on of ["--surface-2", "--surface-3", "--surface-4"]) expect(ratio(get("--text"), get(on)), on).toBeGreaterThanOrEqual(4.5);
    for (const on of ["--surface-2", "--surface-3"]) expect(ratio(get("--text-muted"), get(on)), on).toBeGreaterThanOrEqual(4.5);
  });

  test("labels fit: a button never wraps or shrinks under its words, and rows of them wrap", () => {
    const flat = (appCss + uiCss).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (sel: string) => [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? "";
    expect(rule(".btn")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".btn")).toMatch(/flex-shrink:\s*0/);
    expect(rule(".row.wrap")).toMatch(/flex-wrap:\s*wrap/);
    // a name field grows with its words (the .input height would hold it to one clipped line)
    expect(rule(".name-input")).toMatch(/height:\s*auto/);
    expect(rule(".name-input")).toMatch(/field-sizing:\s*content/);
  });

  test("icon buttons are 28px, above the 24px floor; dividers and cut edges show a focus ring", () => {
    expect(raw["--icon-hit"]).toBe("28px");
    const flat = (appCss + uiCss).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (sel: string) => [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? "";
    expect(rule(".icon-btn")).toMatch(/height:\s*var\(--icon-hit\)/);
    for (const sel of [".ws-divider:focus-visible", ".cut-edge:focus-visible", ".lane-grip:focus-visible"]) expect(rule(sel), sel).toMatch(/outline:\s*2px solid var\(--accent\)/);
  });

  test("no network URLs", () => {
    for (const [f, text] of Object.entries({ tokens: css, fonts: fontsCss, app: appCss })) expect(text, f).not.toMatch(/https?:\/\//);
  });

  test("contrast: every pair the screens rely on (WCAG AA), measured from the tokens", () => {
    const over = (fg: RGB, on: RGB, a: number): RGB => fg.map((c, i) => c * a + on[i] * (1 - a)) as RGB;
    const surfaces = ["--bg", "--surface", "--surface-2", "--surface-3", "--surface-4"];
    const at = (fg: string, on: string, min: number) => expect(ratio(get(fg), get(on)), `${fg} on ${on}`).toBeGreaterThanOrEqual(min);
    for (const on of surfaces) {
      // words, placeholders and the focus ring on every surface, floats included
      for (const fg of ["--text", "--text-muted", "--danger"]) at(fg, on, 4.5);
      at("--accent", on, 3);
      // status dots
      for (const st of ["ok", "review", "manual", "failed"]) at(`--st-${st}`, on, 3);
      // the drop colour: a mark or a badge's fill, never small words above --surface-2
      at("--rec", on, 3);
    }
    for (const on of ["--bg", "--surface", "--surface-2"]) at("--rec", on, 4.5);
    // so the step bar's count of drops is white on a wash of it
    expect(appCss).toMatch(/\.trail-step\[data-step="drops"\] \.badge \{ --c: var\(--text\);/);
    // the white button's words, at rest
    at("--accent-ink", "--accent", 4.5);
    // disabled words are exempt but must still be readable
    const off = Number(raw["--disabled-opacity"]);
    for (const on of surfaces.slice(0, 4)) for (const fg of ["--text", "--text-muted"]) expect(ratio(over(get(fg), get(on), off), get(on)), `disabled ${fg} on ${on}`).toBeGreaterThanOrEqual(3);
    // a name on its picture, over the brightest one there can be
    const chip = Number(raw["--tile-cap-bg"].match(/var\(--bg\) (\d+)%/)?.[1]) / 100;
    expect(ratio(get("--text"), over(get("--bg"), [255, 255, 255], chip))).toBeGreaterThanOrEqual(4.5);
    // a drop section's name on its red
    const drop = Number(raw["--sec-drop"].match(/var\(--rec\) (\d+)%/)?.[1]) / 100;
    expect(ratio(get("--text"), over(get("--rec"), get("--bg"), drop))).toBeGreaterThanOrEqual(4.5);
  });

  test("a slider's track and its filled part stand off the panel; placeholders use the muted ink", () => {
    const flat = (appCss + uiCss).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (sel: string) => [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? "";
    expect(rule(".slider::-webkit-slider-runnable-track")).toMatch(/background: var\(--control-edge\)/);
    expect(rule(".slider.fill::-webkit-slider-runnable-track")).toMatch(/var\(--text\).*var\(--control-edge\)/);
    expect(ratio(get("--text"), get("--control-edge"))).toBeGreaterThanOrEqual(3);
    expect(rule(".input::placeholder, .tracklist-field::placeholder")).toMatch(/color: var\(--text-muted\)/);
  });

  test("Reduce Motion stops every transition and animation, the drawn ones (::before, ::after) too", () => {
    expect(appCss).toMatch(/prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ transition: none !important; animation: none !important; \}/);
  });

  test("accent only in allowed places", () => {
    // .shot-range is a selection outline, so match range sliders (type=range / slider-range), not the bare word
    // a panel divider or lane edge turns accent on hover: the handle you are about to drag (the timeline refresh mockup)
    const banned = /progress|\[type="?range"?\]|slider/;
    for (const [f, text] of Object.entries({ app: appCss, ui: uiCss })) {
      const flat = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/,\s*\n\s*/g, ", ");
      for (const m of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/var\(--accent\)/.test(m[2])) continue;
        expect(m[1].trim(), `${f}: ${m[1].trim()}`).not.toMatch(banned);
      }
    }
  });
});

describe("camera names", () => {
  const css = read("./pickers.css");
  test("on camera tiles are never clamped", () => {
    expect(read("./ui.css")).toMatch(/\.ui-tile-name \{[^}]*overflow-wrap: anywhere/);
    expect(read("../components/cuts/CutLevel.tsx")).not.toMatch(/clamp/);
    expect(read("../components/CameraTiles.tsx")).not.toMatch(/clamp/);
  });
  test("on a timeline cut show whole or drop out of sight, never an ellipsis", () => {
    expect(css).toMatch(/\.shot > \.shot-label \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.shot > \.shot-label > \* \{ flex: none/);
    expect(css).toMatch(/\.shot > \.shot-label > \.clamp \{[^}]*text-overflow: clip/);
  });
});

describe("clip names on the tiles", () => {
  test("wrap to at most two lines, never cut to one line with …", () => {
    const panelsCss = read("./panels.css");
    const rule = panelsCss.match(/([^{}]*\.clip-main \.clip-name\.clamp[^{}]*)\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    const body = rule![2].replace(/\s+/g, " ");
    expect(body).toContain("white-space: normal");
    expect(body).toContain("-webkit-line-clamp: 2");
    expect(body).toContain("text-overflow: clip");
    // the tile's name carries the clamp class the rule needs
    expect(read("../components/clips/ClipCard.tsx")).toContain('className="clip-name clamp"');
  });
});

test("the page's root is as tall as its screen, or the bar stuck to the top leaves with it when a long page scrolls", () => {
  expect(appCss).toMatch(/#root\s*{\s*min-height: 100%;\s*}/);
  expect(appCss).not.toMatch(/#root[^{]*{[^}]*[^-]height: 100%/);
});

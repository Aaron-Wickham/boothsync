// Screenshots of every BoothSync screen at 1440×900 and 1100×700.
//   node shots.mjs --project <id> [--url http://127.0.0.1:8766] [--out <folder>] [--name before]
//                  [--tours first|off] [--only cuts,clips] [--sizes 1440x900,1100x700] [--compare <name>]
// --tours off (the default) marks every first-visit tour as seen; "first" shows what a new user sees.
// --compare <name> also reports which pictures differ from an earlier run with that --name (bytes, not pixels).
// Uses the Google Chrome on this Mac (Playwright's own Chromium can't play the H.264 proxies).
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1] ?? ""]] : acc), []),
);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const url = args.url || "http://127.0.0.1:8766";
const project = args.project;
if (!project) throw new Error("Pass --project <id> (scratch.sh prints it).");
const name = args.name || new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
const out = path.resolve(args.out || path.join(root, ".scratch", "shots", name));
const sizes = (args.sizes || "1440x900,1100x700").split(",").map((s) => s.split("x").map(Number));
const tours = args.tours || "off";
const TOURS = ["import", "sync", "drops", "cuts", "motion", "export", "clips"];

const p = (step) => `/p/${project}/${step}`;
let screens = [
  ["home", "/"],
  ["settings", "/settings"],
  ["import", p("import")],
  ["sync", p("sync")],
  ["drops", p("drops")],
  ["cuts", p("cuts")],
  ["motion", p("motion")],
  ["export", p("export")],
  ["clips", p("clips")],
];
// the first clip, open (when the project has one)
try {
  const pj = await (await fetch(`${url}/api/projects/${project}`)).json();
  if (pj.clips?.[0]) screens.push(["clip-open", p(`clips/${pj.clips[0].id}`)]);
} catch {
  throw new Error(`No engine at ${url}. Start one: .claude/skills/see-the-app/scratch.sh start "<project folder>"`);
}
if (args.only) screens = screens.filter(([n]) => args.only.split(",").includes(n));

fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const problems = [];
for (const [w, h] of sizes) {
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: "dark" });
  if (tours === "off") await context.addInitScript((ids) => ids.forEach((id) => localStorage.setItem(`boothsync:tour:${id}`, "1")), TOURS);
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(`${w}x${h} console: ${m.text().slice(0, 200)}`));
  page.on("pageerror", (e) => problems.push(`${w}x${h} error: ${String(e).slice(0, 200)}`));
  for (const [screen, route] of screens) {
    await page.goto(url + route, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    // pictures: wait until every visible <video> has a frame (or give up after 8 s and say so)
    const blank = await page
      .waitForFunction(() => [...document.querySelectorAll("video:not([hidden])")].every((v) => v.readyState >= 2), null, { timeout: 8000 })
      .then(() => false, () => true);
    if (blank) problems.push(`${w}x${h} ${screen}: a video never showed a frame`);
    await page.waitForTimeout(600);
    // text cut off with an ellipsis, or a row that needs to scroll sideways
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll("button, [role=tab], [role=radio], label, h1, h2, h3, .chip, .badge, span, a")]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          // really on screen (sr-only text is a 1px box) and wider than its box
          return el.children.length === 0 && box.width > 8 && box.height > 8 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible";
        })
        .map((el) => (el.textContent || "").trim())
        .filter(Boolean)
        .slice(0, 12),
    );
    if (cut.length) problems.push(`${w}x${h} ${screen}: cut off: ${[...new Set(cut)].map((t) => JSON.stringify(t.slice(0, 40))).join(", ")}`);
    await page.screenshot({ path: path.join(out, `${screen}-${w}x${h}.png`) });
  }
  await context.close();
}
await browser.close();

if (args.compare) {
  const other = path.join(path.dirname(out), args.compare);
  for (const f of fs.readdirSync(out).filter((f) => f.endsWith(".png"))) {
    const a = fs.readFileSync(path.join(out, f));
    const b = fs.existsSync(path.join(other, f)) ? fs.readFileSync(path.join(other, f)) : null;
    console.log(`${b && a.equals(b) ? "same   " : b ? "CHANGED" : "new    "} ${f}`);
  }
}
fs.writeFileSync(path.join(out, "problems.txt"), problems.join("\n") + "\n");
console.log(`${screens.length * sizes.length} pictures in ${out}`);
console.log(problems.length ? `Worth a look:\n- ${problems.join("\n- ")}` : "No console errors, blank videos or cut-off labels found.");

// Screenshots of every BoothSync screen at 1440×900 and 1100×700.
//   node shots.mjs --project <id> [--url http://127.0.0.1:8766] [--out <folder>] [--name before]
//                  [--tours first|off] [--only cuts,clips] [--sizes 1440x900,1100x700] [--narrow off|log]
//                  [--compare <name>]
// --tours off (the default) marks every first-visit tour as seen; "first" shows what a new user sees.
// --narrow off skips the pass with the side panel at its narrowest (240px, every row and fold open); "log" lists its rows.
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
const TOURS = ["import", "sync", "drops", "cuts", "motion", "colour", "clips", "export"];

const p = (step) => `/p/${project}/${step}`;
let screens = [
  ["home", "/"],
  ["settings", "/settings"],
  ["import", p("import")],
  ["sync", p("sync")],
  ["drops", p("drops")],
  ["cuts", p("cuts")],
  ["motion", p("motion")],
  ["color", p("colour")],
  ["clips", p("clips")],
  ["export", p("export")],
];
// the first clip, open (when the project has one)
try {
  const pj = await (await fetch(`${url}/api/projects/${project}`)).json();
  // a whole event has three steps
  if (pj.event) screens = [...screens.slice(0, 4), ["sets", p("sets")]];
  if (pj.clips?.[0]) screens.push(["clip-open", p(`clips/${pj.clips[0].id}`)]);
} catch {
  throw new Error(`No engine at ${url}. Start one: .claude/skills/see-the-app/scratch.sh start "<project folder>"`);
}
if (args.only) screens = screens.filter(([n]) => args.only.split(",").includes(n));

fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const problems = [];
let narrowed = 0;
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
    // Color: every camera is in sight beside the picture, or the column says how many are below
    const hidden = await page.evaluate(() => {
      const box = document.querySelector(".stage-cams");
      if (!box || box.dataset.tier === "overflow") return 0;
      const { top, bottom } = box.getBoundingClientRect();
      return [...box.querySelectorAll(".stage-cam")].filter((t) => t.getBoundingClientRect().bottom > bottom + 1 || t.getBoundingClientRect().top < top - 1).length;
    });
    if (hidden) problems.push(`${w}x${h} ${screen}: ${hidden} camera(s) past the edge of their column`);
    await page.screenshot({ path: path.join(out, `${screen}-${w}x${h}.png`) });
  }
  await context.close();
}

// the side panel dragged to its narrowest (240px): each summary row opened in turn (one is open at a time) with every
// fold in it open, then each row that opens something:
// nothing in it may run past its edge or be cut. No pictures; what it finds goes in the same list
const NARROW = 240;
const past = () => {
  const panel = document.querySelector(".side-panel");
  if (!panel) return [];
  const right = panel.getBoundingClientRect().right;
  return [...panel.querySelectorAll("*")]
    .filter((el) => {
      const box = el.getBoundingClientRect();
      if (box.width < 9 || box.height < 9 || el.closest(".sr-only, svg")) return false;
      const cut = el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible";
      return cut || (box.right > right - 8 && el.matches("button, input, label, span, p, [role=slider]") && !el.matches(".ui-row-hit, .ui-sum-hit"));
    })
    .map((el) => (el.textContent || el.getAttribute("aria-label") || el.className).trim());
};
for (const [screen, route] of args.narrow === "off" ? [] : screens.filter(([n]) => ["drops", "cuts", "motion", "color", "clip-open"].includes(n))) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 }, colorScheme: "dark" });
  await context.addInitScript(
    ([ids, sideW]) => {
      ids.forEach((id) => localStorage.setItem(`boothsync:tour:${id}`, "1"));
      localStorage.setItem("boothsync:layout:all", JSON.stringify({ sideW, videoH: null, sideCollapsed: false, videoCollapsed: false, side: "right", preset: "custom" }));
    },
    [TOURS, NARROW],
  );
  const page = await context.newPage();
  const open = async () => {
    await page.goto(url + route, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".side-panel", { timeout: 15000 });
    // Drops has no rows while drops need an answer; Export can take a while to load
    if (screen !== "drops") await page.waitForSelector(".side-panel .ui-sum", { timeout: 60000 });
    await page.waitForTimeout(1200);
    await unfold();
  };
  const unfold = async () => {
    for (let k = 0; k < 12; k++) {
      const fold = page.locator('.side-panel [aria-expanded="false"]:not([aria-haspopup]):not(:disabled):not(.ui-sum-hit):visible').first();
      if (!(await fold.count())) break;
      await fold.click();
    }
    await page.waitForTimeout(150);
  };
  const look = async (where) => {
    const found = [...new Set(await page.evaluate(past))].slice(0, 8);
    if (found.length) problems.push(`${NARROW}px panel, ${screen}${where}: past its edge: ${found.map((t) => JSON.stringify(t.slice(0, 40))).join(", ")}`);
  };
  try {
    await open();
  } catch (e) {
    problems.push(`${NARROW}px panel, ${screen}: it never opened: ${String(e).split("\n")[0]}`); // the rest are still worth a look
    await context.close();
    continue;
  }
  const w = await page.evaluate(() => Math.round(document.querySelector(".side-panel").getBoundingClientRect().width));
  if (w !== NARROW) problems.push(`${screen}: the panel is ${w}px, not ${NARROW}`);
  await look("");
  // by name, not by number: opening a clip's Cuts puts more rows in the list, and closing it takes them out
  const seen = new Set();
  for (;;) {
    const next = await page.evaluate((done) => {
      const name = (row) => row.querySelector(".ui-sum-title").textContent.trim();
      for (const hit of document.querySelectorAll(".side-panel .ui-sum-hit:not(:disabled)")) {
        if (!hit.offsetParent) continue;
        const row = hit.closest(".ui-sum");
        const outer = row.parentElement.closest(".ui-sum");
        const label = outer ? `${name(outer)} > ${name(row)}` : name(row);
        if (done.includes(label)) continue;
        if (hit.getAttribute("aria-expanded") !== "true") hit.click();
        return label;
      }
      return null;
    }, [...seen]);
    if (!next) break;
    seen.add(next);
    await unfold();
    await look(` > ${next}`);
    if (args.narrow === "log") console.log(screen, next);
    narrowed++;
  }
  const rows = await page.locator(".side-panel .ui-row-hit").count();
  for (let k = 0; k < rows; k++) {
    if (k) await open();
    const row = page.locator(".side-panel .ui-row-hit").nth(k);
    if (!(await row.count()) || (await row.isDisabled())) continue;
    // it may stand inside a closed summary row
    await row.evaluate((el) => {
      const closed = el.closest(".ui-sum:not([data-open])");
      if (closed) closed.querySelector(".ui-sum-hit").click();
    });
    const label = ((await row.textContent()) || "").trim().slice(0, 30);
    await row.click();
    await unfold();
    await look(` > ${label}`);
    if (args.narrow === "log") console.log(screen, label);
    narrowed++;
  }
  narrowed++;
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
if (narrowed) console.log(`${narrowed} panels checked at ${NARROW}px`);
console.log(problems.length ? `Worth a look:\n- ${problems.join("\n- ")}` : "No console errors, blank videos or cut-off labels found.");

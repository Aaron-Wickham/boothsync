// Measures how smooth the workspace dividers are: drags each one and reports frame times.
//   node drag-probe.mjs --project <id> [--url http://127.0.0.1:8766] [--size 1440x900] [--step cuts]
import { chromium } from "playwright";
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1] ?? ""]] : acc), []));
const url = args.url || "http://127.0.0.1:8766";
const [w, h] = (args.size || "1440x900").split("x").map(Number);
const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: "dark" });
await ctx.addInitScript(() => ["import", "sync", "drops", "cuts", "motion", "export", "clips"].forEach((id) => localStorage.setItem(`boothsync:tour:${id}`, "1")));
const page = await ctx.newPage();
await page.goto(`${url}/p/${args.project}/${args.step || "cuts"}`, { waitUntil: "domcontentloaded" });
await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(1500);
async function drag(sel, dx, dy) {
  const el = page.locator(sel).first();
  if (!(await el.count())) return console.log(sel, "not found");
  const b = await el.boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.evaluate(() => { window.__f = []; let last = performance.now(); window.__run = true; const tick = (t) => { window.__f.push(t - last); last = t; if (window.__run) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 60; i++) { await page.mouse.move(x + (dx * i) / 60, y + (dy * i) / 60); await page.waitForTimeout(16); }
  for (let i = 59; i >= 0; i--) { await page.mouse.move(x + (dx * i) / 60, y + (dy * i) / 60); await page.waitForTimeout(16); }
  await page.mouse.up();
  const f = await page.evaluate(() => { window.__run = false; return window.__f.slice(2); });
  f.sort((a, b) => a - b);
  const pct = (q) => f[Math.min(f.length - 1, Math.floor(f.length * q))].toFixed(1);
  console.log(`${sel}: frames ${f.length}, median ${pct(0.5)} ms, p95 ${pct(0.95)} ms, worst ${f[f.length - 1].toFixed(1)} ms, over 34 ms: ${f.filter((x) => x > 34).length}`);
}
await drag(".tl-work > .ws-divider-v", -150, 0);
await drag(".ws-divider-h", 0, -120);
const scroll = await page.evaluate(() => ({ page: document.documentElement.scrollHeight, view: innerHeight }));
console.log("page height", scroll.page, "window", scroll.view);
await browser.close();

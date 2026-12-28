// node scripts/write-licences.js [--check | --refresh]        (npm run licences)
// Writes both licence pages, the website's (site/licences.html) and the app's (About › Licences,
// src/about/licences.html), from what BoothSync actually ships:
//   - engine/uv.lock: every Python library the engine depends on to run (not the test or build tools);
//   - ui/package-lock.json: the libraries built into the screens (not the build tools);
//   - desktop/package-lock.json: Electron;
//   - scripts/licences/native.json, kept by hand: what ships that no lock file names (FFmpeg and how it is
//     built, the LGPL libraries inside the audio wheels, Python, OpenSSL, Chromium, LLVM, the model
//     weights, the font), and the libraries the frozen engine leaves out.
// Each library's licence and copyright holders are recorded in scripts/licences/python.json and npm.json,
// read from the installed packages by `--refresh` (it needs engine/.venv and the node_modules; it adds
// what is new and drops what is gone; fix an entry by hand and it stays). Licence texts: scripts/licences/texts.
// Without flags: write the pages (part of `npm run dist` and `npm run pack`). A library with no recorded
// licence stops it: run `--refresh`, check the new entry, commit it.
// --check: write nothing; exit 1 when a page on disk isn't what would be written (test/release-licences.test.js).
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const DESKTOP = path.join(__dirname, "..");
const REPO = path.join(DESKTOP, "..");
const DATA = path.join(__dirname, "licences");
const PAGES = { site: path.join(REPO, "site", "licences.html"), app: path.join(DESKTOP, "src", "about", "licences.html") };
const ISSUES = "https://github.com/Aaron-Wickham/boothsync-releases/issues";

const read = (...p) => fs.readFileSync(path.join(...p), "utf8");
const readJson = (...p) => JSON.parse(read(...p));
const norm = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---- what ships ------------------------------------------------------------------------------------------

/** uv.lock's packages: Map name → { name, version, deps: [{ name, extras }], optional: { extra: [deps] } }. */
function parseUvLock(text) {
  const packages = new Map();
  for (const block of text.split(/^\[\[package\]\]$/m).slice(1)) {
    const pkg = { name: "", version: "", deps: [], optional: {} };
    let list = null; // the array being read
    let table = ""; // the [package.x] table being read
    for (const line of block.split("\n")) {
      const head = /^\[(package\.[\w.-]+)\]$/.exec(line);
      if (head) {
        table = head[1];
        list = null;
        continue;
      }
      if (list) {
        if (line.startsWith("]")) list = null;
        else {
          const name = /\bname = "([^"]+)"/.exec(line);
          const extras = /\bextra = \[([^\]]*)\]/.exec(line);
          if (name) list.push({ name: norm(name[1]), extras: extras ? [...extras[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [] });
        }
        continue;
      }
      const open = /^([\w-]+) = \[$/.exec(line);
      if (open) {
        if (!table && open[1] === "dependencies") list = pkg.deps;
        else if (table === "package.optional-dependencies") list = pkg.optional[open[1]] = [];
        else list = []; // dev groups, wheels, metadata: read past
        continue;
      }
      if (!table) {
        const kv = /^(name|version) = "([^"]*)"$/.exec(line);
        if (kv) pkg[kv[1]] = kv[1] === "name" ? norm(kv[2]) : kv[2];
      }
    }
    if (pkg.name) packages.set(pkg.name, pkg);
  }
  return packages;
}

/** The Python libraries the engine needs to run: everything `root` depends on, however far down. */
function shippedPython(packages, root = "boothsync") {
  const seen = new Map();
  const queue = [...(packages.get(root) || { deps: [] }).deps];
  while (queue.length) {
    const { name, extras } = queue.shift();
    const pkg = packages.get(name);
    if (!pkg) continue;
    const key = `${name}[${extras.join(",")}]`;
    if (seen.has(key)) continue;
    seen.set(key, pkg);
    queue.push(...pkg.deps, ...extras.flatMap((e) => pkg.optional[e] || []));
  }
  const out = new Map([...seen.values()].map((p) => [p.name, { name: p.name, version: p.version }]));
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The libraries built into the screens: package-lock.json's packages that aren't build or test tools. */
function shippedNpm(lock) {
  return Object.entries(lock.packages || {})
    .filter(([key, p]) => key && !p.dev && !p.devOptional)
    .map(([key, p]) => ({ name: key.replace(/^.*node_modules\//, ""), version: p.version, licence: p.license || "" }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** FFmpeg as scripts/build-ffmpeg.sh builds it: its version and the configure flags that decide its licence. */
function ffmpegBuild(script) {
  const version = (/^VERSION=(\S+)$/m.exec(script) || [])[1] || "";
  const configure = (/\.\/configure \\\n([\s\S]*?)\nmake /.exec(script) || [])[1] || "";
  const flags = [...configure.matchAll(/--[a-z][\w-]*(?:=(?:"[^"]*"|\S+))?/g)]
    .map((m) => m[0])
    .filter((f) => !/^--(prefix|pkg-config|extra-cflags|extra-ldflags)=/.test(f));
  const dav1d = (/^DAV1D_VERSION=(\S+)$/m.exec(script) || [])[1] || "";
  return { version, flags, dav1d };
}

/** Everything the pages list, from the lock files and the hand-kept table. Throws on a library with no licence on record. */
function collect(repo = REPO) {
  const native = readJson(DATA, "native.json");
  const leftOut = new Set((native.leftOut || []).map((x) => norm(x.name)));
  const py = readJson(DATA, "python.json");
  const js = readJson(DATA, "npm.json");
  const desktopLock = readJson(repo, "desktop", "package-lock.json");
  const versions = {
    ffmpeg: ffmpegBuild(read(repo, "desktop", "scripts", "build-ffmpeg.sh")),
    electron: ((desktopLock.packages || {})["node_modules/electron"] || {}).version || "",
    python: (/^requires-python = "==?([\d.]+?)(?:\.\*)?"$/m.exec(read(repo, "engine", "uv.lock")) || [])[1] || "",
  };
  versions.dav1d = versions.ffmpeg.dav1d;
  const pythonAll = shippedPython(parseUvLock(read(repo, "engine", "uv.lock")));
  const python = pythonAll.filter((p) => !leftOut.has(p.name));
  const npm = shippedNpm(readJson(repo, "ui", "package-lock.json"));
  const missing = [];
  const withInfo = (list, info, kind) => list.map((p) => {
    const i = info[p.name];
    if (!i || !i.licence) missing.push(`${kind} ${p.name}`);
    return { ...p, licence: (i && i.licence) || p.licence || "", holders: (i && i.holders) || [], home: (i && i.home) || "" };
  });
  const model = { native, versions, python: withInfo(python, py, "python"), npm: withInfo(npm, js, "npm"), pythonAll };
  if (missing.length) throw new Error(`No licence on record for: ${missing.join(", ")}. Run: node scripts/write-licences.js --refresh`);
  const version = (v) => String(v || "").replace(/\{(\w+)(?:\.(\w+))?\}/g, (_, a, b) => {
    if (a === "pkg") return (pythonAll.find((p) => p.name === norm(b)) || {}).version || "";
    return versions[a] && typeof versions[a] === "object" ? versions[a].version : versions[a] || "";
  });
  model.parts = native.parts.map((p) => ({ ...p, name: version(p.name).trim(), note: version(p.note || "") }));
  model.texts = licenceTexts(model);
  return model;
}

/** The licence texts to print: every text in scripts/licences/texts that something listed is under. */
function licenceTexts(model) {
  const have = fs.readdirSync(path.join(DATA, "texts")).filter((f) => f.endsWith(".txt")).map((f) => f.slice(0, -4));
  const used = new Set();
  const ids = (expr) => String(expr).split(/\s+(?:AND|OR|WITH)\s+|[()]/).map((s) => s.trim().replace(/-(or-later|only)$/, "")).filter(Boolean);
  for (const item of [...model.parts, ...model.python, ...model.npm]) for (const id of ids(item.licence)) used.add(id);
  const titles = model.native.textTitles || {};
  return have.filter((id) => used.has(id)).sort().map((id) => ({ id, title: titles[id] || id, text: read(DATA, "texts", `${id}.txt`).trimEnd() }));
}

// ---- the pages -------------------------------------------------------------------------------------------

/** One row: what, licence, who or a note. `links`: the website links out; the app's page only names the address. */
function row(what, licence, who, links) {
  const linked = links ? who : who.replace(/<a href="[^"]*">([^<]*)<\/a>/g, "$1");
  return `    <li><span class="what">${esc(what)}</span><span class="lic">${esc(licence)}</span><span class="who">${linked}</span></li>`;
}

const link = (url, text) => `<a href="${esc(url)}">${esc(text || url.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</a>`;

function body(model, links) {
  const { versions, native } = model;
  const out = [];
  out.push("  <h1>Licenses</h1>");
  out.push(`  <p class="lede">${esc(native.lede)}</p>`);
  out.push("  <h2>In the app</h2>");
  out.push('  <ul class="parts">');
  for (const p of model.parts) {
    let note = esc(p.note);
    if (p.flags === "ffmpeg") note += ` Built with: <code>${esc(versions.ffmpeg.flags.join(" "))}</code>.`;
    if (p.source) note += ` Source: ${link(p.source.replace("{ffmpeg}", versions.ffmpeg.version).replaceAll("{dav1d}", versions.dav1d))}`;
    out.push(row(p.name, p.licence, note, links));
  }
  out.push("  </ul>");
  out.push(`  <h2 id="source-offer">${esc(native.offer.title)}</h2>`);
  for (const para of native.offer.text) out.push(`  <p>${esc(para).replace("{issues}", links ? link(ISSUES) : esc(ISSUES.replace(/^https:\/\//, "")))}</p>`);
  out.push("  <h2>Analysis models</h2>");
  out.push('  <ul class="parts">');
  for (const m of native.models) out.push(row(m.name, m.licence, esc(m.note) + (m.source ? ` Source: ${link(m.source)}` : ""), links));
  out.push("  </ul>");
  const libs = (title, intro, list, url) => {
    out.push(`  <h2>${esc(title)}</h2>`);
    out.push(`  <p>${esc(intro)}</p>`);
    out.push('  <ul class="parts">');
    for (const p of list) {
      const who = [p.holders.map(esc).join("; "), link(p.home || url(p.name))].filter(Boolean).join(" · ");
      out.push(row(`${p.name} ${p.version}`, p.licence, who, links));
    }
    out.push("  </ul>");
  };
  libs("Python libraries", native.pythonIntro, model.python, (n) => `https://pypi.org/project/${n}/`);
  libs("JavaScript libraries", native.npmIntro, model.npm, (n) => `https://www.npmjs.com/package/${n}`);
  if ((native.leftOut || []).length) {
    out.push(`  <p>${esc(native.leftOutIntro)} ${native.leftOut.map((x) => `${esc(x.name)} (${esc(x.licence)})`).join(", ")}.</p>`);
  }
  out.push("  <h2>License texts</h2>");
  out.push(`  <p>${esc(native.textsIntro)}</p>`);
  for (const t of model.texts) out.push(`  <details><summary>${esc(t.title)}</summary><pre>${esc(t.text)}</pre></details>`);
  return out.join("\n");
}

const GENERATED = "<!-- Written by desktop/scripts/write-licences.js from the lock files and scripts/licences: change those, not this file. -->";

function render(model, page) {
  if (page === "site") {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'">
<meta name="referrer" content="no-referrer">
<title>Licenses · BoothSync</title>
<link rel="canonical" href="https://aaron-wickham.github.io/boothsync-releases/licences.html">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="site.css">
${GENERATED}
</head>
<body>
<header class="wrap top">
  <a class="brand" href="./" aria-label="BoothSync, download page">
    <svg width="25.56" height="24" viewBox="31.74 37.63 192.51 180.74" aria-hidden="true"><g fill="currentColor"><path d="M73.22,96.26 L105.29,96.26 A11.78,11.78 0 0 0 105.29,72.7 L73.22,72.7 A11.78,11.78 0 0 0 73.22,96.26 Z"/><path d="M167.75,96.26 L200.7,96.26 A11.78,11.78 0 0 0 200.7,72.7 L167.75,72.7 A11.78,11.78 0 0 0 167.75,96.26 Z"/><path d="M55.3,139.78 L96.77,139.78 A11.78,11.78 0 0 0 96.77,116.22 L55.3,116.22 A11.78,11.78 0 0 0 55.3,139.78 Z"/><path d="M159.23,139.78 L200.7,139.78 A11.78,11.78 0 0 0 200.7,116.22 L159.23,116.22 A11.78,11.78 0 0 0 159.23,139.78 Z"/><path d="M78.34,183.3 L88.25,183.3 A11.78,11.78 0 0 0 88.25,159.74 L78.34,159.74 A11.78,11.78 0 0 0 78.34,183.3 Z"/><path d="M150.71,183.3 L200.7,183.3 A11.78,11.78 0 0 0 200.7,159.74 L150.71,159.74 A11.78,11.78 0 0 0 150.71,183.3 Z"/><path d="M135.55,54.79 L107.39,198.66 A6.66,6.66 0 0 0 120.45,201.21 L148.61,57.34 A6.66,6.66 0 0 0 135.55,54.79 Z"/></g></svg>
    <span>BoothSync</span>
  </a>
</header>
<main class="wrap licences">
${body(model, true)}
</main>
</body>
</html>
`;
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; font-src 'self'">
<title>Licenses</title>
<link rel="stylesheet" href="about.css">
${GENERATED}
</head>
<body class="licences">
<div class="bar"></div>
<main>
${body(model, false)}
</main>
</body>
</html>
`;
}

// ---- --refresh: read licences and copyright holders from the installed packages ------------------------------

const HOLDER = /^[\s*#/-]*(?:copyright\b|\(c\)|©)/i;

/** The copyright lines of a licence file: who to credit. At most four, each cut at 160 characters. */
function holdersIn(text) {
  const out = [];
  for (const raw of String(text).split("\n")) {
    if (!HOLDER.test(raw)) continue;
    const line = raw
      .replace(/^[\s*#/-]+/, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // [name](address) → name
      .replace(/\s*<[^>\s]*[@:][^>\s]*>/g, "") // <mail> and <address>
      .replace(/\s+/g, " ")
      .replace(/\s*All rights reserved\.?$/i, "")
      .replace(/[,;]$/, "")
      .trim();
    // a licence's own sentences and headers are not holders: "Copyright notice and this permission
    // notice …", the Apache licence's clause "(c) You must retain …", the FSF's line atop the (L)GPL
    if (/^copyright (notice|holders?|owner|and|law|license|statement|\(c\) <|\[yyyy\])/i.test(line)) continue;
    if (/^\(c\) you must/i.test(line) || /Free Software Foundation, Inc\.?$/.test(line) || line.length < 14) continue;
    if (!out.includes(line)) out.push(line.slice(0, 160));
    if (out.length === 4) break;
  }
  return out;
}

const licenceFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [])
  .filter((e) => e.isFile() && /^(licen[sc]e|copying|notice)/i.test(e.name))
  .map((e) => path.join(dir, e.name));

const CLASSIFIERS = { "MIT License": "MIT", "BSD License": "BSD-3-Clause", "Apache Software License": "Apache-2.0", "ISC License (ISCL)": "ISC", "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0" };

function refresh() {
  const site = path.join(REPO, "engine", ".venv", "lib");
  const sp = fs.existsSync(site) ? path.join(site, fs.readdirSync(site).find((d) => d.startsWith("python")) || "", "site-packages") : "";
  if (!sp || !fs.existsSync(sp)) throw new Error("No engine/.venv: run scripts/setup.sh first.");
  const dists = new Map();
  for (const d of fs.readdirSync(sp).filter((d) => d.endsWith(".dist-info"))) {
    const meta = read(sp, d, "METADATA");
    const name = (/^Name: (.+)$/m.exec(meta) || [])[1];
    if (name) dists.set(norm(name), { dir: path.join(sp, d), meta: meta.split(/\n\n/)[0] });
  }
  const pyFile = path.join(DATA, "python.json");
  const py = fs.existsSync(pyFile) ? readJson(pyFile) : {};
  const shipped = shippedPython(parseUvLock(read(REPO, "engine", "uv.lock")));
  for (const { name } of shipped) {
    if (py[name]) continue;
    const dist = dists.get(name);
    if (!dist) throw new Error(`${name} is in uv.lock but not in engine/.venv: run "uv sync" in engine/.`);
    const field = (k) => (new RegExp(`^${k}: (.+)$`, "m").exec(dist.meta) || [])[1] || "";
    const classifier = [...dist.meta.matchAll(/^Classifier: License :: (?:OSI Approved :: )?(.+)$/gm)].map((m) => CLASSIFIERS[m[1]] || m[1])[0] || "";
    const stated = field("License");
    const licence = field("License-Expression") || (stated && stated.length < 40 ? stated : "") || classifier;
    const files = [...licenceFiles(path.join(dist.dir, "licenses")), ...licenceFiles(dist.dir)];
    const home = field("Home-page") || (/^Project-URL: (?:Homepage|Home|Source|Repository|Source Code|homepage|repository), (\S+)$/m.exec(dist.meta) || [])[1] || "";
    py[name] = { licence, holders: holdersIn(files.map((f) => fs.readFileSync(f, "utf8")).join("\n")), home };
    console.log(`python ${name}: ${licence || "NO LICENCE FOUND: fill it in by hand"}`);
  }
  for (const name of Object.keys(py)) if (!shipped.some((p) => p.name === name)) delete py[name];
  fs.writeFileSync(pyFile, JSON.stringify(Object.fromEntries(Object.entries(py).sort(([a], [b]) => a.localeCompare(b))), null, 2) + "\n");

  const jsFile = path.join(DATA, "npm.json");
  const js = fs.existsSync(jsFile) ? readJson(jsFile) : {};
  const npm = shippedNpm(readJson(REPO, "ui", "package-lock.json"));
  for (const { name, licence } of npm) {
    if (js[name]) continue;
    const dir = path.join(REPO, "ui", "node_modules", name);
    if (!fs.existsSync(dir)) throw new Error(`${name} is in ui/package-lock.json but not installed: run "npm ci" in ui/.`);
    const pkg = readJson(dir, "package.json");
    const repoUrl = typeof pkg.repository === "string" ? pkg.repository : (pkg.repository || {}).url || "";
    const home = pkg.homepage || repoUrl.replace(/^git\+/, "").replace(/\.git$/, "");
    js[name] = { licence: pkg.license || licence, holders: holdersIn(licenceFiles(dir).map((f) => fs.readFileSync(f, "utf8")).join("\n")), home: /^https:/.test(home) ? home : "" };
    console.log(`npm ${name}: ${js[name].licence}`);
  }
  for (const name of Object.keys(js)) if (!npm.some((p) => p.name === name)) delete js[name];
  fs.writeFileSync(jsFile, JSON.stringify(Object.fromEntries(Object.entries(js).sort(([a], [b]) => a.localeCompare(b))), null, 2) + "\n");
}

function main() {
  const arg = process.argv[2] || "";
  if (arg === "--refresh") refresh();
  const model = collect();
  let stale = 0;
  for (const [page, file] of Object.entries(PAGES)) {
    const html = render(model, page);
    const now = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (arg === "--check") {
      if (now !== html) {
        stale++;
        console.error(`${path.relative(REPO, file)} is out of date: run "npm run licences" in desktop/`);
      }
    } else if (now !== html) {
      fs.writeFileSync(file, html);
      console.log(`wrote ${path.relative(REPO, file)}`);
    }
  }
  if (arg !== "--check") console.log(`licences: ${model.parts.length} parts, ${model.python.length} Python and ${model.npm.length} JavaScript libraries, ${model.texts.length} licence texts`);
  if (stale) process.exit(1);
}

if (require.main === module) main();
module.exports = { PAGES, collect, ffmpegBuild, holdersIn, parseUvLock, render, shippedNpm, shippedPython };

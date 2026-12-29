// node --test test/  (npm test): the licence pages (scripts/write-licences.js). They fail when something
// BoothSync ships is missing from a page: a library added to a lock file, a new Electron or FFmpeg, a page
// edited by hand or not written again. The fix is `npm run licences` (with `-- --refresh` for a new library).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PAGES, collect, ffmpegBuild, holdersIn, parseUvLock, render, shippedNpm, shippedPython } = require("../scripts/write-licences.js");

const REPO = path.join(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), "utf8");
const pages = Object.fromEntries(Object.entries(PAGES).map(([k, f]) => [k, fs.readFileSync(f, "utf8")]));
const what = (name) => `<span class="what">${name}</span>`;

const LOCK = `version = 1

[[package]]
name = "boothsync"
version = "0.1.0"
source = { editable = "." }
dependencies = [
    { name = "uvicorn", extra = ["standard"] },
    { name = "Torch_Audio" },
]

[package.dev-dependencies]
dev = [
    { name = "pytest" },
]

[package.metadata]
requires-dist = [
    { name = "ghost" },
]

[[package]]
name = "uvicorn"
version = "0.30.0"
dependencies = [
    { name = "h11" },
]

[package.optional-dependencies]
standard = [
    { name = "uvloop", marker = "sys_platform != 'win32'" },
]

[[package]]
name = "torch-audio"
version = "2.11.0"
wheels = [
    { url = "https://example.com/name = \\"decoy\\"" },
]

[[package]]
name = "h11"
version = "0.16.0"

[[package]]
name = "uvloop"
version = "0.21.0"

[[package]]
name = "pytest"
version = "9.0.0"

[[package]]
name = "ghost"
version = "1.0.0"
`;

test("the engine's lock file: what it runs on, extras included; not its test or build tools", () => {
  const shipped = shippedPython(parseUvLock(LOCK));
  assert.deepEqual(shipped, [
    { name: "h11", version: "0.16.0" },
    { name: "torch-audio", version: "2.11.0" },
    { name: "uvicorn", version: "0.30.0" },
    { name: "uvloop", version: "0.21.0" },
  ]);
});

test("the screens' lock file: the libraries built in, not the build tools", () => {
  const lock = { packages: { "": { name: "ui" }, "node_modules/react": { version: "19.0.0", license: "MIT" }, "node_modules/vite": { version: "8.0.0", dev: true }, "node_modules/a/node_modules/b": { version: "1.0.0", license: "ISC" } } };
  assert.deepEqual(shippedNpm(lock), [{ name: "b", version: "1.0.0", licence: "ISC" }, { name: "react", version: "19.0.0", licence: "MIT" }]);
});

test("FFmpeg's version and configure flags come from the script that builds it", () => {
  const build = ffmpegBuild(read("desktop", "scripts", "build-ffmpeg.sh"));
  assert.match(build.version, /^\d+\.\d+/);
  assert.ok(build.flags.includes("--disable-autodetect") && build.flags.includes("--enable-videotoolbox"), build.flags.join(" "));
  assert.ok(!build.flags.some((f) => /gpl|nonfree|prefix/.test(f)), "no GPL or non-free flag, and no build paths");
  assert.ok(build.flags.includes("--enable-libdav1d") && !build.flags.some((f) => f.includes("pkg-config")), build.flags.join(" "));
  assert.match(build.dav1d, /^\d+\.\d+\.\d+$/);
});

test("copyright holders are read from a licence file, not the licence's own sentences", () => {
  const text = [
    "MIT License", "", "Copyright (c) 2018 Alex Example <alex@example.com>", "Copyright © 2020, [Encode OSS Ltd](https://www.encode.io/).",
    "All rights reserved.", "The above copyright notice and this permission notice shall be included", "Copyright notice: keep it.",
    "   (c) You must retain, in the Source form of any Derivative Works", " Copyright (C) 1991, 1999 Free Software Foundation, Inc.",
  ].join("\n");
  assert.deepEqual(holdersIn(text), ["Copyright (c) 2018 Alex Example", "Copyright © 2020, Encode OSS Ltd."]);
});

test("every library the engine runs on is on both pages, with its version and a licence", () => {
  const model = collect();
  const locked = shippedPython(parseUvLock(read("engine", "uv.lock")));
  assert.ok(locked.length > 40, "the lock file was read");
  const leftOut = new Set(model.native.leftOut.map((x) => x.name));
  for (const { name, version } of locked) {
    if (leftOut.has(name)) continue;
    for (const [page, html] of Object.entries(pages)) assert.ok(html.includes(what(`${name} ${version}`)), `${name} ${version} is missing from the ${page} page`);
  }
  for (const p of model.python) assert.ok(p.licence, `${p.name} has no licence`);
  for (const must of ["torch", "torchaudio", "numpy", "scipy", "scikit-learn", "numba", "llvmlite", "fastapi", "pydantic", "librosa", "demucs", "beat-this", "soundfile", "soxr"]) {
    assert.ok(model.python.some((p) => p.name === must), `${must} is listed`);
  }
});

test("every library built into the screens, and Electron and FFmpeg at their versions, are on both pages", () => {
  const npm = shippedNpm(JSON.parse(read("ui", "package-lock.json")));
  assert.ok(npm.some((p) => p.name === "react") && npm.some((p) => p.name === "lucide-react"));
  const electron = JSON.parse(read("desktop", "package-lock.json")).packages["node_modules/electron"].version;
  const ffmpeg = ffmpegBuild(read("desktop", "scripts", "build-ffmpeg.sh")).version;
  for (const [page, html] of Object.entries(pages)) {
    for (const { name, version } of npm) assert.ok(html.includes(what(`${name} ${version}`)), `${name} ${version} is missing from the ${page} page`);
    assert.ok(html.includes(what(`Electron ${electron}`)), `Electron ${electron} is missing from the ${page} page`);
    assert.ok(html.includes(what(`FFmpeg ${ffmpeg}`)), `FFmpeg ${ffmpeg} is missing from the ${page} page`);
    const { dav1d } = ffmpegBuild(read("desktop", "scripts", "build-ffmpeg.sh"));
    assert.ok(html.includes(what(`dav1d ${dav1d}`)), `dav1d ${dav1d} is missing from the ${page} page`);
  }
});

test("what no lock file names is there too: the LGPL parts with a source offer, the runtimes, the models", () => {
  for (const [page, html] of Object.entries(pages)) {
    for (const part of ["libsndfile", "LAME", "mpg123", "libsoxr", "OpenSSL 3", "Chromium", "Node.js", "LLVM", "Geist and Geist Mono"]) assert.ok(html.includes(what(part)), `${part} is missing from the ${page} page`);
    assert.match(html, /<span class="what">Python 3\.\d+<\/span>/, page);
    assert.match(html, /id="source-offer"/, page);
    assert.match(html, /we will send the source code of the exact versions in your copy/, page);
    assert.match(html, /boothsync-releases\/issues/, page);
    assert.match(html, /--disable-autodetect/, `${page}: FFmpeg's configure flags`);
    assert.match(html, /beat_this, checkpoint final0/, page);
    assert.match(html, /beat_this, checkpoint final0[\s\S]{0,200}included in BoothSync[\s\S]{0,200}weights under the MIT license/, page);
    // the stem model: not shipped, downloaded once from its author's page, what its author says of its licence (quoted)
    assert.match(html, /Demucs, model htdemucs<\/span><span class="lic">Research use, says their author<\/span>/, page);
    assert.match(html, /Demucs, model htdemucs[\s\S]{0,200}not part of BoothSync: the first analysis downloads them once/, page);
    assert.match(html, /&quot;are not covered by the MIT license, and are provided only for scientific purposes&quot; \(Demucs issue 327, 2022\)/, page);
    assert.match(html, /huggingface\.co\/adefossez\/HTDemucs/, page);
    assert.match(html, /<span class="what">demucs [^<]+<\/span><span class="lic">MIT<\/span>/, `${page}: Demucs' code keeps its MIT notice`);
    for (const text of ["GNU LESSER GENERAL PUBLIC LICENSE", "Apache License", "PYTHON SOFTWARE FOUNDATION LICENSE", "SIL OPEN FONT LICENSE", "Redistribution and use in source and binary forms"]) {
      assert.ok(html.includes(text), `${page}: the text of ${text}`);
    }
  }
});

test("every license named on the pages has its text there (the generator passes over one it has no text for)", () => {
  const model = collect();
  // LAME's is used under 2.1, as its note says; the others have no text of their own
  const without = new Set(["Public domain", "LGPL-2.0"]);
  const named = new Set([...model.parts, ...model.python, ...model.npm]
    .flatMap((p) => p.licence.split(/\s+(?:AND|OR|WITH)\s+|[(),]/))
    .map((id) => id.trim().replace(/-(or-later|only)$/, ""))
    .filter((id) => id && !without.has(id)));
  assert.ok(named.size > 10, [...named].join(", "));
  const texts = new Set(model.texts.map((t) => t.id));
  assert.deepEqual([...named].filter((id) => !texts.has(id)), []);
});

test("the engine's starter, bzip2 and FFTPACK are there, with the words their authors ask to be kept", () => {
  for (const [page, html] of Object.entries(pages)) {
    for (const part of ["PyInstaller bootloader", "bzip2", "PFFFT"]) assert.ok(html.includes(what(part)), `${part} is missing from the ${page} page`);
    assert.match(html, /unlimited permission to link or embed compiled bootloader\s+and related files into combinations with other programs/, page);
    assert.match(html, /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/, page);
    assert.match(html, /copyright \(C\) 1996-2019 Julian R Seward/, page);
    assert.match(html, /Copyright \(c\) 2004 the University Corporation for Atmospheric\s+Research/, page);
  }
});

test("the libraries the pages call left out are the ones the frozen engine leaves out", () => {
  const spec = read("engine", "packaging", "boothsync-engine.spec");
  const names = /^OTHER_UNUSED = \[([^\]]*)\]/m.exec(spec)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1)).sort();
  assert.deepEqual(collect().native.leftOut.map((x) => x.name).sort(), names);
});

test("both pages are what the generator writes now (run `npm run licences` after changing a lock file)", () => {
  const model = collect();
  for (const [page, html] of Object.entries(pages)) assert.equal(render(model, page), html, `the ${page} page is out of date`);
});

test("the app's page links nowhere (its window can't open addresses); the website's does", () => {
  assert.ok(!pages.app.includes("<a "), "no links in the app's page");
  assert.match(pages.site, /<a href="https:\/\/github\.com\/Aaron-Wickham\/boothsync-releases\/issues">/);
  assert.match(pages.app, /default-src 'none'/);
});

test("the installer ships the beat tracker's weights only: the stem model is downloaded on first use", () => {
  const script = read("desktop", "scripts", "build-models.sh");
  const weights = /^WEIGHTS=\(\n([\s\S]*?)\n\)/m.exec(script)[1];
  assert.match(weights, /torch\/hub\/checkpoints\/beat_this-final0\.ckpt/);
  assert.doesNotMatch(weights, /HTDemucs|safetensors/);
  assert.doesNotMatch(script, /ensure_demucs_model/);
  assert.match(script, /"\$dir\/hf" \|\| -e "\$dir\/htdemucs"/, "verify() refuses a build/models with the stem model in it");
  const engine = read("engine", "src", "boothsync", "analysis", "stem_model.py");
  assert.match(engine, /^REVISION = "[0-9a-f]{40}"/m);
  assert.match(engine, /^BASE_URL = f"\{PAGE\}\/resolve\/\{REVISION\}\/"/m);
});

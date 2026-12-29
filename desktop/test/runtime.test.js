// node --test test/  (npm test): the runtime pack, both sides. The app's (src/runtime.js): the manifest is
// checked, the download is streamed and hashed (a fake fetch, no network), a damaged one is refused, it is
// unpacked into runtime/<key>/ (real tar, temp folders), reused, and older packs removed. The build's
// (scripts/runtime-pack.js): the key, the archive and engine.json, and a published manifest reused as is.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const rt = require("../src/runtime.js");
const packer = require("../scripts/runtime-pack.js");

const KEY = "0123456789abcdef";
const URL_OF = (key) => `https://github.com/Aaron-Wickham/boothsync-releases/releases/download/runtime-${key}/boothsync-runtime-${key}.tar.gz`;
const tmp = (t, name) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `boothsync-${name}-`));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** A .tar.gz laid out like a pack (engine/boothsync-engine, models/, bin/), made with the Mac's tar. */
function makePack(t, { withEngine = true } = {}) {
  const src = tmp(t, "packsrc");
  fs.mkdirSync(path.join(src, "engine"));
  fs.mkdirSync(path.join(src, "models"));
  fs.mkdirSync(path.join(src, "bin"));
  if (withEngine) fs.writeFileSync(path.join(src, "engine", "boothsync-engine"), "#!/bin/sh\necho engine\n", { mode: 0o755 });
  fs.writeFileSync(path.join(src, "models", ".complete"), "");
  fs.writeFileSync(path.join(src, "models", "weights.bin"), crypto.randomBytes(8000)); // several chunks of download
  fs.writeFileSync(path.join(src, "bin", "ffmpeg"), "ff");
  fs.writeFileSync(path.join(src, "bin", "boothsync-color"), "color");
  const out = path.join(tmp(t, "packout"), "pack.tar.gz");
  const r = spawnSync("/usr/bin/tar", ["-czf", out, "-C", src, "engine", "models", "bin"]);
  assert.equal(r.status, 0, String(r.stderr));
  return fs.readFileSync(out);
}

/** A fetch that answers `body` in small chunks (or `status`, or throws), and counts its calls. */
function fakeFetch(body, { status = 200, fail = null, length = true } = {}) {
  const f = async (url) => {
    f.calls.push(url);
    if (fail) throw fail;
    const chunks = [];
    for (let i = 0; i < body.length; i += 1000) chunks.push(body.subarray(i, i + 1000));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (h) => (h === "content-length" && length ? String(body.length) : null) },
      body: (async function* () {
        for (const c of chunks) yield new Uint8Array(c);
      })(),
    };
  };
  f.calls = [];
  return f;
}

const manifest = (buf, key = KEY) => ({ key, url: URL_OF(key), sha256: sha(buf), size: buf.length });

test("only a pack in BoothSync's releases, with a key and a SHA-256, is accepted", () => {
  const good = { key: KEY, url: URL_OF(KEY), sha256: "a".repeat(64), size: 10 };
  assert.deepEqual(rt.checkManifest(good), good);
  for (const bad of [null, { ...good, key: "../x" }, { ...good, sha256: "abc" }, { ...good, url: "https://example.com/x.tar.gz" }, { ...good, url: URL_OF(KEY).replace("https", "http") }]) {
    assert.throws(() => rt.checkManifest(bad), (e) => e.code === "manifest");
  }
});

test("first launch: downloaded with progress, checked, unpacked into runtime/<key>/; then reused", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  const fetchImpl = fakeFetch(buf);
  const seen = [];
  const dir = await rt.ensureRuntime(manifest(buf), { root, fetchImpl, onProgress: (p) => seen.push(p) });
  assert.equal(dir, path.join(root, KEY));
  assert.ok(fs.statSync(path.join(dir, "engine", "boothsync-engine")).isFile());
  assert.equal(fs.readFileSync(path.join(dir, ".complete"), "utf8").trim(), sha(buf));
  assert.ok(rt.installed(root, KEY, sha(buf)));
  const downloads = seen.filter((p) => p.phase === "download");
  assert.ok(downloads.length >= 2);
  assert.deepEqual(downloads.at(-1), { phase: "download", received: buf.length, total: buf.length });
  assert.ok(seen.some((p) => p.phase === "unpack"));
  assert.deepEqual(fs.readdirSync(root), [KEY], "no archive or half-made folder left behind");
  // the next launch: nothing fetched
  await rt.ensureRuntime(manifest(buf), { root, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
});

test("a damaged download is refused, nothing is kept, and a try again works", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  const damaged = Buffer.from(buf);
  damaged[damaged.length - 5] ^= 0xff;
  await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl: fakeFetch(damaged) }), (e) => e.code === "damaged");
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(rt.installed(root, KEY, sha(buf)), false);
  await rt.ensureRuntime(manifest(buf), { root, fetchImpl: fakeFetch(buf) });
  assert.ok(rt.installed(root, KEY, sha(buf)));
});

test("no network, a missing release, a pack without an engine: each fails plainly, with nothing half-made", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  const offline = rt.ensureRuntime(manifest(buf), { root, fetchImpl: fakeFetch(buf, { fail: new TypeError("fetch failed") }) });
  await assert.rejects(offline, (e) => e.code === "network");
  await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl: fakeFetch(buf, { status: 404 }) }), (e) => e.code === "http" && e.status === 404);
  const empty = makePack(t, { withEngine: false });
  await assert.rejects(rt.ensureRuntime(manifest(empty), { root, fetchImpl: fakeFetch(empty) }), (e) => e.code === "unpack");
  const failing = rt.ensureRuntime(manifest(buf), { root, fetchImpl: fakeFetch(buf), extract: async () => { throw new Error("tar: Error opening archive"); } });
  await assert.rejects(failing, (e) => e.code === "unpack");
  assert.deepEqual(fs.readdirSync(root), []);
  assert.match(rt.describeFailure({ code: "network" }, { size: 640e6 }), /640 MB.*internet connection, then try again/);
  assert.match(rt.describeFailure({ code: "http", status: 404 }, {}), /answered 404/);
  assert.match(rt.describeFailure({ code: "damaged" }, {}), /damaged/);
  assert.match(rt.describeFailure({ code: "space" }, { size: 640e6 }), /about 2240 MB/);
});

test("a pack that wasn't finished (no .complete, another archive's SHA-256) is made again", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  fs.mkdirSync(path.join(root, KEY, "engine"), { recursive: true });
  fs.writeFileSync(path.join(root, KEY, "engine", "boothsync-engine"), "old");
  fs.writeFileSync(path.join(root, KEY, ".complete"), "b".repeat(64));
  const fetchImpl = fakeFetch(buf);
  await rt.ensureRuntime(manifest(buf), { root, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fs.readFileSync(path.join(root, KEY, "engine", "boothsync-engine"), "utf8"), /echo engine/);
});

test("a new key downloads its own pack; older packs and leftovers are removed, nothing else", async (t) => {
  const root = tmp(t, "root");
  for (const name of ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", ".bbbbbbbbbbbbbbbb.unpack-x1", "cccccccccccccccc.tar.gz.part", "notes.txt"]) {
    fs.mkdirSync(path.join(root, name));
  }
  assert.deepEqual(rt.pruneOld(root, "bbbbbbbbbbbbbbbb").sort(), [".bbbbbbbbbbbbbbbb.unpack-x1", "aaaaaaaaaaaaaaaa", "cccccccccccccccc.tar.gz.part"]);
  assert.deepEqual(fs.readdirSync(root).sort(), ["bbbbbbbbbbbbbbbb", "notes.txt"]);
  assert.deepEqual(rt.pruneOld(path.join(root, "none"), "x"), []);
});

test("the starting window's words", () => {
  assert.deepEqual(rt.progressText({ phase: "download", received: 120e6, total: 640e6 }), { text: "Downloading BoothSync's engine: 120 of 640 MB", fraction: 0.1875 });
  assert.deepEqual(rt.progressText({ phase: "download", received: 5e6, total: null }), { text: "Downloading BoothSync's engine: 5 MB", fraction: null });
  assert.equal(rt.progressText({ phase: "unpack" }).fraction, null);
});

/** A fetch like GitHub's: answers Range, and can stop part way or go quiet after `cut` bytes. */
function rangeFetch(body, { cut = null, quiet = false, ranges = true } = {}) {
  const f = async (_url, { headers = {}, signal } = {}) => {
    const from = ranges ? Number(/^bytes=(\d+)-$/.exec(headers.Range || "")?.[1] || 0) : 0;
    f.from.push(from);
    if (from >= body.length) return { ok: false, status: 416, headers: { get: () => null }, body: null };
    const rest = body.subarray(from);
    return {
      ok: true,
      status: from ? 206 : 200,
      headers: { get: (h) => (h === "content-length" ? String(rest.length) : null) },
      body: (async function* () {
        yield new Uint8Array(rest.subarray(0, cut ?? rest.length));
        if (cut === null) return;
        if (!quiet) throw new TypeError("terminated");
        const hold = setInterval(() => {}, 50);
        await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))).finally(() => clearInterval(hold));
      })(),
    };
  };
  f.from = [];
  return f;
}

test("a download that stops part way goes on from there, whatever the server makes of it", async (t) => {
  const buf = makePack(t);
  for (const next of [{}, { ranges: false }]) {
    const root = path.join(tmp(t, "root"), "runtime");
    await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl: rangeFetch(buf, { cut: 3000 }) }), (e) => e.code === "network");
    assert.equal(fs.statSync(path.join(root, `${KEY}.tar.gz.part`)).size, 3000);
    const again = rangeFetch(buf, next);
    const seen = [];
    await rt.ensureRuntime(manifest(buf), { root, fetchImpl: again, onProgress: (p) => p.phase === "download" && seen.push(p) });
    assert.deepEqual(again.from, [next.ranges === false ? 0 : 3000]);
    assert.deepEqual(seen.at(-1), { phase: "download", received: buf.length, total: buf.length });
    assert.deepEqual(fs.readdirSync(root), [KEY]);
  }
});

test("a part that can't be gone on from is dropped: too long, or damaged", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  fs.mkdirSync(root, { recursive: true });
  const part = path.join(root, `${KEY}.tar.gz.part`);
  fs.writeFileSync(part, Buffer.concat([buf, buf]));
  const f = rangeFetch(buf);
  await rt.ensureRuntime(manifest(buf), { root, fetchImpl: f });
  assert.deepEqual(f.from, [buf.length * 2, 0]);
  rt.forget(root, KEY); // the pack didn't start: the user asks for it again
  assert.equal(rt.installed(root, KEY, sha(buf)), false);
  fs.writeFileSync(part, Buffer.alloc(2000));
  await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl: rangeFetch(buf) }), (e) => e.code === "damaged");
  assert.deepEqual(fs.readdirSync(root), []);
});

test("a download that goes quiet is given up on; what came is kept", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl: rangeFetch(buf, { cut: 1000, quiet: true }), stallMs: 100 }), (e) => e.code === "network" && /nothing came/.test(e.message));
  assert.equal(fs.statSync(path.join(root, `${KEY}.tar.gz.part`)).size, 1000);
  await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl: () => new Promise((r) => setTimeout(r, 1000)), stallMs: 50 }), (e) => e.code === "network");
});

test("a disk without the room is said before anything is downloaded", async (t) => {
  const buf = makePack(t);
  const root = path.join(tmp(t, "root"), "runtime");
  const fetchImpl = fakeFetch(buf);
  await assert.rejects(rt.ensureRuntime(manifest(buf), { root, fetchImpl, freeBytes: () => buf.length * 2 }), (e) => e.code === "space");
  assert.equal(fetchImpl.calls.length, 0);
  await rt.ensureRuntime(manifest(buf), { root, fetchImpl, freeBytes: () => null }); // a disk that can't be asked
});

// ---- the build side --------------------------------------------------------------------------------------

test("the key: the libraries, what the code imports of them, the models and the tools; not the code itself", () => {
  const revs = "1111\n2222\n3333\n";
  const imports = "numpy\ntorch\n";
  const k = packer.packKey(revs, "5555\n6666\n", imports);
  assert.match(k, /^[0-9a-f]{16}$/);
  assert.equal(packer.packKey(revs, "5555\n6666\n", imports), k, "the same inputs, the same key");
  assert.notEqual(packer.packKey("1111\n2222\n9999\n", "5555\n6666\n", imports), k, "another lock file is a new key");
  assert.notEqual(packer.packKey(revs, "5555\n7777\n", imports), k, "new weights or ffmpeg too");
  assert.notEqual(packer.packKey(revs, "5555\n6666\n", imports + "yaml\n"), k, "a library the frozen engine may not hold too");
  assert.ok(!packer.ENGINE_INPUTS.includes("engine/src"));
  assert.equal(packer.assetUrl(k), URL_OF(k));
  assert.doesNotThrow(() => rt.checkManifest(packer.manifestFor({ key: k, sha256: "c".repeat(64), size: 1 })));
});

test("what the code imports: modules from elsewhere, wherever they are asked for, none of its own", (t) => {
  const dir = tmp(t, "src");
  fs.mkdirSync(path.join(dir, "boothsync"));
  fs.writeFileSync(path.join(dir, "boothsync", "a.py"), "import os.path, numpy as np\nfrom boothsync import b\nfrom . import c\ndef f():\n    from scipy import (\n        signal,\n    )\n");
  assert.equal(packer.importsOf([dir]), "numpy\nos.path\nscipy\nscipy.signal\n");
});

test("a small installer has the engine's code in the app", () => {
  const { extraResources } = require("../electron-builder.runtime.js");
  const code = extraResources.find((r) => r.to === "code");
  assert.equal(code.from, "../engine/src");
  assert.ok(code.filter.includes("!**/__pycache__/**"));
  assert.ok(!extraResources.some((r) => ["engine", "bin", "models"].includes(r.to)));
  assert.ok(!require("../electron-builder.bundled.js").extraResources.some((r) => r.to === "code"));
});

function fakeBuild(t) {
  const build = tmp(t, "build");
  for (const [f, body] of [["engine/boothsync-engine", "#!/bin/sh\n"], ["models/.complete", ""], ["bin/ffmpeg", "ff"], ["bin/boothsync-color", "color"]]) {
    fs.mkdirSync(path.dirname(path.join(build, f)), { recursive: true });
    fs.writeFileSync(path.join(build, f), body);
  }
  return build;
}

test("pack: one archive of engine, models and bin, its manifest, and engine.json for the small installer", async (t) => {
  const build = fakeBuild(t);
  const { manifest: m, archive, reused } = packer.pack({ build, key: KEY });
  assert.equal(reused, false);
  assert.equal(m.sha256, sha(fs.readFileSync(archive)));
  assert.equal(m.size, fs.statSync(archive).size);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(build, "engine.json"), "utf8")), { mode: "runtime", runtime: m });
  // what the app unpacks is what was packed
  const root = tmp(t, "root");
  const buf = fs.readFileSync(archive);
  const dir = await rt.ensureRuntime(m, { root, fetchImpl: fakeFetch(buf) });
  assert.ok(fs.existsSync(path.join(dir, "bin", "ffmpeg")));
  // built again with the same key: the same archive, not a new one with another hash
  const again = packer.pack({ build, key: KEY });
  assert.equal(again.reused, true);
  assert.equal(again.manifest.sha256, m.sha256);
});

test("pack: a published manifest is used as it is, with no archive made; missing parts stop the build", (t) => {
  const build = tmp(t, "build");
  const published = packer.manifestFor({ key: KEY, sha256: "d".repeat(64), size: 640e6 });
  fs.mkdirSync(path.join(build, "runtime", KEY), { recursive: true });
  fs.writeFileSync(path.join(build, "runtime", KEY, "runtime.json"), JSON.stringify(published));
  const r = packer.pack({ build, key: KEY });
  assert.deepEqual(r, { manifest: published, archive: null, reused: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(build, "engine.json"), "utf8")).runtime, published);
  assert.throws(() => packer.pack({ build: tmp(t, "empty"), key: KEY }), /build\/engine\/boothsync-engine is missing/);
  assert.throws(() => packer.pack({ build, key: "nope" }), /not a runtime key/);
});

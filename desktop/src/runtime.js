// The runtime pack: BoothSync's engine (frozen Python and libraries), its ffmpeg and the analysis models as
// one archive of their own, downloaded once instead of inside every installer.
//
// A small installer (`npm run dist:runtime`) ships the app and its screens only. Its engine.json says which
// pack it runs on: {mode: "runtime", runtime: {key, url, sha256, size}}, written at build time
// (scripts/runtime-pack.js). The key names the engine's committed code, lock file, models and ffmpeg
// (the same inputs scripts/build-engine.sh reuses a freeze for), so an update whose engine didn't change
// finds its pack already here and downloads nothing. On first launch, or when the key changed:
//
//   download (progress in the starting window) -> SHA-256 must be the one the build wrote -> unpack into
//   a folder of its own -> rename to runtime/<key>/ -> mark it complete -> remove older packs.
//
// Nothing is run from a pack that isn't complete and whole. No Electron in here (test/runtime.test.js):
// main.js passes in the fetch, the folder (~/Library/Application Support/BoothSync/runtime) and the progress.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { releasesUrl } = require("./rules");

const KEY = /^[0-9a-f]{16,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMPLETE = ".complete";
const ENGINE = path.join("engine", "boothsync-engine");

class RuntimeError extends Error {
  /** @param {"manifest"|"network"|"http"|"damaged"|"space"|"unpack"} code */
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

/** The pack engine.json names, checked: a key, an https download in BoothSync's releases, its SHA-256. */
function checkManifest(m) {
  if (!m || typeof m !== "object") throw new RuntimeError("manifest", "engine.json names no runtime pack");
  if (typeof m.key !== "string" || !KEY.test(m.key)) throw new RuntimeError("manifest", "the runtime pack's key isn't valid");
  if (typeof m.sha256 !== "string" || !SHA256.test(m.sha256)) throw new RuntimeError("manifest", "the runtime pack's SHA-256 isn't valid");
  if (!releasesUrl(m.url)) throw new RuntimeError("manifest", "the runtime pack isn't in BoothSync's releases");
  const size = Number.isFinite(m.size) && m.size > 0 ? m.size : null;
  return { key: m.key, url: m.url, sha256: m.sha256, size };
}

const runtimeDir = (root, key) => path.join(root, key);

/** Is the pack for `key` here, whole, from the archive with `sha256`? */
function installed(root, key, sha256) {
  const dir = runtimeDir(root, key);
  try {
    return fs.readFileSync(path.join(dir, COMPLETE), "utf8").trim() === sha256 && fs.statSync(path.join(dir, ENGINE)).isFile();
  } catch {
    return false;
  }
}

/**
 * Stream `url` into `dest`, hashing as it comes; the file is there only when its SHA-256 is `sha256`.
 * onProgress({received, total}) as it goes (total: the server's length, else `size`, else null).
 */
async function download(url, dest, { fetchImpl, sha256, size = null, onProgress = () => {} }) {
  let res;
  try {
    res = await fetchImpl(url, { redirect: "follow", cache: "no-store" });
  } catch (err) {
    throw new RuntimeError("network", `couldn't reach ${new URL(url).host}: ${err.message || err}`);
  }
  if (!res.ok || !res.body) throw new RuntimeError("http", `the download answered ${res.status}`, { status: res.status });
  const total = Number(res.headers?.get?.("content-length")) || size || null;
  const part = `${dest}.part`;
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(part);
  let received = 0;
  try {
    const failed = new Promise((_, reject) => out.once("error", reject));
    failed.catch(() => {});
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      hash.update(buf);
      received += buf.length;
      if (!out.write(buf)) await Promise.race([once(out, "drain"), failed]);
      onProgress({ received, total });
    }
    out.end();
    await Promise.race([once(out, "finish"), failed]);
  } catch (err) {
    out.destroy();
    fs.rmSync(part, { force: true });
    if (err.code === "ENOSPC") throw new RuntimeError("space", "the disk is full", { size });
    if (err instanceof RuntimeError) throw err;
    throw new RuntimeError("network", `the download stopped: ${err.message || err}`);
  }
  const got = hash.digest("hex");
  if (got !== sha256) {
    fs.rmSync(part, { force: true });
    throw new RuntimeError("damaged", `the download's SHA-256 is ${got}, not ${sha256}`);
  }
  fs.renameSync(part, dest);
  return dest;
}

/** The Mac's own tar (bsdtar: a .tar.gz, never above the folder it's given). */
function systemExtract(archive, into) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/tar", ["-xzf", archive, "-C", into], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `tar exited ${code}`))));
  });
}

/** Unpack `archive` into a folder of its own beside the final one, check it, then put it in place. */
async function unpack(archive, root, key, sha256, extract = systemExtract) {
  const dir = runtimeDir(root, key);
  const tmp = fs.mkdtempSync(path.join(root, `.${key}.unpack-`));
  try {
    await extract(archive, tmp);
    if (!fs.statSync(path.join(tmp, ENGINE), { throwIfNoEntry: false })?.isFile()) throw new Error("no engine inside");
    fs.writeFileSync(path.join(tmp, COMPLETE), sha256 + "\n");
    fs.rmSync(dir, { recursive: true, force: true }); // an earlier try that didn't finish
    fs.renameSync(tmp, dir);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (err.code === "ENOSPC" || /no space/i.test(String(err.message))) throw new RuntimeError("space", "the disk is full");
    throw new RuntimeError("unpack", `couldn't unpack the engine: ${err.message || err}`);
  }
  return dir;
}

/**
 * The folder of the pack engine.json names: already here, or downloaded, checked and unpacked now.
 * @param {object} manifest  engine.json's `runtime`
 * @param {object} o
 * @param {string} o.root           where packs live (one folder per key)
 * @param {Function} o.fetchImpl    fetch (Electron's net.fetch in the app)
 * @param {Function} [o.extract]    (archive, folder) => Promise; the Mac's tar by default
 * @param {Function} [o.onProgress] ({phase: "download"|"unpack", received?, total?})
 */
async function ensureRuntime(manifest, { root, fetchImpl, extract, onProgress = () => {} }) {
  const m = checkManifest(manifest);
  if (installed(root, m.key, m.sha256)) return runtimeDir(root, m.key);
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch (err) {
    throw new RuntimeError(err.code === "ENOSPC" ? "space" : "unpack", `couldn't make ${root}: ${err.message}`);
  }
  const archive = path.join(root, `${m.key}.tar.gz`);
  try {
    await download(m.url, archive, { fetchImpl, sha256: m.sha256, size: m.size, onProgress: (p) => onProgress({ phase: "download", ...p }) });
    onProgress({ phase: "unpack" });
    return await unpack(archive, root, m.key, m.sha256, extract);
  } finally {
    fs.rmSync(archive, { force: true }); // unpacked or not, the archive itself is never kept (1 GB)
  }
}

/** Remove every pack but `keep` (and leftovers of unfinished tries): one engine at a time on disk. */
function pruneOld(root, keep) {
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const gone = [];
  for (const name of names) {
    if (name === keep) continue;
    if (!KEY.test(name) && !/^\.[0-9a-f]+\.unpack-/.test(name) && !/^[0-9a-f]+\.tar\.gz(\.part)?$/.test(name)) continue;
    try {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      gone.push(name);
    } catch {
      /* tried again next launch */
    }
  }
  return gone;
}

const mb = (n) => `${Math.max(1, Math.round(n / 1e6))} MB`;

/** "Downloading BoothSync's engine: 120 of 640 MB" (and the fraction for the bar), for the starting window. */
function progressText(p) {
  if (p.phase === "unpack") return { text: "Unpacking BoothSync's engine…", fraction: null };
  if (p.total) {
    const of = Math.max(1, Math.round(p.total / 1e6));
    return { text: `Downloading BoothSync's engine: ${Math.min(of, Math.round(p.received / 1e6))} of ${of} MB`, fraction: Math.min(1, p.received / p.total) };
  }
  return { text: `Downloading BoothSync's engine: ${mb(p.received || 0)}`, fraction: null };
}

/** What went wrong, in plain words, for the Try Again dialog. */
function describeFailure(err, manifest) {
  const size = manifest?.size ? ` (${mb(manifest.size)})` : "";
  switch (err?.code) {
    case "network":
      return `BoothSync downloads its engine${size} the first time it opens, and after some updates. It couldn't: check your internet connection, then try again.`;
    case "http":
      return `BoothSync's engine${size} couldn't be downloaded (the server answered ${err.status}). Try again later, or download BoothSync again from its website.`;
    case "damaged":
      return "BoothSync's engine arrived damaged, so it wasn't used. Try again.";
    case "space":
      return `Your Mac is out of space for BoothSync's engine${manifest?.size ? `: it needs about ${mb(manifest.size * 2.5)}` : ""}. Free some space, then try again.`;
    case "manifest":
      return "This copy of BoothSync doesn't say which engine it needs. Download BoothSync again from its website.";
    default:
      return `BoothSync's engine couldn't be set up: ${err?.message || err}. Try again.`;
  }
}

module.exports = { RuntimeError, checkManifest, runtimeDir, installed, download, unpack, ensureRuntime, pruneOld, progressText, describeFailure, systemExtract };

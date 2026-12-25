// Waiting on the demo engine before the website's images are taken (scripts/capture-site.js). A fresh
// engine re-analyses the demo set whenever BoothSync's analysis changed (a newer ANALYSIS_VERSION), and
// while it does, the stored analysis is read-only: PATCH /analysis/overrides answers 409. So the capture
// first waits until GET /analysis reports a current, finished analysis, and a 409 met anyway (the engine
// started a re-run in between) is waited out and tried again. No browser here: node --test runs it.
"use strict";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True when an analysis view (GET /api/projects/<id>/analysis) is current and finished. */
function analysisReady(view) {
  return !!view && view.status === "ready" && view.current !== false;
}

/**
 * Poll `getView()` until the analysis is ready. Says how it's going every `reportMs`; throws when the
 * analysis failed or `timeoutMs` passed. Returns the ready view.
 */
async function waitForAnalysis(getView, { timeoutMs = 10 * 60_000, pollMs = 5000, reportMs = 30_000, log = console.log, wait = sleep, now = Date.now } = {}) {
  const start = now();
  let lastReport = -Infinity;
  for (;;) {
    let view = null;
    let err = null;
    try {
      view = await getView();
    } catch (e) {
      err = e; // the engine still starting, or a 503 while analysis.json is written: asked again
    }
    if (analysisReady(view)) {
      if (lastReport > -Infinity) log(`analysis ready after ${Math.round((now() - start) / 1000)} s`);
      return view;
    }
    if (view && view.status === "failed") {
      throw new Error(`the demo set's analysis failed: ${view.code || view.detail || "no detail"}`);
    }
    const waited = now() - start;
    if (waited >= timeoutMs) {
      const what = view ? `${view.status}${view.current === false ? ", not current" : ""}` : `no answer (${err && err.message})`;
      throw new Error(`the demo set's analysis wasn't ready after ${Math.round(timeoutMs / 1000)} s (${what})`);
    }
    if (waited - lastReport >= reportMs) {
      const pct = view && typeof view.progress === "number" ? ` ${Math.round(view.progress * 100)}%` : "";
      const msg = view && view.message ? ` (${view.message})` : "";
      log(`waiting for the demo set's analysis: ${view ? view.status : "no answer"}${pct}${msg}, ${Math.round(waited / 1000)} s so far`);
      lastReport = waited;
    }
    await wait(pollMs);
  }
}

/** True for the errors capture-site.js's page code rejects with on a 409 ("409 <url>", maybe prefixed by Electron). */
const is409 = (e) => /(?:^|\W)409 https?:/.test(String((e && e.message) || e));

/**
 * Run `step()`; when it fails with a 409 (the analysis went read-only under it), `waitReady()` and try
 * again, at most `tries` times in all. Any other failure, or the last 409, is thrown.
 */
async function retryOn409(step, waitReady, { tries = 3, log = console.log } = {}) {
  for (let n = 1; ; n++) {
    try {
      return await step();
    } catch (e) {
      if (!is409(e) || n >= tries) throw e;
      log(`${e.message}: the analysis is being redone; waiting, then trying again (${n} of ${tries - 1})`);
      await waitReady();
    }
  }
}

/**
 * What of a project (GET /api/projects/<id>) can't be read: "the music", or a camera's or room sound's
 * name per recording that is offline. The website's images are only taken from a set that is all there:
 * an offline one fills every screen with "Files missing" and the folder it was in.
 */
function offlineIn(project) {
  const out = [];
  const p = project || {};
  if (p.master_offline || (p.master_audio && p.master_audio.offline)) out.push("the music");
  for (const group of [p.cameras || [], p.room_sounds || []]) {
    for (const g of group) {
      const n = (g.recordings || []).filter((r) => r && r.offline).length;
      if (n) out.push(`${g.label || g.name || "a camera"} (${n} recording${n === 1 ? "" : "s"})`);
    }
  }
  return out;
}

/**
 * Poll `getJobs()` (GET /api/projects/<id>/jobs) until nothing is queued or running: opening a project
 * can start background work (cameras lined up closer, people found again), and its progress would sit
 * in the top bar of every image. Throws after `timeoutMs`.
 */
async function waitForJobs(getJobs, { timeoutMs = 15 * 60_000, pollMs = 3000, quietMs = 4000, log = console.log, wait = sleep, now = Date.now } = {}) {
  const start = now();
  let quietSince = null;
  let said = false;
  for (;;) {
    let live = 0;
    try {
      const jobs = await getJobs();
      live = (Array.isArray(jobs) ? jobs : []).filter((j) => j && (j.status === "queued" || j.status === "running")).length;
    } catch {
      live = 1; // no answer counts as busy
    }
    if (live === 0) {
      quietSince ??= now();
      if (now() - quietSince >= quietMs) return; // quiet for a while: one job can queue the next
    } else {
      quietSince = null;
      if (!said) log(`waiting for the demo set's background work (${live} job${live === 1 ? "" : "s"})`);
      said = true;
    }
    if (now() - start >= timeoutMs) throw new Error(`the demo set's background work wasn't done after ${Math.round(timeoutMs / 1000)} s`);
    await wait(pollMs);
  }
}

module.exports = { analysisReady, waitForAnalysis, retryOn409, is409, offlineIn, waitForJobs };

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

module.exports = { analysisReady, waitForAnalysis, retryOn409, is409 };

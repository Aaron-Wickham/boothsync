/** What every browser test starts from: the real engine on a scratch home, the made-up set, and a page that is watched. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import type { AnalysisData, ExportView, Job, Project } from "../src/api/types";

export const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE = path.resolve(UI, "../engine");
export const PYTHON = path.join(ENGINE, ".venv/bin/python");
const REAL_PORT = 8765;

/** What is true about the made-up set (make_set.py). */
export interface MadeSet {
  music: string;
  seconds: number;
  fps: number;
  bpm: number;
  choruses: number[];
  cameras: { label: string; file: string; offset_s: number; seconds: number; patches: Rgb[] }[];
  grid: { cols: number; rows: number; cell: [number, number] };
}
export type Rgb = [number, number, number];

export class Studio {
  constructor(
    readonly url: string,
    readonly home: string,
    readonly set: MadeSet,
    private readonly log: string,
  ) {}

  async ask<T>(route: string, method = "GET", body?: unknown): Promise<T> {
    const r = await fetch(`${this.url}/api${route}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    if (!r.ok) throw new Error(`${method} ${route}: ${r.status} ${await r.text()}`);
    return (await r.json()) as T;
  }

  project = (id: string) => this.ask<Project>(`/projects/${id}`);
  analysis = (id: string) => this.ask<AnalysisData>(`/projects/${id}/analysis`);
  exportView = (id: string) => this.ask<ExportView>(`/projects/${id}/export`);

  /** Every camera is in with its preview and its place in the music, the music is analyzed, and nothing is left to do. */
  async settled(id: string): Promise<Project> {
    const recordings = (p: Project) => p.cameras.flatMap((c) => c.recordings);
    await expect
      .poll(
        async () => {
          const jobs = await this.ask<Job[]>(`/projects/${id}/jobs`);
          const failed = jobs.filter((j) => j.status === "failed" || j.status === "cancelled");
          if (failed.length) return `failed: ${failed.map((j) => `${j.kind} ${JSON.stringify(j.error)}`).join(", ")}`;
          const p = await this.project(id);
          const recs = recordings(p);
          if (recs.length < this.set.cameras.length) return "importing";
          if (recs.some((r) => !r.proxy_path)) return "making previews";
          if (recs.some((r) => (p.sync[r.id]?.status ?? "pending") === "pending")) return "syncing";
          if (!jobs.some((j) => j.kind === "analyze" && j.status === "done")) return "analyzing";
          return jobs.some((j) => j.status === "queued" || j.status === "running") ? "finishing" : "ready";
        },
        // a job that failed stays failed: said at once, not after the whole wait
        { message: "the set is imported, synced and analyzed", timeout: 180_000, intervals: [500] },
      )
      .toMatch(/^(ready$|failed)/);
    const p = await this.project(id);
    const failed = (await this.ask<Job[]>(`/projects/${id}/jobs`)).filter((j) => j.status === "failed" || j.status === "cancelled");
    expect(failed.map((j) => `${j.kind}: ${JSON.stringify(j.error)}`), "no job failed").toEqual([]);
    return p;
  }

  /** The set in a project with cuts, made through the API: for the tests that are not about how it got there. */
  async make(name: string): Promise<string> {
    const { id } = await this.ask<Project>("/projects", "POST", { name });
    await this.ask(`/projects/${id}/master`, "PUT", { path: this.set.music });
    for (const c of this.set.cameras) {
      const cam = await this.ask<{ id: string }>(`/projects/${id}/cameras`, "POST", { label: c.label });
      await this.ask(`/projects/${id}/cameras/${cam.id}/files`, "POST", { paths: [c.file] });
    }
    await this.settled(id);
    await this.ask(`/projects/${id}/edit/generate`, "POST", {});
    return id;
  }

  /** What is true about the made-up event: the night the sets of NIGHT_SETS were played on. */
  get night(): MadeSet & { sets: { name: string; start: number; end: number }[] } {
    return { ...this.set, ...JSON.parse(fs.readFileSync(path.join(path.dirname(this.set.music), "night", "set.json"), "utf8")) };
  }

  /** The made-up event in a project, in time with its music: for the tests that are not about how it got there. */
  async makeEvent(name: string): Promise<string> {
    const { id } = await this.ask<Project>("/projects", "POST", { name });
    await this.ask(`/projects/${id}/master`, "PUT", { path: this.night.music });
    await this.ask(`/projects/${id}/event`, "PUT", { sure: true });
    const cameras = new Map<string, string[]>();
    for (const c of this.night.cameras) cameras.set(c.label, [...(cameras.get(c.label) ?? []), c.file]);
    for (const [label, paths] of cameras) {
      const cam = await this.ask<{ id: string }>(`/projects/${id}/cameras`, "POST", { label });
      await this.ask(`/projects/${id}/cameras/${cam.id}/files`, "POST", { paths });
    }
    await expect
      .poll(
        async () => {
          const p = await this.project(id);
          const recs = p.cameras.flatMap((c) => c.recordings);
          const jobs = await this.ask<Job[]>(`/projects/${id}/jobs`);
          if (jobs.some((j) => j.status === "failed")) return `failed: ${JSON.stringify(jobs.filter((j) => j.status === "failed"))}`;
          return recs.length === this.night.cameras.length && recs.every((r) => r.proxy_path && p.sync[r.id]?.status === "ok") && !jobs.some((j) => j.status === "queued" || j.status === "running") ? "ready" : "working";
        },
        { message: "the event is imported and synced", timeout: 180_000, intervals: [500] },
      )
      .toMatch(/^(ready$|failed)/);
    expect((await this.ask<Job[]>(`/projects/${id}/jobs`)).filter((j) => j.status === "failed")).toEqual([]);
    return id;
  }

  /** What went wrong in the engine's own log. */
  complaints(): string[] {
    return fs.readFileSync(this.log, "utf8").split("\n").filter((l) => /^Traceback| ERROR |^ERROR/.test(l));
  }
}

async function freePort(): Promise<number> {
  const port = await new Promise<number>((done, fail) => {
    const s = net.createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const at = (s.address() as net.AddressInfo).port;
      s.close(() => done(at));
    });
  });
  return port === REAL_PORT ? freePort() : port;
}

/** An engine of its own, stopped by what this gives back. `models`: a folder of analysis models to work with, in place of what is known about the set. */
export async function startEngine(name: string, models?: string): Promise<{ studio: Studio; stop: () => Promise<void> }> {
  const scratch = process.env.E2E_SCRATCH!;
  const facts = path.join(scratch, "set", "set.json");
  const home = path.join(scratch, name);
  const log = path.join(scratch, `${name}.log`);
  fs.mkdirSync(home, { recursive: true });
  if (models) fs.cpSync(models, path.join(home, "models"), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  const port = await freePort();
  const out = fs.openSync(log, "w");
  const engine = spawn(PYTHON, [path.join(UI, "e2e/engine.py"), ...(models ? [] : [facts])], {
    cwd: ENGINE,
    stdio: ["ignore", out, out],
    detached: true, // a group of its own, so what it started (ffmpeg) goes with it
    env: {
      ...process.env,
      HOME: home, // whatever looks for ~/.boothsync finds the scratch home
      BOOTHSYNC_HOME: home,
      BOOTHSYNC_PORT: String(port),
      BOOTHSYNC_UI_DIST: path.join(scratch, "dist"),
      BOOTHSYNC_REKORDBOX: path.join(home, "no-rekordbox"),
      BOOTHSYNC_AUTO_PEOPLE: "0", // nobody is in these pictures
      // nothing is fetched: a model that isn't here is an error, not 84 MB
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
    },
  });
  fs.closeSync(out);
  const gone = new Promise<void>((done) => engine.once("exit", () => done()));
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-engine.pid!, s);
    } catch {
      // gone already
    }
  };
  const bye = () => signal("SIGKILL");
  process.once("exit", bye);
  const stop = async () => {
    process.off("exit", bye);
    signal("SIGTERM");
    const late = setTimeout(bye, 15_000);
    await gone;
    clearTimeout(late);
    bye(); // and any it left behind
  };
  const url = `http://127.0.0.1:${port}`;
  try {
    await expect
      .poll(async () => (engine.exitCode !== null ? "stopped" : fetch(`${url}/api/health`).then((r) => (r.ok ? "up" : "starting"), () => "starting")), { message: "the engine starts", timeout: 90_000 })
      .not.toBe("starting");
    expect(engine.exitCode, `the engine stopped:\n${fs.readFileSync(log, "utf8").slice(-3000)}`).toBeNull();
  } catch (e) {
    await stop();
    throw e;
  }
  return { studio: new Studio(url, home, JSON.parse(fs.readFileSync(facts, "utf8")) as MadeSet, log), stop };
}

/** What a page did wrong while it was open. */
function watch(page: Page): string[] {
  const wrong: string[] = [];
  page.on("console", (m) => m.type() === "error" && wrong.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => wrong.push(`error: ${e.message}`));
  page.on("response", (r) => r.status() >= 400 && wrong.push(`${r.status()}: ${r.request().method()} ${r.url()}`));
  page.on("requestfailed", (r) => {
    // the page letting go of a video it no longer shows, or of an answer it no longer needs
    if (r.failure()?.errorText !== "net::ERR_ABORTED") wrong.push(`${r.failure()?.errorText}: ${r.method()} ${r.url()}`);
  });
  return wrong;
}

const TOURS = ["import", "sync", "drops", "cuts", "motion", "colour", "export", "clips"];

export const test = base.extend<{ page: Page }, { studio: Studio; ready: string }>({
  studio: [
    async ({}, use, info) => {
      const { studio, stop } = await startEngine(`home-${info.workerIndex}`);
      await use(studio);
      await stop();
    },
    { scope: "worker", timeout: 120_000 },
  ],
  /** The id of a project with the set in it, cut. */
  ready: [async ({ studio }, use) => use(await studio.make("Ready made")), { scope: "worker", timeout: 240_000 }],
  /** Watched: a console error, a request that failed or an error in the engine's log fails the test. The first-visit tours are marked as seen. */
  page: async ({ page, studio }, use) => {
    const wrong = watch(page);
    const before = studio.complaints().length;
    await page.addInitScript((ids) => ids.forEach((id) => localStorage.setItem(`boothsync:tour:${id}`, "1")), TOURS);
    await use(page);
    expect(wrong, "no console errors and no failed requests").toEqual([]);
    expect(studio.complaints().slice(before), "no errors in the engine's log").toEqual([]);
  },
});
export { expect };

/** Go to a step by the app's own bar. */
export async function goTo(page: Page, step: string): Promise<void> {
  const link = page.getByRole("navigation", { name: "Project steps" }).getByRole("link", { name: new RegExp(`^${step}\\b`) });
  await link.click();
  await expect(link).toHaveAttribute("aria-current", /.+/);
}

/** Press the ruler at `t` seconds of the set, with Snap off (an event's Sets step has none): it would land on the beat. Answers where the playhead went (a pixel is about a fifth of a second). */
export async function seek(page: Page, t: number): Promise<number> {
  const ruler = page.getByRole("slider", { name: "Playhead" });
  const snap = page.getByRole("button", { name: "Snap", exact: true });
  await expect(ruler).toBeVisible();
  if (!page.url().endsWith("/sets")) await expect(snap).toBeEnabled();
  if ((await snap.count()) && (await snap.getAttribute("aria-pressed")) === "true") await snap.click();
  const box = (await ruler.boundingBox())!;
  const value = async (a: string) => Number(await ruler.getAttribute(`aria-${a}`));
  const [from, to] = [await value("valuemin"), await value("valuemax")];
  await page.mouse.click(box.x + ((t - from) / (to - from)) * box.width, box.y + box.height / 2);
  await expect.poll(async () => Math.abs((await value("valuenow")) - t), { message: `the playhead is at ${t} s` }).toBeLessThan(Math.max(0.2, (to - from) / box.width));
  return value("valuenow");
}

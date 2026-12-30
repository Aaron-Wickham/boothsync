import { execFileSync } from "node:child_process";
import type { Job, RenderResult } from "../src/api/types";
import { expect, goTo, test } from "./studio";

const NAME = "Browser test set";

test("a set goes from its files to a saved video", async ({ page, studio }) => {
  const { set } = studio;
  let id = "";

  await test.step("a new project", async () => {
    await page.goto(studio.url);
    // the first launch has its own way in; with a project there it is the plain button
    await page.getByRole("button", { name: /^(Start an empty project instead|New project)/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByLabel("Name").fill(NAME);
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.waitForURL(/\/p\/[^/]+\/import$/);
    id = /\/p\/([^/]+)/.exec(page.url())![1];
    await expect(page.getByRole("heading", { name: "Import", level: 1 })).toBeVisible();
  });

  await test.step("the music and the cameras", async () => {
    const music = page.getByRole("region", { name: "Music" });
    await music.getByLabel("Path to the music").fill(set.music);
    await music.getByRole("button", { name: "Add", exact: true }).click();
    await expect(music.getByText("music.wav", { exact: true })).toBeVisible();
    for (const [i, cam] of set.cameras.entries()) {
      await page.getByRole("button", { name: "Add camera" }).last().click();
      const card = page.getByRole("region", { name: `Cam ${i + 1}`, exact: true });
      await card.getByLabel(`Path for Cam ${i + 1}`).fill(cam.file);
      await card.getByRole("button", { name: "Add", exact: true }).click();
      await expect(page.getByRole("region", { name: cam.label, exact: true })).toBeVisible(); // named after its folder
    }
  });

  await test.step("every camera is where it was filmed, within a frame", async () => {
    const p = await studio.settled(id);
    for (const cam of set.cameras) {
      const recs = p.cameras.find((c) => c.label === cam.label)!.recordings;
      expect(recs, cam.label).toHaveLength(1);
      const sync = p.sync[recs[0].id]!;
      expect(sync.status, cam.label).toBe("ok");
      // where it is at its start and at its end, so a clock that was read wrong is seen too
      for (const t of [0, cam.seconds])
        expect(Math.abs(sync.offset_s + sync.nudge_s + t * sync.drift_ppm * 1e-6 - cam.offset_s), `${cam.label}, ${t} s into it`).toBeLessThan(1 / set.fps);
    }
    await goTo(page, "Sync");
    for (const cam of set.cameras) await expect(page.getByRole("main").getByText(cam.label).first()).toBeVisible();
  });

  await test.step("Drops: the choruses", async () => {
    await goTo(page, "Drops");
    const panel = page.getByRole("region", { name: "Drops" });
    await expect(panel.getByText(`0 of ${set.choruses.length} checked`)).toBeVisible();
    const drops = (await studio.analysis(id)).drops.filter((d) => d.visible).map((d) => d.t);
    expect(drops).toHaveLength(set.choruses.length);
    drops.forEach((t, i) => expect(Math.abs(t - set.choruses[i]), `chorus ${i + 1}`).toBeLessThan(0.05));
  });

  await test.step("Cuts: the set is cut", async () => {
    await goTo(page, "Cuts");
    // the app cuts the set by itself the first time Cuts is opened
    const lane = page.getByRole("group", { name: "Cuts", exact: true });
    await expect.poll(() => lane.getByRole("button", { name: /^Cut \d+, / }).count(), { message: "there are cuts" }).toBeGreaterThan(10);
    for (const cam of set.cameras) await expect(lane.getByRole("button", { name: new RegExp(`^Cut \\d+, ${cam.label}`) }).first()).toBeVisible();
  });

  await test.step("Motion and Color", async () => {
    await goTo(page, "Motion");
    await expect(page.getByRole("radiogroup", { name: "Motion", exact: true })).toBeVisible();
    await goTo(page, "Color");
    await expect(page.getByRole("radiogroup", { name: "What to grade" })).toBeVisible();
  });

  await test.step("Export: ten seconds are saved with picture and sound", async () => {
    await goTo(page, "Export");
    // Export first opens once the cameras' colors are compared, frame by frame: long on a busy Mac
    await page.getByRole("region", { name: "Full video settings" }).getByRole("button", { name: "All settings" }).click({ timeout: 120_000 });
    await expect(page.getByAltText(/^The video at/).first()).toBeVisible();
    const started = page.waitForResponse((r) => r.url().endsWith("/export/video/test") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Test 10 seconds" }).click();
    const job = (await (await started).json()) as Job;
    const now = async () => (await studio.ask<Job[]>(`/projects/${id}/jobs`)).find((j) => j.id === job.id)!;
    await expect.poll(async () => (await now()).status, { message: "the ten seconds are saved", timeout: 120_000 }).toMatch(/done|failed|cancelled/);
    expect((await now()).error, "saving the ten seconds").toBeNull();
    await expect(page.getByRole("status").filter({ hasText: /Saved .*test\.mp4/ })).toBeVisible();
    const { path } = await studio.ask<RenderResult>(`/projects/${id}/export/render/${job.id}`);
    expect(path.startsWith(studio.home), `${path} is in the scratch home`).toBe(true);

    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], { encoding: "utf8" })) as {
      streams: { codec_type: string; width?: number; height?: number; nb_frames?: string; duration?: string }[];
    };
    const video = probe.streams.find((s) => s.codec_type === "video")!;
    const audio = probe.streams.find((s) => s.codec_type === "audio")!;
    expect([video?.width, video?.height]).toEqual([1920, 1080]);
    expect(Number(video.nb_frames)).toBe(10 * set.fps);
    expect(Number(audio?.duration)).toBeGreaterThan(9.9);
    // the sound is the music, not silence
    const heard = execFileSync("ffmpeg", ["-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "-"], { maxBuffer: 1 << 26 });
    const samples = new Float32Array(heard.buffer.slice(heard.byteOffset, heard.byteOffset + heard.byteLength));
    expect(Math.sqrt(samples.reduce((a, x) => a + x * x, 0) / samples.length), "how loud it is").toBeGreaterThan(0.01);
  });
});

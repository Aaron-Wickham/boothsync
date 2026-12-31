import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { Camera, EditView, Job, Project, RenderResult } from "../src/api/types";
import type { Rgb } from "./studio";
import { expect, goTo, test, type Studio } from "./studio";

// a camera that films all the way round, each quarter in a color of its own: a wrong direction is a wrong color
const QUARTERS = { blue: [0, 0, 1], red: [1, 0, 0], yellow: [1, 1, 0], cyan: [0, 1, 1] } as const;
type Color = keyof typeof QUARTERS;
const [AHEAD, RIGHT, BEHIND]: Color[] = ["blue", "red", "yellow"];

/** Behind (split over the seam), left, ahead, right; heard as `sound` was. */
function film(sound: string, out: string): string {
  const [w, h, q] = [1920, 960, 480];
  const boxes = [["yellow", 0, q / 2], ["cyan", q / 2, q], ["blue", q * 1.5, q], ["red", q * 2.5, q], ["yellow", q * 3.5, q / 2]] as const;
  const draw = boxes.map(([c, x, n]) => `drawbox=x=${x}:y=0:w=${n}:h=${h}:c=${c}:t=fill`).join(",");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:s=${w}x${h}:r=30`, "-i", sound, "-map", "0:v", "-map", "1:a", "-vf", draw,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest", out]);
  return out;
}
const nearest = (px: Rgb): Color => {
  const off = (c: Color) => QUARTERS[c].reduce<number>((s, v, i) => s + Math.abs(v - px[i]), 0);
  return (Object.keys(QUARTERS) as Color[]).reduce((a, b) => (off(b) < off(a) ? b : a));
};
/** The color in the middle of the picture an element shows. */
async function middle(page: Page, selector: string): Promise<Color | null> {
  const px = await page.evaluate((s) => {
    const from = document.querySelector<HTMLCanvasElement>(s);
    if (!from?.width) return null;
    const c = new OffscreenCanvas(1, 1).getContext("2d")!;
    c.drawImage(from, from.width / 2 - 4, from.height / 2 - 4, 8, 8, 0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => x / 255);
  }, selector);
  return px && nearest(px as Rgb);
}
const idle = (studio: Studio, id: string) =>
  expect
    .poll(async () => {
      const jobs = await studio.ask<Job[]>(`/projects/${id}/jobs`);
      const failed = jobs.filter((j) => j.status === "failed");
      return failed.length ? `failed: ${JSON.stringify(failed.map((j) => j.error))}` : jobs.some((j) => j.status === "queued" || j.status === "running") ? "working" : "idle";
    }, { timeout: 180_000, intervals: [500] })
    .toMatch(/^(idle|failed)/);

test("a 360 camera is aimed as two angles, and the saved video shows them", async ({ page, studio }, info) => {
  const { set } = studio;
  const { id } = await studio.ask<Project>("/projects", "POST", { name: "All the way round" });
  const angles = async () => (await studio.project(id)).cameras.filter((c) => c.angle_of || c.source || c.label === "Room") as Camera[];

  await test.step("its files, taken as 360", async () => {
    await studio.ask(`/projects/${id}/master`, "PUT", { path: set.music });
    const file = film(set.cameras[0].file, path.join(info.outputDir.replace(/[^/]+$/, ""), "room360.mp4"));
    const cam = await studio.ask<Camera>(`/projects/${id}/cameras`, "POST", { label: "Room" });
    await studio.ask(`/projects/${id}/cameras/${cam.id}/files`, "POST", { paths: [file] });
    await expect.poll(async () => (await studio.project(id)).cameras[0].recordings.length).toBe(1);
    await page.goto(`${studio.url}/p/${id}/import`);
    const card = page.getByRole("region", { name: "Room", exact: true });
    await expect(card).toBeVisible();
    // four plain colors: too little in the picture to tell that it goes all the way round
    if (!(await studio.project(id)).cameras[0].recordings[0].media[0].sphere) {
      await card.getByRole("button", { name: "Details for Room" }).click();
      await card.getByRole("switch", { name: "360 camera" }).click();
    }
    await expect(card.getByText("360", { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Aim Room" })).toBeVisible();
    await idle(studio, id);
  });

  await test.step("a second angle, aimed by hand", async () => {
    await page.getByRole("button", { name: "Add angle" }).click();
    await page.waitForURL(/\/import\/angles\//);
    const view = page.getByRole("group", { name: /^Room, angle 2 picture/ });
    await expect(view).toBeVisible();
    await expect.poll(() => middle(page, ".angles-video canvas"), { message: "it looks behind" }).toBe(BEHIND);
    // the strip: a quarter of the way right of the middle
    const strip = (await page.locator(".angles-stage .sphere-strip").boundingBox())!;
    await page.mouse.click(strip.x + strip.width * 0.75, strip.y + strip.height / 2);
    await expect.poll(() => middle(page, ".angles-video canvas"), { message: "it looks right" }).toBe(RIGHT);
    await expect.poll(async () => (await angles())[1].recordings[0].view?.yaw, { message: "and it is saved" }).toBeCloseTo(90, 0);
    // dragged a quarter turn back, in two pulls: ahead
    const box = (await view.boundingBox())!;
    for (let i = 0; i < 2; i++) {
      await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
    }
    await expect.poll(() => middle(page, ".angles-video canvas"), { message: "dragged, it looks ahead" }).toBe(AHEAD);
    await page.keyboard.press("Meta+z");
    await page.keyboard.press("Meta+z");
    await expect.poll(() => middle(page, ".angles-video canvas"), { message: "two undos, and it looks right again" }).toBe(RIGHT);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "Aim Room, angle 2" })).toBeVisible();
    await idle(studio, id);
  });

  await test.step("cut like two cameras, and saved", async () => {
    await studio.ask(`/projects/${id}/edit/generate`, "POST", {});
    await page.getByRole("link", { name: /^Cuts/ }).click();
    await expect(page.getByRole("button", { name: "Next: Motion" })).toBeVisible();
    const { edit } = await studio.ask<EditView>(`/projects/${id}/edit`);
    const [a, b] = await angles();
    expect(new Set(edit!.shots.map((s) => s.camera_id))).toEqual(new Set([a.id, b.id]));
    await goTo(page, "Export");
    const job = await studio.ask<Job>(`/projects/${id}/export/render`, "POST", { full_set: true });
    await idle(studio, id);
    const saved = await studio.ask<RenderResult>(`/projects/${id}/export/render/${job.id}`);
    const view = await studio.exportView(id);
    const wants: Record<string, Color> = { [a.id]: AHEAD, [b.id]: RIGHT };
    for (const cam of [a.id, b.id]) {
      const shot = edit!.shots.find((s) => s.camera_id === cam && s.end - s.start > 1)!;
      const at = (shot.start + shot.end) / 2 - view.effective!.start;
      const px = execFileSync("ffmpeg", ["-v", "error", "-ss", at.toFixed(3), "-i", saved.path, "-frames:v", "1", "-vf", "crop=iw/8:ih/8,scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"]);
      expect(nearest([px[0] / 255, px[1] / 255, px[2] / 255]), `the video at ${at.toFixed(1)} s`).toBe(wants[cam]);
    }
  });
});

import type { Page } from "@playwright/test";
import { apart, expectAlike, exported, filmedAt, moments, shown, type Moment } from "./pictures";
import { expect, goTo, seek, test, type Studio } from "./studio";

interface Drawing {
  /** each WebGL program the page linked: null when it worked, else what the browser said */
  programs: (string | null)[];
  draws: number;
}
declare global {
  interface Window {
    drawing: Drawing;
  }
}

/** Write down what the page asks of WebGL. The page's own calls go through untouched. */
const noteDrawing = (page: Page) =>
  page.addInitScript(() => {
    const drawing: Drawing = (window.drawing = { programs: [], draws: 0 });
    const gl = WebGL2RenderingContext.prototype;
    const { linkProgram, drawArrays } = gl;
    gl.linkProgram = function (program) {
      linkProgram.call(this, program);
      const shaders = (this.getAttachedShaders(program) ?? []).map((s) => this.getShaderInfoLog(s));
      drawing.programs.push(this.getProgramParameter(program, this.LINK_STATUS) ? null : [this.getProgramInfoLog(program), ...shaders].join("\n"));
    };
    gl.drawArrays = function (...how) {
      drawArrays.apply(this, how);
      if (this.getError() === this.NO_ERROR) drawing.draws++;
    };
  });

/** Open Color with every tool at rest. */
async function openColor(page: Page, studio: Studio, id: string) {
  await studio.ask(`/projects/${id}/colour/grade`, "PUT", { camera_id: null, grade: {} });
  await page.goto(`${studio.url}/p/${id}/drops`);
  await goTo(page, "Color");
  await expect(page.getByRole("radiogroup", { name: "What to grade" })).toBeVisible();
}

/** Go to a moment, and wait until its own frame is on the screen: the count along the bottom says which second it is. */
async function show(page: Page, studio: Studio, id: string, at: Omit<Moment, "filmed">): Promise<Moment> {
  const { set } = studio;
  const t = await seek(page, at.t);
  const filmed = filmedAt(set, await studio.project(id), at.camera, t);
  const count = (p: { patches: number[][] } | null) => p?.patches.slice(-set.grid.cols).map((c) => (c[1] > 0.45 ? 1 : 0)).join("");
  await expect
    .poll(async () => {
      const is = await shown(page, set.grid);
      return is && `${is.camera} ${is.drawn ? "drawn" : "not drawn"} ${count(is)}`;
    }, { message: "the moment's own frame is drawn on the canvas" })
    .toBe(`${at.camera} drawn ${count({ patches: filmed })}`);
  return { ...at, t, filmed };
}

/** Type a tool's number, and wait until the engine has it. */
async function set(page: Page, name: string, value: number) {
  const box = page.getByRole("textbox", { name: `${name}, number` });
  const saved = page.waitForResponse((r) => r.url().endsWith("/colour/grade") && r.request().method() === "PUT");
  await box.fill(String(value));
  await box.press("Enter");
  expect((await saved).ok(), `${name} is saved`).toBe(true);
}
const tool = async (page: Page, name: string) => {
  const row = page.locator(".colour-panel").getByRole("button", { name, exact: true });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
};

/** The picture once it has stopped changing: the saved grade's table has taken the place of the quick one. */
async function still(page: Page, studio: Studio, from: number[][]) {
  let last = from;
  let same = 0;
  await expect
    .poll(async () => {
      const now = (await shown(page, studio.set.grid))!.patches;
      same = apart(now, last as never).mean < 0.01 && apart(now, from as never).mean > 0.5 ? same + 1 : 0;
      last = now;
      return same;
    }, { message: "the grade is on the picture", intervals: [200] })
    .toBeGreaterThan(3);
  return (await shown(page, studio.set.grid))!;
}

test("the shaders compile and draw, and leave a picture without a grade as it was filmed", async ({ page, studio, ready }) => {
  await noteDrawing(page);
  await openColor(page, studio, ready);
  const at = await moments(studio, ready);
  expect(at.length, "a moment on at least two cameras").toBeGreaterThan(1);
  for (const m of at) {
    const { filmed } = await show(page, studio, ready, m);
    expectAlike((await shown(page, studio.set.grid))!.patches, filmed, "the canvas and what was filmed");
  }
  const plain = await page.evaluate(() => window.drawing);
  expect(plain.programs.length).toBeGreaterThan(0);
  expect(plain.programs.filter(Boolean), "every program links").toEqual([]);
  expect(plain.draws).toBeGreaterThan(0);

  // Detail has shaders of its own, made when it is first used
  const before = (await shown(page, studio.set.grid))!.patches;
  await tool(page, "Detail");
  await set(page, "Vignette", 100);
  await still(page, studio, before);
  const detail = await page.evaluate(() => window.drawing);
  expect(detail.programs.length, "Detail's programs too").toBeGreaterThan(plain.programs.length);
  expect(detail.programs.filter(Boolean), "every program links").toEqual([]);
});

test("a strong grade changes the picture, and the export's frame is the same picture", async ({ page, studio, ready }) => {
  await openColor(page, studio, ready);
  const [first] = await moments(studio, ready);
  const m = await show(page, studio, ready, first);
  const plain = (await shown(page, studio.set.grid))!.patches;
  expectAlike(plain, await exported(page, studio, ready, m.t), "without a grade, the preview and the export");

  await tool(page, "Light");
  await set(page, "Exposure", 1);
  await set(page, "Contrast", 40);
  await set(page, "Temperature", 50);
  await set(page, "Saturation", 160);
  const graded = await still(page, studio, plain);
  expect(graded.drawn).toBe(true);
  expect(apart(graded.patches, plain).mean, "how far the grade moves the picture").toBeGreaterThan(10);
  expectAlike(graded.patches, await exported(page, studio, ready, m.t), "graded, the preview and the export");
});

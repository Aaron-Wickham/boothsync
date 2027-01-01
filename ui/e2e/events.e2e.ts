import type { EditView, EventView, Job, Project } from "../src/api/types";
import { expectAlike, exported, filmedAt } from "./pictures";
import { expect, goTo, seek, test } from "./studio";

test("a whole night becomes a project for each DJ", async ({ page, studio }) => {
  const { night } = studio;
  const event = await studio.makeEvent("Warehouse 014");
  const saved = async () => (await studio.ask<EventView>(`/projects/${event}/event`)).sets;
  const panel = page.getByRole("region", { name: "Sets" });

  await test.step("the sets are marked where they start, and one is pulled over its neighbor", async () => {
    await page.goto(`${studio.url}/p/${event}/drops`);
    await expect(page).toHaveURL(/\/sets$/); // a whole night has no songs of its own
    await expect(panel.getByText("Play to where the first set starts, then press New set here.")).toBeVisible();
    // from the last to the first: each ends where the next one starts
    for (const s of [...night.sets].reverse()) {
      await seek(page, s.start);
      await page.keyboard.press("s");
      await panel.getByRole("textbox", { name: "Set name" }).fill(s.name);
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await saved()).map((x) => x.name)).toContain(s.name);
    }
    for (const [i, s] of night.sets.entries()) {
      const grip = page.getByRole("slider", { name: `${s.name}, end` });
      const ruler = (await page.getByRole("slider", { name: "Playhead" }).boundingBox())!;
      const box = (await grip.boundingBox())!;
      const [from, to] = await page.getByRole("slider", { name: "Playhead" }).evaluate((e) => [Number(e.getAttribute("aria-valuemin")), Number(e.getAttribute("aria-valuemax"))]);
      const was = (await saved())[i].end;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + ((s.end - was) / (to - from)) * ruler.width, y, { steps: 4 });
      await page.mouse.up();
      await expect.poll(async () => Math.abs((await saved())[i].end - s.end), { message: `${s.name} ends at ${s.end} s` }).toBeLessThan(1.5);
    }
    const sets = await saved();
    expect(sets.map((s) => s.name)).toEqual(night.sets.map((s) => s.name));
    expect(sets[1].start, "the handover is in both").toBeLessThan(sets[0].end - 5);
  });

  await test.step("the camera that began late is off for the first set, and the one that stopped is on", async () => {
    await panel.getByRole("button", { name: /^1\. Opener/ }).click();
    await expect(panel.getByRole("switch", { name: /^Roamer/ })).toHaveAttribute("aria-checked", "false");
    await expect(panel.getByRole("switch", { name: /^Crowd/ })).toHaveAttribute("aria-checked", "true");
  });

  await test.step("each set gets its project", async () => {
    await panel.getByRole("button", { name: "Make 3 projects" }).click();
    await expect(panel.getByRole("link", { name: /^Open / })).toHaveCount(3, { timeout: 60_000 });
  });

  await test.step("every set shows what its cameras filmed, and only its own drops", async () => {
    for (const s of await saved()) {
      const id = s.project_id!;
      await expect
        .poll(async () => (await studio.ask<Job[]>(`/projects/${id}/jobs`)).map((j) => `${j.kind} ${j.status}`), { message: `${s.name} is analyzed`, timeout: 120_000 })
        .toEqual(["analyze done"]);
      const p = await studio.project(id);
      expect(p.cameras.map((c) => c.label)).toEqual(["Booth", "Crowd", "Decks", "Roamer"].slice(0, s.name === "Opener" ? 3 : 4));
      const zero = p.from_event!.zero_s;
      const a = await studio.analysis(id);
      expect(a.drops.length).toBeGreaterThan(0);
      for (const d of a.drops) expect(d.t >= zero && d.t < p.from_event!.end_s, `a drop of ${s.name} at ${d.t}`).toBe(true);
      const { edit } = await studio.ask<EditView>(`/projects/${id}/edit/generate`, "POST", {});
      const inNight = (t: number) => t - zero + s.start;
      const seen = new Set<string>();
      for (const shot of edit!.shots) {
        if (!shot.camera_id || shot.effects.length || seen.has(shot.camera_id) || shot.start < zero || shot.end > p.from_event!.end_s) continue;
        const label = p.cameras.find((c) => c.id === shot.camera_id)!.label;
        const take = night.cameras.find((c) => c.label === label && inNight(shot.start) >= c.offset_s && inNight(shot.start) < c.offset_s + c.seconds)!;
        const t = Math.ceil(inNight(shot.start) + 0.3 - take.offset_s) + 0.5 + take.offset_s - s.start + zero;
        if (t > shot.end - 0.3) continue;
        seen.add(shot.camera_id);
        expectAlike(await exported(page, studio, id, t), filmedAt(night, p, shot.camera_id, inNight(t)), `${s.name}, ${label} at ${t - zero} s`);
      }
      expect(seen.size, `cameras of ${s.name} that were looked at`).toBeGreaterThan(1);
    }
  });

  await test.step("the first set's settings go on the others, their cuts stay, and it can be taken back", async () => {
    const [opener, second, closer] = (await saved()).map((x) => x.project_id!);
    await studio.ask(`/projects/${opener}/edit/settings`, "PATCH", { energy: 2 });
    await studio.ask(`/projects/${opener}/cameras/${(await studio.project(opener)).cameras[0].id}`, "PATCH", { label: "Front" });
    const shots = async (id: string) => (await studio.ask<EditView>(`/projects/${id}/edit`)).edit!.shots.map((x) => [x.start, x.end, x.camera_id]);
    const state = async (id: string) => {
      const p = await studio.ask<Project & { edit_settings: { energy: number } }>(`/projects/${id}`);
      return [p.edit_settings.energy, p.cameras[0].label];
    };
    const [was, cuts] = [await state(second), await shots(second)];
    await page.goto(`${studio.url}/p/${opener}/cuts`);
    await page.getByRole("button", { name: /, project$/ }).click();
    await page.getByRole("button", { name: "Use settings on other sets…" }).click();
    const dialog = page.getByRole("dialog", { name: "Use these settings on other sets" });
    await expect(dialog.getByRole("button", { name: studio.night.sets[1].name })).toHaveAccessibleDescription("Has cuts. They stay.");
    await dialog.getByRole("button", { name: "Apply to 2 sets" }).click();
    await expect(page.getByText(`${studio.night.sets[0].name}'s settings are on 2 sets`)).toBeVisible();
    for (const id of [second, closer]) expect(await state(id)).toEqual([2, "Front"]);
    expect(await shots(second)).toEqual(cuts);
    expect((await studio.ask<EditView>(`/projects/${second}/edit`)).status).toBe("ready");
    await page.getByRole("button", { name: "Undo", exact: true }).last().click();
    await expect(page.getByText(`${studio.night.sets[0].name}'s settings are off 2 sets`)).toBeVisible();
    expect(await state(second)).toEqual(was);
    expect(await shots(second)).toEqual(cuts);
    await page.goto(`${studio.url}/p/${event}/sets`);
  });

  await test.step("a set opens where it starts, at 0:00", async () => {
    await panel.getByRole("link", { name: "Open Closer" }).click();
    await goTo(page, "Cuts");
    const closer = (await saved())[2];
    const p = await studio.ask<Project>(`/projects/${closer.project_id}`);
    await expect(page.getByRole("slider", { name: "Playhead" })).toHaveAttribute("aria-valuetext", /^0:00|^00:00:00/);
    expect(Number(await page.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"))).toBeCloseTo(p.from_event!.zero_s, 1);
  });
});

test("a night starts as an event, and is one card on the Projects home", async ({ page, studio }) => {
  const made = await studio.makeEvent("New Year at the Warehouse");
  await studio.ask(`/projects/${made}/event/sets`, "PUT", { sets: studio.night.sets.map((s, i) => ({ id: `n${i}`, name: s.name, start: s.start, end: s.end, cameras: {} })) });

  await test.step("E asks what was filmed, on A whole event", async () => {
    await page.goto(studio.url);
    await expect(page.getByRole("button", { name: /^New event/ })).toBeVisible();
    await page.keyboard.press("e");
    const dialog = page.getByRole("dialog", { name: "What did you film?" });
    await expect(dialog.getByRole("radio", { name: "A whole event" })).toBeChecked();
    await dialog.getByLabel("Name").fill("Halloween");
    await dialog.getByRole("button", { name: "Create event" }).click();
    await page.waitForURL(/\/import$/);
    await expect(page.getByRole("heading", { name: "Drop the whole event folder" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Sets/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /Drops/ })).toHaveCount(0);
  });

  await test.step("the event holds its sets, and Continue goes back to the one that was open", async () => {
    await page.goto(studio.url);
    const card = page.getByRole("region", { name: "New Year at the Warehouse" });
    await expect(card.getByText("3 sets", { exact: true })).toBeVisible();
    await expect(card.getByText("No project yet")).toHaveCount(3);
    await card.getByRole("link", { name: "Continue to Sets" }).click();
    await page.getByRole("button", { name: "Make 3 projects" }).click();
    const open = page.getByRole("region", { name: "Sets" }).getByRole("link", { name: /^Open / });
    await expect(open).toHaveCount(3, { timeout: 60_000 });
    await open.nth(1).click();
    await page.waitForURL(/\/(drops|import|sync)$/);
    await page.goto(studio.url);
    await expect(card.getByRole("link", { name: new RegExp(`^Continue ${studio.night.sets[1].name}`) })).toBeVisible();
  });
});

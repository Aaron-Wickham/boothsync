import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Camera, Project, SphereView } from "../api/types";
import { cam, media, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    colourApi: { ...actual.colourApi, get: vi.fn(async () => null) },
    music: { ...actual.music, settings: vi.fn(async () => null), tracks: vi.fn(async () => null) },
    api: {
      proxyUrl: actual.api.proxyUrl, masterUrl: actual.api.masterUrl, sphereUrl: actual.api.sphereUrl, waveform: vi.fn(),
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), listProjects: vi.fn(), patchCamera: vi.fn(), deleteCamera: vi.fn(),
      addAngle: vi.fn(), aimAngle: vi.fn(), set360: vi.fn(), putBack: vi.fn(), locate: vi.fn(), soundcloudStatus: vi.fn(() => Promise.resolve({ connected: false, key_help: "" })),
    },
    subscribe: vi.fn(() => () => {}),
  };
});
import { api } from "../api/client";
import App from "../App";

const a = vi.mocked(api);
const at = (yaw: number, pitch = 0, fov = 95): SphereView => ({ yaw, pitch, roll: 0, fov });
const lens = (id: string, over = {}) => rec(id, { media: [{ ...media(`/x/${id}.mp4`), sphere: [7680, 3840] as [number, number] }], ...over });
const first = (): Camera => cam("Insta360", [lens("a", { view: at(0) })], "c1");
const second = (view = at(180), id = "c2", label = "Insta360, angle 2"): Camera => ({ ...cam(label, [lens(`b${id}`, { angle_of: "a", view })], id), source: "Insta360", angle_of: "c1" });
let now: Project;
const show = (...cameras: Camera[]) => (now = project({ cameras: [...cameras, cam("Booth", [rec("r")], "c9")], sync: { a: sync("ok"), r: sync("ok") } }));

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
const open = async (path = "/p/p1/import/angles/c2") => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
  await waitFor(() => expect(document.querySelector(".angles, .cam-card")).not.toBeNull());
};
const where = () => screen.getByTestId("where").textContent;
const picture = () => screen.getByRole("group", { name: /picture\. The arrow keys/ });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem("boothsync:tour:import", "1");
  show({ ...first(), source: "Insta360" }, second());
  a.getProject.mockImplementation(async () => now);
  a.projectJobs.mockResolvedValue([]);
  a.aimAngle.mockImplementation(async (_p, id, view) => {
    now = { ...now, cameras: now.cameras.map((c) => (c.id === id ? { ...c, recordings: c.recordings.map((r) => ({ ...r, view })) } : c)) };
    return now.cameras.find((c) => c.id === id)!;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1600, height: 900, right: 1600, bottom: 900, x: 0, y: 0, toJSON: () => ({}) });
});

describe("the Angles page", () => {
  it("one drag saves once, and Undo aims it back", async () => {
    await open();
    fireEvent.pointerDown(picture(), { button: 0, clientX: 800, clientY: 450, pointerId: 1 });
    for (const x of [820, 900, 1000]) fireEvent.pointerMove(window, { clientX: x, clientY: 450, pointerId: 1 });
    expect(a.aimAngle).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 1000, clientY: 450, pointerId: 1 });
    await waitFor(() => expect(a.aimAngle).toHaveBeenCalledTimes(1));
    const [, id, view] = a.aimAngle.mock.calls[0];
    expect(id).toBe("c2");
    expect(view.yaw).toBeGreaterThan(140);
    expect(view.yaw).toBeLessThan(180);
    await waitFor(() => expect(now.cameras[1].recordings[0].view).toEqual(view));
    await act(async () => void fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true }));
    await waitFor(() => expect(a.aimAngle).toHaveBeenLastCalledWith("p1", "c2", at(180)));
  });

  it("several key presses are one step, saved once they rest", async () => {
    await open();
    for (const key of ["ArrowRight", "ArrowRight", "ArrowUp", "+"]) fireEvent.keyDown(picture(), { key });
    expect(a.aimAngle).not.toHaveBeenCalled();
    await waitFor(() => expect(a.aimAngle).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(a.aimAngle).toHaveBeenCalledWith("p1", "c2", at(-176, 2, 70));
  });

  it("going to another angle keeps what the keys did to this one", async () => {
    await open();
    fireEvent.keyDown(picture(), { key: "ArrowLeft" });
    await userEvent.click(within(screen.getByRole("group", { name: "Angles of Insta360" })).getAllByRole("button")[0]);
    expect(a.aimAngle).toHaveBeenCalledWith("p1", "c2", at(178));
    expect(where()).toBe("/p/p1/import/angles/c1");
  });

  it("Width is a row of four, and picking one saves it", async () => {
    await open();
    const row = within(screen.getByRole("radiogroup", { name: "Width" }));
    expect(row.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Close", "Medium", "Wide", "Extra wide"]);
    await userEvent.click(row.getByRole("radio", { name: "Close" }));
    await waitFor(() => expect(a.aimAngle).toHaveBeenCalledWith("p1", "c2", at(180, 0, 45)));
  });

  it("an aim that can't be saved says so and goes back", async () => {
    a.aimAngle.mockRejectedValue(new Error("no"));
    await open();
    await userEvent.click(screen.getByRole("radio", { name: "Close" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn't save where it looks|engine/i);
    expect(within(screen.getByRole("radiogroup", { name: "Width" })).getByRole("radio", { name: "Wide" })).toBeChecked();
  });

  it("Add angle opens the new one, and is gone at eight", async () => {
    a.addAngle.mockImplementation(async () => {
      const made = second(at(90), "c3", "Insta360, angle 3");
      now = { ...now, cameras: [...now.cameras, made] };
      return made;
    });
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Add angle" }));
    await waitFor(() => expect(where()).toBe("/p/p1/import/angles/c3"));
  });

  it("eight is the most", async () => {
    show(first(), ...Array.from({ length: 7 }, (_, i) => second(at(i * 40), `d${i}`, `Angle ${i + 2}`)));
    await open("/p/p1/import/angles/d1");
    await screen.findByRole("button", { name: "Done" });
    expect(screen.queryByRole("button", { name: "Add angle" })).toBeNull();
  });

  it("an address of a camera that is gone, or isn't 360, goes back to Import", async () => {
    await open("/p/p1/import/angles/c9");
    expect(where()).toBe("/p/p1/import");
  });

  it("Done is the one white button and goes back", async () => {
    await open();
    expect([...document.querySelectorAll(".btn.primary")].map((b) => b.textContent)).toEqual(["Done"]);
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(where()).toBe("/p/p1/import");
  });
});

describe("a 360 camera on Import", () => {
  it("is one card with its angles, under its own name", async () => {
    show({ ...first(), label: "DJ", source: "Insta360" }, second(at(180), "c2", "Crowd"));
    await open("/p/p1/import");
    const card = within(await screen.findByRole("region", { name: "Insta360" }));
    expect(card.getByText("360")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Crowd" })).toBeNull();
    await userEvent.click(card.getByRole("button", { name: "Aim Crowd" }));
    expect(where()).toBe("/p/p1/import/angles/c2");
  });

  it("taking it out takes every angle, the first one last", async () => {
    a.deleteCamera.mockResolvedValue({ ok: true, removed: { recs: [], at: 0 } } as never);
    await open("/p/p1/import");
    const card = within(await screen.findByRole("region", { name: "Insta360" }));
    await userEvent.click(card.getByRole("button", { name: "Actions for Insta360" }));
    await userEvent.click(card.getByRole("menuitem", { name: /Remove camera/ }));
    const yes = screen.queryByRole("button", { name: /^Remove( camera)?$/ });
    if (yes) await userEvent.click(yes);
    await waitFor(() => expect(a.deleteCamera.mock.calls.map((c) => c[1])).toEqual(["c2", "c1"]));
  });
});

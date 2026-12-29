/** All settings: presets, the frame and every setting, against a small engine that answers with the recipe it was given. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Recipe, VideoPreset } from "../api/types";

vi.mock("../lib/engine", () => ({ useEngineEvents: () => {}, useEngineLost: () => false }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, videoApi: { get: vi.fn(), put: vi.fn(), frameUrl: vi.fn(real.videoApi.frameUrl), frameWhy: vi.fn(), test: vi.fn(), addPreset: vi.fn(), changePreset: vi.fn(), removePreset: vi.fn(), addImage: vi.fn() }, api: { ...real.api, pick: vi.fn() } };
});

import { api, ApiError, videoApi } from "../api/client";
import { AllSettings } from "../components/AllSettings";
import { useExportVideo } from "../lib/useExportVideo";
import { useRenders } from "../lib/useRenders";
import { OWN, RECIPE, SET_PRESETS, videoView } from "../test/videoFixtures";
import { holdTimers, pass } from "../test/quiet";
import { ToastProvider } from "../ui/Toast";

const v = vi.mocked(videoApi);
let recipe: Recipe;
let presets: VideoPreset[];
const onClose = vi.fn();

function Harness({ which = "clip" }: { which?: "set" | "clip" }) {
  const video = useExportVideo("p1", which);
  const renders = useRenders("p1");
  return <AllSettings projectId="p1" which={which} name="All your clips" clipId="k1" length={60} start={12} video={video} renders={renders} onReveal={vi.fn()} onClose={onClose} />;
}
const mount = async () => {
  render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  );
  await screen.findByRole("radiogroup", { name: "Video format" });
};
const mountSet = async () => {
  render(
    <ToastProvider>
      <Harness which="set" />
    </ToastProvider>,
  );
  await screen.findByRole("radiogroup", { name: "Video format" });
};
const pick = (group: string, name: string) => fireEvent.click(within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name }));
const sent = () => v.put.mock.lastCall?.[2];
const type = (name: string, value: string) => {
  const field = screen.getByRole("textbox", { name });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

/** the frame on its way, as it is asked for; `arrives` is the browser having it */
const coming = () => waitFor(() => document.querySelector<HTMLImageElement>(".all-stage img[hidden]") ?? Promise.reject(new Error("no frame asked for")));
const asks = (img: HTMLImageElement) => JSON.parse(img.getAttribute("src")!.slice(7)) as { which: string; clipId: string; t: number; w?: number };

beforeEach(() => {
  vi.resetAllMocks();
  recipe = RECIPE;
  presets = SET_PRESETS;
  v.get.mockImplementation(async () => videoView(recipe, { presets }));
  v.put.mockImplementation(async (_p, _w, r) => {
    recipe = r!;
    return videoView(recipe, { presets });
  });
  v.frameUrl.mockImplementation((_p, q) => `/frame?${JSON.stringify(q)}`);
});

describe("All settings", () => {
  it("Advanced: plain words, with the trade's own word beside each and in its name", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    for (const [plain, term] of [["Players", "Profile"], ["Size limit", "Level"], ["Full picture every", "Keyframes"], ["Smaller file", "B-frames"]]) {
      expect(screen.getByText(term, { selector: ".ui-term" }).parentElement).toHaveTextContent(new RegExp(`${plain}\\s+${term}`));
    }
    expect(screen.getByRole("radiogroup", { name: "Players, profile" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /B-frames/ })).toBeInTheDocument();
  });

  it("starts at the playhead's frame, and only a change to the picture draws it again, the last one up meanwhile", async () => {
    await mount();
    const first = await coming();
    expect(asks(first)).toMatchObject({ which: "clip", clipId: "k1", t: 12 });
    fireEvent.load(first);
    expect(screen.getByRole("img", { name: "The video at 0:12" })).toBe(first);
    holdTimers();
    pick("Channels", "Mono");
    await waitFor(() => expect(sent()).toMatchObject({ mono: true }));
    await pass(2000); // longer than a new picture waits before it is asked for
    vi.useRealTimers();
    expect(document.querySelectorAll(".all-stage img")).toHaveLength(1);
    pick("Video size", "1080p");
    const second = await coming();
    expect(screen.getByRole("img")).toBe(first);
    fireEvent.load(second);
    expect(screen.getByRole("img")).toBe(second);
  });

  it("Esc does what Done does: a field that can't be used has to be put right first", async () => {
    onClose.mockClear();
    await mount();
    const field = within(screen.getByRole("dialog", { name: "All settings" })).getAllByRole("radio")[0];
    field.setAttribute("aria-invalid", "true"); // any field that says it is wrong
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    field.removeAttribute("aria-invalid");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("100% asks for every pixel", async () => {
    await mount();
    fireEvent.load(await coming());
    pick("Zoom", "100%");
    expect(asks(await coming()).w).toBeUndefined();
  });

  it("a frame there is no picture for says why", async () => {
    v.frameWhy.mockRejectedValue(new ApiError(409, "no_picture", "There's no picture at that moment. Is the camera's drive connected?"));
    await mount();
    fireEvent.error(await coming());
    expect(await screen.findByText("There's no picture at that moment. Is the camera's drive connected?")).toBeInTheDocument();
  });

  it("an edit that is out of date says so, not that the frame failed", async () => {
    v.frameWhy.mockRejectedValue(new ApiError(409, "edit_stale", "The edit is out of date. Update the edit, then export."));
    await mount();
    fireEvent.error(await coming());
    expect(await screen.findByText("Needs a re-cut first.")).toBeInTheDocument();
  });

  it("another shape brings the first preset made for it, and keeps the watermark; Fill or Fit comes with it", async () => {
    await mountSet();
    expect(screen.queryByRole("radiogroup", { name: "Picture in the shape" })).toBeNull();
    pick("Video shape", "9:16");
    await waitFor(() => expect(sent()).toMatchObject({ shape: "9:16", preset: "tiktok", size: "1080", fit: false }));
    pick("Picture in the shape", "Fit");
    await waitFor(() => expect(sent()).toMatchObject({ shape: "9:16", fit: true }));
    // every preset is offered here: one that isn't made for the shape sets its own
    pick("Preset", "YouTube 1080p");
    await waitFor(() => expect(sent()).toMatchObject({ shape: "own", preset: "youtube-1080p", fit: false }));
  });

  it("a preset made for any shape stays, and a shape is no change to a preset", async () => {
    await mountSet();
    pick("Preset", "ProRes master");
    pick("Video shape", "1:1");
    await waitFor(() => expect(sent()).toMatchObject({ shape: "1:1", preset: "prores-master" }));
    expect(screen.queryByText("ProRes master, changed")).toBeNull();
  });

  const LOGO = { id: "a".repeat(16), name: "My logo.png", width: 400, height: 100 };
  const withLogo = async () => {
    vi.mocked(api.pick).mockResolvedValue({ paths: ["/x/My logo.png"] });
    v.addImage.mockResolvedValue(LOGO);
    await mount();
    fireEvent.click(screen.getByRole("switch", { name: "Watermark" }));
    await waitFor(() => expect(sent()?.watermark?.image).toBe(LOGO.id));
    fireEvent.load(await coming());
    return screen.findByRole("group", { name: /^Watermark, 100%/ });
  };
  const x = () => (screen.getByRole("textbox", { name: "Watermark, pixels from the left" }) as HTMLInputElement).value;

  it("a watermark is switched on with an image, and lies over the frame where it can be moved", async () => {
    const box = await withLogo();
    expect(v.addImage).toHaveBeenCalledWith("/x/My logo.png");
    expect(asks(document.querySelector(".all-frame > img")!)).toMatchObject({ mark: false });
    expect(x()).toBe("3354");
    fireEvent.keyDown(box, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(box, { key: "ArrowRight" });
    await waitFor(() => expect(x()).toBe("3345"));
    fireEvent.click(screen.getByRole("radio", { name: "Top left" }));
    await waitFor(() => expect(x()).toBe("86"));
    type("Watermark size", "200");
    expect(await screen.findByText("Enlarged. Use an image 800 wide for a sharp one.")).toBeInTheDocument();
    type("Watermark opacity", "60");
    await waitFor(() => expect(sent()?.watermark?.opacity).toBe(60));
  });

  it("a drag is saved once, when let go", async () => {
    const box = await withLogo();
    await waitFor(() => expect(v.put).toHaveBeenCalledTimes(1));
    fireEvent.pointerDown(box, { button: 0, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(box, { clientX: 300, clientY: 400 });
    fireEvent.pointerMove(box, { clientX: 100, clientY: 300 });
    expect(v.put).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(box);
    await waitFor(() => expect(v.put).toHaveBeenCalledTimes(2));
    expect(Number(x())).toBeLessThan(3354);
  });

  it("⌘Z takes back what was changed here, ⇧⌘Z brings it again", async () => {
    await withLogo();
    fireEvent.click(screen.getByRole("radio", { name: "Center" }));
    await waitFor(() => expect(x()).toBe("1720"));
    fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true });
    await waitFor(() => expect(x()).toBe("3354"));
    fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, shiftKey: true });
    await waitFor(() => expect(x()).toBe("1720"));
  });

  it("the one used last is offered: on takes it, off keeps it for later", async () => {
    const last = { image: LOGO.id, name: LOGO.name, width: 400, height: 100, on: false, opacity: 80, places: { "1.78": { x: 0.5, y: 0.5, size: 0.2 } } };
    v.get.mockImplementation(async () => videoView(recipe, { presets, last_watermark: recipe.watermark ? null : last }));
    await mount();
    const flip = screen.getByRole("switch", { name: "Watermark" });
    fireEvent.click(flip);
    await waitFor(() => expect(sent()?.watermark).toEqual({ ...last, on: true }));
    expect(api.pick).not.toHaveBeenCalled();
    fireEvent.click(flip);
    await waitFor(() => expect(sent()?.watermark).toEqual(last));
    expect(screen.queryByRole("textbox", { name: "Watermark size" })).toBeNull();
  });

  it("an image it can't use says so, and a path can be pasted where no picker opens", async () => {
    vi.mocked(api.pick).mockRejectedValue(new Error("no picker"));
    v.addImage.mockRejectedValue(new ApiError(400, "bad_image", "Use a PNG or a JPEG."));
    await mount();
    fireEvent.click(screen.getByRole("switch", { name: "Watermark" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "The image's path" }), { target: { value: "/x/logo.svg" } });
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    expect(await screen.findByText("Use a PNG or a JPEG.")).toBeInTheDocument();
    expect(v.put).not.toHaveBeenCalled();
  });

  it("quick changes add up: none is lost while another saves", async () => {
    let free: () => void = () => {};
    v.put.mockImplementationOnce((_p, _w, r) => new Promise((done) => (free = () => ((recipe = r!), done(videoView(r!, { presets }))))));
    await mount();
    pick("Video format", "HEVC");
    pick("Frame rate", "24");
    pick("Video size", "1440p");
    await act(async () => free());
    await waitFor(() => expect(sent()).toMatchObject({ codec: "hevc", fps: "24", size: "1440" }));
    expect(v.put).toHaveBeenCalledTimes(2);
  });

  it("a change the engine refuses goes back, and says so", async () => {
    v.put.mockRejectedValue(new ApiError(500, "boom", ""));
    await mount();
    pick("Video format", "HEVC");
    expect(await screen.findByText("Couldn't save that change. Try again.")).toBeInTheDocument();
    expect(within(screen.getByRole("radiogroup", { name: "Video format" })).getByRole("radio", { name: "H.264" })).toBeChecked();
  });

  it("HDR: off for H.264 and says why, on for HEVC, and gone again with it", async () => {
    await mount();
    const hdr = () => screen.getByRole("switch", { name: "HDR" });
    expect(hdr()).toBeDisabled();
    expect(screen.getByText("HDR needs HEVC or ProRes")).toBeInTheDocument();
    pick("Video format", "HEVC");
    await waitFor(() => expect(hdr()).toBeEnabled());
    fireEvent.click(hdr());
    await waitFor(() => expect(sent()).toMatchObject({ codec: "hevc", hdr: true }));
    expect(await screen.findByText("The preview shows the normal picture")).toBeInTheDocument();
    pick("Video format", "H.264");
    await waitFor(() => expect(sent()).toMatchObject({ codec: "h264", hdr: false }));
  });

  it("what can't be picked is off and says why; ProRes keeps an MP4 out", async () => {
    await mount();
    const size = within(screen.getByRole("radiogroup", { name: "Video size" }));
    expect(size.getByRole("radio", { name: "8K" })).toBeDisabled();
    expect(size.getByRole("radio", { name: "8K" })).toHaveAttribute("title", "8K needs HEVC or ProRes on this Mac");
    expect(within(screen.getByRole("radiogroup", { name: "Frame rate" })).getByRole("radio", { name: "60" })).toHaveAttribute("title", "No camera films this fast");
    pick("Video format", "ProRes");
    await waitFor(() => expect(sent()).toMatchObject({ codec: "prores", container: "mov", sound: "pcm24" }));
    expect(within(screen.getByRole("radiogroup", { name: "File type" })).getByRole("radio", { name: "MP4" })).toBeDisabled();
    expect(within(screen.getByRole("radiogroup", { name: "ProRes type" })).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Proxy", "LT", "422", "HQ", "4444", "XQ"]);
    expect(screen.queryByRole("radiogroup", { name: "Video quality" })).toBeNull();
  });

  it("a bitrate, a file size and a size of your own are typed; nonsense says the range and is not sent", async () => {
    await mount();
    pick("Video quality", "Bitrate");
    type("Average bitrate", "80");
    await waitFor(() => expect(sent()).toMatchObject({ mbps: 80, max_mbps: 80 }));
    const calls = v.put.mock.calls.length;
    type("Average bitrate", "lots");
    expect(screen.getByRole("alert")).toHaveTextContent("Use a number from 0.2 to 2000.");
    expect(v.put).toHaveBeenCalledTimes(calls);
    pick("Video quality", "File size");
    type("Largest file", "3,5");
    await waitFor(() => expect(sent()).toMatchObject({ fit_gb: 3.5, mbps: null }));
    pick("Video size", "Custom");
    type("Width", "1000");
    type("Height", "1000");
    await waitFor(() => expect(sent()).toMatchObject({ size: "custom", width: 1000, height: 1000 }));
  });

  it("Esc puts a half-typed number back, then closes", async () => {
    await mount();
    pick("Video quality", "Bitrate");
    const field = await screen.findByRole("textbox", { name: "Average bitrate" });
    await waitFor(() => expect(sent()).toMatchObject({ mbps: 45 }));
    const calls = v.put.mock.calls.length;
    fireEvent.change(field, { target: { value: "4" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue("45");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(v.put).toHaveBeenCalledTimes(calls);
  });

  it("Done stays open on a number that can't be used, and goes to it", async () => {
    await mount();
    pick("Video quality", "Bitrate");
    type("Average bitrate", "5000");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Average bitrate" })).toHaveFocus();
    type("Average bitrate", "50");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(sent()).toMatchObject({ mbps: 50 }));
  });

  it("Esc gives up a name, or a drag, and leaves the window open", async () => {
    const box = await withLogo();
    const was = x();
    fireEvent.pointerDown(box, { button: 0, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(box, { clientX: 100, clientY: 300 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(box);
    expect(x()).toBe(was);
    fireEvent.click(screen.getByRole("button", { name: "Save as a preset" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Preset name" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Preset name" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("⌘Z takes back the file's name and folder too, in the order they were changed", async () => {
    const put = vi.fn();
    function Named() {
      const [file, setFile] = useState({ file_name: null as string | null, folder: null as string | null });
      const video = useExportVideo("p1", "set");
      const renders = useRenders("p1");
      put.mockImplementation((p: Partial<typeof file>) => setFile((f) => ({ ...f, ...p })));
      return <AllSettings projectId="p1" which="set" name="Set" length={60} video={video} renders={renders} onReveal={vi.fn()} onClose={onClose} saves={{ now: file, put }} file={<button onClick={() => put({ file_name: "Friday" })}>name it</button>} />;
    }
    render(<ToastProvider><Named /></ToastProvider>);
    await screen.findByRole("radiogroup", { name: "Video format" });
    pick("Channels", "Mono");
    await waitFor(() => expect(sent()).toMatchObject({ mono: true }));
    fireEvent.click(screen.getByText("name it"));
    const calls = v.put.mock.calls.length;
    const z = (shiftKey = false) => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, shiftKey });
    z();
    expect(put).toHaveBeenLastCalledWith({ file_name: null, folder: null });
    expect(v.put).toHaveBeenCalledTimes(calls);
    z();
    await waitFor(() => expect(sent()).toMatchObject({ mono: false }));
    z(true);
    z(true);
    await waitFor(() => expect(put).toHaveBeenLastCalledWith({ file_name: "Friday", folder: null }));
  });

  it("Test 10 seconds saves from the moment shown, with its own line", async () => {
    v.test.mockResolvedValue({ id: "j", kind: "render", project_id: "p1", target: "test", status: "running", progress: 0.2, message: "", error: null });
    await mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Test 10 seconds" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Test 10 seconds" }));
    await waitFor(() => expect(v.test).toHaveBeenCalledWith("p1", { for: "clip", clip_id: "k1", t: 12 }));
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("keeps the settings under a name of your own, and uses it", async () => {
    await mount();
    pick("Video format", "HEVC");
    const kept = { id: "mine-1", name: "Warehouse", recipe: { ...RECIPE, codec: "hevc" as const, preset: "mine-1" } };
    v.addPreset.mockImplementation(async () => {
      presets = [...SET_PRESETS, { ...OWN, recipe: kept.recipe }];
      return kept;
    });
    fireEvent.click(screen.getByRole("button", { name: "Save as a preset" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Preset name" }), { target: { value: "Warehouse" } });
    fireEvent.submit(screen.getByRole("textbox", { name: "Preset name" }).closest("form")!);
    const own = await screen.findByRole("radiogroup", { name: "Your presets" });
    await waitFor(() => expect(within(own).getByRole("radio", { name: "Warehouse" })).toBeChecked());
    expect(v.addPreset.mock.calls[0]).toEqual(["Warehouse", expect.objectContaining({ codec: "hevc" })]);
    await waitFor(() => expect(sent()).toMatchObject({ preset: "mine-1" }));
  });

  it("removing one of your presets asks first", async () => {
    presets = [...SET_PRESETS, OWN];
    v.removePreset.mockImplementation(async () => {
      presets = SET_PRESETS;
      return { ok: true };
    });
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Warehouse" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(v.removePreset).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "Before this is removed" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(v.removePreset).toHaveBeenCalledWith("mine-1"));
    await waitFor(() => expect(screen.queryByRole("radiogroup", { name: "Your presets" })).toBeNull());
  });

  it("settings that can't be read say so, with Try again", async () => {
    v.get.mockRejectedValueOnce(new ApiError(500, "boom", ""));
    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radiogroup", { name: "Video format" })).toBeInTheDocument();
  });
});

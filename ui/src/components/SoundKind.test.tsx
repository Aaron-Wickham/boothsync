import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { project } from "../test/fixtures";
import SoundKind from "./SoundKind";

const set = vi.spyOn(api, "setSoundKind");
beforeEach(() => void set.mockReset().mockResolvedValue({} as never));

const show = (id: string) => {
  const onChanged = vi.fn().mockResolvedValue(null);
  render(<SoundKind project={project({ sync: {}, master_audio: null, room_sounds: [] })} id={id} name="mix.wav" disabled={false} onChanged={onChanged} />);
  return onChanged;
};
const press = (name: string) => userEvent.click(screen.getByRole("radio", { name }));

it("pressing what the file already is changes nothing and asks nothing", async () => {
  show("music");
  await press("Music");
  expect(set).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("pressing the other one makes the file that, then says it changed", async () => {
  const onChanged = show("music");
  await press("Room sound");
  expect(set).toHaveBeenCalledWith(expect.any(String), "music", "room");
  expect(onChanged).toHaveBeenCalled();
});

it("a room sound becomes the music", async () => {
  show("r1");
  await press("Room sound");
  expect(set).not.toHaveBeenCalled();
  await press("Music");
  expect(set).toHaveBeenCalledWith(expect.any(String), "r1", "music");
});

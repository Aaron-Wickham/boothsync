// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RoomSound } from "../api/types";
import { cam, media, project, rec, sync } from "../test/fixtures";
import type { FollowerVideo } from "./playback";
import { RoomFollower } from "./roomFollow";
import { findRoom, isAudioPath, roomDelay, shownRoom, soundRows } from "./roomSound";
import { placedSounds } from "./useRoomSound";

const room = (over: Partial<RoomSound> = {}): RoomSound => ({ id: "h5", label: "H5", channels: [], recordings: [rec("z1", { files: ["/s/z1.wav"], media: [media("/s/z1.wav")] })], ...over }) as RoomSound;

describe("room sound rows", () => {
  it("knows a sound file by its ending", () => {
    for (const p of ["/a/ZOOM0001.WAV", "/a/x.bwf", "/a/x.mp3", "/a/x.m4a", "/a/x.aiff", "/a/x.flac"]) expect(isAudioPath(p)).toBe(true);
    for (const p of ["/a/x.mp4", "/a/x.mov", "/a/wav", "/a/x.wav.txt"]) expect(isAudioPath(p)).toBe(false);
  });
  it("puts rooms after the cameras, as the same rows each time; a project without any keeps its own list", () => {
    const c = cam("Cam 1", [rec("r1")]);
    const p = project({ cameras: [c], room_sounds: [room()] });
    expect(soundRows(p).map((x) => x.id)).toEqual([c.id, "h5"]);
    expect(soundRows(p)[1]).toBe(soundRows(p)[1]);
    const old = project({ cameras: [c] });
    expect(soundRows(old)).toBe(old.cameras);
  });
  it("the timeline shows the export's room sound, else the first", () => {
    const p = project({ room_sounds: [room(), room({ id: "b", label: "Back" })] });
    expect(shownRoom(p, { room_camera_id: "b" })?.label).toBe("Back");
    expect(shownRoom(p, { room_camera_id: "some-camera" })?.label).toBe("H5");
    expect(shownRoom(project(), null)).toBeNull();
    expect(findRoom(p, "nope")).toBeNull();
  });
  it("only what is ready and in time can be heard, moved by the recorder's distance", () => {
    const r = room({ mic_distance_m: 34.3, recordings: [rec("z1"), rec("z2", { proxy_path: null }), rec("z3")] });
    const p = project({ room_sounds: [r], sync: { z1: { ...sync("ok"), offset_s: 5 }, z2: sync("ok"), z3: sync("manual_required") } });
    const got = placedSounds(p, r);
    expect(got.map((s) => s.recId)).toEqual(["z1"]);
    expect(roomDelay(r)).toBeCloseTo(0.1);
    expect(got[0].sync.nudge_s).toBeCloseTo(0.1);
    expect(p.sync.z1.nudge_s).toBe(0);
  });
});

describe("RoomFollower", () => {
  /** an element that starts `lateS` after it is told to, then runs at its rate */
  function rig(lateS: number) {
    let t = 0;
    let playing = false;
    let hold = 0;
    const el: FollowerVideo = { currentTime: 0, playbackRate: 1, get paused() { return !playing; }, seeking: false, play: () => { playing = true; hold = lateS; }, pause: () => { playing = false; } };
    const f = new RoomFollower(el, { ...sync("ok"), offset_s: 10 }, 100);
    const run = (s: number, from: number) => {
      for (let i = 0; i < s * 60; i++) {
        t += 1 / 60;
        if (playing) {
          if (hold > 0) hold -= 1 / 60;
          else el.currentTime += el.playbackRate / 60;
        }
        f.tick(from + t, false);
      }
      return from + t - 10 - el.currentTime;
    };
    return { el, f, run, stop: () => f.tick(0, true) };
  }
  it("eases a late start in until the two are one sound", () => {
    const r = rig(0.07);
    expect(Math.abs(r.run(4, 20))).toBeLessThan(0.003);
    expect(Math.abs(r.el.playbackRate - 1)).toBeLessThan(0.005);
  });
  it("jumps when it is far off, and stays silent outside its recording", () => {
    const r = rig(0);
    r.run(1, 20);
    expect(Math.abs(r.run(2, 60))).toBeLessThan(0.02);
    r.f.tick(5, false); // before the recorder was on
    expect(r.el.paused).toBe(true);
    r.f.tick(200, false);
    expect(r.el.paused).toBe(true);
    r.stop();
    expect(r.el.paused).toBe(true);
  });
});

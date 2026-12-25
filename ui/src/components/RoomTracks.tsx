/**
 * The tracks of one take (a recorder writes a file per track, side by side): a switch each, on or off in the room
 * sound, and what the engine heard on it. A recording of one file has nothing to switch, only a word if it is the music.
 * A press is one undo step; its undo puts every take of the row back as it was, and they are made ready and synced again.
 */
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Recording, RoomSound, RoomTrack } from "../api/types";
import { describeError } from "../lib/errors";
import { baseName } from "../lib/mediaWarnings";
import { useSettingSteps } from "../lib/settingSteps";
import { Switch } from "../ui/Switch";

/** What was heard on a track, in a word or two; null for a room track. */
const heardOn = (t: RoomTrack, all: RoomTrack[]) =>
  t.silent ? "Silent" : t.music ? (all.length > 1 && t.name.toUpperCase().endsWith("LR") ? "Has the music in it" : "The music") : null;

/** Which tracks are on in each take of the row, and whether the user picked them. */
const tracksOf = (room: RoomSound) =>
  room.recordings.filter((r) => r.tracks?.length).map((r) => ({ rec: r.id, on: r.tracks!.filter((t) => t.on).map((t) => t.name), chosen: !!r.tracks_set }));

function Take({ projectId, room, rec, disabled, onChanged }: { projectId: string; room: RoomSound; rec: Recording; disabled: boolean; onChanged: () => Promise<unknown> }) {
  const noteId = useId();
  const tracks = rec.tracks ?? [];
  const stored = tracks.map((t) => `${t.name}:${t.on}`).join();
  // the pressed switch stands until the project says the same
  const [to, setTo] = useState<{ name: string; on: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setTo(null), [stored]);
  const isOn = (t: RoomTrack) => (to?.name === t.name ? to.on : t.on);
  const on = tracks.filter(isOn);
  const steps = useSettingSteps();
  const live = useRef(room);
  live.current = room;
  const send = async (patch: Parameters<typeof api.patchRoom>[2]) => {
    await api.patchRoom(projectId, room.id, patch);
    await onChanged().catch(() => undefined); // saved: the jobs stream catches up
    return true;
  };
  const flip = async (t: RoomTrack) => {
    const next = { track: t.name, on: !isOn(t) };
    setTo({ name: t.name, on: next.on });
    setError(null);
    try {
      await steps.change(`${t.label} ${next.on ? "on" : "off"}`, async () => {
        const before = tracksOf(live.current); // now: an undo pressed just before has landed
        await send(next);
        return { undo: () => send({ tracks: before }), redo: () => send(next) };
      });
    } catch (e) {
      setError(describeError(e, "Couldn't change it. Try again."));
    } finally {
      setTo(null);
    }
  };
  const music = on.some((t) => t.music);
  if (tracks.length < 2 && !music) return null;
  return (
    <>
      {tracks.length > 1 && (
        <ul className="room-tracks plain" aria-label={`Tracks of ${room.label}`}>
          {tracks.map((t, i) => {
            const heard = heardOn(t, tracks);
            const last = isOn(t) && on.length === 1;
            return (
              <li key={t.name}>
                <Switch
                  label={t.label}
                  checked={isOn(t)}
                  disabled={disabled || !!to || last}
                  title={last ? "One track stays on" : t.files.map(baseName).join(", ")}
                  describedBy={heard ? `${noteId}-${i}` : undefined}
                  onChange={() => void flip(t)}
                />
                {heard && (
                  <span id={`${noteId}-${i}`} className="t-caption muted">
                    {heard}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {music && <p className="hint">{on.every((t) => t.music) ? "This is the music, not the room." : "The music will play twice."}</p>}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export default function RoomTracks({ projectId, room, disabled, onChanged }: { projectId: string; room: RoomSound; disabled: boolean; onChanged: () => Promise<unknown> }) {
  // a track of the same name in two takes is one choice (engine rooms.patch), so the takes' lists would say the same
  const rec = room.recordings.reduce<Recording | null>((a, r) => ((r.tracks?.length ?? 0) > (a?.tracks?.length ?? 0) ? r : a), null);
  return rec && <Take projectId={projectId} room={room} rec={rec} disabled={disabled} onChanged={onChanged} />;
}

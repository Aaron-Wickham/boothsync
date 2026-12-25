/**
 * The tracks of one take (a recorder writes a file per track, side by side): a switch each, on or off in the room
 * sound, and what the engine heard on it. A recording of one file has nothing to switch, only a word if it is the music.
 */
import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import type { Recording, RoomSound, RoomTrack } from "../api/types";
import { describeError } from "../lib/errors";
import { baseName } from "../lib/mediaWarnings";
import { Switch } from "../ui/Switch";

/** What was heard on a track, in a word or two; null for a room track. */
const heardOn = (t: RoomTrack, all: RoomTrack[]) =>
  t.silent ? "Silent" : t.music ? (all.length > 1 && t.name.toUpperCase().endsWith("LR") ? "Has the music in it" : "The music") : null;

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
  const flip = async (t: RoomTrack) => {
    setTo({ name: t.name, on: !isOn(t) });
    setError(null);
    try {
      await api.patchRoom(projectId, room.id, { track: t.name, on: !isOn(t) });
      await onChanged();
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

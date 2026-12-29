/** Music or room sound: what a sound file is for. Two choices, always in view. */
import { useState } from "react";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { describeError } from "../lib/errors";
import { baseName } from "../lib/mediaWarnings";
import { fileCount, soundRows } from "../lib/roomSound";
import { Segmented } from "../ui/Segmented";
import ConfirmDialog from "./ConfirmDialog";

type Kind = "music" | "room";

/** The room sound that becomes the music when the music becomes room sound (engine rooms.set_kind). */
const nextMusic = (project: Project) => {
  const rooms = project.room_sounds ?? [];
  return rooms.length === 1 && rooms[0].recordings.length === 1 && fileCount(rooms[0].recordings[0]) === 1 ? rooms[0] : null;
};

export default function SoundKind({ project, id, name, disabled, onChanged }: { project: Project; /** a room sound's id, or "music" */ id: string; name: string; disabled: boolean; onChanged: () => Promise<unknown> }) {
  const kind: Kind = id === "music" ? "music" : "room";
  const room = project.room_sounds?.find((r) => r.id === id);
  // the music is one file
  const joined = !!room && (room.recordings.length !== 1 || fileCount(room.recordings[0]) !== 1);
  /** what it would become, while that is being asked */
  const [asking, setAsking] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(to: Kind) {
    setBusy(true);
    setError(null);
    try {
      await api.setSoundKind(project.id, id, to);
      setAsking(null);
      await onChanged();
    } catch (e) {
      setError(describeError(e, "Couldn't change it. Try again."));
    } finally {
      setBusy(false);
    }
  }
  // a new music clears every start time: asked first when there is one to lose
  const loses = Object.keys(project.sync).length > 0 || (!!project.master_audio && soundRows(project).some((c) => c.recordings.length > 0 && c.id !== id));
  const rise = kind === "music" ? nextMusic(project) : null;
  const old = project.master_audio ? baseName(project.master_audio.path) : null;
  const swap = kind === "room" ? (old ? `${old} becomes a room sound.` : "") : rise ? `${rise.label} becomes the music.` : "You choose the music next.";
  return (
    <>
      <Segmented<Kind>
        label={`What ${name} is`}
        size="sm"
        value={kind}
        disabled={disabled || busy}
        options={[
          { value: "music", label: "Music", title: joined ? "Several files can't be the music." : "Every camera lines up to it", disabled: joined },
          { value: "room", label: "Room sound", title: "The room, recorded by its own recorder" },
        ]}
        onChange={(to) => (loses ? setAsking(to) : void change(to))}
      />
      {error && !asking && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {asking && (
        <ConfirmDialog
          title={asking === "music" ? `Use ${name} as the music?` : "Use the music as room sound?"}
          confirmLabel={asking === "music" ? "Use as the music" : "Use as room sound"}
          busyLabel="Changing…"
          busy={busy}
          error={error}
          onConfirm={() => void change(asking)}
          onCancel={() => {
            setAsking(null);
            setError(null);
          }}
        >
          {`${swap} Everything syncs again, and start times set by hand are cleared. Your files are not touched.`.trim()}
        </ConfirmDialog>
      )}
    </>
  );
}

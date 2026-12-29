/**
 * A room sound on Import: a recorder in the room, on the cameras' grid. The shape of its sound where a camera has
 * its picture, its name, length and status; then what it is for and which of its channels and tracks are used.
 */
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Job, Project, RoomSound } from "../api/types";
import { describeError } from "../lib/errors";
import { lengthLabel } from "../lib/mediaWarnings";
import { NAME_LIMIT } from "../lib/path";
import { soundRows } from "../lib/roomSound";
import { useSettingSteps } from "../lib/settingSteps";
import { outAndBack, takeRecordings } from "../lib/takeOut";
import { Icon } from "../ui/Icon";
import { MenuButton } from "../ui/Menu";
import { Segmented } from "../ui/Segmented";
import { StatusDot } from "../ui/StatusDot";
import { cameraStatus, TONE_DOT } from "./CameraCard";
import RecordingRow from "./RecordingRow";
import RoomTracks from "./RoomTracks";
import RoomWave from "./RoomWave";
import SoundKind from "./SoundKind";

/** Which two of a recorder's channels are the room sound, as visible choices. Nothing with two channels or fewer. */
export function ChannelPick({ projectId, room, disabled, onChanged }: { projectId: string; room: RoomSound; disabled?: boolean; onChanged: () => Promise<unknown> | void }) {
  const stored = room.recordings[0]?.audio_pair ?? 0;
  // the pressed choice stands until the project says the same
  const [to, setTo] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setTo(null), [stored]);
  const [error, setError] = useState<string | null>(null);
  const steps = useSettingSteps();
  const live = useRef(stored);
  live.current = stored;
  if (!room.channels.length) return null;
  const send = async (first: number) => {
    await api.patchRoom(projectId, room.id, { audio_pair: first });
    await Promise.resolve(onChanged()).catch(() => undefined); // saved: the jobs stream catches up
    return true;
  };
  const pick = async (first: number) => {
    setTo(first);
    setBusy(true);
    setError(null);
    try {
      await steps.change(`${room.label}: ${room.channels.find((c) => c.first === first)?.label ?? "channels"}`, async () => {
        const was = live.current; // now: an undo pressed just before has landed
        await send(first);
        return { undo: () => send(was), redo: () => send(first) };
      });
    } catch (e) {
      setTo(null);
      setError(describeError(e, "Couldn't change it. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Segmented label={`Channels of ${room.label}`} size="sm" value={to ?? stored} disabled={disabled || busy} options={room.channels.map((c) => ({ value: c.first, label: c.label }))} onChange={(v) => void pick(v)} />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

interface Props {
  project: Project;
  room: RoomSound;
  jobs: Job[];
  jobEta: Record<string, number>;
  readOnly: boolean;
  onChanged: () => Promise<unknown>;
  upsertJob: (job: Job) => void;
}

export default function RoomCard({ project, room, jobs, jobEta, readOnly, onChanged, upsertJob }: Props) {
  const labelId = useId();
  const detailsId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const done = useRef(false);
  const refocus = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const label = saved ?? room.label;
  const row = soundRows(project).find((c) => c.id === room.id)!;
  const status = cameraStatus(project, row, jobs, false, true);
  const editing = draft !== null;

  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      renameRef.current?.focus();
    }
  }, [editing]);

  const steps = useSettingSteps();
  const live = useRef(room.label);
  live.current = room.label;
  async function commit(keep: boolean, focus: boolean) {
    done.current = true;
    refocus.current = focus;
    const v = (draft ?? "").trim();
    setDraft(null);
    if (!keep || !v || v === label) return;
    setSaved(v);
    setError(null);
    try {
      const send = async (to: string) => {
        await api.patchRoom(project.id, room.id, { label: to });
        await onChanged().catch(() => undefined); // saved: the next refetch catches up
        return true;
      };
      await steps.change(`Rename to ${v}`, async () => {
        const was = live.current;
        await send(v);
        return { undo: () => send(was), redo: () => send(v) };
      });
    } catch (e) {
      setError(`Couldn't save the name. ${describeError(e, "Try again.")}`.trim());
    } finally {
      setSaved(null);
    }
  }

  async function addFiles() {
    setError(null);
    setPicking(true);
    try {
      const { paths } = await api.pick("sounds");
      if (paths.length) {
        await steps.change(`Add files to ${label}`, async () => {
          const { added } = await api.addSounds(project.id, paths, room.id);
          await onChanged();
          if (!added.length) return null; // they joined a take that was here: not a step
          const { out, back } = outAndBack(project.id, takeRecordings(project.id, added), onChanged);
          return { undo: out, redo: back };
        });
      }
    } catch (e) {
      setError(describeError(e, "Couldn't add those files. Try again."));
    } finally {
      setPicking(false);
    }
  }

  async function remove() {
    setRemoving(true);
    setError(null);
    const { out, back } = outAndBack(project.id, async () => [(await api.deleteRoom(project.id, room.id)).removed], onChanged);
    try {
      await steps.change(`Remove ${label}`, async () => ((await out()) ? { undo: back, redo: out, said: `Removed ${label}` } : null));
    } catch (e) {
      setError(describeError(e, "Couldn't remove it. Try again."));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section ref={cardRef} className="panel cam-card room-card" aria-labelledby={labelId}>
      <div className="cam-pic-wrap">
        <RoomWave projectId={project.id} recordings={room.recordings} />
      </div>
      <div className="cam-main">
        <div className="cam-foot">
          {editing ? (
            <>
              <input
                className="input cam-label-input"
                aria-label="Room sound name"
                autoFocus
                maxLength={NAME_LIMIT}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commit(true, true);
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    void commit(false, true);
                  }
                }}
                onBlur={() => !done.current && void commit(true, false)}
              />
              <span id={labelId} className="sr-only">
                {label}
              </span>
            </>
          ) : (
            <>
              <h2 id={labelId} className="cam-label" title={label}>
                {label}
              </h2>
              <button
                ref={renameRef}
                type="button"
                className="btn ghost icon-btn sm cam-rename"
                aria-label={`Rename ${label}`}
                disabled={readOnly}
                onClick={() => {
                  done.current = false;
                  setDraft(label);
                }}
              >
                <Icon name="rename" />
              </button>
            </>
          )}
          <span className="grow" />
          <span className="t-label muted cam-spec">{lengthLabel(room.recordings.reduce((n, r) => n + r.duration_s, 0))}</span>
          <span className={`cam-status tone-${status.tone}`}>
            <StatusDot kind={TONE_DOT[status.tone]} />
            {status.label}
          </span>
          <MenuButton
            label={`Actions for ${label}`}
            trigger="more"
            triggerClass="btn ghost"
            disabled={readOnly}
            items={[
              { label: "Add files…", disabled: picking, onSelect: () => void addFiles() },
              { label: "Remove room sound", danger: true, divider: true, disabled: removing, onSelect: () => void remove() },
            ]}
          />
        </div>
        <div className="cam-held">
          <div className="room-choices">
            <SoundKind project={project} id={room.id} name={label} disabled={readOnly} onChanged={onChanged} />
            <ChannelPick projectId={project.id} room={room} disabled={readOnly} onChanged={onChanged} />
          </div>
          <span className="grow" />
          <button type="button" className="btn ghost sm cam-details-btn" aria-expanded={open} aria-controls={detailsId} aria-label={`Details for ${label}`} onClick={() => setOpen((o) => !o)}>
            Details
            <span className="disclosure-glyph">
              <Icon name="chevronRight" />
            </span>
          </button>
        </div>
        <RoomTracks projectId={project.id} room={room} disabled={readOnly} onChanged={onChanged} />
        {picking && <p className="hint">The Finder picker may be behind this window.</p>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <ul id={detailsId} className="cam-recs plain" data-open={open || undefined}>
        {room.recordings.map((r) => (
          <RecordingRow
            key={r.id}
            rec={r}
            project={project}
            jobs={jobs}
            jobEta={jobEta}
            readOnly={readOnly}
            open={open}
            onChanged={onChanged}
            upsertJob={upsertJob}
            onRemoved={() => cardRef.current?.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')?.focus()}
          />
        ))}
      </ul>
    </section>
  );
}

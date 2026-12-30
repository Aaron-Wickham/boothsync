/** Export's clips column: one set of settings for every clip. Each clip's own cuts and framing are on Clips. */
import { useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { Camera, Clip, RoomSound } from "../api/types";
import { CLIP_LENGTHS, FADE_OUT_FLOOR, lengthOf, tileName } from "../lib/clipsStep";
import { plural } from "../lib/editPanel";
import { secs } from "../lib/exportPanel";
import type { ClipsHook } from "../lib/useClips";
import type { ExportVideo } from "../lib/useExportVideo";
import type { Renders } from "../lib/useRenders";
import { Panel } from "../ui/Panel";
import { Rows } from "../ui/Rows";
import { Section, WarnValue } from "../ui/Section";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { useToast } from "../ui/Toast";
import { AllSettings } from "./AllSettings";
import { ClipCrowdSection } from "./clips/ClipCrowd";
import { FADE_OUT_PRESETS } from "./clips/ClipPanel";
import { VideoSection } from "./VideoPresets";
import { WatermarkSection } from "./WatermarkSettings";

interface Props {
  projectId: string;
  projectName: string;
  hook: ClipsHook;
  /** the ones picked, best first; never empty */
  clips: Clip[];
  video: ExportVideo;
  renders: Renders;
  cameras: Camera[];
  rooms?: RoomSound[];
  roomCameraId: string | null;
  soundVersion: string;
  setPlays: boolean;
  onHear: () => void;
  onReveal: (path: string) => void;
  disabled: boolean;
  foot?: ReactNode;
}

export function ExportClips({ projectId, projectName, hook, clips, video, renders, cameras, rooms, roomCameraId, soundVersion, setPlays, onHear, onReveal, disabled, foot }: Props) {
  const toast = useToast();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>("Video");
  const [busy, setBusy] = useState(false);
  const [lengthNote, setLengthNote] = useState<string | null>(null);
  const [fadeFailed, setFadeFailed] = useState(false);
  const ids = clips.map((c) => c.id);
  const length = lengthOf(clips);
  const { refetch } = hook;

  const setLength = async (seconds: number) => {
    setBusy(true);
    setLengthNote(null);
    try {
      const r = await api.setClipsLength(projectId, ids, seconds);
      await refetch();
      if (r.refused.length) return setLengthNote(`${r.refused.length === 1 ? "1 clip was" : `${r.refused.length} clips were`} left as before. ${r.refused[0].detail}`);
      const undo = () =>
        void api
          .setClipsSpans(projectId, r.before)
          .then(() => refetch())
          .catch(() => setLengthNote("Couldn't undo the length change. Try again."));
      if (r.changed.length) toast(`${plural(r.changed.length, "clip")} made ${seconds} seconds long.`, { action: { label: "Undo", onClick: undo } });
    } catch {
      setLengthNote("Couldn't change the length. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const fades = [...new Set(clips.map((c) => Math.round(c.fade_out_s * 2) / 2))];
  const fade = fades.length === 1 ? fades[0] : null;
  const fadeOptions: RadioOption<number>[] = [...new Set([...FADE_OUT_PRESETS, ...(fade === null ? [] : [fade])])]
    .sort((a, b) => a - b)
    .map((v) => (v === 0 ? { value: 0, label: "Off", title: FADE_OUT_FLOOR } : { value: v, label: secs(v) }));
  const first = tileName(clips[0].name);

  return (
    <Panel title="Clips" label="Clip settings" className="edit-panel export-clips" count={clips.length > 1 ? `Same for all ${clips.length}` : undefined} foot={foot}>
      <Rows open={open} onOpen={setOpen}>
        <VideoSection projectId={projectId} video={video} length={clips.reduce((n, c) => n + c.seconds, 0)} onAll={() => setAll(true)} tip="How every clip is saved." disabled={disabled} />
        <Section title="Length" value={lengthNote ? <WarnValue>Not all changed</WarnValue> : length ? secs(length) : "As cut"} tip="Each clip ends on the last bar line before it.">
          <Segmented<number>
            label="Clip length"
            options={[...(length === null ? [{ value: 0, label: "As cut" }] : []), ...CLIP_LENGTHS.map((v) => ({ value: v, label: secs(v) }))]}
            value={length ?? 0}
            onChange={(v) => v !== (length ?? 0) && void setLength(v)}
            disabled={disabled || busy}
          />
          {lengthNote && (
            <p className="field-error" role="alert">
              {lengthNote}
            </p>
          )}
        </Section>
        <WatermarkSection video={video} onAll={() => setAll(true)} disabled={disabled} />
        <ClipCrowdSection projectId={projectId} clip={clips[0]} cameras={cameras} rooms={rooms} hook={hook} roomCameraId={roomCameraId} off={disabled} setPlays={setPlays || open !== "Crowd sound"} onHear={onHear} soundVersion={soundVersion} />
        <Section title="Fade out" value={fadeFailed ? <WarnValue>Not changed</WarnValue> : fade === null ? "Mixed" : fade ? secs(fade) : "Off"} tip="At the end of each clip">
          <Segmented<number>
            label="Fade out length"
            options={fadeOptions}
            value={fade ?? -1}
            onChange={(v) => {
              setFadeFailed(false);
              if (v !== fade) void hook.setFadeOutMany(ids, v).then((ok) => setFadeFailed(!ok));
            }}
            disabled={disabled}
          />
          {fadeFailed && (
            <p className="field-error" role="alert">
              Couldn't change the fade out. Try again.
            </p>
          )}
        </Section>
        <Section title="File names" value="Set · Song · Drop" tip="With the day and time it was saved after it">
          <p className="t-label file-name">{[projectName, first.song, first.part].filter(Boolean).join(" · ")}</p>
        </Section>
      </Rows>
      {all && <AllSettings projectId={projectId} which="clip" name="All your clips" clipId={clips[0].id} length={clips[0].seconds} video={video} renders={renders} onReveal={onReveal} onClose={() => setAll(false)} disabled={disabled} />}
    </Panel>
  );
}

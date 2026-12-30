/**
 * The Export panel's newer sound controls (engine api/export_features.py), shared with the clip panel where they
 * fit: the room mic as picture tiles with an Auto tile (each with its score's reason in one line), the room
 * camera's mic distance as presets (and the engine's estimate when it has one), Remove the PA and Ride the music
 * (while the crowd is on), and Loudness (Off / YouTube −14 / Custom, the custom value as presets) with the
 * measured mix in one line.
 */
import "../styles/export-extras.css";
import { useEffect, useId, useState } from "react";
import { api, getMicDelay, patchCameraMic } from "../api/client";
import type { Camera, ExportView, LoudnessInfo, LoudnessMode, MicDelay, PaMethod, RoomSound } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { LUFS_PRESETS, loudnessLine, loudnessTitle, metres, MIC_PRESETS, micReason, num, YOUTUBE_LUFS } from "../lib/exportExtras";
import { reachText } from "../lib/exportPanel";
import { useSettingSteps } from "../lib/settingSteps";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { TileGrid } from "../ui/Tile";
import CamChip from "./CamChip";
import { TilePicture } from "./CameraTiles";
import RoomWave from "./RoomWave";

export const AUTO = "auto";

/**
 * Room mic: an Auto tile, then each room sound (the shape of its sound), then each camera's picture tile; under each name one short line (Auto: the camera it picks;
 * a camera: what its score lost on, "Clean, steady sound" when nothing, "No sound"). A radiogroup: arrows move and pick.
 * `value` null is Auto.
 */
export function RoomMicTiles({ projectId, cameras, rooms = [], view, value, onChange, disabled, describedBy }: {
  projectId: string;
  cameras: Camera[];
  rooms?: RoomSound[];
  view: ExportView;
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const mics = view.room_mics ?? [];
  const autoId = mics.find((m) => m.auto)?.camera_id ?? (value === null ? view.room_camera_id : null);
  const autoLabel = view.cameras.find((c) => c.camera_id === autoId)?.label ?? null;
  return (
    <TileGrid
      label="Room mic"
      describedBy={describedBy}
      disabled={disabled}
      value={value ?? AUTO}
      onChange={(id) => onChange(id === AUTO ? null : id)}
      options={[
        {
          value: AUTO,
          name: "Auto",
          caption: autoLabel ? `Picks ${autoLabel}` : "The best sound",
          title: rooms.length ? "Your room sound, when it is lined up. Else the camera with the cleanest, steadiest sound." : "BoothSync picks the camera with the cleanest, steadiest sound.",
          picture: <span className="room-mic-auto"><Icon name="auto" size={20} /></span>,
        },
        ...view.cameras.map((c) => {
          const mic = mics.find((m) => m.camera_id === c.camera_id);
          const cam = cameras.find((x) => x.id === c.camera_id);
          const room = rooms.find((x) => x.id === c.camera_id);
          return {
            value: c.camera_id,
            name: c.label,
            caption: c.has_sound ? (micReason(mic) ?? undefined) : "No sound",
            title: c.has_sound ? [reachText(c), ...(mic?.why ?? [])].join(" · ") : "No sound",
            disabled: !c.has_sound,
            picture: room ? <RoomWave projectId={projectId} recordings={room.recordings} /> : cam ? <TilePicture projectId={projectId} camera={cam} /> : undefined,
            badge: !room && <CamChip n={cameraNumber(cameras, c.camera_id)} color={cameraColor(cameras, c.camera_id)} reuse={cameraReuses(cameras, c.camera_id)} />,
          };
        }),
      ]}
    />
  );
}

/**
 * The room camera's mic distance from the speakers: 0 / 5 / 10 / 20 m (a saved value that is none of them shows as
 * its own option), and "Estimate · 14 m" once the engine has measured one from the lights. Its sound arrives that
 * much late, so the export moves its picture back.
 */
export function MicDistance({ projectId, camera, room = false, onSaved, disabled }: { projectId: string; camera: Pick<Camera, "id" | "label" | "mic_distance_m">; /** a room sound: it has no picture to measure the distance from */ room?: boolean; onSaved?: () => void; disabled?: boolean }) {
  const id = useId();
  const saved = camera.mic_distance_m ?? 0;
  const [value, setValue] = useState(saved);
  const [failed, setFailed] = useState(false);
  const steps = useSettingSteps();
  const [estimate, setEstimate] = useState<MicDelay | null>(null);
  useEffect(() => setValue(saved), [saved, camera.id]);
  useEffect(() => {
    let live = true;
    setEstimate(null);
    if (room) return;
    getMicDelay(projectId, camera.id).then(
      (d) => live && setEstimate(d),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, camera.id, room]);

  const save = (m: number) => {
    const before = value;
    setValue(m);
    setFailed(false);
    const send = (d: number) => async () => {
      await (room ? api.patchRoom(projectId, camera.id, { mic_distance_m: d }) : patchCameraMic(projectId, camera.id, d));
      onSaved?.();
      return true;
    };
    steps.save(`${camera.label} mic distance`, send(m), send(before)).then(
      undefined,
      () => {
        setValue(before);
        setFailed(true);
      },
    );
  };
  const est = estimate?.distance_m != null ? Math.round(estimate.distance_m) : null;
  const values = [...new Set([...MIC_PRESETS, Math.round(value * 10) / 10])].sort((a, b) => a - b);
  const options: RadioOption<number>[] = values.map((m) => ({ value: m, label: metres(m), title: m === 0 ? "Right by the speakers: no change" : `${metres(m)} from the speakers` }));
  return (
    <div className="group" role="group" aria-label={`${camera.label} mic distance`} title={room ? "How far this recorder was from the speakers. It plays that much later, as it was heard there." : "How far this camera's mic was from the speakers. Its sound arrives late, so its picture is moved back to match."}>
      <Row label="Mic distance" aligned>
        <Segmented label={`${camera.label}'s mic distance`} options={options} value={Math.round(value * 10) / 10} onChange={(m) => m !== value && save(m)} disabled={disabled} describedBy={failed ? `${id}-fail` : undefined} />
      </Row>
      {est !== null && est !== Math.round(value) && (
        <Button disabled={disabled} title="Measured from the lights following the music" onClick={() => save(est)}>
          {`Use our estimate, ${metres(est)}`}
        </Button>
      )}
      {failed && (
        <p id={`${id}-fail`} className="save-state danger-text" role="alert">
          Couldn't save the mic distance. Try again.
        </p>
      )}
    </div>
  );
}

/** Remove the PA (with Subtract / Filter while on) and Ride the music: how the crowd bed is made. */
export function CrowdShaping({ removePa, method, ride, onChange, disabled, showMethod = true }: {
  removePa: boolean;
  method: PaMethod;
  ride: boolean;
  onChange: (p: { removePa?: boolean; method?: PaMethod; ride?: boolean }) => void;
  disabled?: boolean;
  /** the clip panel has no method of its own (it follows the full set's) */
  showMethod?: boolean;
}) {
  return (
    <>
      <Switch label="Remove the PA" title="Take the speakers' music out of the crowd sound, so only the room is left." checked={removePa} disabled={disabled} onChange={() => onChange({ removePa: !removePa })} />
      {removePa && showMethod && (
        <Row label="How" aligned>
          <Segmented<PaMethod>
            label="How to remove the PA"
            value={method}
            disabled={disabled}
            options={[
              { value: "subtract", label: "Subtract", title: "Take the music out of the room's sound" },
              { value: "high_pass", label: "Filter", title: "Cut the low end, where the PA is loudest" },
            ]}
            onChange={(m) => m !== method && onChange({ method: m })}
          />
        </Row>
      )}
      <Switch label="Ride the music" title="The crowd lifts in breakdowns and swells into each drop." checked={ride} disabled={disabled} onChange={() => onChange({ ride: !ride })} />
    </>
  );
}

/**
 * Loudness: Off / YouTube −14 / Custom, and with Custom its value as presets (−16 / −14 / −12 / −9 LUFS, plus a
 * saved value that is none of them). `measured`: the mix's measure, in one line once known; `onMeasure` adds a
 * quiet Measure button while it isn't.
 */
export function LoudnessControl({ mode, custom, onChange, disabled, measured, onMeasure, measuring, measureFailed }: {
  mode: LoudnessMode;
  custom: number;
  onChange: (p: { mode?: LoudnessMode; custom?: number }) => void;
  disabled?: boolean;
  measured?: LoudnessInfo | null;
  onMeasure?: () => void;
  measuring?: boolean;
  measureFailed?: boolean;
}) {
  const id = useId();
  const presets = [...new Set([...LUFS_PRESETS, custom])].sort((a, b) => a - b);
  return (
    <Section title="Loudness" value={mode === "off" ? "Off" : mode === "youtube" ? "YouTube" : `${num(custom)} LUFS`} tip="Turn the whole mix up or down to reach a loudness, without distorting.">
      <Segmented<LoudnessMode>
        label="Loudness"
        value={mode}
        disabled={disabled}
        options={[
          { value: "off", label: "Off", title: "Leave the mix as it is" },
          { value: "youtube", label: "YouTube", title: `The loudness YouTube plays at (${num(YOUTUBE_LUFS)} LUFS)` },
          { value: "custom", label: "Custom" },
        ]}
        onChange={(m) => m !== mode && onChange({ mode: m })}
      />
      {mode === "custom" && (
        <Row label="Level" aligned>
          <Segmented<number>
            label="Loudness level"
            value={custom}
            disabled={disabled}
            options={presets.map((v) => ({ value: v, label: num(v), title: `${num(v)} LUFS` }))}
            onChange={(v) => v !== custom && onChange({ custom: v })}
          />
        </Row>
      )}
      {measured ? (
        <p className="t-caption loudness-measured" title={loudnessTitle(measured, mode)}>
          {loudnessLine(measured)}
          <span className="sr-only">{` · ${loudnessTitle(measured, mode)}`}</span>
        </p>
      ) : (
        onMeasure && (
          <div className="btn-row">
            <Button disabled={disabled} busy={measuring} busyLabel="Measuring…" aria-describedby={measureFailed ? `${id}-fail` : undefined} title="Measure the mix as it would export now" onClick={onMeasure}>
              Measure the mix
            </Button>
            {measureFailed && (
              <p id={`${id}-fail`} className="t-caption danger-text disabled-reason" role="alert">
                Couldn't measure. Try again.
              </p>
            )}
          </div>
        )
      )}
    </Section>
  );
}

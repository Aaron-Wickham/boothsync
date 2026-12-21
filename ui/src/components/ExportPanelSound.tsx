/**
 * The Export panel's newer sound controls (engine api/export_features.py), shared with the clip panel where they
 * fit: the room mic as picture tiles with an Auto tile (each with its score's reason in one line), the room
 * camera's mic distance as presets (and the engine's estimate when it has one), Remove the PA and Ride the music
 * (while the crowd is on), and Loudness (Off / YouTube −14 / Custom, the custom value as presets) with the
 * measured mix in one line.
 */
import "../styles/export-extras.css";
import { useEffect, useId, useRef, useState } from "react";
import { getMicDelay, patchCameraMic } from "../api/client";
import type { Camera, ExportView, LoudnessInfo, LoudnessMode, MicDelay, PaMethod } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { LUFS_PRESETS, loudnessLine, loudnessTitle, metres, MIC_PRESETS, micReason, num, YOUTUBE_LUFS } from "../lib/exportExtras";
import { reachText } from "../lib/exportPanel";
import { Icon } from "../ui/Icon";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import CamChip from "./CamChip";
import { TilePicture } from "./CameraTiles";

export const AUTO = "auto";

interface MicTile {
  id: string;
  name: string;
  line: string | null;
  title?: string;
  disabled?: boolean;
  cam: Camera | null;
}

/**
 * Room mic: an Auto tile, then each camera's picture tile; under each name one short line (Auto: the camera it picks;
 * a camera: what its score lost on, "Clean, steady sound" when nothing, "No sound"). A radiogroup: arrows move and pick.
 * `value` null is Auto.
 */
export function RoomMicTiles({ projectId, cameras, view, value, onChange, disabled, describedBy }: {
  projectId: string;
  cameras: Camera[];
  view: ExportView;
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const uid = useId();
  const mics = view.room_mics ?? [];
  const autoId = mics.find((m) => m.auto)?.camera_id ?? (value === null ? view.room_camera_id : null);
  const autoLabel = view.cameras.find((c) => c.camera_id === autoId)?.label ?? null;
  const tiles: MicTile[] = [
    { id: AUTO, name: "Auto", line: autoLabel ? `Picks ${autoLabel}` : "The best sound", title: "BoothSync picks the camera with the cleanest, steadiest sound.", cam: null },
    ...view.cameras.map((c) => ({
      id: c.camera_id,
      name: c.label,
      line: c.has_sound ? micReason(mics.find((m) => m.camera_id === c.camera_id)) : "No sound",
      title: c.has_sound ? reachText(c) : "No sound",
      disabled: !c.has_sound,
      cam: cameras.find((x) => x.id === c.camera_id) ?? null,
    })),
  ];
  const chosen = value ?? AUTO;
  const pick = (id: string) => onChange(id === AUTO ? null : id);
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    let n = i;
    for (let k = 0; k < tiles.length; k++) {
      n = (n + d + tiles.length) % tiles.length;
      if (!tiles[n].disabled) break;
    }
    if (n === i || tiles[n].disabled) return;
    pick(tiles[n].id);
    window.requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  return (
    <div className="cam-choice room-mics" role="radiogroup" aria-label="Room mic" aria-describedby={describedBy} ref={ref}>
      {tiles.map((t, i) => {
        const on = t.id === chosen;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={t.name}
            aria-describedby={t.line ? `${uid}-${i}` : undefined}
            className={`cam-choice-tile${on ? " on" : ""}`}
            title={t.title}
            disabled={disabled || t.disabled}
            tabIndex={on ? 0 : -1}
            onClick={() => !on && pick(t.id)}
            onKeyDown={(e) => move(e, i)}
          >
            {t.cam ? (
              <TilePicture projectId={projectId} camera={t.cam} />
            ) : (
              <span className="cam-tile-pic room-mic-auto" aria-hidden="true">
                <Icon name="auto" size={20} />
              </span>
            )}
            <span className="cam-choice-name">
              {t.cam && <CamChip n={cameraNumber(cameras, t.id)} color={cameraColor(cameras, t.id)} reuse={cameraReuses(cameras, t.id)} />}
              <span>{t.name}</span>
            </span>
            {t.line && (
              <span id={`${uid}-${i}`} className="room-mic-line muted">
                {t.line}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The room camera's mic distance from the speakers: 0 / 5 / 10 / 20 m (a saved value that is none of them shows as
 * its own option), and "Estimate · 14 m" once the engine has measured one from the lights. Its sound arrives that
 * much late, so the export moves its picture back.
 */
export function MicDistance({ projectId, camera, onSaved, disabled }: { projectId: string; camera: Camera; onSaved?: () => void; disabled?: boolean }) {
  const id = useId();
  const saved = camera.mic_distance_m ?? 0;
  const [value, setValue] = useState(saved);
  const [failed, setFailed] = useState(false);
  const [estimate, setEstimate] = useState<MicDelay | null>(null);
  useEffect(() => setValue(saved), [saved, camera.id]);
  useEffect(() => {
    let live = true;
    setEstimate(null);
    getMicDelay(projectId, camera.id).then(
      (d) => live && setEstimate(d),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, camera.id]);

  const save = (m: number) => {
    const before = value;
    setValue(m);
    setFailed(false);
    patchCameraMic(projectId, camera.id, m).then(
      () => onSaved?.(),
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
    <div className="stack-tight mic-distance" role="group" aria-label={`${camera.label} mic distance`}>
      <div className="row mic-distance-row">
        <span className="muted term" title="How far this camera's mic was from the speakers. Its sound arrives late, so its picture is moved back to match.">
          Mic
        </span>
        <Segmented label={`${camera.label}'s mic distance`} size="sm" options={options} value={Math.round(value * 10) / 10} onChange={(m) => m !== value && save(m)} disabled={disabled} describedBy={failed ? `${id}-fail` : undefined} />
      </div>
      {est !== null && est !== Math.round(value) && (
        <button type="button" className="btn ghost sm mic-estimate" disabled={disabled} title="Measured from the lights following the music" onClick={() => save(est)}>
          {`Estimate · ${metres(est)}`}
        </button>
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
    <div className="stack-tight crowd-shaping">
      <div className="row crowd-pa-row">
        <Switch label="Remove the PA" title="Take the speakers' music out of the crowd sound, so only the room is left." checked={removePa} disabled={disabled} onChange={() => onChange({ removePa: !removePa })} />
        {removePa && showMethod && (
          <Segmented<PaMethod>
            label="How to remove the PA"
            size="sm"
            value={method}
            disabled={disabled}
            options={[
              { value: "subtract", label: "Subtract", title: "Take the master out of the camera's sound" },
              { value: "high_pass", label: "Filter", title: "Cut the low end, where the PA is loudest" },
            ]}
            onChange={(m) => m !== method && onChange({ method: m })}
          />
        )}
      </div>
      <Switch label="Ride the music" title="The crowd lifts in breakdowns and swells into each drop." checked={ride} disabled={disabled} onChange={() => onChange({ ride: !ride })} />
    </div>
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
    <div className="stack-tight loudness" role="group" aria-label="Loudness">
      <div className="row loudness-row">
        <span className="muted term" title="Turn the whole mix up or down to land on a loudness, never peaking over −1 dB.">
          Loudness
        </span>
        <Segmented<LoudnessMode>
          label="Loudness"
          size="sm"
          value={mode}
          disabled={disabled}
          options={[
            { value: "off", label: "Off", title: "Leave the mix as it is" },
            { value: "youtube", label: `YouTube ${num(YOUTUBE_LUFS)}`, title: `${num(YOUTUBE_LUFS)} LUFS, what YouTube plays at` },
            { value: "custom", label: "Custom" },
          ]}
          onChange={(m) => m !== mode && onChange({ mode: m })}
        />
      </div>
      {mode === "custom" && (
        <div className="row loudness-row">
          <span className="muted term">LUFS</span>
          <Segmented<number>
            label="Loudness, LUFS"
            size="sm"
            value={custom}
            disabled={disabled}
            options={presets.map((v) => ({ value: v, label: num(v), title: `${num(v)} LUFS` }))}
            onChange={(v) => v !== custom && onChange({ custom: v })}
          />
        </div>
      )}
      {measured ? (
        <p className="muted mono loudness-measured" title={loudnessTitle(measured, mode)}>
          {`Now ${loudnessLine(measured)}`}
          <span className="sr-only">{` · ${loudnessTitle(measured, mode)}`}</span>
        </p>
      ) : (
        onMeasure && (
          <div className="row">
            <button type="button" className="btn ghost sm" disabled={disabled || measuring} aria-busy={measuring || undefined} aria-describedby={measureFailed ? `${id}-fail` : undefined} title="Measure the mix as it would export now" onClick={onMeasure}>
              {measuring ? "Measuring…" : "Measure the mix"}
            </button>
            {measureFailed && (
              <span id={`${id}-fail`} className="danger-text loudness-fail" role="alert">
                Couldn't measure. Try again.
              </span>
            )}
          </div>
        )
      )}
    </div>
  );
}

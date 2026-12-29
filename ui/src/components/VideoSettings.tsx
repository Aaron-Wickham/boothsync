/** Every setting of a saved video (All settings' right side): picture, sound, file type, and the encoder's own under Advanced. */
import type { ReactNode } from "react";
import type { H264Level, H264Profile, ProresKind, Recipe, VideoCodec, VideoRate, VideoSize, VideoSound, VideoView } from "../api/types";
import type { ExportVideo } from "../lib/useExportVideo";
import { CODEC_WORD, needsMov, plainNumber, PRORES_WORD, qualityOf, setCodec, setQuality, setSize, setSound, type Quality } from "../lib/videoRecipe";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { TileGrid } from "../ui/Tile";
import { NumberInput } from "./NumberInput";
import { VideoShapeRows } from "./VideoShape";
import { WatermarkSettings } from "./WatermarkSettings";

/** A long list of short choices: tiles in as many columns as fit, under their name. */
function Many<T extends string>({ label, term, name = label, value, options, disabled, onChange }: {
  label: string;
  /** the trade's own word for it */
  term?: string;
  name?: string;
  value: T;
  options: { id: T; label: string; off?: string | null; title?: string }[];
  disabled?: boolean;
  onChange: (v: T) => void;
}) {
  return (
    <div className="all-many">
      <span className="t-label" aria-hidden="true">
        {label}
        {term && <span className="ui-term"> {term}</span>}
      </span>
      {/* one that is on already stays pickable, whatever it says: it is what the video has */}
      <TileGrid<T> label={name} min={62} className="short" value={value} disabled={disabled} onChange={onChange} options={options.map((o) => ({ value: o.id, name: o.label, title: o.off ?? o.title, disabled: !!o.off && o.id !== value }))} />
    </div>
  );
}

const PRORES_TITLE: Record<ProresKind, string> = {
  proxy: "Smallest, for a rough cut", lt: "Small, good for the web", "422": "Standard", hq: "For a master", "4444": "More color, very big", xq: "The most ProRes holds, huge",
};

const ORDER: ProresKind[] = ["proxy", "lt", "422", "hq", "4444", "xq"];
const KEYS = [0.5, 1, 2, 5];

export function VideoSettings({ projectId, video, view, recipe: r, oneFile, disabled, file }: {
  video: ExportVideo;
  view: VideoView;
  recipe: Recipe;
  projectId: string;
  /** what one file comes to now, in bytes */
  oneFile: number;
  disabled?: boolean;
  /** what else belongs to the file: its name and folder */
  file?: ReactNode;
}) {
  const { change } = video;
  const { made, options } = view;
  const set = (p: Partial<Recipe>) => change((x) => ({ ...x, ...p }));
  const quality = qualityOf(r);
  const keys = KEYS.includes(r.keyframe_s) ? KEYS : [...KEYS, r.keyframe_s].sort((a, b) => a - b);
  const ways: RadioOption<Quality>[] = [
    { value: "auto", label: "Auto", title: "Right for the size, the frame rate and the preset" },
    ...(quality === "before" ? [{ value: "before" as Quality, label: "As before", title: "What this project was set to in an older BoothSync" }] : []),
    { value: "rate", label: "Bitrate", title: "How much each second gets" },
    { value: "size", label: "File size", title: "The whole file stays under it" },
  ];
  return (
    <>
      <Section title="Video">
        <VideoShapeRows projectId={projectId} video={video} disabled={disabled} />
        <Row label="Format" aligned>
          <Segmented<VideoCodec>
            label="Video format"
            value={r.codec}
            disabled={disabled}
            options={[
              { value: "h264", label: CODEC_WORD.h264, title: "Plays everywhere" },
              { value: "hevc", label: CODEC_WORD.hevc, title: "Smaller files, and smoother dark walls (10-bit)" },
              { value: "prores", label: CODEC_WORD.prores, title: "Best quality, for an editor. Very big files." },
            ]}
            onChange={(c) => change((x) => setCodec(x, c))}
          />
        </Row>
        {r.codec === "prores" && (
          <Many<ProresKind> label="ProRes" name="ProRes type" value={r.prores} disabled={disabled} options={ORDER.map((id) => ({ id, label: PRORES_WORD[id], title: PRORES_TITLE[id] }))} onChange={(prores) => set({ prores })} />
        )}
        <Switch label="HDR" title={view.no_hdr ?? "Brighter lights on an HDR screen. This preview shows the normal picture."} checked={r.hdr} disabled={disabled || (!!view.no_hdr && !r.hdr)} onChange={() => set({ hdr: !r.hdr })} />
        {(view.no_hdr || r.hdr) && <p className="t-caption">{view.no_hdr ?? "The preview shows the normal picture"}</p>}
        <Many<VideoSize>
          label="Size"
          name="Video size"
          value={r.size}
          disabled={disabled}
          options={[
            { id: "project", label: "As cut", title: "The size of your project" },
            ...options.size.map((o) => ({ id: o.id as VideoSize, label: o.label, off: o.off, title: `${o.w} × ${o.h}` })),
            { id: "custom", label: "Custom", title: "A width and a height of your own" },
          ]}
          onChange={(size) => change((x) => setSize(x, size, made))}
        />
        {r.size === "custom" && (
          <>
            <NumberInput label="Width" unit="px" value={r.width} min={64} max={8192} whole disabled={disabled} onSave={(width) => set({ width })} />
            <NumberInput label="Height" unit="px" value={r.height} min={64} max={8192} whole disabled={disabled} onSave={(height) => set({ height })} />
          </>
        )}
        <Many<VideoRate> label="Frame rate" value={r.fps} disabled={disabled} options={options.fps.map((o) => ({ id: o.id as VideoRate, label: o.label, off: o.off, title: o.id === "source" ? "Same as the cameras" : undefined }))} onChange={(fps) => set({ fps })} />
        {r.codec !== "prores" && (
          <>
            <div className="all-many">
              <span className="t-label" aria-hidden="true">
                Quality
              </span>
              <Segmented<Quality> label="Video quality" value={quality} disabled={disabled} options={ways} onChange={(q) => change((x) => setQuality(x, q, made, oneFile))} />
            </div>
            {quality === "rate" && <NumberInput label="Average" name="Average bitrate" unit="Mbps" value={r.mbps} min={0.2} max={2000} disabled={disabled} onSave={(mbps) => change((x) => ({ ...x, mbps, max_mbps: x.max_mbps === null ? null : Math.max(mbps, x.max_mbps) }))} />}
            {quality === "rate" && r.codec === "h264" && <NumberInput label="Most" name="Most at once" unit="Mbps" value={made.max_mbps} min={r.mbps ?? 0.2} max={2000} disabled={disabled} onSave={(max_mbps) => set({ max_mbps })} />}
            {quality === "size" && <NumberInput label="Up to" name="Largest file" unit="GB" value={r.fit_gb} min={0.01} max={2000} disabled={disabled} onSave={(fit_gb) => set({ fit_gb })} />}
          </>
        )}
      </Section>
      <Section title="Sound">
        <Segmented<VideoSound>
          label="Sound format"
          value={r.sound}
          disabled={disabled}
          options={[
            { value: "aac", label: "AAC", title: "Plays everywhere" },
            { value: "pcm16", label: "16-bit", title: "Uncompressed, in a MOV" },
            { value: "pcm24", label: "24-bit", title: "Uncompressed, in a MOV, for a master" },
            { value: "none", label: "None", title: "No sound" },
          ]}
          onChange={(s) => change((x) => setSound(x, s))}
        />
        {r.sound === "aac" && (
          <Row label="Bitrate" aligned>
            <Segmented<Recipe["aac_kbps"]> label="Sound bitrate" value={r.aac_kbps} disabled={disabled} options={([128, 192, 256, 320] as const).map((v) => ({ value: v, label: String(v) }))} onChange={(aac_kbps) => set({ aac_kbps })} />
          </Row>
        )}
        {r.sound !== "none" && (
          <>
            <Row label="Sample rate" aligned>
              <Segmented<Recipe["hz"]> label="Sample rate" value={r.hz} disabled={disabled} options={[{ value: 48000, label: "48 kHz" }, { value: 44100, label: "44.1 kHz" }]} onChange={(hz) => set({ hz })} />
            </Row>
            <Row label="Channels" aligned>
              <Segmented<boolean> label="Channels" value={r.mono} disabled={disabled} options={[{ value: false, label: "Stereo" }, { value: true, label: "Mono" }]} onChange={(mono) => set({ mono })} />
            </Row>
          </>
        )}
      </Section>
      <WatermarkSettings video={video} view={view} mark={r.watermark} disabled={disabled} />
      <Section title="File type">
        <Segmented<Recipe["container"]>
          label="File type"
          value={r.container}
          disabled={disabled}
          options={[
            { value: "mp4", label: "MP4", disabled: needsMov(r) && r.container !== "mp4", title: needsMov(r) ? `${r.codec === "prores" ? "ProRes" : "Uncompressed sound"} needs a MOV` : "Plays everywhere" },
            { value: "mov", label: "MOV", title: "For Mac apps and editors" },
          ]}
          onChange={(container) => set({ container })}
        />
      </Section>
      {file}
      {r.codec !== "prores" && (
        <Section title="Advanced" collapsible defaultOpen={false} storageKey="boothsync:export-advanced">
          {r.codec === "h264" && (
            <>
              <Row label="Players" term="Profile" aligned>
                <Segmented<H264Profile> label="Players, profile" value={r.profile} disabled={disabled} options={[{ value: "high", label: "High", title: "Best picture, for anything recent" }, { value: "main", label: "Main", title: "For older players" }, { value: "baseline", label: "Baseline", title: "For very old players" }]} onChange={(profile) => set({ profile })} />
              </Row>
              <Many<string> label="Size limit" term="Level" name="Size limit, level" value={options.level.find((o) => o.id === r.level)?.off ? "auto" : r.level} disabled={disabled} options={options.level} onChange={(level) => set({ level: level as H264Level })} />
            </>
          )}
          <Row label="Full picture every" term="Keyframes" aligned>
            <Segmented<number> label="Full picture every, seconds between keyframes" value={r.keyframe_s} disabled={disabled} options={keys.map((v) => ({ value: v, label: `${plainNumber(v)} s`, title: v === 0.5 ? "As YouTube asks" : undefined }))} onChange={(keyframe_s) => set({ keyframe_s })} />
          </Row>
          <Switch label="Smaller file" term="B-frames" title="The same picture in a smaller file" checked={r.b_frames && !(r.codec === "h264" && r.profile === "baseline")} disabled={disabled || (r.codec === "h264" && r.profile === "baseline")} onChange={() => set({ b_frames: !r.b_frames })} />
        </Section>
      )}
    </>
  );
}

/**
 * The files you upload as they are: the MP4's size, quality and format with what they come to, the frame rate (the
 * editors' files run at it too), and the set's sound on its own (SoundCloud, Mixcloud). The button that saves the MP4 is in the panel's foot.
 */
import { useEffect, useRef, useState } from "react";
import type { ExportRate, ExportRates, ExportSettings, Mp3Quality, Mp4Info, RenderCodec, RenderQuality, RenderSize, SoundFile } from "../api/types";
import { fileSize, saveTime, sizeOptions } from "../lib/exportVideo";
import { SOUND, type Renders } from "../lib/useRenders";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { RenderStatus } from "./ExportPanelOut";

/** "Same" is as the cameras film. A rate no camera films is more frames than there are: off, unless it is the one set. */
export function FrameRate({ rate, value, disabled, onChange }: { rate: ExportRates; value: ExportRate; disabled?: boolean; onChange: (v: ExportRate) => void }) {
  return (
    <Section
      title="Frame rate"
      tip="For the video and for your editor's file"
      collapsible
      defaultOpen={false}
      storageKey="boothsync:export-rate"
      hold={rate.mixed || value !== "source"}
      action={<span className="t-data" title="Frames a second">{rate.value}</span>}
    >
      <Segmented<ExportRate>
        label="Frame rate"
        value={value}
        disabled={disabled}
        options={[
          { value: "source", label: "Same", title: `Same as the cameras (${rate.source})` },
          ...rate.choices.map((c) => ({ value: c.id as ExportRate, label: c.id, title: c.ok ? (c.rate === c.id ? undefined : c.rate) : "No camera films this fast", disabled: !c.ok && c.id !== value })),
        ]}
        onChange={(v) => v !== value && onChange(v)}
      />
      {rate.mixed && <p className="t-caption">{`Your cameras film at ${listed(rate.cameras)}.`}</p>}
      {rate.uneven && <p className="t-caption">{`Motion can stutter at ${rate.value}.`}</p>}
    </Section>
  );
}

const listed = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The artist in the sound files' tags, kept for the next set: ↵ or leaving the field saves it. */
function Artist({ value, disabled, onSave }: { value: string; disabled?: boolean; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const latest = useRef({ text, value, onSave });
  latest.current = { text, value, onSave };
  const commit = () => {
    const l = latest.current;
    if (l.text.trim() !== l.value) l.onSave(l.text.trim());
  };
  useEffect(() => () => commit(), []);
  return (
    <input
      className="input sound-artist"
      aria-label="Artist"
      title="Shown by music players"
      maxLength={200}
      value={text}
      disabled={disabled}
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

export function ExportVideoFile({ projectId, mp4, rate, fps, size, quality, codec, mp3, artist, onChange, onSound, renders, onReveal, disabled }: {
  projectId: string;
  mp4: Mp4Info | null;
  rate?: ExportRates;
  fps: ExportRate;
  size: RenderSize;
  quality: RenderQuality;
  codec: RenderCodec;
  mp3: Mp3Quality;
  /** absent on an older engine, which can't make an MP3 either */
  artist?: string;
  onChange: (p: Pick<Partial<ExportSettings>, "render_size" | "render_quality" | "render_codec" | "fps" | "mp3_quality" | "artist">) => void;
  onSound: (kind: SoundFile) => void;
  renders: Renders;
  onReveal: (path: string) => void;
  disabled?: boolean;
}) {
  const sound = renders.active(SOUND) || renders.state(SOUND).starting;
  return (
    <>
      <Section title="Video" tip="The whole set as one video, ready to upload.">
        {mp4 && (
          <Row label="Size" aligned>
            <Segmented<RenderSize> label="Video size" value={size} disabled={disabled} options={sizeOptions(mp4.project_height, size)} onChange={(v) => v !== size && onChange({ render_size: v })} />
          </Row>
        )}
        {codec !== "prores" && (
          <Row label="Quality" aligned>
            <Segmented<RenderQuality>
              label="Video quality"
              value={quality}
              disabled={disabled}
              options={[
                { value: "small", label: "Small", title: "Half the file size. Dark, busy light can look blocky." },
                { value: "standard", label: "Good", title: "Right for YouTube" },
                { value: "best", label: "Best", title: "Nearly twice the file size" },
              ]}
              onChange={(v) => v !== quality && onChange({ render_quality: v })}
            />
          </Row>
        )}
        <Row label="Format" aligned>
          <Segmented<RenderCodec>
            label="Video format"
            value={codec}
            disabled={disabled}
            options={[
              { value: "h264", label: "H.264", title: "Plays everywhere" },
              { value: "hevc", label: "HEVC", title: "Smaller files, and smoother dark walls (10-bit)" },
              { value: "prores", label: "ProRes", title: "Best quality, for an editor. Very big files." },
            ]}
            onChange={(c) => c !== codec && onChange({ render_codec: c })}
          />
        </Row>
        {mp4 && (
          <Row label="About" aligned>
            <span className="t-data" title="An estimate: how long it takes depends on this Mac">{`${fileSize(mp4.bytes)}, ${saveTime(mp4.render_s)} to save`}</span>
          </Row>
        )}
      </Section>
      {rate && <FrameRate rate={rate} value={fps} disabled={disabled} onChange={(v) => onChange({ fps: v })} />}
      <Section title="Sound only" tip="The set's sound as one file, for SoundCloud or Mixcloud: the same mix as the video.">
        <div className="btn-row">
          <Button disabled={disabled || sound} title="Full quality, a big file" onClick={() => onSound("wav")}>
            Save WAV
          </Button>
          <Button disabled={disabled || sound} title="Smaller, 320 kbit/s" onClick={() => onSound("m4a")}>
            Save M4A
          </Button>
          {artist !== undefined && (
            <Button disabled={disabled || sound} title="Plays everywhere, with the tracklist as chapters" onClick={() => onSound("mp3")}>
              Save MP3
            </Button>
          )}
        </div>
        {artist !== undefined && (
          <>
            <Row label="MP3 quality" aligned>
              <Segmented<Mp3Quality>
                label="MP3 quality"
                value={mp3}
                disabled={disabled}
                options={[
                  { value: "standard", label: "Standard", title: "A smaller file" },
                  { value: "high", label: "High", title: "The best an MP3 gets" },
                ]}
                onChange={(v) => v !== mp3 && onChange({ mp3_quality: v })}
              />
            </Row>
            <Row label="Artist" aligned>
              <Artist value={artist} disabled={disabled} onSave={(v) => onChange({ artist: v })} />
            </Row>
          </>
        )}
        <RenderStatus projectId={projectId} state={renders.state(SOUND)} onCancel={() => renders.cancel(SOUND)} onReveal={onReveal} label="Saving the sound" what="sound" />
      </Section>
    </>
  );
}

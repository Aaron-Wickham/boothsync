/**
 * The frame rate of the editors' files (a saved video has its own, in All settings), and the set's sound on its own
 * (SoundCloud, Mixcloud).
 */
import { useEffect, useRef, useState } from "react";
import type { ExportRate, ExportRates, ExportSettings, Mp3Quality, SoundFile } from "../api/types";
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
      title="Editor's frame rate"
      tip="For your Premiere, Resolve or Final Cut file. The video has its own, in All settings."
      collapsible
      defaultOpen={false}
      storageKey="boothsync:export-rate"
      hold={rate.mixed || value !== "source"}
      action={<span className="t-data" title="Frames a second">{rate.value}</span>}
    >
      <Segmented<ExportRate>
        label="Editor's frame rate"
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

export function ExportSoundFile({ projectId, rate, fps, mp3, artist, onChange, onSound, renders, onReveal, disabled }: {
  projectId: string;
  rate?: ExportRates;
  fps: ExportRate;
  mp3: Mp3Quality;
  /** absent on an older engine, which can't make an MP3 either */
  artist?: string;
  onChange: (p: Pick<Partial<ExportSettings>, "fps" | "mp3_quality" | "artist">) => void;
  onSound: (kind: SoundFile) => void;
  renders: Renders;
  onReveal: (path: string) => void;
  disabled?: boolean;
}) {
  const sound = renders.active(SOUND) || renders.state(SOUND).starting;
  return (
    <>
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

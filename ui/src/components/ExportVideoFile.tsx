/**
 * The files you upload as they are: the MP4's size, quality and format with what they come to, and the set's sound
 * on its own (SoundCloud, Mixcloud). The button that saves the MP4 is in the panel's foot.
 */
import type { ExportSettings, Mp4Info, RenderCodec, RenderQuality, RenderSize } from "../api/types";
import { fileSize, saveTime, sizeOptions } from "../lib/exportVideo";
import { SOUND, type Renders } from "../lib/useRenders";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { RenderStatus } from "./ExportPanelOut";

export function ExportVideoFile({ projectId, mp4, size, quality, codec, onChange, renders, onReveal, disabled }: {
  projectId: string;
  mp4: Mp4Info | null;
  size: RenderSize;
  quality: RenderQuality;
  codec: RenderCodec;
  onChange: (p: Pick<Partial<ExportSettings>, "render_size" | "render_quality" | "render_codec">) => void;
  renders: Renders;
  onReveal: (path: string) => void;
  disabled?: boolean;
}) {
  const sound = renders.active(SOUND) || renders.state(SOUND).starting;
  return (
    <>
      <Section title="MP4" tip="The whole set as one video, ready to upload.">
        {mp4 && (
          <Row label="Size" aligned>
            <Segmented<RenderSize> label="MP4 size" value={size} disabled={disabled} options={sizeOptions(mp4.project_height, size)} onChange={(v) => v !== size && onChange({ render_size: v })} />
          </Row>
        )}
        <Row label="Quality" aligned>
          <Segmented<RenderQuality>
            label="MP4 quality"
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
        <Row label="Format" aligned>
          <Segmented<RenderCodec>
            label="MP4 picture"
            value={codec}
            disabled={disabled}
            options={[
              { value: "h264", label: "H.264", title: "Plays everywhere" },
              { value: "hevc", label: "HEVC", title: "Smaller files" },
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
      <Section title="Sound only" tip="The set's sound as one file, for SoundCloud or Mixcloud: the same mix as the video.">
        <div className="btn-row">
          <Button disabled={disabled || sound} title="Full quality, a big file" onClick={() => void renders.start(SOUND, "wav")}>
            Save WAV
          </Button>
          <Button disabled={disabled || sound} title="Smaller, 320 kbit/s" onClick={() => void renders.start(SOUND, "m4a")}>
            Save M4A
          </Button>
        </div>
        <RenderStatus projectId={projectId} state={renders.state(SOUND)} onCancel={() => renders.cancel(SOUND)} onReveal={onReveal} label="Saving the sound" what="sound" />
      </Section>
    </>
  );
}

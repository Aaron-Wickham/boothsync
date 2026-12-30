/** The watermark's switch (in the panel too), and its image, size, place and opacity. */
import { useId, useState, type FormEvent } from "react";
import { api, ApiError, videoApi } from "../api/client";
import type { VideoView, Watermark } from "../api/types";
import { normalizePath } from "../lib/path";
import type { ExportVideo } from "../lib/useExportVideo";
import { added, atSpot, boxOf, filled, percentOf, replaced, sized, sizeRange, SPOTS, spotOf, withBox, type Box, type Spot } from "../lib/watermark";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Section, WarnValue } from "../ui/Section";
import { Switch } from "../ui/Switch";
import { TileGrid } from "../ui/Tile";
import { NumberInput } from "./NumberInput";

const TIP = "On your saved videos. Not on posters or in your editor's file.";

/** Choosing an image, by the Mac's picker or, where none opens, by its path. */
function useImage(video: ExportVideo) {
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      const image = await videoApi.addImage(path);
      const view = video.view;
      if (view) video.change((r) => ({ ...r, watermark: r.watermark ? replaced(r.watermark, image) : added(image, view) }));
      setTyping(false);
    } catch (e) {
      setError(e instanceof ApiError && e.code === "bad_image" ? e.detail : "Couldn't add that image. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const choose = async () => {
    setBusy(true);
    let path: string | undefined;
    try {
      path = (await api.pick("image")).paths[0];
    } catch {
      setTyping(true);
    }
    setBusy(false);
    if (path) await add(path);
  };
  return { typing, setTyping, busy, error, add, choose };
}
type Image = ReturnType<typeof useImage>;

function ImagePath({ image }: { image: Image }) {
  const id = useId();
  const [text, setText] = useState("");
  const send = (e: FormEvent) => {
    e.preventDefault();
    const path = normalizePath(text);
    if (path) void image.add(path);
  };
  return (
    <form className="folder-path" onSubmit={send}>
      <label htmlFor={id} className="sr-only">
        The image's path
      </label>
      <input id={id} className="input" placeholder="Paste an image's path" value={text} autoFocus spellCheck={false} autoComplete="off" onChange={(e) => setText(e.target.value)} />
      <div className="btn-row">
        <Button type="submit" disabled={!text.trim() || image.busy}>
          Use
        </Button>
        <Button variant="ghost" onClick={() => image.setTyping(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** On and off. With none yet, on offers the one used last, or asks for an image. */
export function WatermarkSwitch({ video, disabled }: { video: ExportVideo; disabled?: boolean }) {
  const image = useImage(video);
  const id = useId();
  const mark = video.recipe?.watermark ?? null;
  const flip = () => {
    const was = mark ?? video.view?.last_watermark ?? null;
    if (!was) return void image.choose();
    video.change((r) => ({ ...r, watermark: { ...was, on: !mark?.on } }));
  };
  return (
    <>
      <Switch label="Watermark" title={TIP} checked={!!mark?.on} disabled={disabled || image.busy || !video.view} describedBy={id} onChange={flip} />
      <p id={id} className="t-caption">
        {video.view?.for === "clip" ? "On every clip. The full set has its own." : "On the full set. Clips have their own."}
      </p>
      {image.typing && <ImagePath image={image} />}
      {image.error && (
        <p className="field-error" role="alert">
          {image.error}
        </p>
      )}
    </>
  );
}

/** The panel's Watermark row: on or off, and the way to its size and place. */
export function WatermarkSection({ video, onAll, disabled }: { video: ExportVideo; onAll: () => void; disabled?: boolean }) {
  if (!video.view) return null;
  const on = !!video.recipe?.watermark?.on;
  const gone = on && /watermark's image/i.test(video.view.off ?? "");
  return (
    <Section title="Watermark" tip={TIP} value={gone ? <WarnValue>Image not found</WarnValue> : on ? "On" : "Off"}>
      <WatermarkSwitch video={video} disabled={disabled} />
      {on && (
        <Button size="sm" disabled={disabled} title="In All settings, on the picture itself" onClick={onAll}>
          Size and place
        </Button>
      )}
    </Section>
  );
}

export function WatermarkSettings({ video, view, mark, disabled }: { video: ExportVideo; view: VideoView; mark: Watermark | null; disabled?: boolean }) {
  const image = useImage(video);
  const f = view.made;
  const box = mark?.on ? boxOf(mark, view) : null;
  const change = (g: (m: Watermark) => Watermark) => video.change((r) => (r.watermark ? { ...r, watermark: g(r.watermark) } : r));
  const put = (g: (b: Box, m: Watermark) => Box) => change((m) => withBox(m, g(boxOf(m, view) ?? box!, m), f, view.shape));
  return (
    <Section title="Watermark" tip={TIP}>
      <WatermarkSwitch video={video} disabled={disabled} />
      {mark?.on && box && (
        <>
          <Row label="Image" aligned>
            <Button size="sm" disabled={disabled || image.busy} onClick={() => void image.choose()}>
              Change…
            </Button>
          </Row>
          <p className="t-caption mark-name" title={mark.name}>
            {`${mark.name} · ${mark.width} × ${mark.height}`}
          </p>
          {image.typing && <ImagePath image={image} />}
          {image.error && (
            <p className="field-error" role="alert">
              {image.error}
            </p>
          )}
          <NumberInput label="Size" name="Watermark size" unit="%" value={percentOf(box, mark)} {...sizeRange(mark, f)} disabled={disabled} onSave={(p) => put((b, m) => sized(b, Math.max(1, Math.round((m.width * p) / 100)), m))} />
          {percentOf(box, mark) > 100.5 && <p className="t-caption" role="status">{`Enlarged. Use an image ${box.w} wide for a sharp one.`}</p>}
          <NumberInput label="Across" name="Watermark, pixels from the left" unit="px" value={box.x} min={-20000} max={20000} whole disabled={disabled} onSave={(x) => put((b) => ({ ...b, x }))} />
          <NumberInput label="Down" name="Watermark, pixels from the top" unit="px" value={box.y} min={-20000} max={20000} whole disabled={disabled} onSave={(y) => put((b) => ({ ...b, y }))} />
          <NumberInput label="Opacity" name="Watermark opacity" unit="%" value={mark.opacity} min={1} max={100} whole disabled={disabled} onSave={(opacity) => change((m) => ({ ...m, opacity }))} />
          <TileGrid<Spot> label="Watermark's place" className="spots" value={spotOf(box, f)} disabled={disabled} onChange={(s) => put((b) => atSpot(b, f, s))} options={SPOTS.map((s) => ({ value: s.id, name: <span className={`spot ${s.id}`} />, label: s.name, title: s.name }))} />
          <Button size="sm" className="mark-fill" disabled={disabled} title="For an image made as a full overlay" onClick={() => put((_b, m) => filled(m, f))}>
            Fill the frame
          </Button>
        </>
      )}
    </Section>
  );
}

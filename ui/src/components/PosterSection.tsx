/**
 * The poster: YouTube's thumbnail for the set, the cover for a clip. "Use this frame" takes the picture at the
 * playhead; it shows here small and is saved beside each export at full size.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { posterUrl } from "../api/client";
import { clockAt } from "../lib/exportPanel";
import { Button } from "../ui/Button";
import { Section } from "../ui/Section";
import { useToast } from "../ui/Toast";

export interface PosterProps {
  projectId: string;
  /** a clip's (upright); absent: the full set's */
  clipId?: string;
  /** the frame picked (master s); null: none */
  t: number | null;
  /** the video's span (master s): only a moment in it can be picked */
  span: { start: number; end: number };
  /** the playhead now (master s) */
  now: () => number;
  onPick: (t: number | null) => Promise<boolean>;
  onSave: () => void;
  saving?: boolean;
  disabled?: boolean;
  /** what the picture is made from: a change draws it again */
  from?: unknown;
  /** the picture to choose a frame in, on a screen with no video of its own */
  picture?: ReactNode;
}

export function PosterSection({ projectId, clipId, t, span, now, onPick, onSave, saving, disabled, from, picture }: PosterProps) {
  const toast = useToast();
  // a new number each time the panel opens or the picture may have changed: the browser keeps a picture by its address
  const [v, setV] = useState(() => Date.now());
  const made = useRef(from);
  useEffect(() => {
    if (made.current === from) return;
    made.current = from;
    setV((n) => n + 1);
  }, [from]);
  const src = t === null ? null : posterUrl(projectId, t, v, clipId);
  const [failed, setFailed] = useState<string | null>(null);
  const use = async () => {
    const at = now();
    if (at < span.start || at >= span.end) return toast(clipId ? "Move the playhead into the clip first." : "Move the playhead into the video first.");
    if (!(await onPick(Math.round(at * 1000) / 1000))) toast("Couldn't use this frame. Try again.");
  };
  return (
    <Section title="Poster" className="poster" lazy={!!picture} value={t === null ? "None" : `At ${clockAt(t)}`} tip={clipId ? "The clip's cover, saved beside its video" : "The picture for YouTube's thumbnail, saved beside the export"}>
      {picture}
      {src &&
        (failed === src ? (
          <p className="t-caption" role="status">
            No picture here now. Is the camera's drive connected?
          </p>
        ) : (
          <img className={clipId ? "poster-picture upright" : "poster-picture"} src={src} alt={`Poster at ${clockAt(t!)}`} onError={() => setFailed(src)} />
        ))}
      <div className="btn-row">
        <Button disabled={disabled} title="The picture at the playhead" onClick={() => void use()}>
          Use this frame
        </Button>
        {src && (
          <Button busy={saving} busyLabel="Saving…" disabled={disabled || failed === src} title="Full size, on its own" onClick={onSave}>
            Save picture
          </Button>
        )}
      </div>
      {src && (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void onPick(null)}>
          Remove poster
        </Button>
      )}
    </Section>
  );
}

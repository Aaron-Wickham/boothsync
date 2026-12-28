/**
 * The shape of the saved video, and what of a wide picture it shows: a part that fills it (Fill), or all of it with
 * black around it (Fit). A full set that is filled can be checked camera by camera first (CheckFraming.tsx).
 */
import { useState } from "react";
import type { VideoShape } from "../api/types";
import type { ExportVideo } from "../lib/useExportVideo";
import { withShape } from "../lib/videoRecipe";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Segmented } from "../ui/Segmented";
import { CheckFraming } from "./CheckFraming";

export function VideoShapeRows({ projectId, video, disabled }: { projectId: string; video: ExportVideo; disabled?: boolean }) {
  const { view, recipe, change } = video;
  const [checking, setChecking] = useState(false);
  if (!view || !recipe) return null;
  const set = view.for === "set";
  const other = !set || recipe.shape !== "own";
  return (
    <>
      <Row label="Shape" aligned>
        <Segmented<VideoShape> label="Video shape" value={recipe.shape} disabled={disabled} options={view.shapes.map((s) => ({ value: s.id, label: s.label }))} onChange={(shape) => change((r) => withShape(r, shape, view))} />
      </Row>
      {other && (
        <Row label="Picture" aligned>
          <Segmented<boolean>
            label="Picture in the shape"
            value={recipe.fit}
            disabled={disabled}
            options={[
              { value: false, label: "Fill", title: "Fills the shape. The sides are cut off." },
              { value: true, label: "Fit", title: "All of the picture, with black around it" },
            ]}
            onChange={(fit) => change((r) => ({ ...r, fit }))}
          />
        </Row>
      )}
      {set && other && !recipe.fit && (
        <Button className="check-framing-open" disabled={disabled || !view.crops} title="See what shows of each camera, song by song" onClick={() => setChecking(true)}>
          Check framing
        </Button>
      )}
      {checking && (
        <CheckFraming
          projectId={projectId}
          onClose={() => {
            setChecking(false);
            void video.refetch(); // the frame and the notes follow the framing
          }}
        />
      )}
    </>
  );
}

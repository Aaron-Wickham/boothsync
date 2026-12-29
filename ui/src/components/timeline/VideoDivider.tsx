import { Icon } from "../../ui/Icon";
import { Divider } from "../../ui/Divider";
import { TIMELINE_MIN_H, VIDEO_H, videoMax } from "../../lib/useWorkspaceLayout";
import type { RefObject } from "react";
import type { WorkspaceApi } from "../../lib/useWorkspaceLayout";

interface Props {
  ws: WorkspaceApi;
  videoBox: RefObject<HTMLDivElement | null>;
  workRef: RefObject<HTMLDivElement | null>;
  /** the grid's rows at a picture height */
  rowsFor: (h: number | null) => string;
}

/** Under the picture: drag for its height, or fold it away. */
export function VideoDivider({ ws, videoBox, workRef, rowsFor }: Props) {
  const L = ws.layout;
  return (
    <div className="ws-hrow">
      <Divider
        orientation="horizontal"
        label="Video height"
        value={L.videoH ?? VIDEO_H.min}
        min={VIDEO_H.min}
        max={videoMax()}
        onChange={ws.setVideoH}
        onDrag={(h) => {
          const work = workRef.current;
          if (!work) return;
          // the picture's height is the user's from the first pixel: the timeline's default cap goes
          delete work.dataset.auto;
          work.style.setProperty("grid-template-rows", rowsFor(h));
        }}
        onCancel={() => {
          const work = workRef.current;
          if (!work) return;
          if (L.videoH === null) work.dataset.auto = "";
          work.style.setProperty("grid-template-rows", rowsFor(L.videoH));
        }}
        measure={() => {
          const pic = videoBox.current?.parentElement;
          const tl = workRef.current?.querySelector<HTMLElement>(".ws-tl");
          return pic && tl && pic.offsetHeight > 0 ? { value: pic.offsetHeight, max: pic.offsetHeight + tl.offsetHeight - TIMELINE_MIN_H } : null;
        }}
        onReset={() => ws.setVideoH(null)}
      />
      <button type="button" className="ws-collapse ws-collapse-video" aria-expanded={true} aria-label="Collapse video" title="Collapse video" onClick={() => ws.setVideoCollapsed(true)}>
        <Icon name="chevronUp" size={14} />
      </button>
    </div>
  );
}

import type { ReactNode } from "react";
import type { AnalysisData } from "../../api/types";
import { songName } from "../../lib/songMap";
import type { View } from "../../lib/timeline";
import { edits } from "../../lib/songMapEdit";
import { inView, span, type StripEditor } from "./rows";

/**
 * What floats under the strip at `x`, never past either end of it: the room left over is shared out either side,
 * so it sits at the left end, in the middle or at the right end as `x` does.
 */
export function FloatLine({ x, widthPx, children }: { x: number; widthPx: number; children: ReactNode }) {
  const at = Math.min(widthPx, Math.max(0, x));
  return (
    <div className="float-line" style={{ gridTemplateColumns: `minmax(0, ${at}fr) auto minmax(0, ${widthPx - at}fr)` }}>
      {children}
    </div>
  );
}

const SPLIT_HERE_BLOCKED = "Move the playhead into this song to split it there.";

/** The selected song's floating bar, under the strip: Rename · Split here · Delete song. */
export function SongBar({ data, index, view, widthPx, editor }: { data: AnalysisData; index: number; view: View; widthPx: number; editor: StripEditor }) {
  const s = data.songs[index];
  if (!s || !inView(s.start, s.end, view)) return null;
  const g = span(s.start, s.end, view, widthPx);
  const inSong = editor.playheadSong === index;
  const del = edits.deleteSong(data, index);
  const name = songName(s, index);
  return (
    <FloatLine x={g.left + g.width / 2} widthPx={widthPx}>
      <div
        className="popover song-bar"
        role="toolbar"
        aria-label={`${name} actions`}
        onPointerDown={(e) => e.stopPropagation()} // a click here is not a scrub
      >
        <button type="button" className="btn ghost" onClick={() => editor.onRename({ kind: "song", t: s.start })}>
          Rename
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={!inSong}
          title={inSong ? "Split this song at the playhead." : SPLIT_HERE_BLOCKED}
          onClick={() => {
            const e = edits.splitSong(data, editor.now());
            if (e) editor.onEdit(e);
          }}
        >
          Split here
        </button>
        <button
          type="button"
          className="btn ghost danger-text"
          disabled={!del}
          title={del ? `${name} joins ${index > 0 ? "the song before" : "the next song"}. You can undo this.` : "A set has at least one song."}
          onClick={() => del && editor.onEdit(del)}
        >
          Delete song
        </button>
      </div>
    </FloatLine>
  );
}

import { songKey, songKeyTitle } from "../../lib/musicWords";
import { useRowStop } from "../../lib/useRowStop";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { AnalysisData } from "../../api/types";
import { beatPeriod, barsIn, fitLabel, fmtShort, fmtTime, HIT_PX, songBpmText, songName } from "../../lib/songMap";
import { timeToX, xToTime } from "../../lib/timeline";
import { boundaryDragTarget, edits, musicEdgeTarget, type Edit } from "../../lib/songMapEdit";
import { itemMenu } from "../SongMapActions";
import { gripKeys, hasMark, inView, ownSuffix, span, stepLine, type DragSpec, type RowEdit, type StripProps } from "./rows";

/** A music edge's drag (the first song's left edge, the last song's right edge). */
function musicSpec(data: AnalysisData, edge: "start" | "end"): DragSpec {
  const from = edge === "start" ? data.music_span[0] : data.music_span[1];
  return {
    kind: "music",
    originT: from,
    target: (t, anyBeat) => musicEdgeTarget(data, edge, t, anyBeat),
    commit: (to) => edits.moveMusicEdge(edge, to),
    preview: (to) => ({ kind: "music", edge, to }),
  };
}

/** Move a music edge from the keyboard: a bar (⌥ a beat) on the grid, the same in seconds off it. */
function nudgeMusic(data: AnalysisData, edge: "start" | "end", n: number, beats: boolean, onEdit: (e: Edit) => void) {
  const from = edge === "start" ? data.music_span[0] : data.music_span[1];
  const line = stepLine(data, from, n, beats);
  const to = musicEdgeTarget(data, edge, line ? line.t : from + n * (beats ? 1 : 4) * beatPeriod(data.grid), beats);
  if (to && Math.abs(to.t - from) > 1e-6) onEdit(edits.moveMusicEdge(edge, to));
}

/** Room one digit of a song's number needs, with its padding (px). */
const NUM_MIN_PX = 9;

/** The gap each side of a song's block (px): two songs never read as one. */
const GAP_PX = 1;

/** Songs row: one block per song, a boundary hit zone at each song start after the first. */
export function SongsRow({ data, view, widthPx, selection, onSelect, edit, marks, onSongMaybe }: { data: AnalysisData; edit: RowEdit } & Pick<StripProps, "view" | "widthPx" | "selection" | "onSelect" | "marks" | "onSongMaybe">) {
  const stop = useRowStop();
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return; // a right-click opens the menu for what's under it: it never selects or drags
    if (widthPx <= 0) return;
    const row = e.currentTarget;
    const x = e.clientX - row.getBoundingClientRect().left;
    // the music's start and end grips (editable only): before the song starts they sit on
    const edge = edit.editable ? (["start", "end"] as const).find((m) => Math.abs(timeToX(data.music_span[m === "start" ? 0 : 1], view, widthPx) - x) <= HIT_PX) : undefined;
    if (edge) {
      e.preventDefault();
      e.stopPropagation(); // a grip drags, never scrubs
      const i = edge === "start" ? 0 : data.songs.length - 1;
      if (data.songs[i]) onSelect({ kind: "song", t: data.songs[i].start }, null); // its song, with the grips
      edit.startDrag(e, row, musicSpec(data, edge));
      return;
    }
    const index = data.songs.findIndex((s, i) => i > 0 && Math.abs(timeToX(s.start, view, widthPx) - x) <= HIT_PX);
    if (index > 0) {
      const start = data.songs[index].start;
      e.preventDefault();
      e.stopPropagation(); // a boundary is selected (and dragged), never scrubbed
      onSelect({ kind: "boundary", t: start }, start);
      if (edit.editable)
        edit.startDrag(e, row, {
          kind: "boundary",
          originT: start,
          target: (t) => boundaryDragTarget(data, index, t),
          commit: (to) => edits.moveBoundary(data, index, to),
          preview: (to) => ({ kind: "boundary", from: start, to }),
        });
      return;
    }
    const t = xToTime(x, view, widthPx);
    if (data.songs.some((s) => t >= s.start && t < s.end)) onSelect({ kind: "song", t }, null); // the track seeks to the point
  };
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!edit.ctx || widthPx <= 0) return;
    const t = xToTime(e.clientX - e.currentTarget.getBoundingClientRect().left, view, widthPx);
    const i = data.songs.findIndex((s) => t >= s.start && t < s.end);
    if (i < 0) return;
    edit.openMenu(e, itemMenu({ kind: "song", song: data.songs[i], index: i }, edit.ctx, t));
  };
  // a selected song shows grips on its two edges (the song boundaries, or the music's start / end)
  const songOn = selection?.kind === "song" ? selection.index : -1;
  const musicGrip = (m: "start" | "end") => {
    const t = data.music_span[m === "start" ? 0 : 1];
    if (!inView(t, t, view)) return null;
    const left = `${timeToX(t, view, widthPx)}px`;
    const words = m === "start" ? "Music starts" : "Music ends";
    const on = songOn === (m === "start" ? 0 : data.songs.length - 1);
    // read-only: the line stays, the grip goes
    if (!edit.editable) return <span key={`m${m}`} className={`music-edge ${m}`} style={{ left }} aria-hidden="true" />;
    return (
      <button
        key={`m${m}`}
        type="button"
        className={`music-edge ${m} grip${on ? " grip-on" : ""}`}
        style={{ left }}
        data-t={t}
        title={`${words}. Drag to move; hold ⌥ to snap to any beat.`}
        aria-label={`${words}, ${fmtTime(t)}. Drag to move.`}
        aria-keyshortcuts="ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight"
        onKeyDown={edit.editor ? gripKeys((n, beats) => nudgeMusic(data, m, n, beats, edit.editor!.onEdit)) : undefined}
      />
    );
  };
  return (
    <div {...stop} className="tl-songs" data-testid="songs-row" onPointerDown={onPointerDown} onContextMenu={onContextMenu}>
      {(edit.drag?.kind === "boundary" || edit.drag?.kind === "music") && <span className="drag-origin" style={{ left: `${timeToX(edit.drag.originT, view, widthPx)}px` }} aria-hidden="true" />}
      {musicGrip("start")}
      {(data.song_maybes ?? []).filter((t) => inView(t, t, view)).map((t) => (
        // a possible song change: click to hear it (it is answered in the summary panel's Possible new songs)
        <button
          key={`m${t}`}
          type="button"
          className="song-maybe-mark"
          style={{ left: `${timeToX(t, view, widthPx)}px` }}
          title={`Possible new song at ${fmtShort(t)}. Click to hear it.`}
          aria-label={`Possible new song at ${fmtShort(t)}. Play from 2 bars before.`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onSongMaybe?.(t)}
        />
      ))}
      {data.songs.map((s, i) => {
        // in time order: the boundary at a song's start comes before the song (it sits above it by z-index)
        const bar = i > 0 ? barsIn(data.grid, s.start, s.end)?.[0] : undefined;
        const boundaryOn = selection?.kind === "boundary" && selection.index === i;
        const gripOn = edit.editable && (songOn === i || songOn === i - 1);
        const boundary =
          i > 0 && inView(s.start, s.start, view) ? (
            <button
              key={`b${i}`} // by place, not time: moved by the keyboard it is the same button and keeps the focus
              type="button"
              className={`song-boundary${boundaryOn ? " selected" : ""}${gripOn ? " grip-on" : ""}`}
              style={{ left: `${timeToX(s.start, view, widthPx)}px` }}
              aria-label={`Song boundary between ${songName(data.songs[i - 1], i - 1)} and ${songName(s, i)}${bar ? `, bar ${bar}` : ""}.`}
              aria-current={boundaryOn || undefined}
              onClick={(e) => e.detail === 0 && onSelect({ kind: "boundary", t: s.start }, s.start)}
            />
          ) : null;
        if (!inView(s.start, s.end, view)) return boundary;
        const g = span(s.start, s.end, view, widthPx);
        const name = songName(s, i);
        const tempo = songBpmText(data.grid, s);
        // the key rides with the tempo ("128.0 BPM · 8A"): a DJ reads them together
        const key = songKey(s);
        const bpm = [tempo, key].filter(Boolean).join(" · ");
        const keyTitle = songKeyTitle(s);
        const shown = fitLabel(g.width, [bpm ? `${name} · ${bpm}` : name, tempo ? `${name} · ${tempo}` : name, name]);
        // too narrow for its name: its number, so no song is an empty box
        const num = shown || g.width < NUM_MIN_PX * String(i + 1).length ? "" : String(i + 1);
        const current = selection?.kind === "song" && selection.song === s;
        const own = hasMark(marks, "song", s.start);
        return [
          boundary,
          <button
            key={`s${i}`}
            type="button"
            className={`song${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
            style={{ left: `${g.left + GAP_PX}px`, width: `${Math.max(1, g.width - 2 * GAP_PX)}px` }}
            title={[name, tempo, keyTitle].filter(Boolean).join(" · ")}
            aria-label={ownSuffix(`${name}${tempo ? `, ${tempo}` : ""}${key ? `, key ${keyTitle}` : ""}, ${fmtTime(s.start)} to ${fmtTime(s.end)}.`, own)}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "song", t: s.start }, s.start)}
            onDoubleClick={() => edit.editor?.onRename({ kind: "song", t: s.start })}
          >
            {shown && <span className="song-name">{name}</span>}
            {num && <span className="song-num" aria-hidden="true">{num}</span>}
            {shown && shown !== name && <span className="mono muted song-bpm">{`\u00a0· ${shown === `${name} · ${bpm}` ? bpm : tempo}`}</span>}
            {own && <span className="custom-dot" aria-hidden="true" />}
          </button>,
        ];
      })}
      {musicGrip("end")}
    </div>
  );
}

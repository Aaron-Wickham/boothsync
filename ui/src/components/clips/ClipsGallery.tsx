/**
 * The Clips page (/p/:id/clips): every clip as a 9:16 card, best first, with one way forward (Save all clips, or
 * Add a clip for every drop while there are none). Nothing of the full set's timeline is here; "Add a clip" opens
 * the one place that shows it (AddClipDialog). A card opens the clip's own editor.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { AnalysisData, Clip, Project, Shot } from "../../api/types";
import { addFailure, clipOp, type ClipSpec } from "../../lib/clipBank";
import { addEveryDropError, addEveryDropText, bestFirst, cardState, exportableClips, needsRecut, NO_CAMERA_IN_TIME, NO_DROPS_YET, NOTHING_TO_SAVE, savedAs, type CardWork } from "../../lib/clipsStep";
import { plural } from "../../lib/editPanel";
import type { MapPhase } from "../../lib/songMap";
import { readStored, writeNow } from "../../lib/storage";
import { isPlaced } from "../../lib/timeline";
import type { ClipsHook } from "../../lib/useClips";
import { usePlayKey } from "../../lib/playKey";
import { usePreviewCuts } from "../../lib/usePreviewCuts";
import { useRecut } from "../../lib/useRecut";
import { useExportVideo } from "../../lib/useExportVideo";
import { useRefetchWhenSaved, useRenders } from "../../lib/useRenders";
import { Button } from "../../ui/Button";
import { SlowNote } from "../../ui/SlowNote";
import { Dialog } from "../../ui/Dialog";
import { EmptyState } from "../../ui/EmptyState";
import { Icon } from "../../ui/Icon";
import { topLayerOpen, useLayer } from "../../ui/layers";
import { MenuButton } from "../../ui/Menu";
import { Notice } from "../../ui/Notice";
import { PageHeader } from "../../ui/PageHeader";
import { Segmented } from "../../ui/Segmented";
import { useToast } from "../../ui/Toast";
import { Why } from "../EditControls";
import { AllSettings } from "../AllSettings";
import { useRevealExport } from "../ExportPanel";
import { ProgressBar } from "../JobProgress";
import type { MenuItem } from "../SongMapActions";
import { AddClipDialog, type AddAnswer } from "./AddClipDialog";
import { ClipCard } from "./ClipCard";
import { ClipsExportOutcome, RenderAllStatus, useClipsExport } from "./ClipsExport";

interface Props {
  project: Project;
  hook: ClipsHook;
  /** the song map: null until the music has been read */
  data: AnalysisData | null;
  /** how far reading the music has got, while there is no map */
  phase: MapPhase;
  pct: number | null;
  /** the full set's cuts: what a clip never opened plays */
  setShots: Shot[];
  /** engine lost: adds, saves and deletes wait, with this reason */
  blocked: string | null;
  say: (text: string) => void;
  onOpen: (c: Clip) => void;
  /** leave for the full set, with this clip's part of it selected */
  onShowInSet: (c: Clip) => void;
  /** a card's stand-in colour until its picture loads: the camera on screen at its start */
  thumbColor: (c: Clip) => string;
  /** the card to focus when `token` changes (Show in Clips, ⇧C, back from a clip); null: the first */
  focusReq: { id: string | null; token: number };
  adding: boolean;
  onAdding: (open: boolean) => void;
}

const READING: MapPhase[] = ["loading", "queued", "running", "stale"];
type Filter = "all" | "todo";

/** The lengths several clips can be given at once (s): a clip is 15 to 60 seconds. */
const LENGTHS = [15, 30, 45, 60];
/** a clip this much under one of them has it: it ends on the last bar line before (a bar of slow music is about 3 s) */
const UNDER_S = 3.5;

export function ClipsGallery({ project, hook, data, phase, pct, setShots, blocked, say, onOpen, onShowInSet, thumbColor, focusReq, adding, onAdding }: Props) {
  const projectId = project.id;
  const toast = useToast();
  const exp = useClipsExport(projectId, hook);
  const renders = useRenders(projectId);
  const reveal = useRevealExport(projectId);
  const video = useExportVideo(projectId, "clip", { from: hook.clips.map((c) => `${c.start}-${c.end}`).join() });
  const [all, setAll] = useState(false);
  const { refetch } = hook;
  const recut = useRecut(projectId, refetch);
  const root = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<Filter>("all");
  /** the clips the last save here started: their bar, then how it went */
  const [saving, setSaving] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** choosing several: their ids; null outside that */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [asking, setAsking] = useState<string[] | null>(null);
  const [lengthBusy, setLengthBusy] = useState(false);
  const [delFailed, setDelFailed] = useState<string[] | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  const clips = hook.clips;
  const ready = hook.status === "ready";
  const sorted = [...clips].sort(bestFirst);
  const work = (c: Clip): CardWork => ({ recutting: recut.busy.includes(c.id), recutFailed: recut.failed.includes(c.id), render: renders.state(c.id) });
  const kindOf = (c: Clip) => cardState(c, work(c)).kind;
  const isSaved = (c: Clip) => kindOf(c) === "saved" && (savedAs(c) === "video" || renders.state(c.id).job?.status === "done");
  const busySaving = (c: Clip) => renders.active(c.id) || renders.state(c.id).starting;
  // nothing in time with the music: the engine refuses every clip
  const noCamera = !project.cameras.some((c) => c.recordings.some((r) => isPlaced(project.sync[r.id]?.status)));
  const goes = noCamera ? [] : exportableClips(sorted);
  const todo = goes.filter((c) => !isSaved(c));
  const stale = sorted.filter(needsRecut);
  /** the clip Video settings shows: the best one that can be drawn (a stale one has no picture until it is re-cut) */
  const sample = sorted.find((c) => !c.stale) ?? sorted[0];
  const waitingRecut = stale.filter((c) => !recut.busy.includes(c.id));
  const unsaved = sorted.filter((c) => !isSaved(c));
  // the filter shows only while it would hide something and leave something
  const filterOn = unsaved.length > 0 && unsaved.length < sorted.length;
  const rows = filterOn && filter === "todo" ? unsaved : sorted;
  const anySaving = sorted.some(busySaving);

  useRefetchWhenSaved(renders, sorted.map((c) => c.id), refetch);

  const playingClip = clips.find((c) => c.id === playing) ?? null;
  const cuts = usePreviewCuts(project, playingClip, setShots);
  // Space: the card that plays stops, else the focused one plays, the one under the pointer, or the first in view
  usePlayKey(
    clips.length
      ? () => {
          if (playing) return setPlaying(null);
          const cards = [...(root.current?.querySelectorAll<HTMLElement>("[data-clip-id]") ?? [])];
          const card = cards.find((c) => c.contains(document.activeElement)) ?? cards.find((c) => c.matches(":hover")) ?? cards.find((c) => c.getBoundingClientRect().bottom > (root.current?.getBoundingClientRect().top ?? 0)) ?? cards[0];
          if (card) setPlaying(card.dataset.clipId!);
        }
      : null,
  );

  // ---- focus ----
  const focusCard = (id: string) => root.current?.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(id)}"] .clip-main`)?.focus();
  const firstId = rows[0]?.id;
  const [refocus, setRefocus] = useState<{ id: string | null; n: number }>({ id: null, n: 0 });
  useEffect(() => {
    if (focusReq.token === 0) return;
    const id = focusReq.id ?? firstId;
    if (id) focusCard(id);
    else header.current?.focus();
    // only when asked, not when the order changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusReq.token, ready]);
  useEffect(() => {
    if (refocus.n === 0) return;
    if (refocus.id) focusCard(refocus.id);
    else header.current?.focus();
  }, [refocus]);
  const focusSoon = (id: string | null) => setRefocus((f) => ({ id, n: f.n + 1 }));

  // ---- adding ----
  const [addingAll, setAddingAll] = useState(false);
  /** the last "Add a clip for every drop" when it needs more than a spoken line: refused, or the set has no drops */
  const [addNote, setAddNote] = useState<{ text: string; failed: boolean } | null>(null);
  const noDrops = addNote?.text === NO_DROPS_YET || (!!data && !data.drops.some((d) => d.visible));
  const addEvery = async () => {
    setAddingAll(true);
    setAddNote(null);
    const ok = await hook.addEveryDrop();
    setAddingAll(false);
    const out = hook.lastOutcome();
    if (!ok) return setAddNote({ text: addEveryDropError(out.error), failed: true });
    const words = addEveryDropText(out.added, out.clips);
    if (!words) return;
    if (words === NO_DROPS_YET) setAddNote({ text: words, failed: false });
    else toast(words);
    say(words);
  };
  // The first visit with no clips makes one for every drop, once the music has been read. It counts as done only once
  // clips were made (deleting them all later is the user's call); a try that fails says nothing and waits for the next visit.
  const autoKey = `boothsync:clips-auto:${projectId}`;
  const tried = useRef(false);
  const autoRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    autoRef.current = async () => {
      setAddingAll(true);
      const ok = await hook.addEveryDrop().catch(() => false);
      setAddingAll(false);
      const out = hook.lastOutcome();
      if (!ok) return;
      const words = addEveryDropText(out.added, out.clips);
      // no drops in the set yet: say where to go (not an error), and try again next visit
      if (words === NO_DROPS_YET) return setAddNote({ text: words, failed: false });
      if (!Array.isArray(out.added) || !out.added.length) return;
      writeNow(autoKey, true);
      if (words) say(words);
    };
  });
  const hasMap = !!data;
  useEffect(() => {
    if (!ready || clips.length || blocked || !hasMap || tried.current || readStored(autoKey) === true) return;
    tried.current = true;
    void autoRef.current();
  }, [ready, clips.length, blocked, autoKey, hasMap]);

  const addOne = async (spec: ClipSpec): Promise<AddAnswer> => {
    const ok = await hook.add(clipOp(spec));
    const out = hook.lastOutcome();
    if (!ok) return { error: addFailure(out.error) };
    const id = (typeof out.added === "string" ? out.added : out.existing) ?? null;
    const name = out.clips.find((c) => c.id === id)?.name ?? "";
    const words = typeof out.added === "string" ? `Added “${name}”` : `“${name}” is already in your clips`;
    onAdding(false);
    toast(words);
    say(`${words}.`);
    setFilter("all");
    if (id) focusSoon(id);
    return { error: null };
  };

  // ---- saving ----
  const save = async (ids: string[]) => {
    if (blocked) return say(blocked);
    if (!(await video.settled())) return;
    setSaving(ids);
    ids.forEach((id) => void renders.start(id));
  };
  const runRecut = async (list: Clip[]) => {
    if (blocked) return say(blocked);
    const ids = list.map((c) => c.id);
    say(ids.length === 1 ? `Re-cutting ${list[0].name}.` : `Re-cutting ${ids.length} clips.`);
    const n = await recut.run(ids);
    if (n) say(n === 1 ? "Re-cut 1 clip." : `Re-cut ${n} clips.`);
  };

  // ---- deleting: always asked first, then one step to undo ----
  // the toast belongs to that one delete: it goes as soon as the clips change again, so its Undo can only bring those back
  const deleted = useRef<{ dismiss: () => void; at: number | undefined } | null>(null);
  const bank = useRef(hook);
  bank.current = hook;
  useEffect(() => {
    const d = deleted.current;
    if (!d) return;
    if (hook.undoAt !== d.at) {
      d.dismiss?.();
      deleted.current = null;
    }
  }, [hook.undoAt]);
  useEffect(() => () => deleted.current?.dismiss?.(), []);
  const ask = (ids: string[]) => {
    if (blocked) return say(blocked);
    if (ids.length) setAsking(ids);
  };
  const del = async (ids: string[]) => {
    setAsking(null);
    setDelFailed(null);
    const gone = clips.filter((c) => ids.includes(c.id));
    const at = rows.findIndex((r) => ids.includes(r.id));
    const next = rows.slice(at + 1).find((r) => !ids.includes(r.id)) ?? [...rows.slice(0, Math.max(0, at))].reverse().find((r) => !ids.includes(r.id)) ?? null;
    const ok = await hook.removeMany(ids);
    if (!ok) return setDelFailed(ids);
    const step = hook.lastOutcome().step; // the delete's own undo step
    setPicked(null);
    const words = gone.length === 1 ? `Deleted “${gone[0].name}”` : `Deleted ${gone.length} clips`;
    say(`${words}. ⌘Z brings ${gone.length === 1 ? "it" : "them"} back.`);
    deleted.current?.dismiss?.();
    const dismiss = toast(words, {
      action: {
        label: "Undo",
        onClick: () => {
          const d = deleted.current;
          deleted.current = null;
          if (d && bank.current.undoAt === d.at) void bank.current.undo();
        },
      },
    });
    deleted.current = { dismiss, at: step };
    focusSoon(next?.id ?? null);
  };

  // ---- choosing several ----
  const chosen = picked ? sorted.filter((c) => picked.includes(c.id)) : [];
  const chosenGo = noCamera ? [] : exportableClips(chosen);
  // the length they all have now, if they have one: a clip ends on a bar line, so a little under counts
  const lengthNow = LENGTHS.find((v) => chosen.length > 0 && chosen.every((c) => c.seconds <= v + 0.01 && c.seconds > v - UNDER_S)) ?? 0;
  const setLength = async (seconds: number) => {
    setLengthBusy(true);
    setAddNote(null);
    try {
      const r = await api.setClipsLength(projectId, chosen.map((c) => c.id), seconds);
      await refetch();
      if (r.refused.length) setAddNote({ text: `${r.refused.length === 1 ? "1 clip was" : `${r.refused.length} clips were`} left as before. ${r.refused[0].detail}`, failed: true });
      const undo = () =>
        void api
          .setClipsSpans(projectId, r.before)
          .then(() => refetch())
          .catch(() => setAddNote({ text: "Couldn't undo the length change. Try again.", failed: true }));
      if (r.refused.length) return;
      if (r.changed.length) toast(`${plural(r.changed.length, "clip")} made ${seconds} seconds long.`, { action: { label: "Undo", onClick: undo } });
      else say("They are that long already.");
    } catch {
      setAddNote({ text: "Couldn't change the length. Try again.", failed: true });
    } finally {
      setLengthBusy(false);
    }
  };
  const stopChoosing = useCallback(() => setPicked(null), []);
  useLayer(picked !== null && !asking, stopChoosing);
  const toggle = (id: string) => setPicked((cur) => (cur ? (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]) : [id]));

  // ---- keys on a card: arrows move, ↵ opens (the button's own), R renames, ⌫ asks to delete ----
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    if (!el.classList.contains("clip-main") || e.metaKey || e.ctrlKey || e.altKey) return;
    const cards = [...(root.current?.querySelectorAll<HTMLElement>("[data-clip-id]") ?? [])];
    const i = cards.findIndex((x) => x.contains(el));
    const c = rows.find((r) => r.id === cards[i]?.dataset.clipId);
    if (!c) return;
    // the columns are whatever fitted: count the cards on the first line
    const columns = cards.filter((x) => x.offsetTop === cards[0].offsetTop).length;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[e.key];
    if (d) {
      e.preventDefault();
      e.stopPropagation();
      cards[i + d]?.querySelector<HTMLElement>(".clip-main")?.focus();
    } else if (picked === null && e.code === "KeyR" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (blocked) say(blocked);
      else setRenaming(c.id);
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) ask(picked?.length ? picked : [c.id]);
    }
  };

  // with nothing focused, the first arrow lands on the first clip (as on the projects page)
  useEffect(() => {
    const onArrow = (e: globalThis.KeyboardEvent) => {
      if (!/^Arrow/.test(e.key) || e.target !== document.body || e.metaKey || e.ctrlKey || e.altKey || topLayerOpen()) return;
      const first = root.current?.querySelector<HTMLElement>(".clip-main");
      if (!first) return;
      e.preventDefault();
      first.focus();
    };
    window.addEventListener("keydown", onArrow);
    return () => window.removeEventListener("keydown", onArrow);
  }, []);

  const menuFor = (c: Clip): MenuItem[] => {
    const path = renders.state(c.id).result?.path ?? (c.export_state === "current" ? c.last_export?.path : null);
    const canSave = c.in_range && !c.stale && !busySaving(c);
    return [
      { label: "Open", run: () => onOpen(c) },
      { label: isSaved(c) ? "Save again" : "Save", edit: true, disabled: !canSave, run: () => save([c.id]) },
      ...(path ? [{ label: "Show in Finder", run: () => reveal(path) }] : []),
      { label: "Rename", edit: true, run: () => setRenaming(c.id) },
      { label: "Show in full set", run: () => onShowInSet(c) },
      { label: "Delete", edit: true, danger: true, run: () => ask([c.id]) },
    ];
  };

  // ---- the page ----
  const addButton = (primary: boolean) => (
    <Button variant={primary ? "primary" : "secondary"} disabled={!!blocked || !data} title={data ? "Add a clip (C)" : "Your music is still being read"} onClick={() => onAdding(true)}>
      <Icon name="add" />
      Add a clip
    </Button>
  );
  const recutAll = (primary: boolean) => (
    <Button variant={primary ? "primary" : "secondary"} busy={recut.busy.length > 1} busyLabel="Re-cutting…" disabled={!!blocked || !waitingRecut.length} onClick={() => void runRecut(waitingRecut)}>
      {stale.length === 1 ? "Re-cut it" : "Re-cut all"}
    </Button>
  );
  /** nothing can be saved until the cuts are put right: that is the way forward then */
  const recutFirst = !goes.length && stale.length > 0;

  let body: ReactNode;
  let head: ReactNode = null;
  if (hook.status === "failed")
    body = (
      <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => void refetch() }}>
        Couldn't load your clips.
      </Notice>
    );
  else if (!ready)
    body = (
      <>
        <div className="clip-grid" aria-busy="true" aria-label="Loading your clips" role="group" data-testid="clips-loading">
          {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
            <span key={i} className="skeleton clip-skeleton" />
          ))}
        </div>
        <SlowNote />
      </>
    );
  else if (!clips.length) {
    const reading = !data && READING.includes(phase);
    body = (
      <div className="clips-empty">
        {addingAll ? (
          <EmptyState icon="clips" title="Making your clips">
            One for every drop.
          </EmptyState>
        ) : reading ? (
          <>
            <EmptyState icon="clips" title="Reading your music">
              Your clips come from its drops.
            </EmptyState>
            {pct !== null && <ProgressBar pct={pct} label="Reading your music" />}
          </>
        ) : !data ? (
          <EmptyState
            icon="clips"
            title="No songs or drops yet"
            action={
              <Link className="btn primary" to={`/p/${projectId}/drops`}>
                Go to Drops
              </Link>
            }
          >
            Clips are made from them.
          </EmptyState>
        ) : noDrops ? (
          <EmptyState
            icon="clips"
            title="No drops yet"
            action={
              <span className="btn-row">
                <Link className="btn primary" to={`/p/${projectId}/drops`}>
                  Go to Drops
                </Link>
                {addButton(false)}
              </span>
            }
          >
            Find a drop, or pick a part yourself.
          </EmptyState>
        ) : (
          <EmptyState
            icon="clips"
            title="No clips yet"
            action={
              <span className="btn-row">
                <Button variant="primary" disabled={!!blocked} onClick={() => void addEvery()}>
                  Add a clip for every drop
                </Button>
                {addButton(false)}
              </span>
            }
          >
            Vertical videos for Reels, TikTok and Shorts.
          </EmptyState>
        )}
        {blocked && <Why id="clips-blocked">{blocked}</Why>}
      </div>
    );
  } else {
    head = picked ? (
      <PageHeader
        label="Selected clips"
        status={picked.length ? `${plural(chosen.length, "clip")} selected` : "Choose the clips you want"}
        links={
          <>
            <Button variant="ghost" onClick={() => setPicked(chosen.length === rows.length ? [] : rows.map((c) => c.id))}>
              {chosen.length === rows.length ? "Select none" : "Select all"}
            </Button>
            <span className="clips-length">
              <span className="muted" id="clips-length-label">
                Length
              </span>
              <Segmented
                label="Length of the selected clips"
                size="sm"
                value={lengthNow}
                disabled={!chosen.length || !!blocked || lengthBusy || anySaving}
                onChange={(v) => void setLength(v)}
                options={LENGTHS.map((v) => ({ value: v, label: `${v} s` }))}
              />
            </span>
          </>
        }
        secondary={
          <>
            <Button variant="danger" disabled={!chosen.length || !!blocked} onClick={() => ask(chosen.map((c) => c.id))}>
              Delete
            </Button>
            <Button onClick={stopChoosing}>Done</Button>
          </>
        }
        action={
          <Button
            variant="primary"
            disabled={!chosenGo.length || !!blocked || anySaving}
            title={chosen.length && !chosenGo.length ? "Re-cut or shorten them first" : undefined}
            onClick={() => {
              save(chosenGo.map((c) => c.id));
              setPicked(null);
            }}
          >
            {chosenGo.length ? `Save ${plural(chosenGo.length, "clip")}` : "Save"}
          </Button>
        }
      />
    ) : (
      <PageHeader
        label="Your clips"
        status={plural(clips.length, "clip")}
        links={
          filterOn && (
            <Segmented
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all" as Filter, label: "All" },
                { value: "todo" as Filter, label: "Not saved yet" },
              ]}
            />
          )
        }
        secondary={
          <>
            <Button variant="ghost" onClick={() => setPicked([])}>
              Select
            </Button>
            <Button disabled={!!blocked} title="What every clip is saved as" onClick={() => setAll(true)}>
              Video settings
            </Button>
            {addButton(false)}
            <MenuButton
              label="More for your clips"
              trigger="more"
              disabled={!!blocked || addingAll || !!exp.exporting}
              items={[
                { label: "Add a clip for every drop", onSelect: () => void addEvery(), disabled: !data || noDrops, hint: noDrops ? NO_DROPS_YET : undefined },
                { label: exp.exporting ? "Exporting…" : "Export all to Premiere", onSelect: () => void exp.run("all"), disabled: !goes.length },
              ]}
            />
          </>
        }
        action={
          recutFirst ? (
            recutAll(true)
          ) : (
            <Button
              variant={todo.length || anySaving ? "primary" : "secondary"}
              busy={anySaving}
              busyLabel="Saving…"
              disabled={!goes.length || !!blocked}
              title={goes.length ? "One video per clip, from your original files" : noCamera ? NO_CAMERA_IN_TIME : NOTHING_TO_SAVE}
              onClick={() => save((todo.length ? todo : goes).map((c) => c.id))}
            >
              {!todo.length && goes.length ? "Save all again" : todo.length === clips.length || !todo.length ? "Save all clips" : `Save ${plural(todo.length, "clip")}`}
            </Button>
          )
        }
      />
    );
    body = (
      <>
        <div className="clips-news">
          {blocked && <Why id="clips-blocked">{blocked}</Why>}
          {(stale.length > 1 || recutFirst) && (
            <Notice tone="warning" role="status" action={recutFirst ? undefined : recutAll(false)}>
              {recut.busy.length ? `Re-cutting your clips. ${recut.busy.length} to go.` : `The song map or sync changed, so ${stale.length === 1 ? "this clip needs" : `${stale.length} clips need`} a re-cut.`}
            </Notice>
          )}
          {delFailed && (
            <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => void del(delFailed) }}>
              {delFailed.length === 1 ? "That clip wasn't deleted." : "Those clips weren't deleted."}
            </Notice>
          )}
          {addNote && (
            <Notice
              tone={addNote.failed ? "error" : "info"}
              role={addNote.failed ? "alert" : "status"}
              action={
                noDrops ? (
                  <Link className="btn" to={`/p/${projectId}/drops`}>
                    Go to Drops
                  </Link>
                ) : undefined
              }
            >
              {addNote.text}
            </Notice>
          )}
          <RenderAllStatus keys={saving} renders={renders} onReveal={reveal} />
          <ClipsExportOutcome projectId={projectId} exp={exp} crowdOn={hook.crowd.level !== "off"} />
        </div>
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the arrow keys go from card to card: the cards have the focus */}
        <div ref={root} role="list" className="clip-grid" aria-label="Clips" onKeyDown={onKeyDown}>
          {rows.map((c) => (
            <ClipCard
              key={c.id}
              project={project}
              clip={c}
              clips={clips}
              data={data}
              hook={hook}
              work={work(c)}
              color={thumbColor(c)}
              picked={picked ? picked.includes(c.id) : null}
              onOpen={() => onOpen(c)}
              onPick={() => toggle(c.id)}
              menu={menuFor(c)}
              blocked={blocked}
              renaming={renaming === c.id}
              onRenamed={() => {
                setRenaming(null);
                focusSoon(c.id);
              }}
              say={say}
              onRecut={() => void runRecut([c])}
              onSave={() => save([c.id])}
              onCancelSave={() => renders.cancel(c.id)}
              playing={playing === c.id}
              cuts={playing === c.id ? cuts : null}
              onPlay={(on) => setPlaying((cur) => (on ? c.id : cur === c.id ? null : cur))}
            />
          ))}
        </div>
      </>
    );
  }

  const first = asking ? clips.find((c) => c.id === asking[0]) : null;
  return (
    <div className="clips-page" ref={header} role="region" aria-label="Clips" tabIndex={-1}>
      {head}
      {body}
      {adding && data && <AddClipDialog projectId={projectId} data={data} clips={clips} blocked={blocked} onAdd={addOne} onClose={() => onAdding(false)} />}
      {all && <AllSettings projectId={projectId} which="clip" name="All your clips" clipId={sample?.id} length={sample ? sample.end - sample.start : 0} start={0} video={video} renders={renders} onReveal={reveal} onClose={() => setAll(false)} disabled={!!blocked} />}
      {asking && (
        <Dialog
          title={asking.length === 1 ? "Delete this clip?" : `Delete ${asking.length} clips?`}
          onClose={() => setAsking(null)}
          actions={
            <>
              <Button onClick={() => setAsking(null)}>Keep</Button>
              <Button variant="danger" onClick={() => void del(asking)}>
                {asking.length === 1 ? "Delete clip" : `Delete ${asking.length} clips`}
              </Button>
            </>
          }
        >
          {asking.length === 1 && <p>{first?.name}</p>}
          <p className="muted">Your recordings and videos already saved stay.</p>
        </Dialog>
      )}
    </div>
  );
}

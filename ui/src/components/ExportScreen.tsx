/**
 * Export, the last step, a screen of its own: what to save (the full video, which clips), how each is saved, and one
 * place to start it and watch it (the bar at the foot). Every change to the full video goes through `useExport`, which
 * waits for the engine's answer (it clamps the numbers) and records the undo step.
 */
import { IssueList } from "./IssueList";
import { Icon } from "../ui/Icon";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, exportFcpxml, getLoudness, saveDescription, savePoster } from "../api/client";
import type { Exists, ExportResult, ExportView, FcpxmlResult, Job, LoudnessInfo, Project, SoundFile } from "../api/types";
import { useEditorExport, waitForClips, type Editor } from "../lib/editorExport";
import { loweredTarget, savedFiles, soundSettings } from "../lib/exportExtras";
import { Progress } from "../ui/Progress";
import { useExportVideo } from "../lib/useExportVideo";
import { GRADED, SOUND, useRenders } from "../lib/useRenders";
import { LoudnessControl } from "./ExportPanelSound";
import { ExportExtras, ExportWarnings, RenderStatus, SavedFiles } from "./ExportPanelOut";
import { createAuditionPlayer, type AuditionPlayer } from "../lib/audition";
import { blockedText, latestExport, changeErrorText, type ErrorWords, exportErrorText, fileName, secs } from "../lib/exportPanel";
import type { ExportHook } from "../lib/useExport";
import { runningPct } from "../lib/jobs";
import { useColour } from "../lib/colour";
import { SlowNote } from "../ui/SlowNote";
import { useExportSteps } from "../lib/exportSteps";
import { AllSettings } from "./AllSettings";
import { ExportSoundFile, FrameRate } from "./ExportVideoFile";
import { VideoSection } from "./VideoPresets";
import { WatermarkSection } from "./WatermarkSettings";
import { useEngineLost } from "../lib/engine";
import { ENGINE_WAIT } from "../lib/useEditActions";
import { ExportFile, NameTaken, type Taken } from "./ExportFile";
import { ExportDescription } from "./ExportDescription";
import { PosterSection } from "./PosterSection";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { MenuButton } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { SavedLine } from "./SavedLine";
import { Panel } from "../ui/Panel";
import { Rows } from "../ui/Rows";
import { Section } from "../ui/Section";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { ExportChapters, useChaptersCopy } from "./ExportChapters";
import { EditorHandoff, ExportHandoff } from "./ExportHandoff";
import type { FadePreview } from "../lib/exportFades";
import { ClipThumb } from "./clips/ClipCard";
import { EdgeWave, SetPicture, type LiveSet } from "./ExportEnds";
import { ExportClips } from "./ExportClips";
import { NothingPicked, SetStill, WhatToSave } from "./ExportPicks";
import { ColourLine, editorValue, chapterCount, Ends, ErrorLine, Fades, fadesChanged, type MusicEdges, musicMenuItems, NoAnalysis, RoomSound, useExportProgress, usePremiere, useRevealExport } from "./ExportRows";
import { ExportSaving } from "./ExportSaving";
import { usePicks, useSaving } from "../lib/exportPicks";
import { fileSize, saveTime } from "../lib/exportVideo";
import { FolderPath, folderText, useFolderPick } from "./FolderPick";
import { plural } from "../lib/editPanel";
import { exportsApi, startBatch } from "../api/client";
import { useExports } from "../lib/useExports";
import type { ClipsHook } from "../lib/useClips";
import type { Clip } from "../api/types";
import type { FadePlan } from "../lib/exportFades";
import { IconButton } from "../ui/Button";

export type { FadePreview };

export interface ExportScreenProps {
  project: Project;
  exp: ExportHook;
  /** the playhead now (master s), for the poster */
  now?: () => number;
  /** the playhead to a moment (a row of "things to look at") */
  onJump?: (t: number) => void;
  /** Play the intro / outro: the screen plays the engine's mix and fades the picture with it (lib/useFadePreview). */
  onPlay?: (which: FadePreview) => void;
  /** the preview playing now, if any: its button reads "Stop" */
  playing?: FadePreview | null;
  /** the set itself is playing: Hear it stops (one sound at a time) */
  setPlays?: boolean;
  /** Hear it is starting: stop a playing intro / outro (one sound at a time) */
  onHear?: () => void;
  /** changes when what the sound is made from does: Hear never plays the mix from before */
  soundVersion?: string;
  /** Hear it's player (tests pass a fake; jsdom has no Web Audio) */
  player?: AuditionPlayer;
  /** a name typed in the YouTube chapters: the song map's rename of the song at this index */
  onRenameSong?: (songIndex: number, name: string) => void;
  /** why chapter names can't be changed now (the song map's own reason); null = they can */
  renameOff?: string | null;
  /** where the music starts and ends, and how to move them (the song map's edit, with its Undo step) */
  music?: MusicEdges;
  /** the clip bank; left out, only the full video can be saved */
  clips?: { hook: ClipsHook; blocked: string | null; thumbColor: (c: Clip) => string };
  /** the set's picture and what moves it: this screen has no timeline */
  live?: LiveSet;
  /** the video's ends on the music, and moving one (whole seconds before or after the music) */
  plan?: FadePlan | null;
  onMoveEnd?: (edge: "start" | "end", s: number) => void | Promise<unknown>;
}

const noop = () => {};
const NO_CLIPS: Clip[] = [];

export function ExportScreen({ project, exp, now = () => 0, onJump = noop, onPlay = noop, playing = null, setPlays = false, onHear = noop, soundVersion = "", player: given, onRenameSong = noop, renameOff = null, music, clips: bank, live, plan = null, onMoveEnd = noop }: ExportScreenProps) {
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const toast = useToast();
  const reveal = useRevealExport(project.id);
  const [premiere, setPremiere] = usePremiere();
  const copier = useChaptersCopy(exp.view?.chapters?.text ?? "");
  // the one open row; a refused Copy (from the hand-off too) opens the text to copy by hand
  const [row, setRow] = useState<string | null>("Video");
  const [refusals, setRefusals] = useState(0);
  if (refusals !== copier.refusals) {
    setRefusals(copier.refusals);
    setRow("YouTube text");
  }
  const [exporting, setExporting] = useState(false);
  const [lowering, setLowering] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [failed, setFailed] = useState<ErrorWords | null>(null);
  const [fcp, setFcp] = useState<{ busy: boolean; result: FcpxmlResult | null; failed: ErrorWords | null }>({ busy: false, result: null, failed: null });
  const renders = useRenders(project.id);
  const [measure, setMeasure] = useState<{ info: LoudnessInfo | null; busy: boolean; failed: boolean; key: string }>({ info: null, busy: false, failed: false, key: "" });
  const { view, status, patch } = exp;
  const colour = useColour(project.id, view);
  // what the video comes to follows its settings, and how long the set is
  const setVideo = useExportVideo(project.id, "set", {
    from: view ? JSON.stringify([view.settings.video, view.settings.fps, view.effective?.start, view.effective?.end]) : undefined,
    save: (r) => patch({ video: r }),
  });
  const [all, setAll] = useState(false);
  // ---- the clips, which share one set of settings, and what is picked ----
  const hook = bank?.hook;
  const clipList = hook?.clips ?? NO_CLIPS;
  const clipVideo = useExportVideo(project.id, "clip", { from: clipList.map((c) => `${c.start}-${c.end}`).join() });
  const picks = usePicks(project.id, !!view?.video_done, clipList);
  const exports = useExports();
  const saving = useSaving(project.id, exports);
  const [starting, setStarting] = useState(false);
  const [saveFailed, setSaveFailed] = useState<ErrorWords | null>(null);
  // one more is saved: the clips and the set say so
  const savedCount = saving.items.filter((i) => i.status === "done").length;
  const again = useRef({ clips: hook?.refetch, set: exp.refetch });
  again.current = { clips: hook?.refetch, set: exp.refetch };
  useEffect(() => {
    if (!savedCount) return;
    void again.current.clips?.();
    void again.current.set();
  }, [savedCount]);
  const { channelsPicked } = useExportSteps(project, exp);
  // the measure stands while what makes the mix (all but the loudness target and the outputs) is unchanged
  const mixKey = view ? JSON.stringify({ ...view.settings, loudness: null, loudness_custom_lufs: null, graded_clips: null, song_sequences: null, multicam_sequence: null, posters: null, video: null, folder: null, file_name: null, poster_t: null, description_note: null, fps: null, mp3_quality: null, artist: null }) : "";
  const pictureKey = view ? JSON.stringify([view.colour, view.settings.fps, colour.view?.look, colour.view?.grade, colour.view?.files, setVideo.view?.shape, setVideo.view?.recipe.fit, setVideo.view?.framed]) : "";
  const measured = measure.key === mixKey ? measure.info : null;
  const measureNow = () => {
    const key = mixKey;
    setMeasure({ info: null, busy: true, failed: false, key });
    getLoudness(project.id).then(
      (info) => setMeasure({ info, busy: false, failed: false, key }),
      () => setMeasure({ info: null, busy: false, failed: true, key }),
    );
  };
  // the clipping warning's fix: a Loudness target `db` under the mix as measured (the master trim), then measured again
  const lowerMix = async (db: number) => {
    setLowering(true);
    try {
      const info = measured ?? (await getLoudness(project.id));
      if (info.measured_lufs === null) {
        toast("Couldn't measure the mix. Try again.");
        return;
      }
      if (await patch({ loudness: "custom", loudness_custom_lufs: loweredTarget(info.measured_lufs, db) })) measureNow();
    } catch {
      toast("Couldn't measure the mix. Try again.");
    } finally {
      setLowering(false);
    }
  };
  const pick = useFolderPick((folder) => patch({ folder }));
  const master = project.master_audio;
  const wave = useMemo(() => (master?.duration_s ? { projectId: project.id, file: `${master.path} ${master.duration_s}`, duration: master.duration_s } : null), [project.id, master?.path, master?.duration_s]);
  /** the engine isn't answering: nothing can be saved until it does */
  const lost = useEngineLost();
  const lostId = useId();
  const cantId = useId();
  // a file with the export's name is there: the question, and the save again with its answer
  const [taken, setTaken] = useState<Taken | null>(null);
  /** true when `e` is the engine asking (nothing was written): the foot asks, and `again` runs with the answer */
  const asks = (e: unknown, again: Taken["again"]): boolean => {
    if (!(e instanceof ApiError) || e.code !== "file_exists") return false;
    setTaken({ name: typeof e.data?.name === "string" ? e.data.name : "", original: e.data?.original === true, queued: e.data?.queued === true, again });
    return true;
  };
  // the question was about the old name or folder (not one asked before the panel had read them)
  const at = view ? `${view.saves.folder}/${view.saves.name}` : "";
  const askedAt = useRef(at);
  useEffect(() => {
    if (askedAt.current && askedAt.current !== at) setTaken(null);
    askedAt.current = at || askedAt.current;
  }, [at]);
  /** a small file on its own (the poster, the description) */
  const [side, setSide] = useState<"poster" | "description" | null>(null);
  const [sideDone, setSideDone] = useState<{ path?: string; failed?: ErrorWords } | null>(null);
  const saveSide = async (which: "poster" | "description", exists: Exists = "ask") => {
    setTaken(null);
    setSide(which);
    setSideDone(null);
    try {
      const { path } = await (which === "poster" ? savePoster(project.id, exists) : saveDescription(project.id, exists));
      setSideDone({ path });
      toast(`Saved: ${fileName(path)}`);
    } catch (e) {
      if (!asks(e, (x) => void saveSide(which, x))) setSideDone({ failed: exportErrorText(e) });
    } finally {
      setSide(null);
    }
  };
  const saveSound = async (kind: SoundFile, exists: Exists = "ask") => {
    setTaken(null);
    const e = await renders.start(SOUND, kind, exists);
    if (e) asks(e, (x) => void saveSound(kind, x));
  };
  /** everything picked, in one go */
  const saveAll = async (exists: Exists = "ask") => {
    setTaken(null);
    setSaveFailed(null);
    setStarting(true);
    try {
      if (picks.full && !(await setVideo.settled())) return;
      if (picks.clips.length && !(await clipVideo.settled())) return;
      const { batch } = await startBatch(project.id, { full_set: picks.full, clip_ids: picks.clips.map((c) => c.id), exists });
      await exports.apply(exportsApi.list()).catch(noop); // read again when the engine says the line changed
      saving.watch(batch);
      picks.reset();
    } catch (e) {
      if (!asks(e, (x) => void saveAll(x))) setSaveFailed(exportErrorText(e));
    } finally {
      setStarting(false);
    }
  };
  // an editors' file on graded clips waits for them to be made, then is written (lib/editorExport: also with this panel away)
  const editors = useEditorExport(project.id, (end) => {
    const to = end.to === "premiere" ? run : writeFcp;
    if (!end.result) {
      if (asks(end.error, (x) => void to(x))) return;
      const words = exportErrorText(end.error);
      if (end.to === "premiere") setFailed(words);
      else setFcp((f) => ({ ...f, failed: words }));
      return;
    }
    void exp.refetch(); // what was exported last, and the step's line
    if (end.to === "premiere") wrotePremiere(end.result);
    else setFcp({ busy: false, result: end.result, failed: null });
  });
  /** which file the clips are being made for */
  const [firstFor, setFirstFor] = useState<Editor | null>(null);
  const forWhich = editors.waiting?.to ?? firstFor;
  const makeFirst = (e: unknown, to: Editor, exists: Exists) => {
    if (!(e instanceof ApiError) || e.code !== "graded_first") return false;
    const wait = (job: Job) => waitForClips(project.id, { to, exists, job: job.id, name: project.name });
    const going = renders.active(GRADED) ? renders.state(GRADED).job : null;
    if (going) wait(going);
    else {
      setFirstFor(to);
      void renders.start(GRADED, undefined, undefined, wait).finally(() => setFirstFor(null));
    }
    return true;
  };
  const writeFcp = async (exists: Exists = "ask") => {
    setTaken(null);
    setFcp((f) => ({ ...f, busy: true, failed: null }));
    try {
      const r = await exportFcpxml(project.id, undefined, exists);
      await exp.refetch(); // what was exported last, and the step's line
      setFcp({ busy: false, result: r, failed: null });
      toast(`Exported: ${fileName(r.path)}`);
    } catch (e) {
      const failed = makeFirst(e, "fcp", exists) || asks(e, (x) => void writeFcp(x)) ? null : exportErrorText(e);
      setFcp((f) => ({ ...f, busy: false, failed }));
    }
  };
  const menu = view && view.effective ? musicMenuItems(view, music) : [];

  const openInPremiere = (path: string) => {
    api.openInPremiere(project.id, path).catch((e: unknown) => {
      const code = e instanceof ApiError ? e.code : null;
      if (code === "premiere_not_found") {
        // gone since the panel asked: the hand-off falls back to Show in Finder
        setPremiere({ installed: false, name: null });
        toast("Premiere isn't on this Mac now. Show the file in Finder instead.");
      } else toast(code === "not_found" ? "That file is gone. Export again to make a new one." : "Couldn't open Premiere. Try again.");
    });
  };

  const wrotePremiere = (r: ExportResult) => {
    setResult(r);
    setFcp((f) => ({ ...f, result: null, failed: null })); // the foot shows the file just written
    if (r.loudness) setMeasure({ info: r.loudness, busy: false, failed: false, key: mixKey });
  };
  const run = async (exists: Exists = "ask") => {
    setTaken(null);
    setExporting(true);
    setFailed(null);
    try {
      const r = await exp.exportNow(exists);
      wrotePremiere(r);
      toast(`Exported: ${fileName(r.path)}`);
    } catch (e) {
      if (!makeFirst(e, "premiere", exists) && !asks(e, (x) => void run(x))) setFailed(exportErrorText(e));
    } finally {
      setExporting(false);
    }
  };

  // "needs 566 GB free" is about what was picked, as it was set then
  const asSet = JSON.stringify([view?.settings.video ?? null, clipVideo.recipe, picks.full, picks.clips.map((c) => c.id)]);
  useEffect(() => setSaveFailed(null), [asSet]);
  const clips = renders.state(GRADED);
  const making = clips.starting || renders.active(GRADED);
  const clipsEnd = clips.error ? "failed" : (clips.job?.status ?? null);
  const writingP = exporting || editors.writing === "premiere";
  const progress = useExportProgress(project.id, writingP);
  const writingF = fcp.busy || editors.writing === "fcp";

  /** the set's sound on its own: with no camera in time with the music it is all there is to save */
  const soundFile = (v: ExportView) => (
    <ExportSoundFile mp3={soundSettings(v.settings).mp3} artist={v.artist} onSound={(kind) => void saveSound(kind)} onChange={(p) => void patch(p)} renders={renders} disabled={exp.saving || lost} />
  );
  const soundStatus = <RenderStatus projectId={project.id} state={renders.state(SOUND)} onCancel={() => renders.cancel(SOUND)} onReveal={reveal} label="Saving the sound" what="sound" />;
  const refused = exp.error && <ErrorLine className="export-error refused" words={changeErrorText(exp.error)} />;
  const lostLine = lost && (
    <p id={lostId} className="t-caption" role="status">
      {ENGINE_WAIT}
    </p>
  );
  const question = taken && !lost && <NameTaken taken={taken} onDone={() => setTaken(null)} />;

  /** nothing to pick from: one panel says why, and what can still be done */
  const alone = (body: ReactNode, foot?: ReactNode) => (
    <section className="export-page" aria-label="Export">
      <div className="export-cols" data-cols="alone">
        <Panel title="Export" label="Export settings" className="edit-panel export-panel" icon="export" foot={foot}>
          {body}
        </Panel>
      </div>
    </section>
  );
  let body: ReactNode;
  if (!view) {
    body =
      status === "failed" ? (
        <Notice tone="error" action={{ label: "Try again", onClick: () => void exp.refetch() }}>
          Couldn't load the export settings.
        </Notice>
      ) : (
        <div className="group">
          <div className="group" aria-hidden="true">
            <Skeleton height={32} />
            <Skeleton height={32} />
            <Skeleton height={36} />
          </div>
          <SlowNote />
        </div>
      );
    return alone(body);
  }
  if (view.status === "blocked" && view.blocked_reason === "no_analysis") {
    return alone(<NoAnalysis project={project} />);
  }
  if (view.blocked_reason === "no_synced_camera") {
    const none = project.cameras.length === 0;
    const b = blockedText("no_synced_camera");
    body = (
      <>
        <EmptyState
          icon={none ? "footage" : undefined}
          title={none ? "Add a camera first" : b.title}
          action={
            <Link className="btn primary" to={`/p/${project.id}/${none ? "import" : "sync"}`}>
              {none ? "Go to Import" : "Go to Sync"}
            </Link>
          }
        >
          {!none && b.body}
        </EmptyState>
        {soundFile(view)}
        {soundStatus}
        {refused}
      </>
    );
    return alone(
      body,
      (lostLine || question) && (
        <>
          {lostLine}
          {question}
        </>
      ),
    );
  }
  if (view.status === "blocked" || !view.effective || !view.limits) {
    const b = blockedText(view.blocked_reason);
    body = (
      <>
        <EmptyState
          title={b.title}
          action={
            b.link && (
              <Link className="next-step-link" to={`/p/${project.id}/${b.link}`}>
                Go to Cuts
              </Link>
            )
          }
        >
          {b.body}
        </EmptyState>
        {view.blocked_reason === "music_too_short" && (
          <Section title="Fade lengths">
            <Fades view={view} patch={patch} />
          </Section>
        )}
      </>
    );
    return alone(body);
  }
    // one card for an editor's file: the one written last (Premiere's, or Resolve / Final Cut's)
    const forEditor = latestExport(view, ["premiere", "editor"]);
    const editor = forEditor === "editor" ? view.last_editor! : null;
    const editorMine = editor && fcp.result?.path === editor.path ? fcp.result : null;
    const last = forEditor === "premiere" ? view.last_export : null;
    const mine = last && result?.path === last.path ? result : null;
    const warnings = mine ? mine.warnings : [];
    const sound = soundSettings(view.settings);
    const crowdOn = view.settings.crowd_level !== "off";
    const files = mine ? savedFiles(mine.files) : [];
    /** what an editor's file is waiting for or doing now; the menu it was started from is closed by then */
    const editorBusy = making && forWhich ? "Making clips…" : writingP ? (progress?.step ? `${progress.step}…` : crowdOn ? "Making the crowd sound…" : "Exporting…") : writingF ? "Exporting…" : null;
    body = (
      <>
        <Rows open={row} onOpen={setRow}>
          <VideoSection projectId={project.id} video={setVideo} onAll={() => setAll(true)} tip="The whole set as one video, ready to upload." disabled={lost} />
          <Ends
            view={view}
            patch={patch}
            music={music}
            picture={live && wave && <SetPicture live={live} of={wave} />}
            wave={plan && wave ? (edge) => <EdgeWave edge={edge} of={wave} plan={plan} limits={view.limits!} onChange={onMoveEnd} /> : undefined}
            watch={
              <div className="btn-row">
                <Button onClick={() => onPlay("intro")}>
                  <Icon name={playing === "intro" ? "stop" : "play"} />
                  {playing === "intro" ? "Stop" : "Watch the start"}
                </Button>
                <Button onClick={() => onPlay("outro")}>
                  <Icon name={playing === "outro" ? "stop" : "play"} />
                  {playing === "outro" ? "Stop" : "Watch the end"}
                </Button>
              </div>
            }
          />
          <RoomSound project={project} view={view} patch={patch} player={player} soundVersion={soundVersion} previewing={playing !== null || setPlays || row !== "Sound"} onHear={onHear} onMicSaved={() => void exp.refetch()} onChannels={channelsPicked} />
          <Section title="Fades" value={fadesChanged(view.settings) ? "Changed" : "Standard"} tip={`Picture fade ${secs(view.settings.picture_fade_s)} · room fade ${secs(view.settings.room_fade_s)} · crossfade ${secs(view.settings.crossfade_s)}`}>
            <Fades view={view} patch={patch} />
          </Section>
          <LoudnessControl
            mode={sound.loudness}
            custom={sound.customLufs}
            onChange={(p) => void patch({ ...(p.mode && { loudness: p.mode }), ...(p.custom !== undefined && { loudness_custom_lufs: p.custom }) })}
            measured={measured}
            onMeasure={measureNow}
            measuring={measure.busy}
            measureFailed={measure.failed && measure.key === mixKey}
          />
          <WatermarkSection video={setVideo} onAll={() => setAll(true)} disabled={lost} />
          <ColourLine project={project} colour={colour.view} matched={view.colour.on} failed={colour.failed} onRetry={colour.refetch} />
          {(view.chapters || view.description) && (
            <Section title="YouTube text" value={view.chapters ? chapterCount(view.chapters.lines.length) : "Description"} tip="The chapters and the description, ready to paste">
              {view.chapters && <ExportChapters videoTitle={project.name} chapters={view.chapters} onRename={onRenameSong} off={renameOff} copier={copier} />}
              {view.description && <ExportDescription description={view.description} onNote={(description_note) => void patch({ description_note })} onSave={() => void saveSide("description")} saving={side === "description"} disabled={lost} />}
            </Section>
          )}
          <PosterSection
            projectId={project.id}
            t={view.settings.poster_t ?? null}
            span={view.effective}
            now={now}
            onPick={(poster_t) => patch({ poster_t })}
            onSave={() => void saveSide("poster")}
            saving={side === "poster"}
            disabled={lost}
            from={pictureKey}
            picture={live && wave && <SetPicture live={live} of={wave} />}
          />
          <ExportFile saves={view.saves} patch={patch} disabled={lost} folder={false}>
            {soundFile(view)}
          </ExportFile>
          <Section title="Editor's files" value={editorValue(view, sound)} tip="What goes in your Premiere, Resolve or Final Cut file">
            {view.rate && <FrameRate rate={view.rate} value={sound.fps} disabled={exp.saving || lost} onChange={(fps) => void patch({ fps })} />}
            <Section title="Also make">
              <ExportExtras graded={sound.graded} toMake={view.graded} songs={sound.songSequences} multicam={sound.multicam} posters={sound.posters} onChange={(p) => void patch(p)} />
            </Section>
          </Section>
        </Rows>
        {refused}
      </>
    );
    const notes = (
      <>
        {/* what the last export wrote and what needs a look scroll in their own box; the buttons under them never do */}
        <div className="export-foot-info group" hidden={!!taken && !lost}>
          {/* what is being made now comes first: the box is short in a short window */}
          {(sound?.graded || view?.graded) && clipsEnd !== "done" && <RenderStatus projectId={project.id} state={clips} onCancel={() => renders.cancel(GRADED)} onReveal={reveal} label={sound?.graded ? "Making graded clips" : "Making 360 clips"} what={sound?.graded ? "graded clips" : "360 clips"} />}
          {soundStatus}
          {editor && <EditorHandoff path={editor.path} onReveal={() => reveal(editor.path)} />}
          {last && (
            <ExportHandoff
              path={last.path}
              result={mine}
              premiere={premiere}
              onCopyChapters={view.chapters ? copier.copy : undefined}
              onOpen={() => openInPremiere(last.path)}
              onReveal={() => reveal(last.path)}
            />
          )}
          {mine && <SavedFiles files={files} onReveal={reveal} />}
          {mine && crowdOn && (
            <p className="t-caption" title="The crowd sound is a file in the project's exports/crowd folder: Premiere plays it from there.">
              {view.saves.source !== "project" ? "Keep the project's folder: its crowd sound plays from there." : "Keep the crowd folder with this file."}
            </p>
          )}
          <IssueList issues={view.issues} onJump={onJump} />
          {view.not_carried?.map((x) => (
            <p key={x.effect} className="t-caption" title="Premiere, Resolve and Final Cut can't be handed it.">
              {`${x.name} shows only in the saved MP4.`}
            </p>
          ))}
          <ExportWarnings warnings={warnings} onLower={(db) => void lowerMix(db)} lowered={sound.loudness !== "off"} lowering={lowering} />
          {failed && <ErrorLine className="notice error" words={failed} />}
          {editorMine && <ExportWarnings warnings={editorMine.warnings} />}
          {fcp.failed && <ErrorLine className="notice error" words={fcp.failed} />}
          {sideDone?.path && <SavedLine name={fileName(sideDone.path)} onReveal={() => reveal(sideDone.path!)} />}
          {sideDone?.failed && <ErrorLine className="notice error" words={sideDone.failed} />}
          {editorBusy && (
            <p className="t-label" role="status">
              {editorBusy}
            </p>
          )}
          {writingP && progress && <Progress label="Export" value={runningPct(progress.progress) / 100} />}
        </div>
      </>
    );
  const soundState = renders.state(SOUND);
  /** something an editor's file, the sound or a small file has to say: shown whatever is picked */
  const said = !!(editorBusy || failed || fcp.failed || mine || editorMine || sideDone || soundState.job || soundState.starting || soundState.error || clips.starting || clips.error);

  // ---- what is picked, and what it comes to ----
  const blocked = bank?.blocked ?? null;
  const setSeconds = Math.max(0, view.effective.end - view.effective.start);
  const clipSeconds = picks.clips.reduce((n, c) => n + c.seconds, 0);
  const share = clipVideo.view && clipVideo.view.seconds > 0 ? clipSeconds / clipVideo.view.seconds : 0;
  const bytes = (picks.full ? (setVideo.view?.bytes ?? 0) : 0) + (clipVideo.view?.bytes ?? 0) * share;
  const takes = (picks.full ? (setVideo.view?.render_s ?? 0) : 0) + (clipVideo.view?.render_s ?? 0) * share;
  const n = picks.clips.length;
  const count = n + (picks.full ? 1 : 0);
  const known = (!picks.full || !!setVideo.view) && (!n || !!clipVideo.view);
  /** why one of the picked kinds can't be saved as it is set; its column says it too */
  const cant = picks.full && setVideo.view?.off ? { of: "Full video", why: setVideo.view.off } : n > 0 && clipVideo.view?.off ? { of: "Clips", why: clipVideo.view.off } : null;
  const still = setVideo.view ? JSON.stringify([pictureKey, setVideo.view.recipe.watermark, setVideo.view.made.w]) : null;

  if (saving.items.length > 0)
    return (
      <section className="export-page" aria-label="Export">
        <ExportSaving
          projectName={project.name}
          exports={exports}
          items={saving.items}
          clips={clipList}
          picture={(c) => (c ? <ClipThumb projectId={project.id} clip={c} color={bank!.thumbColor(c)} /> : <SetStill projectId={project.id} seconds={setSeconds} made={still} />)}
          onLeave={saving.leave}
          disabled={lost}
        />
      </section>
    );

  return (
    <section className="export-page" aria-label="Export">
      <div className="export-cols" data-cols={picks.full && n ? "both" : "one"}>
        <WhatToSave
          projectId={project.id}
          picks={picks}
          seconds={setSeconds}
          videoDone={!!view.video_done}
          made={still}
          bank={bank ? { status: bank.hook.status, clips: clipList, onRetry: () => void bank.hook.refetch(), thumbColor: bank.thumbColor } : null}
          disabled={starting}
        />
        {picks.full && (
          <Panel title="Full video" label="Full video settings" className="edit-panel export-panel" actions={menu.length > 0 && <MenuButton label="Music actions" trigger="more" items={menu} />} foot={notes}>
            {body}
          </Panel>
        )}
        {n > 0 && bank && (
          <ExportClips
            projectId={project.id}
            projectName={project.name}
            hook={bank.hook}
            clips={picks.clips}
            video={clipVideo}
            renders={renders}
            cameras={project.cameras}
            rooms={project.room_sounds}
            roomCameraId={view.room_camera_id}
            soundVersion={soundVersion}
            setPlays={playing !== null || setPlays}
            onHear={onHear}
            onReveal={reveal}
            disabled={lost || !!blocked}
          />
        )}
        {count === 0 && <NothingPicked />}
      </div>
      <div className="export-bar" role="region" aria-label="Save">
        {!picks.full && said && <div className="export-bar-note">{notes}</div>}
        {lostLine}
        {question}
        {saveFailed && !lost && <ErrorLine className="notice error" words={saveFailed} />}
        {pick.typing && <FolderPath label="Folder" onPick={(folder) => patch({ folder })} onCancel={() => pick.setTyping(false)} />}
        <div className="export-bar-row">
          <div className="grow export-comes-to">
            <p className="t-heading" title={count ? "An estimate: how long it takes depends on this Mac" : undefined}>
              {!count ? "Nothing picked" : known ? `${fileSize(bytes)} · about ${saveTime(takes)}` : "Working out the size…"}
            </p>
            {typeof view.saves.free === "number" && <p className={count && known && view.saves.free < bytes ? "t-caption danger-text" : "t-caption"}>{`${fileSize(view.saves.free)} free`}</p>}
          </div>
          <div className="export-folder">
            <Icon name="folder" />
            <span className="t-label folder-line" title={view.saves.folder}>
              {folderText(view.saves.folder, 32)}
            </span>
            {view.saves.source === "picked" && (
              <IconButton label="Back to the usual folder" disabled={lost} onClick={() => void patch({ folder: null })}>
                <Icon name="reset" />
              </IconButton>
            )}
            <Button size="sm" variant="ghost" disabled={lost} aria-label="Change the folder" busy={pick.busy} busyLabel="Change…" onClick={() => void pick.choose()}>
              Change…
            </Button>
          </div>
          <MenuButton
            label="For an editor"
            triggerTitle="A file for Premiere, Resolve or Final Cut"
            align="end"
            disabled={exp.saving || lost}
            describedBy={lost ? lostId : undefined}
            items={[
              { label: "Export to Premiere", hint: editorBusy ?? "Every cut stays changeable", disabled: !!editorBusy, onSelect: () => void run() },
              { label: "Resolve / Final Cut", hint: editorBusy ? undefined : "A file for DaVinci Resolve or Final Cut Pro", disabled: !!editorBusy, onSelect: () => void writeFcp() },
            ]}
          />
          <Button className="export-go" variant="primary" size="lg" busy={starting} busyLabel="Starting…" disabled={!count || !!cant || exp.saving || lost || (n > 0 && !!blocked)} aria-describedby={lost ? lostId : cant ? cantId : undefined} title={cant ? undefined : "Finished videos, made from your original files"} onClick={() => void saveAll()}>
            {!count ? "Save" : picks.full ? (n ? `Save ${count} videos` : "Save the full video") : `Save ${plural(n, "clip")}`}
          </Button>
        </div>
        {cant && (
          <p id={cantId} className="field-error export-why">
            {`${cant.of}: ${cant.why}`}
          </p>
        )}
        {view.saves.missing && (
          <p className="field-error" role="status">
            This folder isn't there. Is its drive connected?
          </p>
        )}
      </div>
      {all && (
        <AllSettings
          projectId={project.id}
          which="set"
          name={project.name}
          length={Math.max(0, view.effective.end - view.effective.start)}
          start={now() - view.effective.start}
          video={setVideo}
          renders={renders}
          onReveal={reveal}
          onClose={() => setAll(false)}
          disabled={lost}
          file={<ExportFile saves={view.saves} patch={patch} disabled={lost} />}
          saves={{ now: { file_name: view.settings.file_name ?? null, folder: view.settings.folder ?? null }, put: patch }}
        />
      )}
    </section>
  );
}

/**
 * How a camera was filmed (Import's Details and Export's Colour section): Auto, Normal or Log side by side; which
 * log once it is chosen by hand; the maker's own colour file when the user has it. One plain line says what
 * BoothSync does with it. A preview with another colour in it (all had it in them once) gets one button that makes it again.
 */
import "../styles/export-extras.css";
import { useContext, useId } from "react";
import { api, ApiError, colourApi } from "../api/client";
import type { CameraColour, ColorProfile, Job, LogProfileId, OwnFileChanged, Recording } from "../api/types";
import { filmedText, isLog, isWide, runOrGone, type ColourHook } from "../lib/colour";
import { describeError } from "../lib/errors";
import { useSettingSteps } from "../lib/settingSteps";
import { ProjectContext } from "../lib/useProject";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Row } from "../ui/Row";
import { Segmented } from "../ui/Segmented";
import { useToast } from "../ui/Toast";
import { LogChoice } from "./LogChoice";

const NO_JOBS: Job[] = [];
type Way = "auto" | "standard" | "log" | "graded";
/** Auto finds these; there is nothing to choose between */
const FOUND_ONLY: ColorProfile[] = ["hdr_hlg", "hdr_pq", "sdr_2020", "sdr_p3", "unknown"];

export function CameraColourSetting({ projectId, state, label, colour, readOnly, heading = "Filmed in", closed, recs = [] }: {
  projectId: string;
  state: CameraColour;
  /** the camera's name */
  label: string;
  colour: ColourHook;
  readOnly?: boolean;
  /** the row's own words: "Filmed in" on Import, the camera's name on Export */
  heading?: string;
  /** On Import, whose card says "Making preview" itself: true = Details is closed, so only what needs an answer */
  closed?: boolean;
  /** the camera's recordings: while one's preview is being made again, it says so instead of asking; each one's own choice is what an undo puts back */
  recs?: Pick<Recording, "id" | "color_override">[];
}) {
  const id = useId();
  const toast = useToast();
  const steps = useSettingSteps();
  const jobs = useContext(ProjectContext)?.jobs ?? NO_JOBS; // which are running, not how far
  const { view, busy, run } = colour;
  const off = readOnly || busy;
  const log = isLog(state);
  const byHand = state.choice !== null && log;
  const way: Way = state.choice === null || FOUND_ONLY.includes(state.choice) ? "auto" : log ? "log" : state.choice === "graded" ? "graded" : "standard";
  const several = (view?.cameras.length ?? 0) > 1;
  const looksLog = !!state.ask && !FOUND_ONLY.includes(state.ask) && state.ask !== "standard";
  const profile = view?.profiles.find((p) => p.id === state.profile) ?? null;

  const set = async (p: ColorProfile | null, also?: { match?: true; asked?: true }) => {
    const put = () => run((pid) => (also ? colourApi.setCamera(pid, state.camera_id, p, also) : colourApi.setCamera(pid, state.camera_id, p)));
    // the color its files name, just read, can't be unread: an undo asks for the one it had by name
    const was = state.found && state.choice === null ? state.profile : state.choice;
    const matched = !!also?.match && !!view?.match.on;
    // an answer is only for the clips nobody had chosen for: beside ones with a choice, those alone go back (a clip at a time makes its preview again)
    const unset = also?.asked && recs.some((r) => r.color_override !== null) ? recs.filter((r) => r.color_override === null) : null;
    const back = () =>
      runOrGone(run)(async (pid) => {
        if (unset) for (const r of unset) await api.setColor(pid, r.id, null);
        else {
          const v = await colourApi.setCamera(pid, state.camera_id, was);
          if (!also?.match || matched) return v;
          await api.patchColour(pid, { on: false });
        }
        return colourApi.get(pid);
      });
    if (!(await steps.save(`Change how ${label} was filmed`, put, back))) toast("Couldn't save the color. Try again.");
  };
  const choose = (w: Way) => {
    if (w === "auto") return void set(null);
    if (w === "standard" || w === "graded") return void set(w);
    // the log its file names, else "we don't know whose"
    const known = view?.profiles.some((p) => p.id === state.auto);
    void set(known ? state.auto : "log");
  };
  const pickFile = async () => {
    let paths: string[];
    try {
      paths = (await api.pick("colour")).paths;
    } catch (e) {
      return void toast(describeError(e, "Couldn't open the picker. Try again.", { plainOnly: true }));
    }
    if (!paths.length) return;
    const path = paths[0];
    let why: unknown = null;
    const use = (pid: string, p: LogProfileId) =>
      colourApi.setFile(pid, p, path).catch((e) => {
        why = e;
        throw e;
      });
    if (await changeFile("Use your color file", use)) return void toast("Using your color file");
    const notOne = why instanceof ApiError && why.code === "bad_colour_file";
    toast(notOne ? "That isn't a color file BoothSync can use. Try the .cube version." : describeError(why, "Couldn't use that color file. Try again."));
  };
  /** One step: the engine keeps the file a change takes the place of, so an undo and its redo each put back the one before. */
  const changeFile = (label: string, change: (pid: string, p: LogProfileId) => Promise<OwnFileChanged>) => {
    const profile = state.profile as LogProfileId;
    let before: string | null = null;
    const keeping = (doing: typeof change) => async (pid: string) => {
      const v = await doing(pid, profile);
      before = v.replaced;
      return v;
    };
    const swap = () => runOrGone(run)(keeping((pid, p) => (before ? colourApi.putOwnFileBack(pid, p, before) : colourApi.setFile(pid, p, null))));
    return steps.change(label, async () => ((await run(keeping(change))) ? { undo: swap, redo: swap } : null));
  };
  const dropFile = async () => {
    if (!(await changeFile("Use BoothSync's conversion", (pid, p) => colourApi.setFile(pid, p, null)))) toast("Couldn't change the color file. Try again.");
  };
  const who = profile?.maker ?? null;
  const logs = view?.profiles ?? [];
  const making = jobs.some((j) => j.kind === "proxy" && (j.status === "running" || j.status === "queued") && j.target !== null && recs.some((r) => r.id === j.target));
  const ask = making && state.stale ? closed === undefined && (
    <p className="t-caption" role="status">
      Making its preview again with this color…
    </p>
  ) : state.found ? (
    // its new colour can sit further from the other cameras' than the old: matched in the same step
    <Notice tone="info" action={{ label: several ? (busy ? "Matching…" : "Add color and match") : "Add its color", disabled: off, onClick: () => void set(state.choice, several ? { match: true } : undefined) }}>
      {isWide(state.found) ? "Filmed in wide color. BoothSync can make it normal color." : "Filmed flat (log). BoothSync can add the normal color back."}
    </Notice>
  ) : state.stale ? (
    <Notice tone="info" action={{ label: "Update preview", disabled: off, onClick: () => void set(state.choice) }}>
      Its preview was made before this color.
    </Notice>
  ) : state.ask && (
    <Notice
      tone="warning"
      action={
        <span className="row">
          <Button size="sm" disabled={off} onClick={() => void set(state.ask!, { asked: true })}>
            {looksLog ? "Yes, it's log" : "Yes, it's right"}
          </Button>
          <Button size="sm" disabled={off} onClick={() => void set(looksLog ? "standard" : "log", { asked: true })}>
            {looksLog ? "No, normal" : "No, it's log"}
          </Button>
        </span>
      }
    >
      {looksLog ? "Check: this looks filmed flat (log). Is it?" : "Check: its files don't say how it was filmed. Is the color right?"}
    </Notice>
  );
  // nothing to answer first: the user's file may still be the worse of the two
  const flat = !ask && !making && state.own_file && state.file_clips && (
    <Notice tone="warning" action={{ label: "Use BoothSync's conversion", disabled: off, onClick: () => void dropFile() }}>
      Your color file flattens strong colors.
    </Notice>
  );
  if (closed) return ask || flat || null;

  return (
    <div className="cam-colour group" role="group" aria-label={`${label}, color`} data-project={projectId}>
      <Row label={heading} aligned>
        <Segmented<Way>
          label={`${label}, how it was filmed`}
          size="sm"
          value={way}
          disabled={off}
          describedBy={state.found || state.ask ? undefined : `${id}-say`}
          options={[
            { value: "auto", label: "Auto", title: "What the camera wrote in its files" },
            { value: "standard", label: "Normal", title: "The color is used as it was filmed" },
            { value: "log", label: "Log", title: "Filmed flat, to add the color later" },
            { value: "graded", label: "Graded", title: "Already graded: a look is in the picture. Only its brightness is matched." },
          ]}
          onChange={choose}
        />
      </Row>
      {!state.found && !state.ask && (
        <p id={`${id}-say`} className="t-caption" title={state.name ?? undefined}>
          {filmedText(state)}
        </p>
      )}
      {ask}
      {byHand && view && <LogChoice name={label} profiles={logs} value={state.profile as LogProfileId} disabled={off} onChange={(p) => void set(p)} />}
      {log && profile && (
        <Row label={state.name ?? "Log"} aligned>
          <span className="t-label muted" title={profile.own_file ?? (state.tested ? "BoothSync's own conversion, tested on real clips" : state.approximate ? (who ? `Close to ${who}'s own colors, not exact` : "A general conversion, not matched to one camera") : undefined)}>
            {state.own_file ? "Your color file" : state.tested ? "Tested" : state.approximate ? "Approximate" : "Exact"}
          </span>
        </Row>
      )}
      {log && profile && !profile.tested && !state.own_file && <p className="t-caption">Not tested with this camera yet</p>}
      {flat}
      {log && profile && !flat && (
        <Button variant="ghost" size="sm" className="cam-colour-file" disabled={off} title="Used for this kind of log in every project" onClick={() => void (state.own_file ? dropFile() : pickFile())}>
          {!state.own_file && <Icon name="folder" />}
          {state.own_file ? "Use BoothSync's conversion" : who ? `Choose ${who}'s color file…` : "Choose a color file…"}
        </Button>
      )}
    </div>
  );
}

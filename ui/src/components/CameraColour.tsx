/**
 * How a camera was filmed (Import's Details and Export's Colour section): Auto, Normal or Log side by side; which
 * log once it is chosen by hand; the maker's own colour file when the user has it. One plain line says what
 * BoothSync does with it. A preview with another colour in it (all had it in them once) gets one button that makes it again.
 */
import "../styles/export-extras.css";
import { useContext, useId } from "react";
import { api, colourApi } from "../api/client";
import type { CameraColour, ColorProfile, Job, LogProfileId } from "../api/types";
import { filmedText, isLog, isWide, type ColourHook } from "../lib/colour";
import { describeError } from "../lib/errors";
import { JobsContext } from "../lib/useProject";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Row } from "../ui/Row";
import { Segmented } from "../ui/Segmented";
import { TileGrid } from "../ui/Tile";
import { useToast } from "../ui/Toast";

const NO_JOBS: Job[] = [];
type Way = "auto" | "standard" | "log";
/** Auto finds these; there is nothing to choose between */
const FOUND_ONLY: ColorProfile[] = ["hdr_hlg", "hdr_pq", "sdr_2020", "sdr_p3", "unknown"];

export function CameraColourSetting({ projectId, state, label, colour, readOnly, heading = "Filmed in", closed, recIds = [] }: {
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
  /** the camera's recordings: while one's preview is being made again, it says so instead of asking */
  recIds?: string[];
}) {
  const id = useId();
  const toast = useToast();
  const jobs = useContext(JobsContext) ?? NO_JOBS;
  const { view, busy, run } = colour;
  const off = readOnly || busy;
  const log = isLog(state);
  const byHand = state.choice !== null && log;
  const way: Way = state.choice === null || FOUND_ONLY.includes(state.choice) ? "auto" : log ? "log" : "standard";
  const several = (view?.cameras.length ?? 0) > 1;
  const looksLog = !!state.ask && !FOUND_ONLY.includes(state.ask) && state.ask !== "standard";
  const profile = view?.profiles.find((p) => p.id === state.profile) ?? null;

  const set = async (p: ColorProfile | null, also?: { match?: true; asked?: true }) => {
    if (!(await run((pid) => also ? colourApi.setCamera(pid, state.camera_id, p, also) : colourApi.setCamera(pid, state.camera_id, p)))) toast("Couldn't save the colour. Try again.");
  };
  const choose = (w: Way) => {
    if (w === "auto") return void set(null);
    if (w === "standard") return void set("standard");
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
    const ok = await run((pid) => colourApi.setFile(pid, state.profile as LogProfileId, paths[0]));
    toast(ok ? "Using your colour file" : "That isn't a colour file BoothSync can use. Try the .cube version.");
  };
  const dropFile = async () => {
    if (!(await run((pid) => colourApi.setFile(pid, state.profile as LogProfileId, null)))) toast("Couldn't change the colour file. Try again.");
  };
  const who = profile?.maker ?? null;
  // a maker, then its own logs; "Other" for a log nobody knows the maker of
  const logs = view?.profiles ?? [];
  const makers = [...new Set(logs.map((p) => p.maker))];
  const theirs = logs.filter((p) => p.maker === who);
  const making = jobs.some((j) => j.kind === "proxy" && (j.status === "running" || j.status === "queued") && j.target !== null && recIds.includes(j.target));
  const ask = making && state.stale ? closed === undefined && (
    <p className="t-caption" role="status">
      Making its preview again with this colour…
    </p>
  ) : state.found ? (
    // its new colour can sit further from the other cameras' than the old: matched in the same step
    <Notice tone="info" action={{ label: several ? (busy ? "Matching…" : "Add colour and match") : "Add its colour", disabled: off, onClick: () => void set(state.choice, several ? { match: true } : undefined) }}>
      {isWide(state.found) ? "Filmed in wide colour. BoothSync can make it normal colour." : "Filmed flat (log). BoothSync can add the normal colour back."}
    </Notice>
  ) : state.stale ? (
    <Notice tone="info" action={{ label: "Add its colour", disabled: off, onClick: () => void set(state.choice) }}>
      Its preview still shows the old colour.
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
      {looksLog ? "Check: this looks filmed flat (log). Is it?" : "Check: its files don't say how it was filmed. Is the colour right?"}
    </Notice>
  );
  if (closed) return ask || null;

  return (
    <div className="cam-colour group" role="group" aria-label={`${label}, colour`} data-project={projectId}>
      <Row label={heading} aligned>
        <Segmented<Way>
          label={`${label}, how it was filmed`}
          size="sm"
          value={way}
          disabled={off}
          describedBy={state.found || state.ask ? undefined : `${id}-say`}
          options={[
            { value: "auto", label: "Auto", title: "What the camera wrote in its files" },
            { value: "standard", label: "Normal", title: "The colour is used as it was filmed" },
            { value: "log", label: "Log", title: "Filmed flat, to add the colour later" },
          ]}
          onChange={choose}
        />
      </Row>
      {!state.found && !state.ask && (
        <p id={`${id}-say`} className="t-caption" title={state.name ?? undefined}>
          {filmedText(state)}
        </p>
      )}
      {byHand && view && (
        <TileGrid<LogProfileId>
          label={`${label}, whose camera`}
          min={96}
          disabled={off}
          options={makers.map((m) => ({ value: m === who ? (state.profile as LogProfileId) : logs.find((p) => p.maker === m)!.id, name: m ?? "Other" }))}
          value={state.profile as LogProfileId}
          onChange={(p) => void set(p)}
        />
      )}
      {byHand && view && theirs.length > 1 && (
        <TileGrid<LogProfileId>
          label={`${label}, which log`}
          min={148}
          disabled={off}
          options={theirs.map((p) => ({ value: p.id, name: p.name }))}
          value={state.profile as LogProfileId}
          onChange={(p) => void set(p)}
        />
      )}
      {log && profile && (
        <Row label={state.name ?? "Log"} aligned>
          <span className="t-label muted" title={profile.own_file ?? (state.approximate ? (who ? `Close to ${who}'s own colours, not exact` : "A general conversion, not matched to one camera") : undefined)}>
            {state.own_file ? "Your colour file" : state.approximate ? "Approximate" : "Exact"}
          </span>
        </Row>
      )}
      {log && profile && !profile.tested && !state.own_file && <p className="t-caption">Not tested with this camera yet</p>}
      {log && profile && (
        <Button variant="ghost" size="sm" className="cam-colour-file" disabled={off} title="Used for this kind of log in every project" onClick={() => void (state.own_file ? dropFile() : pickFile())}>
          {!state.own_file && <Icon name="folder" />}
          {state.own_file ? "Stop using your colour file" : who ? `Choose ${who}'s colour file…` : "Choose a colour file…"}
        </Button>
      )}
      {ask}
    </div>
  );
}

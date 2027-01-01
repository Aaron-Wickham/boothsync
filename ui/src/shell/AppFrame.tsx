import { usePanelShown } from "../ui/Panel";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Job } from "../api/types";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useEngineCheck, useEngineLost } from "../lib/engine";
import { attentionCount } from "../lib/attention";
import { useAnnouncements, useSavedElsewhere } from "../lib/announce";
import { useJobStats } from "../lib/jobs";
import { useSteadyStats } from "../components/useSteadyStats";
import { isTyping } from "../lib/shortcuts";
import { HelpContext, type HelpContextValue, type HelpTour } from "../lib/help";
import { EVENT_STEP_PATHS, STEP_PATHS } from "../lib/steps";
import { useDocumentTitle } from "../lib/title";
import { useNoSwipeBack } from "../lib/useNoSwipeBack";
import { useExports } from "../lib/useExports";
import { useAppMenu } from "../lib/useAppMenu";
import type { ProjectState } from "../lib/useProject";
import HelpMenu from "./HelpMenu";
import JobsButton from "./JobsButton";
import { NextStepSlot } from "./NextStep";
import ProjectMenu from "./ProjectMenu";
import { anyOffline, ColourNotice, EngineLostNotice, LiveAnnouncer, OfflineNotice } from "./Notices";
import ShortcutSheet from "./ShortcutSheet";
import StepNav from "./StepNav";
import Logo from "../ui/Logo";
import { layerCount } from "../ui/layers";

const NO_JOBS: Job[] = [];
const noop = () => {};
const noRefetch = async () => {};

interface Props {
  /** Set on /p/:id/* routes. */
  projectId?: string;
  state?: ProjectState;
  children: ReactNode;
}

/** App bar, notices, global keys, tab title and live region around every screen. */
export default function AppFrame({ projectId, state, children }: Props) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useNoSwipeBack();
  const lost = useEngineLost();
  const hasPanel = usePanelShown();
  const check = useEngineCheck();
  const project = state?.project ?? null;
  const jobs = state?.jobs ?? NO_JOBS;
  // the bar and the tab title: a percent that never runs backwards, an ETA only once it can be trusted
  // the videos in line are listed once, from every project; the rest are this project's jobs
  const exports = useExports();
  const listed = useMemo(() => (jobs.some((j) => j.export) || exports.jobs.length ? [...jobs.filter((j) => !j.export), ...exports.jobs] : jobs), [jobs, exports.jobs]);
  const stats = useSteadyStats(useJobStats(listed, project));
  const announcement = useAnnouncements(jobs, project);
  useSavedElsewhere(exports.items, project?.id ?? null);
  useDocumentTitle(pathname, project, jobs, stats, project ? attentionCount(project, jobs) : 0);

  const [jobsOpen, setJobsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [tour, setTour] = useState<HelpTour | null>(null);
  const help = useMemo<HelpContextValue>(() => ({ setTour }), []);
  const jobsBtn = useRef<HTMLButtonElement>(null);
  // the screen puts its "Next: …" button here (shell/NextStep)
  const [nextSlot, setNextSlot] = useState<HTMLElement | null>(null);
  useAppMenu({ projectId, project, pathname, tour });
  const open = useRef({ jobs: false, help: false, event: false });
  open.current = { jobs: jobsOpen, help: helpOpen, event: !!state?.project?.event };

  const closeJobs = useCallback(() => {
    setJobsOpen(false);
    jobsBtn.current?.focus();
  }, []);

  const openHelp = useCallback(() => {
    setJobsOpen(false);
    setHelpOpen(true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Esc: the jobs popover and the shortcut sheet are on the layer stack, which closes them
      if (isTyping(e.target)) return;
      // a web page's Select All paints every label blue; there is nothing here to select
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyA") return e.preventDefault();
      if (e.key === "?" && open.current.help) {
        setHelpOpen(false);
        return;
      }
      // ⇧J, ? and ⌥digits act only when nothing but the jobs popover is open (a route change closes it)
      if (layerCount() !== (open.current.jobs ? 1 : 0)) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const n = /^Digit([1-8])$/.exec(e.code)?.[1];
        if (n && projectId) {
          e.preventDefault();
          const path = (open.current.event ? EVENT_STEP_PATHS : STEP_PATHS)[Number(n) - 1];
          if (path) navigate(`/p/${projectId}/${path}`);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // ⇧J by the held Shift and the physical key: Caps Lock alone never fires it
      if (e.shiftKey && e.code === "KeyJ" && (projectId || jobsBtn.current)) setJobsOpen((o) => !o);
      else if (e.key === "?") openHelp();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, projectId, closeJobs, openHelp]);

  return (
    <>
      {/* the first Tab stop: past the app bar and the eight steps, straight to this screen's content */}
      <a href="#main" className="skip-link" onClick={(e) => {
        e.preventDefault();
        const main = document.querySelector<HTMLElement>("main");
        if (!main) return;
        if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
        main.focus();
      }}>
        Skip to content
      </a>
      {hasPanel && (
        // the timeline's rows come before the panel: this is the short way to the step's own controls
        <a href="#panel" className="skip-link" onClick={(e) => {
          e.preventDefault();
          document.querySelector<HTMLElement>("main .side-panel .side-title")?.focus();
        }}>
          Skip to the panel
        </a>
      )}
      <header className="app-bar">
        {projectId ? (
          <>
            <Link to="/" className="brand brand-mark" aria-label="BoothSync, all projects" title="All projects">
              <Logo variant="mark" height={20} />
            </Link>
            {project ? <ProjectMenu project={project} onChanged={state?.refetch ?? noRefetch} /> : state?.loading !== false && <span className="skeleton name-skel" aria-hidden="true" />}
          </>
        ) : (
          <Link to="/" className="brand">
            <Logo />
          </Link>
        )}
        {projectId && project && <StepNav projectId={projectId} project={project} jobs={jobs} />}
        <div className="app-bar-right">
          {projectId && <div ref={setNextSlot} className="app-bar-next" />}
          {((projectId && project && state) || (!projectId && exports.items.length > 0)) && (
            <JobsButton
              exports={exports}
              stats={stats}
              project={project}
              open={jobsOpen}
              onToggle={() => (jobsOpen ? closeJobs() : setJobsOpen(true))}
              onClose={() => setJobsOpen(false)}
              buttonRef={jobsBtn}
              onJobChanged={state?.upsertJob ?? noop}
              readOnly={lost}
            />
          )}
          <HelpMenu tour={tour} onShortcuts={openHelp} />
        </div>
      </header>
      {lost && <EngineLostNotice onRetry={check} />}
      {!lost && project && state && !state.offline && <OfflineNotice project={project} onCheck={state.refetch} />}
      {/* one bar at a time: a drive that is gone is why, when both are true */}
      {!lost && project && !anyOffline(project) && <ColourNotice onColour={pathname.endsWith("/colour")} />}
      <HelpContext.Provider value={help}>
        <NextStepSlot.Provider value={nextSlot}>{children}</NextStepSlot.Provider>
      </HelpContext.Provider>
      <LiveAnnouncer message={announcement} />
      {helpOpen && <ShortcutSheet pathname={pathname} onClose={() => setHelpOpen(false)} />}
    </>
  );
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useEngineLost } from "../lib/engine";
import { useAnnouncements } from "../lib/announce";
import { useJobStats } from "../lib/jobs";
import { isTyping } from "../lib/shortcuts";
import { useDocumentTitle } from "../lib/title";
import type { ProjectState } from "../lib/useProject";
import JobsButton from "./JobsButton";
import { EngineLostNotice, LiveAnnouncer, OfflineNotice } from "./Notices";
import ShortcutSheet from "./ShortcutSheet";
import StepNav from "./StepNav";

const STEP_SLUGS = ["import", "sync", "timeline"];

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
  const lost = useEngineLost();
  const project = state?.project ?? null;
  const jobs = state?.jobs ?? [];
  const stats = useJobStats(jobs);
  const announcement = useAnnouncements(jobs, project);
  useDocumentTitle(pathname, project, jobs, stats);

  const [jobsOpen, setJobsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const jobsBtn = useRef<HTMLButtonElement>(null);
  const open = useRef({ jobs: false, help: false });
  open.current = { jobs: jobsOpen, help: helpOpen };

  const closeJobs = useCallback(() => {
    setJobsOpen(false);
    jobsBtn.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (open.current.help) setHelpOpen(false);
        else if (open.current.jobs) closeJobs();
        return;
      }
      if (isTyping(e.target)) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const n = /^Digit([123])$/.exec(e.code)?.[1];
        if (n && projectId) {
          e.preventDefault();
          navigate(`/p/${projectId}/${STEP_SLUGS[Number(n) - 1]}`);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "J" && projectId) setJobsOpen((o) => !o);
      else if (e.key === "?") setHelpOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, projectId, closeJobs]);

  return (
    <>
      <header className="app-bar">
        <Link to="/" className="brand">
          SetCut
        </Link>
        {projectId && (
          <>
            <span className="sep" aria-hidden="true">
              /
            </span>
            {project ? (
              <span className="project-name" title={project.name}>
                {project.name}
              </span>
            ) : (
              <span className="skeleton name-skel" aria-hidden="true" />
            )}
          </>
        )}
        {projectId && project && <StepNav projectId={projectId} project={project} jobs={jobs} />}
        <div className="app-bar-right">
          {projectId && project && state && (
            <JobsButton
              stats={stats}
              jobs={jobs}
              project={project}
              open={jobsOpen}
              onToggle={() => (jobsOpen ? closeJobs() : setJobsOpen(true))}
              buttonRef={jobsBtn}
              onJobChanged={state.upsertJob}
              readOnly={lost}
            />
          )}
          <button className="btn ghost" aria-label="Keyboard shortcuts" aria-haspopup="dialog" onClick={() => setHelpOpen(true)}>
            ?
          </button>
        </div>
      </header>
      {lost && <EngineLostNotice onRetry={state?.refetch ?? (() => window.location.reload())} />}
      {project && state && <OfflineNotice project={project} onCheck={state.refetch} />}
      {children}
      <LiveAnnouncer message={announcement} />
      {helpOpen && <ShortcutSheet pathname={pathname} onClose={() => setHelpOpen(false)} />}
    </>
  );
}

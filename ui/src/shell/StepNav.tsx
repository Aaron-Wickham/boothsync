import { Link, useLocation } from "react-router-dom";
import type { Job, Project } from "../api/types";
import { allSynced, attentionCount } from "../lib/attention";

const STEPS = [
  { slug: "import", label: "Import" },
  { slug: "sync", label: "Sync review" },
  { slug: "timeline", label: "Timeline" },
] as const;

/** The step bar doubles as a status bar: Sync review carries the live attention count. */
export default function StepNav({ projectId, project, jobs }: { projectId: string; project: Project; jobs: Job[] }) {
  const { pathname } = useLocation();
  const count = attentionCount(project, jobs);
  const synced = count === 0 && allSynced(project);
  return (
    <nav className="steps" aria-label="Project steps">
      {STEPS.map((s) => {
        const current = pathname.startsWith(`/p/${projectId}/${s.slug}`);
        const isSync = s.slug === "sync";
        const name = isSync && count > 0 ? `${s.label}, ${count} ${count === 1 ? "needs" : "need"} attention` : isSync && synced ? `${s.label}, synced` : s.label;
        return (
          <Link key={s.slug} to={`/p/${projectId}/${s.slug}`} className="step" aria-current={current ? "page" : undefined} aria-label={name}>
            {s.label}
            {isSync && count > 0 && <span className="badge review">{count}</span>}
            {isSync && synced && <span className="badge ok">Synced</span>}
          </Link>
        );
      })}
    </nav>
  );
}

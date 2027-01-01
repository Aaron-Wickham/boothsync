import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { api } from "./api/client";
import { EditorExports } from "./lib/editorExport";
import { EngineProvider } from "./lib/engine";
import { openPath } from "./lib/openPath";
import { stepOfSearch, TIMELINE_STEPS, useTimelineStep } from "./lib/timelineStep";
import AnglesScreen from "./screens/AnglesScreen";
import ImportScreen from "./screens/ImportScreen";
import ProjectsHome from "./screens/ProjectsHome";
import SetsScreen from "./screens/SetsScreen";
import SyncReview from "./screens/SyncReview";
import TimelineScreen from "./screens/TimelineScreen";
import { CrashBoundary, StoppedPage } from "./shell/Crash";
import HomeShell, { SettingsPage } from "./shell/HomeShell";
import ProjectShell from "./shell/ProjectShell";
import { ToastProvider } from "./ui/Toast";

// Dev-only: `import.meta.env.DEV` is false in production, so the page and this import are dropped from the bundle.
const DesignShowcase = import.meta.env.DEV ? lazy(() => import("./screens/DesignShowcase")) : null;

/** Any address BoothSync has no screen for. */
function NotFound() {
  return (
    <main className="screen">
      <h1>There's nothing at this address</h1>
      <p>
        <Link to="/">Back to projects</Link>
      </p>
    </main>
  );
}

/** /p/:id with no step (the Mac's Open and Open Recent, a folder just opened): on to the project's next step, as from its card on Home. */
function OpenAtStep() {
  const { id = "" } = useParams();
  const [to, setTo] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const go = (path: string) => live && setTo(path);
    api.listProjects().then(
      (list) => go(openPath(list.find((p) => p.id === id) ?? { id, home: undefined })),
      () => go(openPath({ id, home: undefined })),
    );
    return () => {
      live = false;
    };
  }, [id]);
  return to ? <Navigate to={to} replace /> : null;
}

/** Old links: /p/:id/timeline lands on Drops, /p/:id/timeline?step=X on step X (replacing the old address). */
function TimelineRedirect() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/p/${id}/${stepOfSearch(search) ?? "drops"}`} replace />;
}

/** One Timeline screen for all four step routes: the same element at the same place, so changing step never remounts it. */
function TimelineLayout() {
  return <TimelineScreen step={useTimelineStep()} />;
}

export default function App() {
  return (
    <CrashBoundary whole>
      <EngineProvider>
        <ToastProvider>
          <EditorExports />
          <Routes>
            {DesignShowcase && (
              <Route path="/_design" element={<Suspense fallback={null}><DesignShowcase /></Suspense>} />
            )}
            <Route path="/stopped" element={<StoppedPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route element={<HomeShell />}>
              <Route path="/" element={<ProjectsHome />} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="/p/:id/timeline" element={<TimelineRedirect />} />
            <Route path="/p/:id" element={<ProjectShell />}>
              <Route index element={<OpenAtStep />} />
              <Route path="import" element={<ImportScreen />} />
              <Route path="import/angles/:camId" element={<AnglesScreen />} />
              <Route path="sync" element={<SyncReview />} />
              <Route path="sets" element={<SetsScreen />} />
              <Route element={<TimelineLayout />}>
                {TIMELINE_STEPS.map((step) => (
                  <Route key={step} path={step} element={null} />
                ))}
                <Route path="clips/:clipId" element={null} />
              </Route>
            </Route>
          </Routes>
        </ToastProvider>
      </EngineProvider>
    </CrashBoundary>
  );
}

import { lazy, Suspense } from "react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { EngineProvider } from "./lib/engine";
import ImportScreen from "./screens/ImportScreen";
import ProjectsHome from "./screens/ProjectsHome";
import SyncReview from "./screens/SyncReview";
import TimelineScreen from "./screens/TimelineScreen";
import HomeShell from "./shell/HomeShell";
import ProjectShell from "./shell/ProjectShell";
import { ToastProvider } from "./ui/Toast";

// Dev-only: `import.meta.env.DEV` is false in production, so the page and this import are dropped from the bundle.
const DesignShowcase = import.meta.env.DEV ? lazy(() => import("./screens/DesignShowcase")) : null;

/** Any address SetCut has no screen for. */
function NotFound() {
  return (
    <main className="screen">
      <h1>There's nothing at this address.</h1>
      <p>
        <Link to="/">Back to projects</Link>
      </p>
    </main>
  );
}

export default function App() {
  return (
    <EngineProvider>
      <ToastProvider>
        <Routes>
          {DesignShowcase && (
            <Route path="/_design" element={<Suspense fallback={null}><DesignShowcase /></Suspense>} />
          )}
          <Route element={<HomeShell />}>
            <Route path="/" element={<ProjectsHome />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="/p/:id" element={<ProjectShell />}>
            <Route index element={<Navigate to="import" replace />} />
            <Route path="import" element={<ImportScreen />} />
            <Route path="sync" element={<SyncReview />} />
            <Route path="timeline" element={<TimelineScreen />} />
          </Route>
        </Routes>
      </ToastProvider>
    </EngineProvider>
  );
}

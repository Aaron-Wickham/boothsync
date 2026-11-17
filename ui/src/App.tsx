import { Navigate, Route, Routes } from "react-router-dom";
import { EngineProvider } from "./lib/engine";
import ImportScreen from "./screens/ImportScreen";
import ProjectsHome from "./screens/ProjectsHome";
import SyncReview from "./screens/SyncReview";
import TimelineScreen from "./screens/TimelineScreen";
import HomeShell from "./shell/HomeShell";
import ProjectShell from "./shell/ProjectShell";
import { ToastProvider } from "./ui/Toast";

function Placeholder({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="muted">This screen is not built yet.</p>
    </>
  );
}

export default function App() {
  return (
    <EngineProvider>
      <ToastProvider>
        <Routes>
          <Route element={<HomeShell />}>
            <Route path="/" element={<ProjectsHome />} />
            <Route path="*" element={<main className="screen"><Placeholder title="Not found" /></main>} />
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

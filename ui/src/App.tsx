import { Link, Route, Routes, useParams } from "react-router-dom";
import ProjectsHome from "./screens/ProjectsHome";

function Placeholder({ title }: { title: string }) {
  const { id } = useParams();
  return (
    <main className="screen">
      <h1>{title}</h1>
      <p className="muted">
        Project <span className="mono">{id}</span>. This screen is not built yet.
      </p>
    </main>
  );
}

export default function App() {
  return (
    <>
      <header className="app-bar">
        <Link to="/" className="brand">
          SetCut
        </Link>
      </header>
      <Routes>
        <Route path="/" element={<ProjectsHome />} />
        <Route path="/p/:id/import" element={<Placeholder title="Import" />} />
        <Route path="/p/:id/sync" element={<Placeholder title="Sync review" />} />
        <Route path="/p/:id/timeline" element={<Placeholder title="Timeline" />} />
        <Route path="*" element={<Placeholder title="Not found" />} />
      </Routes>
    </>
  );
}

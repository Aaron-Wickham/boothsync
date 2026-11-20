import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from setcut import paths
from setcut.analysis import models
from setcut.api import analysis, clip_edit as clip_edit_api, clips as clips_api, defaults as defaults_api, edit, export as export_api, framing as framing_api, jobs as jobs_api, media, projects, soundcloud_api, sync, system, ws
from setcut.api.edit_service import EditService
from setcut.api.services import ApiError, Services
from setcut.jobs.queue import JobQueue
from setcut.local_guard import LOCAL_HOSTS, OriginGuard, TokenGuard, allowed_origins, engine_port, engine_token
from setcut.project.store import ProjectStore
from setcut.media.ffmpeg import ensure_tool_path


# engine/src/setcut/app.py -> repo root is three levels up; independent of the CWD.
DEFAULT_UI_DIST = Path(__file__).resolve().parents[3] / "ui" / "dist"


def _resolve_ui_dist(ui_dist: Path | None) -> Path:
    if ui_dist is not None:
        return Path(ui_dist)
    env = os.environ.get("SETCUT_UI_DIST")
    return Path(env) if env else DEFAULT_UI_DIST


def _mount_ui(app: FastAPI, dist: Path) -> None:
    """Serve the built UI at / with SPA fallback to index.html (never for /api or /ws)."""
    root = dist.resolve()
    index = root / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        if full_path in ("api", "ws") or full_path.startswith(("api/", "ws/")):
            return JSONResponse({"error": "not_found"}, status_code=404)
        candidate = (root / full_path).resolve()
        if full_path and candidate.is_relative_to(root) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(index)


def create_app(
    data_dir: Path | None = None,
    ui_dist: Path | None = None,
    allowed_hosts: list[str] | None = None,
) -> FastAPI:
    """`allowed_hosts` defaults to the loopback names; tests add TestClient's "testserver"."""
    ensure_tool_path()  # ffmpeg/ffprobe, even when the app was opened from the Dock with the bare system PATH
    jobs = JobQueue()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        models.warm_device()
        yield
        jobs.shutdown()

    app = FastAPI(title="MultiCut engine", lifespan=lifespan)
    # Last added runs first: Host is checked before Origin (see setcut.local_guard).
    app.add_middleware(OriginGuard, origins=allowed_origins(engine_port()))
    token = engine_token()
    if token:  # the Mac app's per-launch key: only its own windows reach the engine
        app.add_middleware(TokenGuard, token=token)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts or LOCAL_HOSTS)
    app.state.data_dir = data_dir
    app.state.jobs = jobs
    app.state.store = ProjectStore(data_dir if data_dir is not None else paths.app_dir() / "projects")
    app.state.services = Services(app.state.store, jobs)
    app.state.edit = EditService(app.state.services)

    @app.exception_handler(KeyError)
    async def _not_found(_: Request, exc: KeyError) -> JSONResponse:
        return JSONResponse({"error": "not_found", "detail": str(exc.args[0]) if exc.args else ""}, status_code=404)

    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(exc.body, status_code=exc.status)

    app.include_router(system.router)
    app.include_router(projects.router)
    app.include_router(media.router)
    app.include_router(sync.router)
    app.include_router(analysis.router)
    app.include_router(edit.router)
    app.include_router(export_api.router)
    app.include_router(clips_api.router)
    app.include_router(clip_edit_api.router)
    app.include_router(framing_api.router)
    app.include_router(soundcloud_api.router)
    app.include_router(defaults_api.router)
    app.include_router(jobs_api.router)
    app.include_router(ws.router)
    dist = _resolve_ui_dist(ui_dist)
    if (dist / "index.html").is_file():
        _mount_ui(app, dist)  # last: the catch-all must not shadow the routers above
    return app

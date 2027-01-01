import errno
import logging
import math
import re
import sys
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from boothsync import aside, paths
from boothsync.ai import launcher as ai_launcher, server as ai_server, settings as ai_settings
from boothsync.ai.steps import Steps
from boothsync.analysis import models
from boothsync.api import ai as ai_api
from boothsync.api import analysis, clip_edit as clip_edit_api, clips as clips_api, defaults as defaults_api, edit, export as export_api, framing as framing_api, jobs as jobs_api, media, projects, soundcloud_api, sync, system, ws
from boothsync.api import carry as carry_api, event as event_api, locate as locate_api, music_features, rooms
from boothsync.api.edit_service import EditService
from boothsync.api import export_features, export_queue
from boothsync.api.export_queue import ExportQueue
from boothsync.api.export_watch import ExportRegistry, ExportWatch
from boothsync.api.services import ApiError, Services
from boothsync.api.tighten import Tightener
from boothsync.colour_files import forget_replaced
from boothsync.jobs.queue import JobQueue
from boothsync.local_guard import LOCAL_HOSTS, AiGuard, OriginGuard, TokenGuard, allowed_origins, engine_port, engine_token
from boothsync.project.store import NotANumberError, NotFound, ProjectStore, RegistryUnreadableError
from boothsync.media.ffmpeg import ensure_tool_path
from boothsync.housekeeping import start_sweep


# engine/src/boothsync/app.py -> repo root is three levels up; independent of the CWD.
DEFAULT_UI_DIST = Path(__file__).resolve().parents[3] / "ui" / "dist"


log = logging.getLogger(__name__)


class _Stderr(logging.StreamHandler):
    """Writes to whatever sys.stderr is now (the Mac app sends it to engine.log)."""

    boothsync = True

    def __init__(self) -> None:
        logging.Handler.__init__(self)

    @property
    def stream(self):
        return sys.stderr

    @stream.setter
    def stream(self, _value) -> None:
        pass


def configure_logging() -> None:
    """The engine's own log lines (the `boothsync` loggers): INFO and up, with a timestamp and level,
    on stderr. Done once however many apps are made; uvicorn's own lines are left as they are."""
    root = logging.getLogger("boothsync")
    if any(getattr(h, "boothsync", False) for h in root.handlers):
        return
    handler = _Stderr()
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root.addHandler(handler)
    root.setLevel(logging.INFO)


def _sendable(x):
    """`x` as JSON can carry it: NaN, infinity and half a character (a lone surrogate) as the words for them."""
    if isinstance(x, float) and not math.isfinite(x):
        return str(x)
    if isinstance(x, str):
        return x.encode("utf-8", "backslashreplace").decode("utf-8")
    if isinstance(x, dict):
        return {_sendable(k): _sendable(v) for k, v in x.items()}
    return [_sendable(v) for v in x] if isinstance(x, (list, tuple)) else x


def _resolve_ui_dist(ui_dist: Path | None) -> Path:
    if ui_dist is not None:
        return Path(ui_dist)
    dist = paths.env("UI_DIST")
    return Path(dist) if dist else DEFAULT_UI_DIST


_HOST_CHARS = re.compile(r"^[A-Za-z0-9.\-]+(:[0-9]{1,5})?$")


def ui_csp(host: str | None) -> str:
    """The page's content security policy: only the engine's own files, its API and its socket.

    The built UI loads one script and one stylesheet from /assets, Inter from /assets, pictures,
    sound and video from /api, and opens /ws on the same host. React's `style={...}` is set
    through the DOM (not inline markup), so no 'unsafe-inline' is needed. `host` (already checked
    by TrustedHostMiddleware) names the socket for browsers that don't count ws: as 'self'.
    """
    connect = "'self'"
    if host and _HOST_CHARS.match(host):
        connect += f" ws://{host}"
    return "; ".join([
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self'",
        "media-src 'self'",
        "font-src 'self'",
        f"connect-src {connect}",
        "object-src 'none'",
        "frame-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ])


def _mount_ui(app: FastAPI, dist: Path) -> None:
    """Serve the built UI at / with SPA fallback to index.html (never for /api or /ws)."""
    root = dist.resolve()
    index = root / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str, request: Request):
        if full_path in ("api", "ws") or full_path.startswith(("api/", "ws/")):
            return JSONResponse({"error": "not_found"}, status_code=404)
        candidate = (root / full_path).resolve()
        page = {"Content-Security-Policy": ui_csp(request.headers.get("host"))}
        if full_path and candidate.is_relative_to(root) and candidate.is_file():
            return FileResponse(candidate, headers=page if candidate.suffix == ".html" else None)
        if full_path.startswith("assets/"):
            # A window left open across an update asks for the old build's script: answering the
            # page here would hand it HTML where it expects JavaScript.
            return JSONResponse({"error": "not_found"}, status_code=404)
        # The page names the build's hashed files, so it is always asked for again.
        return FileResponse(index, headers={"Cache-Control": "no-cache", **page})


def create_app(
    data_dir: Path | None = None,
    ui_dist: Path | None = None,
    allowed_hosts: list[str] | None = None,
) -> FastAPI:
    """`allowed_hosts` defaults to the loopback names; tests add TestClient's "testserver"."""
    configure_logging()
    ensure_tool_path()  # ffmpeg/ffprobe, even when the app was opened from the Dock with the bare system PATH
    jobs = JobQueue()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        models.warm_device()
        forget_replaced()  # color files kept for an undo: no screen's history goes back past here
        # half-written proxies and unused crowd stems, in every project that is there (in the background)
        closing = threading.Event()
        app.state.sweep = start_sweep(app.state.store, closing)
        app.state.services.learner.schedule()  # learn from answers given since the model was kept
        if ai_settings.load().on:
            try:
                ai_api.ready()  # after an update, or on another port, the launcher is written again
            except ApiError as exc:
                log.warning("Connect an AI isn't ready: %s", exc.body["detail"])
        yield
        app.state.ai_closing.set()
        ai_launcher.closed()
        # it reads the list of projects as it goes: never past its own app (a drive that hangs isn't waited for)
        closing.set()
        app.state.sweep.join(timeout=5)
        app.state.services.learner.stop()
        app.state.tighten.stop()
        app.state.export_queue.close()  # first: what is left in line comes back after a restart
        jobs.shutdown()
        aside.stop()

    app = FastAPI(title="BoothSync engine", lifespan=lifespan)
    # Innermost: exports under way count as active work (GET /api/jobs) and are followed by pruning
    # the crowd stems no XML uses (boothsync.api.export_watch).
    app.state.exports = ExportRegistry()
    app.add_middleware(ExportWatch, registry=app.state.exports)
    # Last added runs first: Host is checked before Origin (see boothsync.local_guard).
    app.add_middleware(OriginGuard, origins=allowed_origins(engine_port()))
    token = engine_token()
    if token:  # the Mac app's per-launch key: only its own windows reach the engine
        app.add_middleware(TokenGuard, token=token)
    app.add_middleware(AiGuard, state=app.state)  # /mcp has a key of its own, checked before the app's
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts or LOCAL_HOSTS)
    app.state.token = token  # /api/health is open without it, and says less then
    app.state.data_dir = data_dir
    app.state.jobs = jobs
    app.state.store = ProjectStore(data_dir if data_dir is not None else paths.app_dir() / "projects")
    app.state.services = Services(app.state.store, jobs)
    app.state.edit = EditService(app.state.services)
    app.state.export_queue = ExportQueue(app.state.services, export_features.save_queued(app.state.services))
    app.state.ai_steps = Steps(app.state.edit)  # what an AI changed, to take back (boothsync.ai)
    app.state.ai_drops = {}  # {project id: the drops when the AI asked the user to check them}
    app.state.ai_closing = threading.Event()
    app.state.ai_used_at = None
    app.state.tighten = Tightener(app.state.services, app.state.edit, app.state.exports)

    @app.exception_handler(KeyError)
    async def _not_found(request: Request, exc: KeyError) -> JSONResponse:
        # NotFound is a lookup that says "no such project / camera / recording / job": a plain 404.
        # Any other KeyError is most likely a bug: it still answers 404, but never silently: the
        # traceback goes to the log.
        if not isinstance(exc, NotFound):
            log.warning("KeyError answered as 404: %s %s", request.method, request.url.path, exc_info=exc)
        return JSONResponse({"error": "not_found", "detail": str(exc.args[0]) if exc.args else ""}, status_code=404)

    @app.exception_handler(RegistryUnreadableError)
    async def _registry_unreadable(_: Request, exc: RegistryUnreadableError) -> JSONResponse:
        return JSONResponse({"error": "registry_unreadable",
                             "detail": "BoothSync's list of projects can't be read. Your project folders are untouched."},
                            status_code=500)

    @app.exception_handler(RequestValidationError)
    async def _invalid(_: Request, exc: RequestValidationError) -> JSONResponse:
        # FastAPI's own answer repeats the body it refused, and fails on one with a NaN in it: a bare 500
        return JSONResponse({"detail": _sendable(jsonable_encoder(exc.errors()))}, status_code=422)

    @app.exception_handler(NotANumberError)
    async def _not_a_number(request: Request, exc: NotANumberError) -> JSONResponse:
        log.warning("not saved: %s %s: %s", request.method, request.url.path, exc)
        return JSONResponse({"error": "not_a_number", "detail": "One of the numbers isn't a real number, so nothing was saved."}, status_code=422)

    @app.exception_handler(OSError)
    async def _too_long(_: Request, exc: OSError) -> JSONResponse:
        if exc.errno != errno.ENAMETOOLONG:
            raise exc  # not one to explain away: a server error, with its traceback in the log
        return JSONResponse({"error": "not_found", "detail": "That name or folder path is too long for this Mac."}, status_code=400)

    @app.exception_handler(UnicodeEncodeError)
    async def _half_a_character(request: Request, exc: UnicodeEncodeError) -> JSONResponse:
        # half of an emoji (a lone surrogate) is a string to Python and to pydantic, and no file can hold it
        log.warning("text that can't be written: %s %s", request.method, request.url.path, exc_info=exc)
        return JSONResponse({"error": "invalid_text", "detail": "That text has a character in it that can't be saved. Take it out, then try again."},
                            status_code=422)

    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(exc.body, status_code=exc.status)

    app.include_router(system.router)
    app.include_router(projects.router)
    app.include_router(event_api.router)
    app.include_router(carry_api.router)
    app.include_router(rooms.router)
    app.include_router(locate_api.router)
    app.include_router(media.router)
    app.include_router(sync.router)
    app.include_router(analysis.router)
    app.include_router(music_features.router)
    app.include_router(edit.router)
    app.include_router(export_api.router)
    app.include_router(__import__("boothsync.api.export_features", fromlist=["router"]).router)
    app.include_router(export_queue.router)
    app.include_router(__import__("boothsync.api.export_publish", fromlist=["router"]).router)
    app.include_router(__import__("boothsync.api.export_video", fromlist=["router"]).router)
    app.include_router(__import__("boothsync.api.export_framing", fromlist=["router"]).router)
    app.include_router(__import__("boothsync.api.export_video", fromlist=["presets"]).presets)
    app.include_router(__import__("boothsync.api.export_video", fromlist=["images"]).images)
    app.include_router(__import__("boothsync.api.colour", fromlist=["router"]).router)
    app.include_router(__import__("boothsync.api.auto_colour", fromlist=["router"]).router)
    app.include_router(__import__("boothsync.api.grade_presets", fromlist=["router"]).router)
    app.include_router(clips_api.router)
    app.include_router(clip_edit_api.router)
    app.include_router(framing_api.router)
    app.include_router(soundcloud_api.router)
    app.include_router(defaults_api.router)
    app.include_router(__import__("boothsync.api.motion", fromlist=["router"]).router)
    app.include_router(__import__("boothsync.api.looks", fromlist=["router"]).router)
    app.include_router(jobs_api.router)
    app.include_router(__import__("boothsync.api.steps", fromlist=["router"]).router)
    app.include_router(ws.router)
    app.include_router(__import__("boothsync.api.cut_features", fromlist=["router"]).router)  # shuffle with choices
    app.include_router(ai_api.router)
    app.include_router(ai_api.steps)
    app.include_router(ai_server.router)
    dist = _resolve_ui_dist(ui_dist)
    if (dist / "index.html").is_file():
        _mount_ui(app, dist)  # last: the catch-all must not shadow the routers above
    return app

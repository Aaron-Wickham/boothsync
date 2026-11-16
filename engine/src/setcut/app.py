from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from setcut.api import system, ws
from setcut.jobs.queue import JobQueue


def create_app(data_dir: Path | None = None) -> FastAPI:
    jobs = JobQueue()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        yield
        jobs.shutdown()

    app = FastAPI(title="SetCut engine", lifespan=lifespan)
    app.state.data_dir = data_dir
    app.state.jobs = jobs
    app.include_router(system.router)
    app.include_router(ws.router)
    return app

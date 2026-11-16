from pathlib import Path

from fastapi import FastAPI

from setcut.api import system


def create_app(data_dir: Path | None = None) -> FastAPI:
    app = FastAPI(title="SetCut engine")
    app.state.data_dir = data_dir
    app.include_router(system.router)
    return app

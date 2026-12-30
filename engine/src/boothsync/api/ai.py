"""Settings, Connect an AI: the switch, the key, and what to paste into each AI app (boothsync.ai).

- GET   /api/ai      -> {on, key, apps: [{id, name, how, where, text, then}], used_at}
- PATCH /api/ai      {on}
- POST  /api/ai/key  a new key; the old one stops working at once
- GET   /api/projects/{id}/ai/steps  what an AI changed there: [{n, label, undone}]
- POST  .../ai/steps/{n}/undo, /redo  take one back, or make it again (boothsync.ai.steps); 404 step_gone when it can't be

Only the app's own pages get here (boothsync.local_guard): the AI's key opens /mcp and nothing else, so an AI can't turn
itself on or read its key.
"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from boothsync.ai import launcher, server, settings
from boothsync.api.services import ApiError
from boothsync.local_guard import engine_port

router = APIRouter(prefix="/api/ai")
steps = APIRouter(prefix="/api/projects/{project_id}/ai/steps")


class Switch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    on: bool = Field(strict=True)


def ready() -> None:
    """The launcher as this engine needs it, once the switch is on."""
    try:
        launcher.write(engine_port(), server.kept_hello())
    except OSError as exc:
        raise ApiError(500, {"error": "cannot_write", "detail": f"Couldn't set up the connection: {exc.strerror or exc}."}) from None


def _view(request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    s = settings.load()
    return {"on": s.on, "key": s.key if s.on else None, "apps": launcher.setup_texts(s.key) if s.on else [],
            "used_at": getattr(request.app.state, "ai_used_at", None)}


@router.get("")
def get_ai(request: Request, response: Response) -> dict:
    return _view(request, response)


@router.patch("")
def switch(body: Switch, request: Request, response: Response) -> dict:
    if body.on:
        ready()
    settings.switch(body.on)
    return _view(request, response)


@router.post("/key")
def new_key(request: Request, response: Response) -> dict:
    settings.replace_key()
    request.app.state.ai_used_at = None
    return _view(request, response)


@steps.get("")
def get_steps(project_id: str, request: Request) -> list[dict]:
    return request.app.state.ai_steps.list(project_id)


@steps.post("/{n}/undo")
def undo(project_id: str, n: int, request: Request) -> dict:
    return request.app.state.ai_steps.move(project_id, n, undo=True)


@steps.post("/{n}/redo")
def redo(project_id: str, n: int, request: Request) -> dict:
    return request.app.state.ai_steps.move(project_id, n, undo=False)

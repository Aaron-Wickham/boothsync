"""What the tools an AI gets are made with: the list of them, their arguments, and how an answer is given.

A tool's arguments are described with a small part of JSON Schema that every AI app takes (Gemini refuses more), and
checked here against the same description.
"""
from __future__ import annotations

import base64
import json
import logging
import math
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any

from pydantic import ValidationError

from boothsync.ai.steps import Steps
from boothsync.api.edit_service import EditService, InvalidOp
from boothsync.api.services import ApiError, Services
from boothsync.project.models import Camera, Clip, Project
from boothsync.project.store import NotFound, RegistryUnreadableError
from boothsync.set_clock import clock, zero_of

log = logging.getLogger(__name__)


class Refused(Exception):
    """A tool can't do it; the words are for the AI, and good enough for the user."""


@dataclass
class Ctx:
    """Also stands in for the request of a route that only asks it for the app."""

    app: Any
    zero: float = 0.0  # where the project's clock starts in its music (boothsync.set_clock)

    def sec(self, t: float, places: int = 1) -> float:
        """A time in the music as the AI has it, for a sentence. In an answer's data `call` does it."""
        return round(t - self.zero, places)

    @property
    def svc(self) -> Services:
        return self.app.state.services

    @property
    def es(self) -> EditService:
        return self.app.state.edit

    @property
    def steps(self) -> Steps:
        return self.app.state.ai_steps


@dataclass
class Pictures:
    """JPEGs for the AI to look at, each with its words, after what the tool says."""

    said: dict
    images: list[tuple[str, bytes]]


@dataclass
class Tool:
    name: str
    title: str
    says: str
    takes: dict[str, dict]
    needs: tuple[str, ...]
    reads: bool
    run: Callable[..., Any]

    def listed(self) -> dict:
        return {
            "name": self.name, "title": self.title, "description": self.says,
            "inputSchema": {"type": "object", "properties": self.takes, "required": list(self.needs), "additionalProperties": False},
            "annotations": {"title": self.title, "readOnlyHint": self.reads, "destructiveHint": False, "idempotentHint": self.reads, "openWorldHint": False},
        }


TOOLS: dict[str, Tool] = {}


def tool(name: str, title: str, says: str, takes: dict[str, dict] | None = None, needs: tuple[str, ...] = (), reads: bool = False):
    def add(run):
        TOOLS[name] = Tool(name, title, says, takes or {}, needs, reads, run)
        return run
    return add


# -- describing arguments ----------------------------------------------------------


def text(says: str, *of: str) -> dict:
    return {"type": "string", "description": says} | ({"enum": list(of)} if of else {})


def num(says: str, lo: float | None = None, hi: float | None = None, whole: bool = False) -> dict:
    out: dict = {"type": "integer" if whole else "number", "description": says}
    return out | ({"minimum": lo} if lo is not None else {}) | ({"maximum": hi} if hi is not None else {})


class Moment(dict):
    """A time on the set's clock. `call` turns it into seconds of the music, so a tool only ever sees those."""


def moment(says: str) -> dict:
    return Moment(type="number", description=says)


def into_music(value: Any, s: dict, zero: float, at: str) -> Any:
    """`value` with each time in it (by its description `s`) as seconds of the project's music."""
    if isinstance(s, Moment):
        if value + zero < 0:
            raise Refused(f"{at} must be {round(-zero, 1):g} or later.")
        return value + zero if zero else value
    if s["type"] == "array":
        return [into_music(v, s["items"], zero, f"{at}[{i}]") for i, v in enumerate(value)]
    if s["type"] == "object":
        return {k: v if v is None else into_music(v, s["properties"][k], zero, f"{at}.{k}") for k, v in value.items()}
    return value


# keys of an answer that are times (not "to", which is where a point of a color curve goes)
TIMES = {"t", "start", "end", "drop_t", "poster_at", "new_or_moved_to", "removed_or_moved_from"}


def onto_clock(out: Any, zero: float) -> Any:
    """An answer with the times in it on the set's clock."""
    if isinstance(out, (list, tuple)):
        return [onto_clock(x, zero) for x in out]
    if not isinstance(out, dict):
        return out
    number = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool)  # noqa: E731
    new = {k: round(v - zero, 3) if k in TIMES and number(v) else [round(x - zero, 3) for x in v] if k in TIMES and isinstance(v, list) and all(map(number, v))
           else onto_clock(v, zero) for k, v in out.items()}
    return new | ({"at": clock(out["t"], zero)} if number(out.get("t")) and isinstance(out.get("at"), str) else {})


def yes(says: str) -> dict:
    return {"type": "boolean", "description": says}


def many(says: str, of: dict) -> dict:
    return {"type": "array", "description": says, "items": of, "maxItems": 200}


def thing(says: str, takes: dict[str, dict], needs: tuple[str, ...] = ()) -> dict:
    return {"type": "object", "description": says, "properties": takes, "required": list(needs)}


PROJECT = text("The project's id, from list_projects.")
CLIP = text("A clip's id, from list_clips. Leave it out for the full set.")

_KINDS = {"string": str, "boolean": bool, "array": list, "object": dict}


def check(value: Any, s: dict, at: str) -> None:
    kind = s["type"]
    if kind in ("number", "integer"):
        ok = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and (kind == "number" or float(value).is_integer())
        if not ok:
            raise Refused(f"{at} must be a {'whole ' if kind == 'integer' else ''}number.")
        if value < s.get("minimum", -math.inf) or value > s.get("maximum", math.inf):
            raise Refused(f"{at} must be from {s.get('minimum', 'any')} to {s.get('maximum', 'any')}.")
        return
    if not isinstance(value, _KINDS[kind]):
        raise Refused(f"{at} must be a {kind}.")
    if "enum" in s and value not in s["enum"]:
        raise Refused(f"{at} must be one of: {', '.join(s['enum'])}.")
    if kind == "array":
        if len(value) > s["maxItems"]:
            raise Refused(f"{at}: at most {s['maxItems']}.")
        for i, v in enumerate(value):
            check(v, s["items"], f"{at}[{i}]")
    elif kind == "object":
        check_all(value, s["properties"], s["required"], f"{at}.")


def check_all(args: dict, takes: dict[str, dict], needs, at: str = "") -> None:
    if missing := [n for n in needs if args.get(n) is None]:
        raise Refused(f"Missing: {', '.join(at + n for n in missing)}.")
    if extra := set(args) - set(takes):
        raise Refused(f"Not known: {', '.join(sorted(at + str(x)[:40] for x in extra))}. Takes: {', '.join(takes) or 'nothing'}.")
    for k, v in args.items():
        if v is not None:
            check(v, takes[k], at + k)


# -- running one ---------------------------------------------------------------------


def _api_words(exc: ApiError) -> str:
    said = exc.body.get("detail") or str(exc.body.get("error", "")).replace("_", " ")
    where = exc.body.get("path")
    return f"{said}: {where}" if where and where not in str(said) else str(said)


def call(app: Any, name: str, args: dict) -> dict:
    """The answer of a tool, as MCP has it: what went wrong is an answer too, for the AI to read."""
    t = TOOLS[name]
    given = {k: v for k, v in args.items() if v is not None}
    try:
        check_all(given, t.takes, t.needs)
        ctx = Ctx(app)
        if "project_id" in given:
            ctx.zero = zero_of(ctx.svc.load(given["project_id"]))
        out = t.run(ctx, **{k: into_music(v, t.takes[k], ctx.zero, k) for k, v in given.items()})
    except Refused as exc:
        return _failed(str(exc))
    except ApiError as exc:
        return _failed(_api_words(exc))
    except InvalidOp as exc:
        return _failed(exc.detail)
    except NotFound as exc:
        return _failed(f"Not found: {exc.args[0] if exc.args else ''}")
    except RegistryUnreadableError:
        return _failed("BoothSync's list of projects can't be read. The project folders are untouched.")
    except ValidationError as exc:
        e = exc.errors()[0]
        return _failed(f"{'.'.join(str(x) for x in e.get('loc', ()))}: {e.get('msg')}")
    except Exception:
        log.exception("the AI's %s failed", name)
        return _failed("Something went wrong in BoothSync, and it is in its log. Try once more; if it fails again, tell the user.")
    pictures = out.images if isinstance(out, Pictures) else []
    said = out.said if isinstance(out, Pictures) else out
    content: list[dict] = [_text(onto_clock(said, ctx.zero) if ctx.zero else said)]
    for words, jpeg in pictures:
        content += [{"type": "text", "text": words},
                    {"type": "image", "data": base64.b64encode(jpeg).decode("ascii"), "mimeType": "image/jpeg"}]
    return {"content": content, "isError": False}


def _text(out: Any) -> dict:
    return {"type": "text", "text": json.dumps(out, ensure_ascii=False, separators=(",", ":"), default=str)}


def _failed(words: str) -> dict:
    return {"content": [{"type": "text", "text": words}], "isError": True}


def in_order(changes: list[dict], run: Callable[[dict], Any]) -> None:
    """Each change by itself: one that can't be made says which, and that those before it were."""
    for i, x in enumerate(changes):
        try:
            run(x)
        except (Refused, ApiError) as exc:
            why = _api_words(exc) if isinstance(exc, ApiError) else str(exc)
            made = f" The {i} before it {'was' if i == 1 else 'were'} made: undo_last_change takes {'it' if i == 1 else 'them'} back." if i else ""
            raise Refused(f"changes[{i}]: {why}{made}") from None


# -- words and numbers the tools share -------------------------------------------------


def at(t: float) -> dict:
    return {"t": round(t, 3), "at": clock(t)}


def labels(p: Project) -> dict[str, str]:
    return {c.id: c.label for c in p.cameras}


def find_clip(p: Project, clip_id: str) -> Clip:
    got = next((c for c in p.clips if c.id == clip_id), None)
    if got is None:
        raise Refused("That clip isn't there. list_clips has the ids.")
    return got


def find_camera_of(p: Project, camera_id: str) -> Camera:
    got = next((c for c in p.cameras if c.id == camera_id), None)
    if got is None:
        raise Refused("No such camera. project_status has the ids.")
    return got


def analysis(ctx: Ctx, pid: str):
    """The context with the music's analysis, as it is shown; said plainly when there is none yet."""
    c = ctx.es.context(pid)
    if c.a is None:
        raise ctx.svc.no_analysis(c.project)
    return replace(c, a=c.shown)

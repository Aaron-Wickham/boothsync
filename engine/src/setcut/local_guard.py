"""Keep the local engine to its own pages.

The engine listens on 127.0.0.1 but any website the user visits can still send requests
there. Two checks stop that:

- Host allowlist (TrustedHostMiddleware, set up in app.py): defeats DNS rebinding.
- Origin allowlist (OriginGuard): a browser request that changes something (any method but
  GET/HEAD) or opens /ws must come from the app's own origin, or the Vite dev server when the
  engine runs from source (never in the packaged app). Requests
  without an Origin header (curl, tests, the engine's own tools) are not browser cross-site
  requests and pass.
- The app's key (TokenGuard): the Mac app starts the engine with a fresh random key each launch
  (SETCUT_TOKEN) and gives it to its own windows as a cookie, so no other program on the Mac can
  drive or read the engine. Without SETCUT_TOKEN (the browser version, tests) there is no key.
"""

from __future__ import annotations

import hmac
import json
import os
import sys

from starlette.types import ASGIApp, Receive, Scope, Send

DEFAULT_PORT = 8765
DEV_PORT = 5173  # ui/vite.config.ts
LOCAL_HOSTS = ["127.0.0.1", "localhost"]
_SAFE_METHODS = {"GET", "HEAD"}
TOKEN_COOKIE = "multicut_token"
TOKEN_HEADER = b"x-multicut-token"
_OPEN_PATHS = {"/api/health"}  # the app checks the engine is up before its window has the key


def engine_port() -> int:
    try:
        return int(os.environ.get("SETCUT_PORT", DEFAULT_PORT))
    except ValueError:
        return DEFAULT_PORT


def packaged() -> bool:
    """Whether this is the engine inside the packaged Mac app: frozen with its own Python, or
    started by the app in bundled mode (desktop/src/config.js sets SETCUT_BUNDLED_MODELS)."""
    return bool(getattr(sys, "frozen", False) or os.environ.get("SETCUT_BUNDLED_MODELS"))


def allowed_origins(port: int, dev: bool | None = None) -> frozenset[str]:
    """The engine's own pages, plus the Vite dev server when `dev` (default: not the packaged app)."""
    ports = (port, DEV_PORT) if (not packaged() if dev is None else dev) else (port,)
    return frozenset(f"http://{h}:{p}" for h in LOCAL_HOSTS for p in ports)


class OriginGuard:
    def __init__(self, app: ASGIApp, origins: frozenset[str]):
        self.app = app
        self.origins = origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope["type"]
        if kind in ("http", "websocket") and not (kind == "http" and scope["method"] in _SAFE_METHODS):
            origin = next((v.decode("latin-1") for k, v in scope["headers"] if k == b"origin"), None)
            if origin is not None and origin not in self.origins:
                await self._deny(scope, send)
                return
        await self.app(scope, receive, send)

    @staticmethod
    async def _deny(scope: Scope, send: Send, error: str = "forbidden_origin") -> None:
        body = json.dumps({"error": error}).encode()
        headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
        if scope["type"] == "http":
            await send({"type": "http.response.start", "status": 403, "headers": headers})
            await send({"type": "http.response.body", "body": body})
        elif "websocket.http.response" in scope.get("extensions", {}):
            await send({"type": "websocket.http.response.start", "status": 403, "headers": headers})
            await send({"type": "websocket.http.response.body", "body": body})
        else:
            await send({"type": "websocket.close", "code": 1008})


def engine_token() -> str | None:
    """The key this engine was started with (SETCUT_TOKEN), or None: no key asked for."""
    return os.environ.get("SETCUT_TOKEN") or None


def _cookie(headers, name: str) -> str | None:
    for k, v in headers:
        if k != b"cookie":
            continue
        for part in v.decode("latin-1").split(";"):
            key, _, value = part.strip().partition("=")
            if key == name:
                return value
    return None


def has_token(headers, token: str) -> bool:
    """Whether the request carries the app's key (its header, else the window's cookie). Compared
    as bytes: a header may hold any byte, and comparing text that isn't ASCII raises."""
    given = next((v for k, v in headers if k == TOKEN_HEADER), None)
    if not given:
        cookie = _cookie(headers, TOKEN_COOKIE)
        given = cookie.encode("latin-1") if cookie else None
    return bool(given) and hmac.compare_digest(given, token.encode("utf-8"))


class TokenGuard:
    """Every request (but the health check) carries the app's key: the window's cookie, or the
    header the app's own process sends. 403 otherwise."""

    def __init__(self, app: ASGIApp, token: str):
        self.app = app
        self.token = token

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket") and scope.get("path") not in _OPEN_PATHS:
            if not has_token(scope["headers"], self.token):
                await OriginGuard._deny(scope, send, "forbidden_token")
                return
        await self.app(scope, receive, send)

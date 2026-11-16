"""Keep the local engine to its own pages.

The engine listens on 127.0.0.1 but any website the user visits can still send requests
there. Two checks stop that:

- Host allowlist (TrustedHostMiddleware, set up in app.py): defeats DNS rebinding.
- Origin allowlist (OriginGuard): a browser request that changes something (any method but
  GET/HEAD) or opens /ws must come from the app's own origin or the Vite dev server. Requests
  without an Origin header (curl, tests, the engine's own tools) are not browser cross-site
  requests and pass.
"""

from __future__ import annotations

import json
import os

from starlette.types import ASGIApp, Receive, Scope, Send

DEFAULT_PORT = 8765
DEV_PORT = 5173  # ui/vite.config.ts
LOCAL_HOSTS = ["127.0.0.1", "localhost"]
_SAFE_METHODS = {"GET", "HEAD"}


def engine_port() -> int:
    try:
        return int(os.environ.get("SETCUT_PORT", DEFAULT_PORT))
    except ValueError:
        return DEFAULT_PORT


def allowed_origins(port: int) -> frozenset[str]:
    return frozenset(f"http://{h}:{p}" for h in LOCAL_HOSTS for p in (port, DEV_PORT))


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
    async def _deny(scope: Scope, send: Send) -> None:
        body = json.dumps({"error": "forbidden_origin"}).encode()
        headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
        if scope["type"] == "http":
            await send({"type": "http.response.start", "status": 403, "headers": headers})
            await send({"type": "http.response.body", "body": body})
        elif "websocket.http.response" in scope.get("extensions", {}):
            await send({"type": "websocket.http.response.start", "status": 403, "headers": headers})
            await send({"type": "websocket.http.response.body", "body": body})
        else:
            await send({"type": "websocket.close", "code": 1008})

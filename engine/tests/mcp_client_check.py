"""Try Connect an AI with the official MCP client, the way an AI app does: it starts the launcher and talks to it.

Not a test pytest runs (its library isn't one of ours). Against a scratch engine only (.claude/skills/see-the-app):

    uv run --no-project --with mcp python engine/tests/mcp_client_check.py <launcher> <key file> [<tool> '<json arguments>' ...]

<key file>: ai.json in the scratch engine's home. Without tools it lists them. Pictures are written to --out.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import json
import pathlib
import time

from mcp import StdioServerParameters
from mcp.client.client import Client


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("launcher")
    ap.add_argument("key_file")
    ap.add_argument("calls", nargs="*")
    ap.add_argument("--out", default=".")
    ap.add_argument("--show", type=int, default=1500)
    a = ap.parse_args()
    key = json.loads(pathlib.Path(a.key_file).read_text())["key"]
    async with Client(StdioServerParameters(command=a.launcher, env={"BOOTHSYNC_AI_KEY": key})) as c:
        found = await c.list_tools()
        print(f"{len(found.tools)} tools: {', '.join(t.name for t in found.tools)}")
        for tool, args in zip(a.calls[::2], a.calls[1::2], strict=True):
            began = time.monotonic()
            got = await c.call_tool(tool, json.loads(args))
            print(f"\n== {tool} {args} ({time.monotonic() - began:.1f} s){' FAILED' if got.is_error else ''}")
            for i, x in enumerate(got.content):
                if x.type == "image":
                    path = pathlib.Path(a.out) / f"{tool}-{i}.jpg"
                    path.write_bytes(base64.b64decode(x.data))
                    print(f"[{x.mime_type}, {path.stat().st_size} bytes: {path}]")
                else:
                    print(x.text[: a.show])


asyncio.run(main())

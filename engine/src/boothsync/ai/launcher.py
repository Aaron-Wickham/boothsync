"""The small program an AI app starts to talk to BoothSync, and the files it reads.

AI apps on a Mac start a local program and talk to it line by line. Ours is a shell script that hands each line to the
running engine with curl and prints the answer. It is written to `paths.app_dir()/ai/`, outside the app: its place stays
the same when BoothSync is moved or updated. The key isn't in it: it comes from the AI app's own settings
(BOOTHSYNC_AI_KEY), so making a new key in BoothSync really shuts the old one out.

Beside it: `engine` (the port and process of the running engine; gone when BoothSync is closed) and `hello.json` (what
the AI can do here). An AI app often starts before BoothSync: the script then answers from hello.json, and says to open
BoothSync once the AI tries to do something.
"""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from boothsync.paths import app_dir

log = logging.getLogger(__name__)
NAME = "boothsync"
KEY_VAR = "BOOTHSYNC_AI_KEY"

# Nothing secret on a command line: any program on the Mac can read those. curl gets the key on its stdin.
SCRIPT = r"""#!/bin/sh
# BoothSync: connects an AI app to BoothSync on this Mac. BoothSync writes this file again when it opens.
here=$(cd "$(dirname "$0")" && pwd) || exit 1
work=$(mktemp -d "${TMPDIR:-/tmp}/boothsync-ai.XXXXXX") || exit 1
trap 'rm -rf "$work"' EXIT
trap 'exit 0' HUP INT TERM
case "$BOOTHSYNC_AI_KEY" in ''|*[!A-Za-z0-9_-]*) key=none ;; *) key=$BOOTHSYNC_AI_KEY ;; esac
unset BOOTHSYNC_AI_KEY

say() { # one answer at a time, whole
  until mkdir "$work/lock" 2>/dev/null; do sleep 0.02; done
  cat "$1"
  rmdir "$work/lock" 2>/dev/null
}

offline() { # request, answer, why
  /usr/bin/osascript -l JavaScript - "$1" "$here/hello.json" "$3" >"$2" 2>/dev/null <<'JS'
ObjC.import('Foundation')
function read(p) { return ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null)) }
function run(argv) {
  const why = {
    closed: "BoothSync isn't open. Ask the user to open BoothSync on this Mac, then try again.",
    off: "Connect an AI is turned off in BoothSync. Ask the user to turn it on in BoothSync's Settings.",
    key: "BoothSync's key was replaced. Ask the user to copy the setup from BoothSync's Settings again.",
    failed: "BoothSync couldn't answer. Try again in a moment."
  }[argv[2]]
  let ask
  try { ask = JSON.parse(read(argv[0])) } catch (e) { return '' }
  if (!ask || ask.id === undefined || ask.id === null || !ask.method) return ''
  const say = (x) => JSON.stringify(Object.assign({jsonrpc: '2.0', id: ask.id}, x))
  let hello = null
  try { hello = JSON.parse(read(argv[1])) } catch (e) {}
  if (ask.method === 'ping') return say({result: {}})
  if (hello && ask.method === 'initialize') {
    const v = (ask.params || {}).protocolVersion
    return say({result: Object.assign({}, hello.initialize, hello.versions.includes(v) ? {protocolVersion: v} : {})})
  }
  if (hello && ask.method === 'tools/list') return say({result: {tools: hello.tools}})
  if (ask.method === 'tools/call') return say({result: {content: [{type: 'text', text: why}], isError: true}})
  if (ask.method === 'initialize' || ask.method === 'tools/list') return say({error: {code: -32000, message: why}})
  return say({error: {code: -32601, message: 'Method not found'}})
}
JS
}

ask() { # request number
  in="$work/$1.in"; out="$work/$1.out"; code=000
  if { read -r port pid <"$here/engine"; } 2>/dev/null && kill -0 "$pid" 2>/dev/null; then
    code=$(printf 'header = "Authorization: Bearer %s"\n' "$key" | /usr/bin/curl -q -s -K - --noproxy '*' \
      --connect-timeout 5 --max-time 900 -H 'Content-Type: application/json' -H 'Expect:' \
      --data-binary "@$in" -o "$out" -w '%{http_code}' "http://127.0.0.1:$port/mcp" 2>/dev/null)
  fi
  case "$code" in
    200) ;;
    202) : >"$out" ;;
    401) offline "$in" "$out" key ;;
    403) offline "$in" "$out" off ;;
    000) offline "$in" "$out" closed ;;
    *) offline "$in" "$out" failed ;;
  esac
  [ -s "$out" ] && { echo >>"$out"; sed '/^$/d' "$out" >"$out.line"; say "$out.line"; }
  rm -f "$in" "$out" "$out.line"
}

n=0
jobs=
while IFS= read -r line || [ -n "$line" ]; do
  [ -n "$line" ] || continue
  n=$((n + 1))
  printf '%s\n' "$line" >"$work/$n.in"
  ask "$n" </dev/null &
  jobs="$jobs $!"
done
for job in $jobs; do wait "$job"; done  # each by name: a bare wait can come back early, and the cleanup would run under an answer still being written
"""


def folder() -> Path:
    return app_dir() / "ai"


def command() -> Path:
    return folder() / "boothsync-mcp"


def _engine_file() -> Path:
    return folder() / "engine"


def write(port: int, hello: dict) -> None:
    """The script and what it reads, for the engine on `port`."""
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    folder().mkdir(parents=True, exist_ok=True)
    folder().chmod(0o700)
    _atomic_write(command(), SCRIPT)
    command().chmod(0o700)
    _atomic_write(folder() / "hello.json", json.dumps(hello, separators=(",", ":")))
    _atomic_write(_engine_file(), f"{port} {os.getpid()}\n")


def closed() -> None:
    """BoothSync is closing: the script stops sending anything to this port."""
    try:
        if _engine_file().read_text(encoding="utf-8").split()[1:] == [str(os.getpid())]:
            _engine_file().unlink()
    except (OSError, ValueError):
        pass


def setup_texts(key: str) -> list[dict]:
    """What to paste where, for each AI app, in the order Settings shows them. `how`: "terminal" (a command) or "file"."""
    cmd = str(command())
    env = {KEY_VAR: key}
    entry = {"command": cmd, "args": [], "env": env}

    def servers(e: dict) -> str:
        return json.dumps({"mcpServers": {NAME: e}}, indent=2, ensure_ascii=False)

    def sh(s: str) -> str:
        return "'" + s.replace("'", "'\\''") + "'" if any(c in s for c in " '\"$`\\&;()<>|*?[]#~!") else s

    toml = f"[mcp_servers.{NAME}]\ncommand = {json.dumps(cmd, ensure_ascii=False)}\nenv = {{ {KEY_VAR} = {json.dumps(key)} }}\ntool_timeout_sec = 900\n"
    return [
        {"id": "claude", "name": "Claude", "how": "file", "text": servers(entry),
         "where": "Settings, Developer, Edit Config", "then": "Quit Claude and open it again."},
        {"id": "claude-code", "name": "Claude Code", "how": "terminal",
         "text": f"claude mcp add --scope user --transport stdio --env {KEY_VAR}={key} {NAME} -- {sh(cmd)}",
         "where": "Terminal", "then": "Start Claude Code again."},
        {"id": "chatgpt", "name": "ChatGPT", "how": "file", "text": toml,
         "where": "~/.codex/config.toml", "then": "Restart the ChatGPT app."},
        {"id": "cursor", "name": "Cursor", "how": "file", "text": servers({"type": "stdio", **entry}),
         "where": "~/.cursor/mcp.json", "then": "Restart Cursor."},
        {"id": "gemini", "name": "Gemini CLI", "how": "file", "text": servers({**entry, "timeout": 900000}),
         "where": "~/.gemini/settings.json", "then": "Start Gemini CLI again."},
        {"id": "other", "name": "Another app", "how": "file", "text": servers(entry),
         "where": "Its MCP settings", "then": "Restart the app."},
    ]

# shellcheck shell=bash
# One engine at a time on the same projects, the shell's side (the app's is desktop/src/homelock.js): before an
# engine starts, "<pid> <port> <app|command>" goes into engine.lock in BoothSync's folder. Sourced by start.sh;
# tested by desktop/test/homelock.test.js.

# engine_lock_holder <file>: prints the line of a lock whose program is still BoothSync's; 1 when there is none
engine_lock_holder() {
  local pid port kind said
  { read -r pid port kind <"$1"; } 2>/dev/null || return 1
  [[ "$pid" =~ ^[0-9]+$ && "$port" =~ ^[0-9]+$ ]] || return 1
  said="$(ps -o command= -p "$pid" 2>/dev/null)" || return 1
  grep -Eiq 'boothsync|start\.sh|electron' <<<"$said" || return 1
  echo "$pid $port $kind"
}

# engine_lock_take <file> <port>: 0 when the lock is this shell's now, 1 when another start has it
engine_lock_take() {
  local left=""
  if [[ -e "$1" ]]; then left=1; fi
  if engine_lock_holder "$1" >/dev/null; then return 1; fi
  if [[ -n "$left" ]]; then rm -f "$1"; fi  # its program is gone
  (set -C; echo "$$ $2 command" >"$1") 2>/dev/null
}

# engine_lock_release <file>: only this shell's own
engine_lock_release() {
  local pid
  { read -r pid _ <"$1"; } 2>/dev/null || return 0
  if [[ "$pid" == "$$" ]]; then rm -f "$1"; fi
}

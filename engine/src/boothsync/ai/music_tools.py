"""The tools for the music: what the sound does at a spot, and changing the drops, songs and sections by hand."""
from __future__ import annotations

from boothsync.ai.read_tools import drops_said
from boothsync.ai.toolbox import PROJECT, Ctx, Refused, analysis, at, in_order, many, moment, text, thing, tool, yes
from boothsync.analysis.structure import PRESENT
from boothsync.api import analysis as analysis_api, projects
from boothsync.project.models import PART_KINDS

ROWS = 48  # lines hear_spot gives at most: longer spans have more bars in each
BY_EAR = "You can't hear it: unless the user told you the time, ask them to listen in the app afterwards."


def _pct(v: float) -> int:
    return round(100 * min(1.0, max(0.0, v)))


@tool("hear_spot", "What the sound does at a spot",
      "What the music is doing between two times, bar by bar: loudness, kick, bass, vocals, everything else and rising sounds, each 0 to 100 against the music around it, "
      "with the section, song, drops and builds there. Read from BoothSync's own analysis: nothing is played and it can be wrong, so it helps you find a spot, "
      "and never replaces the user checking the drops by ear. Look at 30 to 60 seconds around a drop.",
      {"project_id": PROJECT, "start": moment("From this time (seconds on the set)."), "end": moment("To this time.")}, ("project_id", "start", "end"), reads=True)
def hear_spot(ctx: Ctx, project_id: str, start: float, end: float) -> dict:
    if end <= start:
        raise Refused("end must be after start.")
    c = analysis(ctx, project_id)
    a, bars = c.a, [b for b in c.bars if b.end > start and b.start < end]
    if not bars:
        raise Refused(f"There is no analyzed music there. The music runs from {ctx.sec(a.music_span[0])} to {ctx.sec(a.music_span[1])}.")
    each = -(-len(bars) // ROWS)
    rows = []
    for i in range(0, len(bars), each):
        some = bars[i:i + each]

        def level(name: str, some=some) -> float:
            return sum(getattr(b, name) for b in some) / len(some)

        kick, bass, vocal = level("kick"), level("bass"), level("vocal")
        beat = "kick and bass" if min(kick, bass) >= PRESENT else "kick, no bass" if kick >= PRESENT else "bass, no kick" if bass >= PRESENT else "no kick or bass"
        part = next((x.kind for x in a.parts if x.start <= some[0].start + 0.01 < x.end), None)
        rows.append(at(some[0].start) | {"bar": some[0].bar, "section": part, "says": beat + (", rising" if level("riser") >= PRESENT else ""),
                                         "loudness": _pct(level("loudness")), "kick": _pct(kick), "bass": _pct(bass), "vocals": _pct(vocal), "other": _pct(level("other")),
                                         "rising": _pct(level("riser")), **({"unsure": True} if any(b.unsure for b in some) else {})})
    # where kick and bass come back together: what a drop looks like in the numbers
    back = [at(b.start) for before, b in zip(bars, bars[1:]) if min(b.kick, b.bass) >= PRESENT and min(before.kick, before.bass) < PRESENT]
    here = {round(d.t, 3): d for d in a.drops if start <= d.t < end}
    drops = []
    for x in drops_said(a):
        d = here.get(x["t"])
        if d is not None:
            drops.append(x | {"size": None if d.intensity is None else _pct(d.intensity), "build_bars": d.build_bars, "bars_without_bass_before": d.absence_bars})
    return {
        "bars_in_each_line": each, "lines": rows, "drops": drops,
        "possible_drops": [at(d.t) | {"likely": _pct(d.score)} for d in here.values() if not d.visible and not d.dismissed],
        "builds": [{"start": round(x.start, 2), "end": round(x.end, 2)} for x in a.parts if x.kind == "build" and x.end > start and x.start < end],
        "kick_and_bass_come_back": back, "songs": _songs(a, start, end),
    }


def _songs(a, start: float = 0.0, end: float = 1e12) -> list[dict]:
    return [{"n": i + 1, "name": s.name, "start": at(s.start), "end": at(s.end)} for i, s in enumerate(a.songs) if s.end > start and s.start < end]


def _sections(a, around: list[float]) -> list[dict]:
    """The sections at and beside those times."""
    near = {j for t in around for i, x in enumerate(a.parts) if x.start - 0.01 <= t < x.end for j in (i - 1, i, i + 1)}
    return [{"kind": x.kind, "name": x.name, "start": round(x.start, 2), "end": round(x.end, 2)} for i, x in enumerate(a.parts) if i in near]


def _patch(ctx: Ctx, pid: str, label: str, ops: list[dict]) -> None:
    ctx.steps.change(pid, label, lambda: analysis_api.patch_overrides(pid, {"ops": ops}, ctx.svc))


def _need(x: dict, i: int, *names: str) -> None:
    if missing := [n for n in names if x.get(n) is None]:
        raise Refused(f"changes[{i}]: {x['do']} needs {', '.join(missing)}.")


NEXT = "Cuts that were made stay until make_cuts makes them again."


@tool("change_drops", "Add, move or remove a drop",
      "Changes single drops: `add` one at `t`, `move` the one at `t` to `to`, `remove` the one at `t`, `keep` turns a possible drop into a drop, and `not_a_drop` turns one down. "
      "Times go to the nearest bar line. The user checks drops by ear, and this doesn't check them for them: a drop you add or move still has to be listened to, "
      "so use it for what the user told you, then call ask_user_to_check_drops.",
      {"project_id": PROJECT, "changes": many("The changes, in order.", thing("One change.", {
          "do": text("What.", "add", "move", "remove", "keep", "not_a_drop"), "t": moment("The drop's time, seconds on the set."), "to": moment("For move: its new time.")}, ("do", "t")))},
      ("project_id", "changes"))
def change_drops(ctx: Ctx, project_id: str, changes: list[dict]) -> dict:
    ops = []
    for i, x in enumerate(changes):
        if x["do"] == "move":
            _need(x, i, "to")
        op = {"add": "add_drop", "move": "move_drop", "remove": "remove_drop", "keep": "promote_drop", "not_a_drop": "dismiss_possible"}[x["do"]]
        ops.append({"op": op, "t": x["t"]} | ({"to": x["to"]} if x["do"] == "move" else {}))
    if not ops:
        raise Refused("Say what to change.")
    analysis(ctx, project_id)
    _patch(ctx, project_id, f"AI: {len(ops)} drop{'' if len(ops) == 1 else 's'}", ops)
    return {"drops": drops_said(analysis(ctx, project_id).a), "next": f"{BY_EAR} {NEXT}"}


@tool("change_songs", "Rename or move songs",
      "Changes the songs: `rename` the song at `t` (without a name: back to the one BoothSync found), `move_start` moves the start of the song at `t` to `to` and the song before it ends there, "
      "`split` starts a new song at `t`, `join` joins the song at `t` to the one before it, and `music_start` and `music_end` say where the music itself starts and ends "
      "(without `t`: back to what BoothSync heard). Chapters, the YouTube text and clips follow. Starts go to the nearest bar line.",
      {"project_id": PROJECT, "changes": many("The changes, in order.", thing("One change.", {
          "do": text("What.", "rename", "move_start", "split", "join", "music_start", "music_end"), "t": moment("A time in the song, seconds on the set."),
          "to": moment("For move_start: the new start."), "name": text("For rename, and for the new song of a split.")}, ("do",)))}, ("project_id", "changes"))
def change_songs(ctx: Ctx, project_id: str, changes: list[dict]) -> dict:
    if not changes:
        raise Refused("Say what to change.")
    analysis(ctx, project_id)

    def song(t: float) -> tuple[int, list]:
        songs = analysis(ctx, project_id).a.songs
        i = next((i for i, s in enumerate(songs) if s.start - 0.01 <= t < s.end), None)
        if i is None:
            raise Refused(f"There is no song at {ctx.sec(t, 3):g}.")
        return i, songs

    def put(*ops: dict) -> None:
        analysis_api.patch_overrides(project_id, {"ops": list(ops)}, ctx.svc)

    def one(x: dict) -> None:
        do, t = x["do"], x.get("t")
        if do in ("music_start", "music_end"):
            return put({"op": f"set_{do}", "t": t})
        i, songs = song(t)
        s = songs[i]
        if do == "rename":
            return put({"op": "rename_song", "t": t, "name": x.get("name")})
        if do == "split":
            put({"op": "split_song", "t": t})
            now = analysis(ctx, project_id).a.songs
            if len(now) > len(songs):  # the name stays with the first of the two, wherever the split fell
                names = [(now[i], s.name), (now[i + 1], x.get("name") or (None if now[i + 1].name == s.name else now[i + 1].name))]
                if ops := [{"op": "rename_song", "t": (n.start + n.end) / 2, "name": name} for n, name in names if n.name != name]:
                    put(*ops)
            return None
        if i == 0:
            raise Refused("The first song starts with the music: use music_start." if do == "move_start" else "There is no song before it.")
        before = songs[i - 1]
        if do == "join":  # it keeps the name of the one it joins
            return put({"op": "merge_songs", "t": s.start}, *([{"op": "rename_song", "t": (before.start + before.end) / 2, "name": before.name}] if before.name or s.name else []))
        to = x["to"]
        if not before.start < to < s.end:
            raise Refused(f"The start has to stay between {ctx.sec(before.start)} and {ctx.sec(s.end)}: inside this song or the one before.")
        put({"op": "merge_songs", "t": s.start}, {"op": "split_song", "t": to})
        now = analysis(ctx, project_id).a.songs  # a name is kept by a time in its song: put back where the move left it in the other
        back = [{"op": "rename_song", "t": (n.start + n.end) / 2, "name": old.name} for n, old in ((now[i - 1], before), (now[i], s)) if n.name != old.name] if len(now) == len(songs) else []
        if back:
            put(*back)

    for i, x in enumerate(changes):
        if x["do"] not in ("music_start", "music_end"):
            _need(x, i, "t", *(["to"] if x["do"] == "move_start" else []))
    was = analysis(ctx, project_id)
    with ctx.steps.recording(project_id, "AI: songs"):
        in_order(changes, one)
    a = analysis(ctx, project_id).a
    return {"was": len(was.a.songs), "songs": _songs(a), "music": {"start": at(a.music_span[0]), "end": at(a.music_span[1])}, "next": NEXT}


@tool("change_sections", "Change the sections",
      "Changes the sections of the songs: `kind` says what the one at `t` is, `start` and `end` move an edge of the one at `t` to `to` (the section beside it gives or takes the room), "
      "`split` makes two at `t` (`kind` is then what the second one is), `remove` joins it to its neighbor, and `rename` gives it a name of its own. "
      "Cuts and motion follow the kinds.",
      {"project_id": PROJECT, "changes": many("The changes, in order.", thing("One change.", {
          "do": text("What.", "kind", "start", "end", "split", "remove", "rename"), "t": moment("A time in the section, seconds on the set."), "to": moment("For start and end: the edge's new time."),
          "kind": text("What it is.", *PART_KINDS), "name": text("For rename. Without it: no name of its own.")}, ("do", "t")))}, ("project_id", "changes"))
def change_sections(ctx: Ctx, project_id: str, changes: list[dict]) -> dict:
    if not changes:
        raise Refused("Say what to change.")
    analysis(ctx, project_id)
    for i, x in enumerate(changes):
        _need(x, i, *({"kind": ("kind",), "start": ("to",), "end": ("to",)}.get(x["do"], ())))

    def one(x: dict) -> dict:
        do, t = x["do"], x["t"]
        if do == "kind":
            return {"op": "set_part_kind", "t": t, "kind": x["kind"]}
        if do == "split":
            return {"op": "split_part", "t": t, "kind": x.get("kind")}
        if do == "remove":
            return {"op": "delete_part", "t": t}
        if do == "rename":
            return {"op": "rename_part", "t": t, "name": x.get("name")}
        parts = analysis(ctx, project_id).a.parts
        i = next((i for i, p in enumerate(parts) if p.start - 0.01 <= t < p.end), None)
        if i is None:
            raise Refused(f"There is no section at {ctx.sec(t, 3):g}.")
        if (do == "start" and i == 0) or (do == "end" and i == len(parts) - 1):
            raise Refused("That edge is where the music starts or ends: change_songs music_start and music_end move it.")
        return {"op": "move_part_edge", "t": parts[i].start if do == "start" else parts[i].end, "to": x["to"]}

    with ctx.steps.recording(project_id, "AI: sections"):
        in_order(changes, lambda x: analysis_api.patch_overrides(project_id, {"ops": [one(x)]}, ctx.svc))
    return {"sections_there_now": _sections(analysis(ctx, project_id).a, [v for x in changes for v in (x["t"], x.get("to")) if v is not None]), "next": NEXT}


@tool("fix_bars", "Fix where the bars start",
      "When the first beat of the bar is counted wrong between two times: `shift` moves it one beat `later` or `earlier`, and `right` says it is right as it is, where BoothSync wasn't sure. "
      "Drops and cuts follow the bars. Only after the user listened to it.",
      {"project_id": PROJECT, "start": moment("From this time (seconds on the set)."), "end": moment("To this time."), "bars": text("What to do.", "later", "earlier", "right")},
      ("project_id", "start", "end", "bars"))
def fix_bars(ctx: Ctx, project_id: str, start: float, end: float, bars: str) -> dict:
    analysis(ctx, project_id)
    op = {"start": start, "end": end} | ({"op": "confirm_bars"} if bars == "right" else {"op": "shift_bars", "shift": 1 if bars == "later" else -1})
    _patch(ctx, project_id, "AI: bars", [op])
    return {"drops": drops_said(analysis(ctx, project_id).a), "next": NEXT}


@tool("set_tracklist", "Give the tracklist",
      "The songs that were played, in order: as `text`, one per line, with times if there are any, or `link` to a SoundCloud playlist. The set then has as many songs, named from it. "
      "`clear` takes it off. For the songs' own files use import_media `tracks`.",
      {"project_id": PROJECT, "text": text("One song per line: Artist - Title, a time first if it is known."), "link": text("A SoundCloud playlist's address."), "clear": yes("Take the tracklist off.")}, ("project_id",))
def set_tracklist(ctx: Ctx, project_id: str, text: str | None = None, link: str | None = None, clear: bool = False) -> dict:
    if sum((text is not None, link is not None, clear)) != 1:
        raise Refused("Give one of text, link and clear.")
    if clear:
        ctx.steps.change(project_id, "AI: tracklist", lambda: projects.clear_tracklist(project_id, ctx.svc), more=("tracklist",))
        return {"songs_in_it": 0}
    got = ctx.steps.change(project_id, "AI: tracklist", lambda: projects.set_tracklist(project_id, projects.TracklistBody(text=text, url=link), ctx.svc), more=("tracklist",))
    c = ctx.es.context(project_id)
    return {"songs_in_it": len(got.tracks), "songs": _songs(c.a) if c.a is not None else [], "next": "Call wait: where each one plays may still be looked for."}

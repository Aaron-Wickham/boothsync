"""ui/src/api/types.ts is a hand-written copy of the engine's models: every field of a model it copies is in it, or is
named here as left out on purpose, and it has none the engine doesn't send."""
from __future__ import annotations

import importlib
import pkgutil
import re
from pathlib import Path
from typing import get_args

import pytest
from pydantic import BaseModel

import boothsync
from boothsync.jobs.queue import Job
from boothsync.project.models import Recipe, SyncResult

TYPES = (Path(__file__).parents[2] / "ui/src/api/types.ts").read_text()


def ts_fields() -> dict[str, set[str]]:
    """Interface name -> its fields (an interface written in several places is one; `extends` counts)."""
    text = re.sub(r"/\*.*?\*/|//[^\n]*", "", TYPES, flags=re.S)
    out: dict[str, set[str]] = {}
    more: dict[str, list[str]] = {}
    for m in re.finditer(r"^(?:export )?interface (\w+)(?: extends ([^{]+))? \{", text, flags=re.M):
        i, depth, line = m.end(), 1, ""
        fields = out.setdefault(m.group(1), set())
        more.setdefault(m.group(1), []).extend(re.findall(r"\b\w+\b", m.group(2) or ""))
        while depth:
            c = text[i]
            depth += (c in "{([") - (c in "})]")
            if depth == 1 and c in ";\n":
                line = ""
            elif depth == 1:
                line += c
                if name := re.match(r"\s*(\w+)\??:", line):
                    fields.add(name.group(1))
            i += 1
    for name, parents in more.items():
        for p in parents:
            out[name] = out[name] | out.get(p, set())
    return out


def models() -> dict[str, list[type[BaseModel]]]:
    for mod in pkgutil.walk_packages(boothsync.__path__, "boothsync."):
        if not mod.name.endswith("__main__"):
            importlib.import_module(mod.name)
    out: dict[str, list[type[BaseModel]]] = {}
    todo = list(BaseModel.__subclasses__())
    while todo:
        m = todo.pop()
        todo += m.__subclasses__()
        if m.__module__.startswith("boothsync."):
            out.setdefault(m.__name__, []).append(m)
    return out


# what the screens have no use for, or read from a view of its own
LEFT_OUT = {
    "AnalysisStamp": {"made_from"},
    "Project": {"analysis_overrides_by_master", "clip_crowd", "clip_video", "clips", "colour_files", "colour_look", "colour_match",
                "edit_settings", "effect_settings", "export_settings", "grade", "vertical_framing"},
    "ProjectDefaults": {"artist", "description_note"},  # read through each project's export settings
    "ProjectGrade": {"auto", "version"},
}
# what a route adds to the stored model
ADDED = {
    "Clip": {"auto_name", "bars", "drop_missing", "drop_n", "export_state", "has_edit", "in_range", "rank", "score", "seconds",
             "song_id", "song_label", "stale", "thumb_key"},
    "ColourFile": {"missing"},
    "ProjectGrade": {"cuts", "spans"},
}
ELSEWHERE = {"AnalysisOverrides": "OverridesSnapshot", "EffectiveAnalysis": "AnalysisData", "Event": "EventSets"}  # engine name -> the screens' name
# lists of words both sides write out: the screens' name -> the engine's field
WORDS = {"JobKind": (Job, "kind"), "JobStatus": (Job, "status"), "H264Level": (Recipe, "level"), "H264Profile": (Recipe, "profile"),
         "SyncStatus": (SyncResult, "status")}


def test_the_screens_have_the_engines_fields():
    screens, engine = ts_fields(), models()
    wrong, looked = {}, 0
    for name, copies in engine.items():
        theirs = screens.get(ELSEWHERE.get(name, name))
        if theirs is None:
            continue
        for m in copies:
            sent = {f.alias or k for k, f in m.model_fields.items() if not f.exclude} | set(m.model_computed_fields)
            looked += 1
            missing, extra = sent - theirs - LEFT_OUT.get(name, set()), theirs - sent - ADDED.get(name, set())
            if missing or extra:
                wrong[name] = {"not in types.ts": sorted(missing), "not in the engine": sorted(extra)}
    assert wrong == {}
    assert looked > 50  # it did read the file


@pytest.mark.parametrize("name", WORDS)
def test_the_screens_have_the_engines_words(name):
    model, field = WORDS[name]
    line = re.search(rf"^export type {name} =([^;]+);", TYPES, flags=re.M).group(1)
    assert set(re.findall(r'"([^"]+)"', line)) == set(get_args(model.model_fields[field].annotation))

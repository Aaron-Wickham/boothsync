"""What the automatic edit may use, and where a camera's picture is no good: the rules that keep the
video free of visible mistakes (boothsync.edit.continuity checks the result against the same rules).

- Sync confidence: a recording goes into the automatic edit only once its sync is ok or set by hand
  (needs_review, manual_required and pending wait), and a very short one (under SHORT_S, a restart
  clip) only once the user confirmed it (accepted, nudged or placed by hand). Hand picks may use any
  placed recording.
- Shape: a camera whose picture is far from the sequence's shape (a portrait phone in a landscape set:
  the long sides differ by more than ODD_ASPECT) is left out of the full set's automatic edit unless
  the user switched "Use in the full set" on; vertical clips still use it.
- Sharpness: a camera is never enlarged past its own pixels by more than SMALL_ZOOM (`zoom_caps`), so a 4K
  camera in a 4K video still moves a little; one that already has to be scaled up to fill the sequence gets
  no zoom at all.
- Frame rate: a recording whose rate is neither the project's nor a clean multiple of it.
- Bad picture (`bad_spans`): the first and last EDGE_S of every recording (start-up and stop frames;
  not where a camera's next file carries straight on) and every stretch the footage check found
  unusable (black, blown, flat, blocked or shaking).
"""
from __future__ import annotations

from collections.abc import Mapping

from boothsync.edit.footage import PLACED
from boothsync.edit.picture import EDGE_S  # s: start-up and stop frames at each end of a recording
from boothsync.project.models import Camera, Fps, Project, Recording
from boothsync.sync.service import to_master

AUTO = frozenset({"ok", "manual"})
SHORT_S = 5.0  # s: a recording this short goes into the automatic edit only once confirmed
CHAPTER_GAP = 0.25  # s: a camera's next file starting this close to the last one's end carries straight on
ODD_ASPECT = 1.6  # a camera whose shape differs from the sequence's by more than this factor is odd-shaped
# a camera with just enough pixels may still zoom this much: at 4 % one pixel in 25 is made up, which doesn't show in a
# moving picture, and it is more than the Low strength ever zooms on a cut of 8 beats (3 %). The Motion panel says it
# (SMALL_ZOOM_PCT in ui/src/components/motion/Cameras.tsx)
SMALL_ZOOM = 0.04
SLIVER_BEATS = 2.0  # no shot is shorter than this many beats ...
SLIVER_S = 0.5  # ... nor this many seconds (the strobe's one-beat shots excepted)
SEQ_SIZE_CLIP = (1080, 1920)  # a vertical clip's sequence


def confirmed(project: Project, rec: Recording) -> bool:
    """Whether the recording may go into the automatic edit (see the module docstring)."""
    sync = project.sync.get(rec.id)
    if sync is None or sync.status not in AUTO:
        return False
    if rec.duration_s < SHORT_S:
        return sync.status == "manual" or sync.decision_rev > 0
    return True


def auto_recordings(project: Project, *, full_set: bool = True) -> set[str]:
    """Ids of the recordings the automatic edit may use (`full_set`: the full set's, which also leaves
    out odd-shaped cameras the user didn't switch on)."""
    out = set()
    for cam in project.cameras:
        if full_set and not in_full_set(project, cam):
            continue
        out.update(r.id for r in cam.recordings if confirmed(project, r))
    return out


def waiting(project: Project) -> int:
    """Recordings left out of the automatic edit until their sync is done or confirmed."""
    return sum(1 for cam in project.cameras if cam.angle_of is None for r in cam.recordings if not confirmed(project, r))


def _size(cam: Camera) -> tuple[int, int] | None:
    """The camera's smallest picture (shown size, turned upright), None without one."""
    sizes = [(m.width, m.height) for r in cam.recordings for m in r.media if m.width > 0 and m.height > 0]
    return min(sizes, key=lambda s: s[0] * s[1]) if sizes else None


def odd_aspect(project: Project, cam: Camera) -> bool:
    size = _size(cam)
    sw, sh = project.settings.width, project.settings.height
    if size is None or sw <= 0 or sh <= 0:
        return False
    ratio = (size[0] / size[1]) / (sw / sh)
    return max(ratio, 1 / ratio) > ODD_ASPECT


def in_full_set(project: Project, cam: Camera) -> bool:
    return cam.full_set if cam.full_set is not None else not odd_aspect(project, cam)


def zoom_caps(project: Project, seq: tuple[int, int] | None = None) -> dict[str, float]:
    """Each camera's largest Motion scale (1 = the picture just filling the sequence) before it would be
    enlarged past its own pixels, SMALL_ZOOM at least for one that fills it with its own; `seq` (w, h) defaults to the project's format."""
    sw, sh = seq or (project.settings.width, project.settings.height)
    out = {}
    for cam in project.cameras:
        size = _size(cam)
        if size is None or sw <= 0 or sh <= 0:
            continue
        fill = max(sw / size[0], sh / size[1])
        out[cam.id] = 1.0 if fill > 1 + 1e-6 else max(1.0 + SMALL_ZOOM, 1.0 / fill)
    return out


def rate_mismatch(fps: Fps | None, project_fps: Fps | None) -> bool:
    """A recording's rate that is neither the project's nor a clean multiple of it (25 in 29.97)."""
    if fps is None or project_fps is None or fps.den <= 0 or project_fps.den <= 0 or project_fps.num <= 0:
        return False
    k = fps.value / project_fps.value
    return k < 1 - 1e-3 or abs(k - round(k)) > 0.002 * k


def fps_text(f: Fps) -> str:
    v = f.value
    return f"{v:.0f}" if abs(v - round(v)) < 0.005 else f"{v:.3f}".rstrip("0").rstrip(".")


def rate_warning(rec: Recording, project_fps: Fps | None) -> str | None:
    """The recording's frame rate line, or None when it fits the project."""
    fps = next((m.fps for m in rec.media if m.fps is not None), None)
    if not rate_mismatch(fps, project_fps):
        return None
    return f"Runs at {fps_text(fps)} fps, the set at {fps_text(project_fps)}: its motion may stutter."


RATE_PREFIX = "Runs at "


def edges(project: Project, recs: Mapping[str, tuple[float, float]]) -> dict[str, tuple[bool, bool]]:
    """Recording id -> (whether its start, its end is a real start / stop of the camera): not where the
    camera's next file carries straight on (a chapter)."""
    owner = {r.id: cam.id for cam in project.cameras for r in cam.recordings}
    out = {}
    for rid, (a, b) in recs.items():
        mates = [recs[r] for r in recs if r != rid and owner.get(r) == owner.get(rid)]
        out[rid] = (not any(abs(e - a) <= CHAPTER_GAP for _, e in mates),
                    not any(abs(s - b) <= CHAPTER_GAP for s, _ in mates))
    return out


def edge_runs(project: Project, recs: Mapping[str, tuple[float, float]]) -> dict[str, list[tuple[float, float]]]:
    """Recording id -> its start-up and stop frames (master time)."""
    out = {}
    for rid, (head, tail) in edges(project, recs).items():
        a, b = recs[rid]
        out[rid] = _merged(([(a, min(b, a + EDGE_S))] if head else []) + ([(max(a, b - EDGE_S), b)] if tail else []))
    return out


def bad_spans(project: Project, videos: Mapping[str, object] | None,
              recs: Mapping[str, tuple[float, float]]) -> dict[str, list[tuple[float, float]]]:
    """Recording id -> its stretches of bad picture in master time, sorted and merged (see the module docstring)."""
    out: dict[str, list[tuple[float, float]]] = {}
    for rid, (head, tail) in edges(project, recs).items():
        a, b = recs[rid]
        runs: list[tuple[float, float]] = []
        if head:
            runs.append((a, min(b, a + EDGE_S)))
        if tail:
            runs.append((max(a, b - EDGE_S), b))
        v = (videos or {}).get(rid)
        sync = project.sync.get(rid)
        if v is not None and sync is not None and getattr(v, "usable", None):
            step = 1.0 / v.rate
            us = list(v.usable)
            i = 0
            while i < len(us):
                if us[i]:
                    i += 1
                    continue
                j = i
                while j < len(us) and not us[j]:
                    j += 1
                t0, t1 = to_master(sync, i * step), to_master(sync, j * step)
                if t1 > a and t0 < b:
                    runs.append((max(a, t0), min(b, t1)))
                i = j
        out[rid] = _merged(runs)
    return out


def _merged(runs: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for a, b in sorted(runs):
        if b <= a:
            continue
        if out and a <= out[-1][1] + 1e-6:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def trimmed(project: Project, recs: Mapping[str, tuple[float, float]]) -> dict[str, tuple[float, float]]:
    """Each recording's span without its start-up and stop frames (what a cut may land on)."""
    out = {}
    for rid, (head, tail) in edges(project, recs).items():
        a, b = recs[rid]
        s, e = a + (EDGE_S if head else 0.0), b - (EDGE_S if tail else 0.0)
        if e > s:
            out[rid] = (s, e)
    return out


def placed(project: Project, rec: Recording) -> bool:
    sync = project.sync.get(rec.id)
    return sync is not None and sync.status in PLACED

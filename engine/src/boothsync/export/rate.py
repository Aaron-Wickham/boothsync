"""The frame rate the export runs at: the cameras' own, or the one picked in the Export panel.

Only the export's: sync, the edit and the preview stay on the project's rate. 24, 30 and 60 are the
NTSC rates (23.976, 29.97, 59.94) when the cameras film at one of those, as an editor's "24" would be for
that footage; 25 and 50 are always exact.
"""
from __future__ import annotations

from boothsync.export.recipe import RATES
from boothsync.project.models import Fps, Project, standard_fps
from boothsync.sync.service import default_project_fps

CHOICES = ("24", "25", "30", "50", "60")


def source_fps(project: Project) -> Fps:
    """The rate the set runs at unless another is picked: what most of the footage is filmed at."""
    return project.settings.fps or default_project_fps(project)


def fps_choice(choice: str, source: Fps) -> Fps:
    if choice == "source":
        return source
    if choice.startswith("="):  # exactly that, for a video (export/video.py: at_video_rate)
        return Fps(num=RATES[choice[1:]][0], den=RATES[choice[1:]][1])
    n = int(choice)
    if source.den == 1001 and n % 25:
        return Fps(num=n * 1000, den=1001)
    return Fps(num=n, den=1)


def export_fps(project: Project) -> Fps:
    return fps_choice(project.export_settings.fps, source_fps(project))


def camera_rates(project: Project) -> list[Fps]:
    """Each different rate the cameras film at, slowest first (standard ones only)."""
    out: dict[tuple[int, int], Fps] = {}
    for cam in project.cameras:
        for rec in cam.recordings:
            for m in rec.media:
                f = standard_fps(m.fps) if m.fps is not None else None
                if f is not None:
                    out[(f.num, f.den)] = f
    return sorted(out.values(), key=lambda f: f.value)


def plain(f: Fps) -> str:
    """As people say it: 29.97, 23.976, 25."""
    v = f.value
    return f"{v:.0f}" if abs(v - round(v)) < 0.005 else f"{v:.3f}".rstrip("0").rstrip(".")


def rate_view(project: Project) -> dict:
    """What the panel's frame rate row needs: the cameras' rates, and for each choice whether the footage
    has that many frames to show (more only repeats frames)."""
    from boothsync.edit.guard import rate_mismatch

    source, rates = source_fps(project), camera_rates(project)
    top = max([f.value for f in rates] or [source.value])
    now = export_fps(project)
    return {
        "source": plain(source), "value": plain(now), "cameras": [plain(f) for f in rates], "mixed": len(rates) > 1,
        "choices": [{"id": c, "rate": plain(fps_choice(c, source)), "ok": fps_choice(c, source).value <= top * 1.002}
                    for c in CHOICES],
        "uneven": any(rate_mismatch(f, now) for f in rates),
    }

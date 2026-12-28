"""ffmpeg expressions of a line through points."""
from __future__ import annotations

from collections.abc import Sequence


def num(v: float) -> str:
    return f"{v:.6f}".rstrip("0").rstrip(".") if "." in f"{v:.6f}" else f"{v}"


def piecewise(points: Sequence[tuple[float, float]], off: int = 0, frame: str = "n") -> str:
    """An ffmpeg expression of the frame number `frame` (plus `off`): straight between the points, held
    before the first and after the last."""
    var = f"({frame}+{off})" if off else frame
    if len(points) == 1:
        return num(points[0][1])
    # (from which frame, what to draw): halved again and again, so hundreds of keys nest a few ifs deep
    # (ffmpeg gives up on an expression nested about a hundred deep: a long shake, a pulse on every beat)
    lines = [(f0, f"{num(v0)}+({num(v1 - v0)})*({var}-{f0})/{f1 - f0}")
             for (f0, v0), (f1, v1) in zip(points, points[1:]) if f1 > f0]
    lines.append((points[-1][0], num(points[-1][1])))

    def tree(a: int, b: int) -> str:
        if b - a == 1:
            return lines[a][1]
        mid = (a + b) // 2
        return f"if(lt({var},{lines[mid][0]}),{tree(a, mid)},{tree(mid, b)})"

    return f"if(lt({var},{points[0][0]}),{num(points[0][1])},{tree(0, len(lines))})"

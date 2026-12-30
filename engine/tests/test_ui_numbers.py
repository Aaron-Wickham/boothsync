"""The numbers the screens work out themselves are the engine's (ui/src/lib/editPanel.ts)."""
from __future__ import annotations

import json
import re
from pathlib import Path

from boothsync.edit import cadence, effects, generate, guard

PANEL = (Path(__file__).parents[2] / "ui/src/lib/editPanel.ts").read_text()


def _js(name: str):
    raw = re.search(rf"export const {name}\b[^=]*= ([^;]+);", PANEL).group(1)
    return json.loads(re.sub(r"([{,]\s*)(\w+):", r'\1"\2":', raw))


def test_the_rates_a_section_type_cuts_at():
    rates = _js("KIND_RATE")
    assert rates == {k: cadence.RATE[k] for k in rates}
    assert _js("OUTSIDE_RATE") == cadence.RATE["outside"]
    assert _js("BUILD_STEPS") == list(cadence.BUILD_STEPS)


def test_how_long_a_verse_and_a_hook_run_against_their_rate():
    assert _js("KIND_LENGTHS") == {kind: average for kind, (_, average) in generate.KIND_LENGTHS.items()}


def test_the_small_zoom_a_camera_with_no_spare_pixels_gets():
    motion = Path(__file__).parents[2] / "ui/src/components/motion"
    small = re.search(r"SMALL_ZOOM_PCT = ([\d.]+)", (motion / "Cameras.tsx").read_text()).group(1)
    assert float(small) == round(guard.SMALL_ZOOM * 100, 6)
    shake = re.search(r"SHAKE_PCT = ([\d.]+)", (motion / "NumberLevels.tsx").read_text()).group(1)
    assert float(shake) == round(2.2 * effects.SHAKE_MAX, 6)

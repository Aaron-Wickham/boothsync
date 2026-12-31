import re
import subprocess
import sys
from pathlib import Path

import boothsync
from boothsync import late

SRC = Path(boothsync.__file__).parent


def test_every_late_name_is_real_and_seen_by_the_builder():
    listed = set(re.findall(r"^    import (scipy\.\w+)", (SRC / "late.py").read_text(), re.M))
    used = {m for f in SRC.rglob("*.py") if f.name != "late.py" for m in re.findall(r'late\("([\w.]+)", "(\w+)"\)', f.read_text())}
    assert used and {mod for mod, _ in used} <= listed
    for mod, name in used:
        assert callable(late.late(mod, name)._real)


def test_the_engine_starts_without_the_signal_library():
    out = subprocess.run([sys.executable, "-c", "import boothsync.app, sys; print([m for m in ('scipy.signal', 'scipy.interpolate', 'scipy.stats') if m in sys.modules])"],
                         capture_output=True, text=True, check=True).stdout
    assert out.strip().endswith("[]")


def test_two_threads_can_load_two_parts_at_once():
    code = """
import threading
from boothsync.late import late
b = threading.Barrier(2); bad = []
def go(m, n):
    b.wait()
    try: late(m, n)._real
    except BaseException as e: bad.append(repr(e))
ts = [threading.Thread(target=go, args=a) for a in (("scipy.signal", "butter"), ("scipy.ndimage", "gaussian_filter"))]
[t.start() for t in ts]; [t.join() for t in ts]; print(bad)"""
    assert subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True).stdout.strip() == "[]"


def test_a_call_waits_for_a_torch_that_another_thread_is_loading(tmp_path):
    """A 360 view being cut loads torch while a camera is synced: scipy found half of it and the sync failed."""
    (tmp_path / "torch.py").write_text("import time\ntime.sleep(1.5)\nclass Tensor: pass\n")
    code = ("import sys, threading, time; sys.path.insert(0, sys.argv[1])\n"
            "import numpy as np\n"
            "from boothsync.late import late\n"
            "late('scipy.signal', 'resample_poly')._real\n"
            "threading.Thread(target=lambda: __import__('torch')).start(); time.sleep(0.3)\n"
            "print(len(late('scipy.signal', 'resample_poly')(np.zeros(100, np.float32), 1, 2)))")
    done = subprocess.run([sys.executable, "-c", code, str(tmp_path)], capture_output=True, text=True, timeout=120)
    assert done.stdout.strip() == "50", done.stderr[-2000:]

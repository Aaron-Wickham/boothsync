"""Functions of a large library, loaded when first called: scipy took half of the engine's start, and opening
the app needs almost none of it."""
from __future__ import annotations

import functools
import importlib
import threading
from collections.abc import Callable
from typing import Any

import scipy  # noqa: F401 - only its small base (10 ms). Two parts first loaded by two threads at once, base and all, broke both

_loading = threading.Lock()


class made:  # noqa: N801 - reads as a function
    """`made(make)` is the function `make()` gives, made the first time it is called."""

    def __init__(self, make: Callable[[], Callable[..., Any]]):
        self._make = make

    @functools.cached_property
    def _real(self) -> Callable[..., Any]:
        return self._make()

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self._real(*args, **kwargs)


class late(made):  # noqa: N801
    """`late("scipy.signal", "butter")` is scipy.signal.butter, imported the first time it is called."""

    def __init__(self, module: str, name: str):
        def load() -> Callable[..., Any]:
            with _loading:
                return getattr(importlib.import_module(module), name)

        super().__init__(load)

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        try:
            return self._real(*args, **kwargs)
        except AttributeError as exc:
            # scipy looks whether an array is one of torch's, and falls over a torch that another thread is just loading
            if "partially initialized module 'torch'" not in str(exc):
                raise
            importlib.import_module("torch")  # waits for that thread
            return self._real(*args, **kwargs)


def _bundled() -> None:
    """Never called. The app's builder (PyInstaller) puts in what it sees imported, and can't see a name in
    quotes: every module `late` is given is imported here (tests/test_late.py)."""
    import scipy.fft
    import scipy.interpolate
    import scipy.ndimage
    import scipy.optimize
    import scipy.signal  # noqa: F401

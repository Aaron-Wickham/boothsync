"""The stem model's one-time download (boothsync.analysis.stem_model), with the network replaced: success,
a damaged download, offline, resume and atomic writes, cancel, and copies already on the Mac."""
from __future__ import annotations

import hashlib
import io
import re
import urllib.error

import pytest

from boothsync.analysis import models
from boothsync.analysis import stem_model as SM
from boothsync.jobs.queue import JobCancelled

BAG = b"models: ['955717e8']\n"
WEIGHTS = bytes(range(256)) * 40  # 10 KB of "weights"


def _digest(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


@pytest.fixture(autouse=True)
def small_model(request, monkeypatch):
    """The real pins, swapped for tiny files of the same names (the real ones are 84 MB)."""
    if request.node.name == "test_pins_are_the_real_files":
        return
    monkeypatch.setattr(SM, "FILES", {SM.BAG: (len(BAG), _digest(BAG)),
                                      "955717e8.safetensors": (len(WEIGHTS), _digest(WEIGHTS))})
    monkeypatch.setattr(SM, "TOTAL_BYTES", len(BAG) + len(WEIGHTS))
    monkeypatch.setattr(SM, "BLOCK", 1024)
    monkeypatch.setattr(SM.time, "sleep", lambda s: None)
    SM._verified.clear()


CONTENT = {SM.BAG: BAG, "955717e8.safetensors": WEIGHTS}


class _Resp(io.BytesIO):
    def __init__(self, data: bytes, status: int):
        super().__init__(data)
        self.status = status


class Server:
    """A stand-in for urlopen: serves CONTENT (honouring Range), records each request."""

    def __init__(self, content=None, fail=None, cut_after=None):
        self.content = content or CONTENT
        self.fail = fail or (lambda req: None)
        self.cut_after = cut_after  # bytes of the weights to send before the connection drops, once
        self.requests: list[tuple[str, str | None]] = []

    def __call__(self, req, timeout=None):
        assert timeout
        url = req.full_url
        rng = req.get_header("Range")
        self.requests.append((url, rng))
        self.fail(req)
        name = url.rsplit("/", 1)[1]
        data = self.content[name]
        start = int(re.match(r"bytes=(\d+)-", rng).group(1)) if rng else 0
        body = data[start:]
        if self.cut_after is not None and name.endswith(".safetensors"):
            body, self.cut_after = body[: self.cut_after], None
            resp = _Resp(body, 206 if rng else 200)
            real_read = resp.read

            def read(n=-1):
                chunk = real_read(n)
                if not chunk:
                    raise ConnectionResetError("connection reset")
                return chunk

            resp.read = read
            return resp
        return _Resp(body, 206 if rng else 200)


def test_pins_are_the_real_files():
    """The pinned revision and checksums (computed from copies made by the Hugging Face hub)."""
    real = SM
    assert real.REVISION == "cbc8a9b1a87023b7fd74e7b3412e6321c0eab003"
    assert real.BASE_URL == f"https://huggingface.co/adefossez/HTDemucs/resolve/{real.REVISION}/"
    assert real.FILES == {
        "htdemucs.yaml": (21, "239c445d0b14454d541ad8bd9bb271c9e536d267e8a4625208744cbb2e7bb66c"),
        "955717e8.safetensors": (84025440, "d9fa14133cfcc034a6758923bb3a8ca9f8dfd0b582134643bbf83f72c17576dd"),
    }
    assert real.MESSAGE == "Downloading the song splitter (84 MB) once…"
    assert issubclass(real.ModelDownloadFailed, models.ModelUnavailable)


def test_downloads_each_file_from_the_pinned_revision_and_checks_it():
    server = Server()
    seen = []
    paths = SM.ensure(lambda f, m: seen.append((f, m)), opener=server)
    assert {n: p.read_bytes() for n, p in paths.items()} == CONTENT
    assert all(p.parent == SM.own_dir() for p in paths.values())
    assert [u for u, _ in server.requests] == [SM.BASE_URL + n for n in CONTENT]
    assert all(m == SM.MESSAGE for _, m in seen)
    fractions = [f for f, _ in seen]
    assert fractions == sorted(fractions) and fractions[-1] == 1.0
    assert not list(SM.own_dir().glob("*.part"))


def test_already_present_is_not_downloaded_again():
    SM.ensure(opener=Server())
    SM._verified.clear()  # a new process: checked again, still not fetched
    assert SM.ensure(opener=lambda *a, **k: pytest.fail("downloaded again"))


def test_the_copy_earlier_versions_left_in_the_hf_cache_is_used():
    snap = models.models_dir() / "hf" / "models--adefossez--HTDemucs" / "snapshots" / SM.REVISION
    snap.mkdir(parents=True)
    for name, data in CONTENT.items():
        (snap / name).write_bytes(data)
    paths = SM.ensure(opener=lambda *a, **k: pytest.fail("downloaded"))
    assert paths[SM.BAG] == snap / SM.BAG
    assert not SM.own_dir().exists()


def test_a_damaged_local_copy_is_replaced_by_a_download():
    SM.own_dir().mkdir(parents=True)
    (SM.own_dir() / "955717e8.safetensors").write_bytes(b"x" * len(WEIGHTS))
    server = Server()
    paths = SM.ensure(opener=server)
    assert paths["955717e8.safetensors"].read_bytes() == WEIGHTS


def test_a_download_that_does_not_match_its_checksum_is_never_used():
    bad = {**CONTENT, "955717e8.safetensors": b"y" * len(WEIGHTS)}
    server = Server(content=bad)
    with pytest.raises(SM.ModelDownloadFailed) as ei:
        SM.ensure(opener=server)
    assert "didn't match" in ei.value.detail and SM.PAGE in ei.value.detail
    assert len([u for u, _ in server.requests if u.endswith(".safetensors")]) == SM.RETRIES
    assert not (SM.own_dir() / "955717e8.safetensors").exists()
    assert not (SM.own_dir() / "955717e8.safetensors.part").exists()
    assert SM.locate() is None


def test_offline_fails_with_a_plain_message_and_can_be_tried_again():
    def offline(req):
        raise urllib.error.URLError(OSError(8, "nodename nor servname provided, or not known"))

    server = Server(fail=offline)
    with pytest.raises(SM.ModelDownloadFailed) as ei:
        SM.ensure(opener=server)
    assert len(server.requests) == SM.RETRIES
    assert "Couldn't download the song splitter" in ei.value.detail
    assert "couldn't be reached" in ei.value.detail and "try again" in ei.value.detail
    assert SM.locate() is None
    assert SM.ensure(opener=Server())  # back online: Try again works


def test_server_errors_and_timeouts_say_so():
    def http_error(req):
        raise urllib.error.HTTPError(req.full_url, 503, "Service Unavailable", {}, None)

    with pytest.raises(SM.ModelDownloadFailed, match="answered 503"):
        SM.ensure(opener=Server(fail=http_error))

    def timeout(req):
        raise TimeoutError("timed out")

    with pytest.raises(SM.ModelDownloadFailed, match="timed out"):
        SM.ensure(opener=Server(fail=timeout))


def test_a_dropped_connection_resumes_where_it_stopped_and_is_renamed_only_when_whole():
    server = Server(cut_after=4000)
    paths = SM.ensure(opener=server)
    assert paths["955717e8.safetensors"].read_bytes() == WEIGHTS
    weights = [r for u, r in server.requests if u.endswith(".safetensors")]
    assert weights == [None, "bytes=4000-"]


def test_a_partial_file_from_an_earlier_run_is_resumed():
    SM.own_dir().mkdir(parents=True)
    (SM.own_dir() / "955717e8.safetensors.part").write_bytes(WEIGHTS[:3000])
    server = Server()
    SM.ensure(opener=server)
    assert ("%s955717e8.safetensors" % SM.BASE_URL, "bytes=3000-") in server.requests


def test_a_server_that_ignores_the_range_restarts_the_file():
    SM.own_dir().mkdir(parents=True)
    (SM.own_dir() / "955717e8.safetensors.part").write_bytes(b"z" * 3000)  # not even the right start

    def whole(req, timeout=None):
        name = req.full_url.rsplit("/", 1)[1]
        return _Resp(CONTENT[name], 200)

    paths = SM.ensure(opener=whole)
    assert paths["955717e8.safetensors"].read_bytes() == WEIGHTS


def test_cancel_stops_the_download_and_keeps_the_part_for_next_time():
    calls = {"n": 0}

    def progress(f, m):
        calls["n"] += 1
        if calls["n"] == 6:
            raise JobCancelled()

    with pytest.raises(JobCancelled):
        SM.ensure(progress, opener=Server())
    part = SM.own_dir() / "955717e8.safetensors.part"
    assert part.is_file() and 0 < part.stat().st_size < len(WEIGHTS)
    assert not (SM.own_dir() / "955717e8.safetensors").exists()
    server = Server()
    SM.ensure(opener=server)
    assert any(r and r.startswith("bytes=") for _, r in server.requests)


def test_load_builds_the_bag_from_the_files_found(monkeypatch):
    SM.ensure(opener=Server())
    import demucs.hf

    loaded = []
    monkeypatch.setattr(demucs.hf, "load_safetensors_model", lambda p: loaded.append(p) or "model")

    class Bag:
        def __init__(self, ms, weights, segment):
            self.models = ms

        def to(self, dev):
            self.dev = dev

        def eval(self):
            pass

    import demucs.apply

    monkeypatch.setattr(demucs.apply, "BagOfModels", Bag)
    bag = SM.load("cpu")
    assert bag.models == ["model"] and bag.dev == "cpu"
    assert loaded == [SM.own_dir() / "955717e8.safetensors"]


def test_load_without_the_files_is_model_unavailable():
    with pytest.raises(models.ModelUnavailable):
        SM.load("cpu")

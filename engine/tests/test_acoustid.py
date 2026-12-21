"""Online song lookup through AcoustID (boothsync.acoustid): every network call here is mocked."""
from __future__ import annotations

import io
import json
import urllib.error
import urllib.parse

import pytest

from boothsync import acoustid


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def sent(monkeypatch):
    """Records each request (its body, decoded) and answers with `sent.reply`."""
    calls = []

    def urlopen(req, timeout=None):
        calls.append({"url": req.full_url, "body": dict(urllib.parse.parse_qsl(req.data.decode()))})
        if isinstance(calls_reply[0], Exception):
            raise calls_reply[0]
        return FakeResponse(json.dumps(calls_reply[0]).encode())

    calls_reply = [None]
    monkeypatch.setattr(acoustid.urllib.request, "urlopen", urlopen)

    class S(list):
        @property
        def reply(self):
            return calls_reply[0]

        @reply.setter
        def reply(self, v):
            calls_reply[0] = v

    s = S()
    s.calls = calls
    return s


GOOD = {"status": "ok", "results": [
    {"score": 0.91, "id": "r1", "recordings": [{"id": "rec1", "title": "Second Tune", "artists": [{"name": "Artist Two"}]}]},
    {"score": 0.4, "id": "r2", "recordings": [{"id": "rec2", "title": "Other", "artists": [{"name": "X"}]}]},
]}


def test_available_says_what_is_missing(monkeypatch):
    monkeypatch.setattr(acoustid, "fpcalc_path", lambda: None)
    assert acoustid.available("")["ready"] is False and "key" in acoustid.available("")["detail"]
    a = acoustid.available("abc")
    assert a == {"ready": False, "key_set": True, "fpcalc": False, "detail": a["detail"]} and "fpcalc" in a["detail"]
    monkeypatch.setattr(acoustid, "fpcalc_path", lambda: "/bin/fpcalc")
    assert acoustid.available("abc")["ready"] is True


def test_lookup_sends_only_the_fingerprint_and_takes_the_best_recording(sent):
    sent.reply = GOOD
    r = acoustid.lookup("KEY", 20, "AQAAfingerprint")
    assert r == {"artist": "Artist Two", "title": "Second Tune", "score": 0.91, "id": "rec1"}
    body = sent.calls[0]["body"]
    assert sent.calls[0]["url"] == acoustid.LOOKUP_URL
    assert body == {"client": "KEY", "meta": "recordings", "duration": "20", "fingerprint": "AQAAfingerprint", "format": "json"}


def test_a_weak_or_empty_answer_names_nothing(sent):
    sent.reply = {"status": "ok", "results": [{"score": 0.3, "recordings": [{"title": "Maybe"}]}]}
    assert acoustid.lookup("KEY", 20, "fp") is None
    sent.reply = {"status": "ok", "results": []}
    assert acoustid.lookup("KEY", 20, "fp") is None


def test_errors_are_said_for_the_user(sent):
    sent.reply = {"status": "error", "error": {"message": "invalid API key"}}
    with pytest.raises(acoustid.LookupError_, match="key"):
        acoustid.lookup("bad", 20, "fp")
    sent.reply = urllib.error.HTTPError(acoustid.LOOKUP_URL, 401, "no", {}, None)
    with pytest.raises(acoustid.LookupError_, match="key"):
        acoustid.lookup("bad", 20, "fp")
    sent.reply = urllib.error.URLError("offline")
    with pytest.raises(acoustid.LookupError_, match="Couldn't reach"):
        acoustid.lookup("KEY", 20, "fp")


def test_identify_songs_fingerprints_the_middle_of_each_long_enough_song(monkeypatch, sent, tmp_path):
    cuts = []
    monkeypatch.setattr(acoustid, "fingerprint", lambda master, start, seconds, fp: (cuts.append((start, seconds)) or (20, f"fp{len(cuts)}")))
    sent.reply = GOOD
    out = acoustid.identify_songs(tmp_path / "m.wav", [("s1", 0.0, 300.0), ("s2", 300.0, 310.0), ("s3", 310.0, 610.0)],
                                  "KEY", fpcalc="/bin/fpcalc")
    assert [o["song_id"] for o in out] == ["s1", "s3"]  # s2 is shorter than a sample
    assert cuts == [(140.0, 20.0), (450.0, 20.0)]
    assert out[0]["found"]["title"] == "Second Tune"
    assert [c["body"]["fingerprint"] for c in sent.calls] == ["fp1", "fp2"]


def test_nothing_is_sent_without_a_key_or_fpcalc(monkeypatch, sent, tmp_path):
    with pytest.raises(acoustid.LookupError_, match="key"):
        acoustid.identify_songs(tmp_path / "m.wav", [("s1", 0.0, 300.0)], "", fpcalc="/bin/fpcalc")
    monkeypatch.setattr(acoustid, "fpcalc_path", lambda: None)
    with pytest.raises(acoustid.FpcalcMissing, match="brew install chromaprint"):
        acoustid.identify_songs(tmp_path / "m.wav", [("s1", 0.0, 300.0)], "KEY")
    assert sent.calls == []


def test_fingerprint_runs_fpcalc_on_a_cut_of_the_master(monkeypatch, tmp_path):
    runs = []

    class R:
        def __init__(self, rc=0, out=""):
            self.returncode, self.stdout = rc, out

    def run(args, **kw):
        runs.append(args)
        if args[0] == "ffmpeg":
            open(args[-1], "wb").write(b"RIFF")
            return R()
        return R(0, json.dumps({"duration": 20.02, "fingerprint": "AQAD"}))

    monkeypatch.setattr(acoustid.subprocess, "run", run)
    assert acoustid.fingerprint(tmp_path / "m.wav", 100.0, 20.0, "/x/fpcalc") == (20, "AQAD")
    assert runs[0][:7] == ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", "100.000"]
    assert runs[1][0] == "/x/fpcalc" and "-json" in runs[1]

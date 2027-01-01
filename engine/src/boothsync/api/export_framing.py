"""Check framing: what a full set saved in another shape shows of each camera, a moment of it in every song.

GET /api/projects/{project_id}/export/framing -> {width, height, cameras: [{id, label, framing, people, moments: [{t, song,
rec_id, src_w, src_h, x, half, own}]}]}: `t` seconds into the video, `x` the window's middle across the camera's picture
and `half` half its width (shares of the picture), as the video is drawn; `own`: the cut has a framing of its own. No
cameras while the set's shape cuts nothing off, and never a 360 one: its picture is made in the video's shape. The picture itself: GET /export/video/frame?whole=true. Changing a
camera's framing: PATCH /framing (api/framing.py), which the clips share.
"""
from __future__ import annotations

import numpy as np
from fastapi import APIRouter, Depends

from boothsync.angles import is_360
from boothsync.api import export as ex
from boothsync.api.edit_service import EditService
from boothsync.api.services import Services, get_services
from boothsync.export.common import song_title
from boothsync.export.mixdown import seq_fps
from boothsync.export.timeline import ClipItem, ExportSequence, Media, Param
from boothsync.export.video import crops, frame_of
from boothsync.project.models import framing_for

router = APIRouter(prefix="/api/projects/{project_id}/export")


def _param(item: ClipItem, name: str) -> Param | None:
    return next((p for p in item.params if p.name == name), None)


def window_at(item: ClipItem, m: Media, frame: int, width: int) -> tuple[float, float]:
    """(the window's middle, half its width) across the item's picture at sequence frame `frame`."""
    sc, pos = _param(item, "scale"), _param(item, "position")
    scale = float(np.interp(frame, [k.frame for k in sc.keys], [k.value for k in sc.keys])) if sc.keys else sc.value
    dx = 0.0 if pos is None else float(np.interp(frame, [k.frame for k in pos.keys], [k.point[0] for k in pos.keys])) if pos.keys else pos.point[0]
    wide = m.width * scale / 100
    return 0.5 - dx / wide, min(0.5, width / wide / 2)


def whole_picture(seq: ExportSequence, n: int) -> ExportSequence:
    """The sequence with the camera's whole picture at frame `n`, in its own shape."""
    item = next((i for i in seq.video[0] if i.start <= n < i.end), None)
    m = next((m for m in seq.media if item is not None and m.id == item.media_id), None)
    if item is None or m is None or not m.width or not m.height:
        return seq
    alone = item.model_copy(update={"params": [Param(name="scale", value=100.0)]})
    return seq.model_copy(update={"width": m.width, "height": m.height, "video": [[alone]]})


@router.get("/framing")
def get_framing(project_id: str, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    from boothsync.api.export_video import cut_for

    c = es.context(project_id)
    w, h = frame_of(c.project, "set")
    if not crops(c.project, "set"):
        return {"width": w, "height": h, "cameras": []}
    seq, c, _name, start = cut_for(es, project_id, None)
    fps, media = seq_fps(seq.rate), {m.id: m for m in seq.media}
    songs = [(s.start, s.end, song_title(s, n)) for n, s in enumerate(sorted(c.shown.songs, key=lambda s: s.start), start=1)]
    own = [x for x in es.current(project_id)[0].shots if x.framing is not None]
    best: dict[tuple[str, int], tuple[int, int, ClipItem]] = {}  # (camera, song): the longest stretch of it
    cams = {r.id: cam.id for cam in c.project.cameras if not is_360(cam) for r in cam.recordings}
    for item in seq.video[0]:
        cam = cams.get(item.rec_id or "")
        if cam is None or not media[item.media_id].width:
            continue
        for k, (a, b, _title) in enumerate(songs or [(start, start + seq.duration / fps, "")]):
            f0, f1 = max(item.start, round((a - start) * fps)), min(item.end, round((b - start) * fps))
            if f1 > f0 and f1 - f0 > (lambda was: was[1] - was[0] if was else 0)(best.get((cam, k))):
                best[(cam, k)] = (f0, f1, item)
    people, out = svc.people_status(c.project), []
    for cam in c.project.cameras:
        moments = []
        for (cid, k), (f0, f1, item) in sorted(best.items(), key=lambda x: x[0][1]):
            if cid != cam.id:
                continue
            n, m = (f0 + f1) // 2, media[item.media_id]
            x, half = window_at(item, m, n, seq.width)
            moments.append({"t": round(n / fps, 3), "song": songs[k][2] if songs else c.project.name, "rec_id": item.rec_id, "src_w": m.width, "src_h": m.height,
                            "x": round(x, 5), "half": round(half, 5), "own": any(s.camera_id == cam.id and s.start <= start + n / fps < s.end for s in own)})
        if moments:
            out.append({"id": cam.id, "label": cam.label, "framing": framing_for(c.project, cam.id).model_dump(mode="json"), "people": people[cam.id], "moments": moments})
    return {"width": w, "height": h, "cameras": out}

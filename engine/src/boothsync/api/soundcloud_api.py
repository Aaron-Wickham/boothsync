"""Connect SoundCloud with the user's own API key (boothsync.soundcloud). The secret is never returned."""
from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from boothsync import soundcloud
from boothsync.api.services import ApiError

router = APIRouter(prefix="/api/soundcloud")


class KeyBody(BaseModel):
    client_id: str
    client_secret: str


@router.get("")
def get_status() -> dict:
    return soundcloud.status()


@router.put("")
def connect(body: KeyBody) -> dict:
    try:
        return soundcloud.connect(body.client_id, body.client_secret)
    except soundcloud.SoundCloudError as exc:
        raise ApiError(400, {"error": "soundcloud_refused", "detail": str(exc)}) from None


@router.delete("")
def disconnect() -> dict:
    soundcloud.forget()
    return soundcloud.status()

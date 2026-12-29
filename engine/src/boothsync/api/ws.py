import asyncio
import json
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from fastapi.encoders import jsonable_encoder

router = APIRouter()
log = logging.getLogger(__name__)


@router.websocket("/ws")
async def events(ws: WebSocket) -> None:
    # Subscribe before accepting so no event published after the client sees
    # the connection open can be missed.
    sub = ws.app.state.jobs.subscribe()
    await ws.accept()

    async def pump() -> None:
        async for event in sub:
            try:
                text = json.dumps(jsonable_encoder(event), allow_nan=False)
            except (TypeError, ValueError):  # this one can't be sent; the ones after it can
                log.exception("an event could not be sent")
                continue
            await ws.send_text(text)

    sender = asyncio.create_task(pump())
    try:
        while True:  # drain client messages to notice disconnects
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        sender.cancel()
        await asyncio.gather(sender, return_exceptions=True)
        await sub.aclose()

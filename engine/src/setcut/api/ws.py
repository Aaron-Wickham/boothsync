import asyncio

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from fastapi.encoders import jsonable_encoder

router = APIRouter()


@router.websocket("/ws")
async def events(ws: WebSocket) -> None:
    # Subscribe before accepting so no event published after the client sees
    # the connection open can be missed.
    sub = ws.app.state.jobs.subscribe()
    await ws.accept()

    async def pump() -> None:
        async for event in sub:
            await ws.send_json(jsonable_encoder(event))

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

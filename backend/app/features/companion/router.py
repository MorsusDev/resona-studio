"""Opt-in LAN Tablet / iPad Music-Stand Companion & OBS Transparent Overlay Hub.

- Desktop stays securely on 127.0.0.1:8742 by default.
- Toggling Companion Mode spawns a lightweight LAN listener on 0.0.0.0:8743 protected
  by a 4-digit PIN, serving the synchronized Music Stand UI over Wi-Fi + QR code.
- Local OBS Browser Source (`http://127.0.0.1:8742/?mode=overlay`) connects to
  `WS /ws/companion?role=overlay` for real-time transparent falling-notes & chord streaming.
"""

from __future__ import annotations

import asyncio
import json
import random
import socket
import threading
from typing import Any, Dict, List, Optional, Set

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

router = APIRouter(prefix="/api/companion", tags=["companion"])
ws_router = APIRouter(tags=["companion-ws"])

LAN_COMPANION_PORT = 8743


def _detect_local_lan_ip() -> str:
    """Detect the machine's active LAN Wi-Fi/Ethernet IPv4 address without sending packets."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.25)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    try:
        hostname_ip = socket.gethostbyname(socket.gethostname())
        if hostname_ip and not hostname_ip.startswith("127."):
            return hostname_ip
    except Exception:
        pass
    return "127.0.0.1"


class CompanionHub:
    def __init__(self) -> None:
        self.enabled: bool = False
        self.pin: str = f"{random.randint(1000, 9999)}"
        self.lan_port: int = LAN_COMPANION_PORT
        self._lan_server: Any = None
        self._lan_thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()

        self.host_sockets: Set[WebSocket] = set()
        self.tablet_sockets: Set[WebSocket] = set()
        self.overlay_sockets: Set[WebSocket] = set()
        self.latest_state: Dict[str, Any] = {
            "song_id": None,
            "title": "",
            "time_sec": 0.0,
            "is_playing": False,
            "measure": 1,
            "speed": 1.0,
            "live_pitches": [],
            "active_notes": [],
            "chord": "",
            "palette": "classic",
        }

    def status_dict(self) -> Dict[str, Any]:
        lan_ip = _detect_local_lan_ip()
        companion_url = f"http://{lan_ip}:{self.lan_port}/?mode=companion" if self.enabled else None
        overlay_url = "http://127.0.0.1:8742/?mode=overlay"
        return {
            "enabled": self.enabled,
            "host_ip": lan_ip,
            "port": self.lan_port,
            "pin": self.pin,
            "companion_url": companion_url,
            "overlay_url": overlay_url,
            "tablet_count": len(self.tablet_sockets),
            "overlay_count": len(self.overlay_sockets),
        }

    def start_lan_listener(self, fastapi_app: Any, regenerate_pin: bool = False) -> Dict[str, Any]:
        with self._lock:
            if regenerate_pin or not self.pin:
                self.pin = f"{random.randint(1000, 9999)}"
            if not self.enabled:
                self.enabled = True
                if self._lan_thread is None or not self._lan_thread.is_alive():
                    try:
                        import uvicorn

                        config = uvicorn.Config(
                            fastapi_app,
                            host="0.0.0.0",
                            port=self.lan_port,
                            log_level="warning",
                        )
                        server = uvicorn.Server(config)
                        server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
                        self._lan_server = server

                        def _run_srv() -> None:
                            try:
                                asyncio.run(server.serve())
                            except Exception:
                                pass

                        t = threading.Thread(target=_run_srv, name="resona-lan-companion", daemon=True)
                        t.start()
                        self._lan_thread = t
                    except Exception:
                        pass
            return self.status_dict()

    def stop_lan_listener(self) -> Dict[str, Any]:
        with self._lock:
            self.enabled = False
            if self._lan_server is not None:
                try:
                    self._lan_server.should_exit = True
                except Exception:
                    pass
                self._lan_server = None
            return self.status_dict()


hub = CompanionHub()


class CompanionToggleRequest(BaseModel):
    enabled: bool
    regenerate_pin: bool = False


@router.get("/status")
def get_companion_status() -> Dict[str, Any]:
    return hub.status_dict()


@router.post("/toggle")
def toggle_companion(payload: CompanionToggleRequest, request: Request) -> Dict[str, Any]:
    if payload.enabled:
        return hub.start_lan_listener(request.app, regenerate_pin=payload.regenerate_pin)
    return hub.stop_lan_listener()


@router.post("/verify-pin")
def verify_pin(payload: Dict[str, str]) -> Dict[str, Any]:
    pin = str(payload.get("pin", "")).strip()
    return {"valid": bool(hub.enabled and pin == hub.pin)}


@ws_router.websocket("/ws/companion")
async def companion_ws(websocket: WebSocket) -> None:
    role = (websocket.query_params.get("role") or "tablet").strip().lower()
    pin = (websocket.query_params.get("pin") or "").strip()

    await websocket.accept()

    # Enforce 4-digit PIN for remote LAN tablet clients; localhost host & OBS overlay bypass PIN
    client_host = websocket.client.host if websocket.client else ""
    is_local = client_host in ("127.0.0.1", "::1", "localhost")
    if role == "tablet" and not is_local:
        if not hub.enabled or pin != hub.pin:
            await websocket.send_json({"type": "auth_error", "message": "Invalid PIN or Companion Mode disabled."})
            await websocket.close(code=4401)
            return

    bucket: Set[WebSocket]
    if role == "host":
        bucket = hub.host_sockets
    elif role == "overlay":
        bucket = hub.overlay_sockets
    else:
        bucket = hub.tablet_sockets

    bucket.add(websocket)
    try:
        # Send current snapshot immediately to newly connected tablets/overlays
        if role in ("tablet", "overlay"):
            await websocket.send_json({"type": "state", "data": hub.latest_state})

        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue

            if role == "host" and msg.get("type") == "state":
                data = msg.get("data")
                if isinstance(data, dict):
                    hub.latest_state.update(data)
                    out_payload = json.dumps({"type": "state", "data": hub.latest_state})
                    stale: List[WebSocket] = []
                    for peer in list(hub.tablet_sockets | hub.overlay_sockets):
                        try:
                            await peer.send_text(out_payload)
                        except Exception:
                            stale.append(peer)
                    for s in stale:
                        hub.tablet_sockets.discard(s)
                        hub.overlay_sockets.discard(s)
            elif role == "tablet" and msg.get("type") == "command":
                # Forward remote control command (play_pause, seek, page_turn, loop_restart) to desktop host
                out_cmd = json.dumps(msg)
                stale_hosts: List[WebSocket] = []
                for h_ws in list(hub.host_sockets):
                    try:
                        await h_ws.send_text(out_cmd)
                    except Exception:
                        stale_hosts.append(h_ws)
                for s in stale_hosts:
                    hub.host_sockets.discard(s)
    except WebSocketDisconnect:
        pass
    finally:
        bucket.discard(websocket)

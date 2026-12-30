"""Opt-in LAN Tablet / iPad Music-Stand Companion & OBS Transparent Overlay Hub.

Security & Architecture:
- Desktop stays securely on 127.0.0.1:8742 by default.
- Toggling Companion Mode spawns a dedicated, locked-down FastAPI sub-app on 0.0.0.0:8743
  (with `/docs`, `/redoc`, `/openapi.json`, library listing, and all write/delete APIs disabled).
- Every LAN endpoint (`/api/companion/song/{id}` and `WS /ws/companion`) strictly requires
  the 4-digit cryptographic PIN (constant-time verified + per-IP brute-force rate limiting)
  and only exposes the currently active song's read-only sheet data.
- Local OBS Browser Source (`http://127.0.0.1:8742/?mode=overlay`) connects to
  `WS /ws/companion?role=overlay` on localhost for real-time transparent falling-notes streaming.
"""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import socket
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from fastapi import APIRouter, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.core import db

router = APIRouter(prefix="/api/companion", tags=["companion"])
ws_router = APIRouter(tags=["companion-ws"])

LAN_COMPANION_PORT = 8743
_PIN_RATE_WINDOW_SEC = 60.0
_PIN_RATE_MAX_FAILS = 8


def _generate_pin() -> str:
    return f"{secrets.randbelow(9000) + 1000}"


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


def _resolve_frontend_dist_dir() -> Optional[Path]:
    env_dir = os.environ.get("RESONA_STUDIO_FRONTEND_DIR", "").strip()
    candidates: List[Path] = []
    if env_dir:
        candidates.append(Path(env_dir))
    # companion/router.py -> features/companion -> features -> app -> backend -> <root>
    resolved = Path(__file__).resolve()
    for idx in (4, 3):
        if len(resolved.parents) > idx:
            candidates.append(resolved.parents[idx] / "frontend" / "dist")
    for cand in candidates:
        if (cand / "index.html").exists():
            return cand
    return None


def _build_companion_song_payload(song: Dict[str, Any]) -> Dict[str, Any]:
    """Return ONLY read-only sheet-music fields needed by the tablet music stand."""
    return {
        "id": song["id"],
        "title": song["title"],
        "bpm": song["bpm"],
        "key_signature": song.get("key_signature", ""),
        "time_signature": song.get("time_signature", "4/4"),
        "duration_sec": song["duration_sec"],
        "measures": song.get("measures") or [],
        "beat_grid": song.get("beat_grid"),
        "musicxml": song.get("musicxml", ""),
    }


def _send_to_peer_entry(
    entry: Tuple[WebSocket, asyncio.AbstractEventLoop],
    payload: str,
    cur_loop: asyncio.AbstractEventLoop,
) -> Optional[asyncio.Future]:
    """Send text to a peer WebSocket safely even when it lives on the other Uvicorn event loop."""
    ws, peer_loop = entry
    if peer_loop.is_closed():
        return None
    if peer_loop is cur_loop:
        return asyncio.ensure_future(ws.send_text(payload))
    try:
        return asyncio.wrap_future(asyncio.run_coroutine_threadsafe(ws.send_text(payload), peer_loop), loop=cur_loop)
    except RuntimeError:
        return None


class CompanionHub:
    def __init__(self) -> None:
        self.enabled: bool = False
        self.pin: str = _generate_pin()
        self.lan_port: int = LAN_COMPANION_PORT
        self.last_error: Optional[str] = None
        self._lan_server: Any = None
        self._lan_thread: Optional[threading.Thread] = None
        self._lan_loop: Optional[asyncio.AbstractEventLoop] = None
        self._lifecycle_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._failed_pin_attempts: Dict[str, List[float]] = {}

        # Store (WebSocket, event_loop) pairs so localhost:8742 <-> LAN:8743 relays are loop-safe
        self.host_sockets: Set[Tuple[WebSocket, asyncio.AbstractEventLoop]] = set()
        self.tablet_sockets: Set[Tuple[WebSocket, asyncio.AbstractEventLoop]] = set()
        self.overlay_sockets: Set[Tuple[WebSocket, asyncio.AbstractEventLoop]] = set()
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

    def is_rate_limited(self, client_ip: str) -> bool:
        now = time.monotonic()
        with self._state_lock:
            recent = [t for t in self._failed_pin_attempts.get(client_ip, []) if now - t < _PIN_RATE_WINDOW_SEC]
            if recent:
                self._failed_pin_attempts[client_ip] = recent
            else:
                self._failed_pin_attempts.pop(client_ip, None)
            return len(recent) >= _PIN_RATE_MAX_FAILS

    def record_pin_failure(self, client_ip: str) -> None:
        now = time.monotonic()
        with self._state_lock:
            arr = [t for t in self._failed_pin_attempts.get(client_ip, []) if now - t < _PIN_RATE_WINDOW_SEC]
            arr.append(now)
            self._failed_pin_attempts[client_ip] = arr

    def clear_pin_failures(self, client_ip: str) -> None:
        with self._state_lock:
            self._failed_pin_attempts.pop(client_ip, None)

    def verify_pin(self, provided_pin: str, client_ip: str = "") -> Tuple[bool, bool]:
        """Verify PIN in constant time with per-IP rate limiting.

        Returns `(valid, rate_limited)`.
        """
        if client_ip and self.is_rate_limited(client_ip):
            return False, True
        expected = self.pin or ""
        candidate = (provided_pin or "").strip()
        ok = bool(self.enabled and expected and len(candidate) == len(expected) and secrets.compare_digest(candidate, expected))
        if ok:
            if client_ip:
                self.clear_pin_failures(client_ip)
            return True, False
        if client_ip:
            self.record_pin_failure(client_ip)
        return False, False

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
            "error": self.last_error,
        }

    def _close_lan_tablets_sync(self) -> None:
        """Close all connected tablet WebSockets so Uvicorn exits immediately without hanging."""
        for ws, loop in list(self.tablet_sockets):
            if not loop.is_closed():
                try:
                    asyncio.run_coroutine_threadsafe(ws.close(code=1001), loop)
                except Exception:
                    pass
        self.tablet_sockets.clear()

    def _stop_lan_server_locked(self) -> None:
        srv = self._lan_server
        thread = self._lan_thread
        self.enabled = False
        self._lan_server = None
        self._close_lan_tablets_sync()
        if srv is not None:
            try:
                srv.should_exit = True
            except Exception:
                pass
        if thread is not None and thread.is_alive():
            thread.join(timeout=1.5)
            if thread.is_alive() and srv is not None:
                try:
                    srv.force_exit = True
                except Exception:
                    pass
                thread.join(timeout=1.5)
        if thread is None or not thread.is_alive():
            self._lan_thread = None
            self._lan_loop = None

    def start_lan_listener(
        self,
        frontend_dist_dir: Optional[Path] = None,
        regenerate_pin: bool = False,
    ) -> Dict[str, Any]:
        with self._lifecycle_lock:
            self.last_error = None
            if regenerate_pin or not self.pin:
                self.pin = _generate_pin()
                with self._state_lock:
                    self._failed_pin_attempts.clear()

            # Already running and alive -> keep serving (with optional regenerated PIN)
            if self.enabled and self._lan_thread is not None and self._lan_thread.is_alive() and self._lan_server is not None:
                return self.status_dict()

            # Cleanly join any previously stopping server thread so port 8743 is guaranteed free
            if self._lan_thread is not None or self._lan_server is not None:
                self._stop_lan_server_locked()

            try:
                import uvicorn

                dist_dir = frontend_dist_dir if frontend_dist_dir is not None else _resolve_frontend_dist_dir()
                lan_app = create_lan_companion_app(dist_dir, self)
                config = uvicorn.Config(
                    lan_app,
                    host="0.0.0.0",
                    port=self.lan_port,
                    log_level="warning",
                    access_log=False,
                    lifespan="off",
                )
                server = uvicorn.Server(config)
                server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
                self._lan_server = server

                start_err: List[str] = []
                done_evt = threading.Event()

                def _run_srv() -> None:
                    loop = asyncio.new_event_loop()
                    asyncio.set_event_loop(loop)
                    self._lan_loop = loop
                    try:
                        loop.run_until_complete(server.serve())
                    except BaseException as exc:
                        if not isinstance(exc, SystemExit):
                            start_err.append(str(exc))
                        elif exc.code not in (None, 0):
                            start_err.append(f"Port {self.lan_port} could not be bound (exit {exc.code}).")
                    finally:
                        done_evt.set()
                        try:
                            loop.close()
                        except Exception:
                            pass

                t = threading.Thread(target=_run_srv, name="resona-lan-companion", daemon=True)
                self._lan_thread = t
                t.start()

                # Wait until Uvicorn actually binds and reports `server.started`, or fails cleanly
                deadline = time.monotonic() + 2.5
                while time.monotonic() < deadline:
                    if getattr(server, "started", False):
                        self.enabled = True
                        self.last_error = None
                        return self.status_dict()
                    if done_evt.is_set() or not t.is_alive():
                        break
                    time.sleep(0.02)

                # Failed to bind or start in time -> tear down cleanly and report real error
                err_msg = start_err[0] if start_err else f"Could not start Wi-Fi Music Stand on port {self.lan_port}."
                self._stop_lan_server_locked()
                self.last_error = err_msg
                return self.status_dict()
            except Exception as exc:
                self._stop_lan_server_locked()
                self.last_error = str(exc)
                return self.status_dict()

    def stop_lan_listener(self) -> Dict[str, Any]:
        with self._lifecycle_lock:
            self.last_error = None
            self._stop_lan_server_locked()
            return self.status_dict()


hub = CompanionHub()


class CompanionToggleRequest(BaseModel):
    enabled: bool
    regenerate_pin: bool = False


async def _handle_companion_ws(websocket: WebSocket, target_hub: CompanionHub, *, lan_only: bool) -> None:
    role = (websocket.query_params.get("role") or "tablet").strip().lower()
    pin = (websocket.query_params.get("pin") or "").strip()

    await websocket.accept()

    client_host = websocket.client.host if websocket.client else ""
    is_local = client_host in ("127.0.0.1", "::1", "localhost")

    if lan_only:
        # LAN listener strictly serves authenticated tablet clients only
        if role != "tablet":
            await websocket.send_json({"type": "auth_error", "message": "Only tablet clients are permitted on LAN port."})
            await websocket.close(code=4403)
            return
        valid, limited = target_hub.verify_pin(pin, client_host)
        if not valid:
            msg = "Too many invalid PIN attempts. Please wait a minute and try again." if limited else "Invalid PIN or Companion Mode disabled."
            await websocket.send_json({"type": "auth_error", "message": msg})
            await websocket.close(code=4429 if limited else 4401)
            return
    elif role == "tablet" and not is_local:
        valid, limited = target_hub.verify_pin(pin, client_host)
        if not valid:
            msg = "Too many invalid PIN attempts. Please wait a minute and try again." if limited else "Invalid PIN or Companion Mode disabled."
            await websocket.send_json({"type": "auth_error", "message": msg})
            await websocket.close(code=4429 if limited else 4401)
            return

    cur_loop = asyncio.get_running_loop()
    entry = (websocket, cur_loop)

    bucket: Set[Tuple[WebSocket, asyncio.AbstractEventLoop]]
    if role == "host":
        bucket = target_hub.host_sockets
    elif role == "overlay":
        bucket = target_hub.overlay_sockets
    else:
        bucket = target_hub.tablet_sockets

    bucket.add(entry)
    try:
        # Send current snapshot immediately to newly connected tablets/overlays
        if role in ("tablet", "overlay"):
            await websocket.send_json({"type": "state", "data": target_hub.latest_state})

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
                    target_hub.latest_state.update(data)
                    out_payload = json.dumps({"type": "state", "data": target_hub.latest_state})
                    peers = list(target_hub.tablet_sockets | target_hub.overlay_sockets)
                    stale: List[Tuple[WebSocket, asyncio.AbstractEventLoop]] = []
                    for peer in peers:
                        fut = _send_to_peer_entry(peer, out_payload, cur_loop)
                        if fut is None:
                            stale.append(peer)
                            continue
                        try:
                            await fut
                        except Exception:
                            stale.append(peer)
                    for s in stale:
                        target_hub.tablet_sockets.discard(s)
                        target_hub.overlay_sockets.discard(s)
            elif role == "tablet" and msg.get("type") == "command":
                # Forward remote control command (play_pause, loop_restart) to desktop host
                out_cmd = json.dumps(msg)
                stale_hosts: List[Tuple[WebSocket, asyncio.AbstractEventLoop]] = []
                for h_entry in list(target_hub.host_sockets):
                    fut = _send_to_peer_entry(h_entry, out_cmd, cur_loop)
                    if fut is None:
                        stale_hosts.append(h_entry)
                        continue
                    try:
                        await fut
                    except Exception:
                        stale_hosts.append(h_entry)
                for s in stale_hosts:
                    target_hub.host_sockets.discard(s)
    except WebSocketDisconnect:
        pass
    finally:
        bucket.discard(entry)


def _get_companion_song_response(
    song_id: str,
    target_hub: CompanionHub,
    *,
    require_pin: bool,
    pin: str,
    client_ip: str,
) -> Dict[str, Any]:
    if require_pin:
        valid, limited = target_hub.verify_pin(pin, client_ip)
        if not valid:
            raise HTTPException(
                status_code=429 if limited else 401,
                detail="Too many invalid PIN attempts." if limited else "Invalid PIN or Companion Mode disabled.",
            )
        active_id = target_hub.latest_state.get("song_id")
        if not active_id or active_id != song_id:
            raise HTTPException(status_code=403, detail="Only the currently open studio score is accessible on the music stand.")

    song = db.get_song(song_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Song not found")
    return _build_companion_song_payload(song)


def create_lan_companion_app(
    frontend_dist_dir: Optional[Path],
    target_hub: CompanionHub = hub,
) -> FastAPI:
    """Create a locked-down FastAPI app for 0.0.0.0:8743 that NEVER exposes the desktop studio API."""
    lan_app = FastAPI(
        title="Resona Music Stand",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    @lan_app.post("/api/companion/verify-pin")
    def lan_verify_pin(payload: Dict[str, str], request: Request) -> Dict[str, Any]:
        client_ip = request.client.host if request.client else ""
        pin = str(payload.get("pin", "")).strip()
        valid, limited = target_hub.verify_pin(pin, client_ip)
        if limited:
            raise HTTPException(status_code=429, detail="Too many invalid PIN attempts.")
        return {"valid": valid}

    @lan_app.get("/api/companion/song/{song_id}")
    def lan_get_companion_song(
        song_id: str,
        request: Request,
        pin_query: str = Query("", alias="pin"),
        x_companion_pin: Optional[str] = Header(None, alias="X-Companion-Pin"),
    ) -> Dict[str, Any]:
        client_ip = request.client.host if request.client else ""
        provided_pin = (x_companion_pin or pin_query or "").strip()
        return _get_companion_song_response(
            song_id,
            target_hub,
            require_pin=True,
            pin=provided_pin,
            client_ip=client_ip,
        )

    @lan_app.websocket("/ws/companion")
    async def lan_companion_ws(websocket: WebSocket) -> None:
        await _handle_companion_ws(websocket, target_hub, lan_only=True)

    if frontend_dist_dir is not None and (frontend_dist_dir / "index.html").exists():
        lan_app.mount("/", StaticFiles(directory=str(frontend_dist_dir), html=True), name="companion-frontend")
    else:
        @lan_app.get("/", response_class=HTMLResponse)
        def lan_missing_frontend() -> str:
            return (
                "<!doctype html><html><body style='font-family:sans-serif;background:#111114;color:#eceae4;padding:2rem'>"
                "<h2>Resona Music Stand assets not found</h2>"
                "<p>Please reinstall the latest Resona Studio build or run <code>pnpm build</code> in <code>frontend/</code>.</p>"
                "</body></html>"
            )

    return lan_app


@router.get("/status")
def get_companion_status() -> Dict[str, Any]:
    return hub.status_dict()


@router.post("/toggle")
def toggle_companion(payload: CompanionToggleRequest) -> Dict[str, Any]:
    if payload.enabled:
        return hub.start_lan_listener(regenerate_pin=payload.regenerate_pin)
    return hub.stop_lan_listener()


@router.post("/verify-pin")
def verify_pin(payload: Dict[str, str], request: Request) -> Dict[str, Any]:
    client_ip = request.client.host if request.client else ""
    pin = str(payload.get("pin", "")).strip()
    valid, limited = hub.verify_pin(pin, client_ip)
    if limited:
        raise HTTPException(status_code=429, detail="Too many invalid PIN attempts.")
    return {"valid": valid}


@router.get("/song/{song_id}")
def get_companion_song(
    song_id: str,
    request: Request,
    pin_query: str = Query("", alias="pin"),
    x_companion_pin: Optional[str] = Header(None, alias="X-Companion-Pin"),
) -> Dict[str, Any]:
    client_ip = request.client.host if request.client else ""
    is_local = client_ip in ("127.0.0.1", "::1", "localhost", "testclient")
    provided_pin = (x_companion_pin or pin_query or "").strip()
    return _get_companion_song_response(
        song_id,
        hub,
        require_pin=not is_local,
        pin=provided_pin,
        client_ip=client_ip,
    )


@ws_router.websocket("/ws/companion")
async def companion_ws(websocket: WebSocket) -> None:
    await _handle_companion_ws(websocket, hub, lan_only=False)

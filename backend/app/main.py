"""FastAPI entry point for Resona Studio."""

from __future__ import annotations

from contextlib import asynccontextmanager
import os
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.core.config import SOUNDFONTS_DIR
from app.core.db import init_db
from app.core.engine import get_hardware_info
from app.core.plugins import get_plugins_status, start_plugin_install
from app.features.companion.router import router as companion_router, ws_router as companion_ws_router
from app.features.export.router import router as export_router
from app.features.library.router import router as library_router
from app.features.practice.router import router as practice_router, ws_router as follow_ws_router
from app.features.transcribe.router import router as transcribe_router


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="Resona Studio API",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:8742",
        "http://127.0.0.1:8742",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)

app.include_router(transcribe_router)
app.include_router(library_router)
app.include_router(export_router)
app.include_router(practice_router)
app.include_router(follow_ws_router)
app.include_router(companion_router)
app.include_router(companion_ws_router)


@app.get("/api/system")
def system_info():
    return get_hardware_info()


@app.get("/api/plugins")
def list_plugins():
    return get_plugins_status()


@app.post("/api/plugins/{plugin_id}/install")
def install_plugin(plugin_id: str):
    res = start_plugin_install(plugin_id)
    if res.get("status") == "error" and "Unknown" in str(res.get("message", "")):
        raise HTTPException(status_code=404, detail=res["message"])
    return res


@app.get("/api/soundfonts/default.sf3")
def get_default_soundfont():
    sf = SOUNDFONTS_DIR / "MuseScore_General.sf3"
    if not sf.exists():
        raise HTTPException(status_code=404, detail="Default soundfont not cached locally yet")
    return FileResponse(
        path=sf,
        media_type="application/octet-stream",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/soundfonts/piano.sf3")
def get_piano_soundfont():
    for name in ("SalamanderGrandPiano.sf3", "SalamanderGrandPiano.sf2"):
        sf = SOUNDFONTS_DIR / name
        if sf.exists():
            return FileResponse(
                path=sf,
                media_type="application/octet-stream",
                headers={"Cache-Control": "public, max-age=86400"},
            )
    raise HTTPException(status_code=404, detail="Dedicated concert grand soundfont not cached locally yet")


def get_frontend_dist_dir() -> Optional[Path]:
    """Locate the built React frontend bundle across dev workspaces and packaged Tauri installers."""
    env_dir = os.environ.get("RESONA_STUDIO_FRONTEND_DIR", "").strip()
    candidates = []
    if env_dir:
        candidates.append(Path(env_dir))
    resolved = Path(__file__).resolve()
    # Repo layout: resona-studio/backend/app/main.py -> parents[2] = resona-studio
    # Installed Tauri layout: <res>/backend/app/main.py -> parents[2] = <res>
    if len(resolved.parents) >= 3:
        candidates.append(resolved.parents[2] / "frontend" / "dist")
    if len(resolved.parents) >= 2:
        candidates.append(resolved.parents[1] / "frontend" / "dist")
    for cand in candidates:
        if (cand / "index.html").exists():
            return cand
    return None


# Serve built React frontend automatically in single-server production mode (OBS overlay & local browser)
_dist_dir = get_frontend_dist_dir()
if _dist_dir is not None:
    app.mount("/", StaticFiles(directory=str(_dist_dir), html=True), name="frontend")

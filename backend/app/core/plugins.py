"""Optional Local AI Add-On & System Dependency Manager for Resona Studio.

Designed for casual pianists:
- Auto-resolves FFmpeg (system PATH -> bundled `imageio-ffmpeg` -> friendly download guide).
- Reports human-readable status for optional local add-ons without raw tracebacks.
- Supports 1-click background installation of optional add-ons into the local Python environment.
"""

from __future__ import annotations

import importlib
import importlib.metadata
import importlib.util
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.core.config import DATA_DIR, MODELS_DIR, SOUNDFONTS_DIR, ensure_data_dirs, find_default_checkpoint
from app.features.transcribe.omr_scanner import (
    clear_homr_cache,
    find_uv_exe,
    find_uvx_exe,
    find_working_homr_exe,
    get_homr_package_spec,
    homr_tool_dir,
    homr_venv_dir,
)

_install_lock = threading.Lock()
_install_jobs: Dict[str, Dict[str, Any]] = {}


def _has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def resolve_ffmpeg_exe() -> Optional[str]:
    """Find a working FFmpeg binary: system PATH first, then `imageio-ffmpeg` bundled binary."""
    sys_ff = shutil.which("ffmpeg")
    if sys_ff:
        return sys_ff
    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return str(exe)
    except Exception:
        pass
    return None


def ensure_ffmpeg_on_path() -> Optional[str]:
    """Ensure a literal `ffmpeg` / `ffmpeg.exe` binary is discoverable on `PATH`.

    `imageio-ffmpeg` ships versioned filenames (e.g. `ffmpeg-win-x86_64-v7.1.exe`), so merely
    putting its parent directory on `PATH` fails for libraries like `audio-separator` and
    `audioread` that invoke `subprocess.check_output(["ffmpeg", ...])`. When needed, this
    creates a hardlink/copy shim named `ffmpeg(.exe)` inside `~/.resona-studio/bin/` and
    prepends that directory to `PATH`.
    """
    ffmpeg_exe = resolve_ffmpeg_exe()
    if not ffmpeg_exe:
        return None

    src = Path(ffmpeg_exe)
    bin_name = "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"

    if src.name.lower() == bin_name:
        ff_dir = str(src.parent)
        cur_path = os.environ.get("PATH", "")
        if ff_dir not in cur_path.split(os.pathsep):
            os.environ["PATH"] = ff_dir + os.pathsep + cur_path if cur_path else ff_dir
        return str(src)

    bin_dir = DATA_DIR / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    shim = bin_dir / bin_name

    src_size = src.stat().st_size
    if (not shim.exists()) or shim.stat().st_size != src_size:
        tmp = bin_dir / f".{bin_name}.tmp"
        tmp.unlink(missing_ok=True)
        try:
            os.link(src, tmp)
        except OSError:
            shutil.copy2(src, tmp)
        if sys.platform != "win32":
            os.chmod(tmp, 0o755)
        tmp.replace(shim)

    bin_dir_str = str(bin_dir)
    cur_path = os.environ.get("PATH", "")
    parts = [p for p in cur_path.split(os.pathsep) if p]
    if bin_dir_str not in parts:
        os.environ["PATH"] = bin_dir_str + (os.pathsep + cur_path if cur_path else "")
    return str(shim)


def ffmpeg_friendly_message() -> str:
    return (
        "FFmpeg is needed to decode web/compressed audio formats. "
        "Click 'Install' on YouTube / URL Import in the AI tab (which bundles FFmpeg automatically via imageio-ffmpeg), "
        "or install FFmpeg from https://ffmpeg.org/download.html."
    )


def has_homr_cli() -> bool:
    """Detect whether a working external `homr` CLI (with `onnxruntime`) is available."""
    return find_working_homr_exe() is not None


def find_ytdlp_js_runtimes() -> Dict[str, Dict[str, str]]:
    """Locate available JS runtimes for yt-dlp YouTube challenge solving (Deno -> Node -> QuickJS -> Bun)."""
    runtimes: Dict[str, Dict[str, str]] = {}

    deno_name = "deno.exe" if sys.platform == "win32" else "deno"
    local_deno = DATA_DIR / "bin" / deno_name
    if local_deno.exists():
        runtimes["deno"] = {"path": str(local_deno)}
    else:
        sys_deno = shutil.which("deno")
        if sys_deno:
            runtimes["deno"] = {"path": sys_deno}

    sys_node = shutil.which("node")
    if sys_node:
        runtimes["node"] = {"path": sys_node}

    for qjs_bin in ("qjs", "quickjs"):
        found_qjs = shutil.which(qjs_bin)
        if found_qjs:
            runtimes["quickjs"] = {"path": found_qjs}
            break

    sys_bun = shutil.which("bun")
    if sys_bun:
        runtimes["bun"] = {"path": sys_bun}

    return runtimes


def _deno_download_url() -> Optional[str]:
    mach = platform.machine().lower()
    is_arm64 = mach in ("arm64", "aarch64")
    if sys.platform == "win32":
        target = "aarch64-pc-windows-msvc" if is_arm64 else "x86_64-pc-windows-msvc"
    elif sys.platform == "darwin":
        target = "aarch64-apple-darwin" if is_arm64 else "x86_64-apple-darwin"
    elif sys.platform.startswith("linux"):
        target = "aarch64-unknown-linux-gnu" if is_arm64 else "x86_64-unknown-linux-gnu"
    else:
        return None
    return f"https://github.com/denoland/deno/releases/latest/download/deno-{target}.zip"


def ensure_deno_runtime_for_ytdlp(on_msg: Any = None) -> Optional[Path]:
    """Reuse an existing JS runtime if present, else download standalone `deno` into `~/.resona-studio/bin/`."""
    existing = find_ytdlp_js_runtimes()
    if existing:
        first_path = next(iter(existing.values())).get("path")
        return Path(first_path) if first_path else None

    dl_url = _deno_download_url()
    if not dl_url:
        return None

    bin_dir = DATA_DIR / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    deno_name = "deno.exe" if sys.platform == "win32" else "deno"
    dest = bin_dir / deno_name
    zip_tmp = bin_dir / "deno.zip.part"

    ok, _msg = _download_file_atomic([dl_url], zip_tmp, "Deno JS runtime for YouTube", on_msg)
    if not ok:
        return None

    try:
        if on_msg:
            on_msg("Extracting Deno JS runtime...")
        with zipfile.ZipFile(zip_tmp, "r") as zf:
            member = next((n for n in zf.namelist() if Path(n).name.lower() == deno_name), None)
            if not member:
                return None
            part_bin = bin_dir / f".{deno_name}.tmp"
            with zf.open(member) as src, part_bin.open("wb") as out:
                shutil.copyfileobj(src, out, length=1024 * 1024)
            if sys.platform != "win32":
                os.chmod(part_bin, 0o755)
            part_bin.replace(dest)
        return dest if dest.exists() else None
    except Exception:
        return None
    finally:
        zip_tmp.unlink(missing_ok=True)


def get_plugins_status() -> List[Dict[str, Any]]:
    """Return human-friendly status cards for all core and optional Resona Studio engines."""
    ensure_data_dirs()
    ffmpeg_exe = resolve_ffmpeg_exe()
    has_resona = _has_module("resona_amt")
    has_ckpt = find_default_checkpoint() is not None
    has_pm2s_hand = (MODELS_DIR / "pm2s-hand.onnx").exists()
    has_pm2s_beat = (MODELS_DIR / "pm2s-beat.onnx").exists()
    has_beat_this = _has_module("beat_this")
    has_yt_dlp = _has_module("yt_dlp")
    has_yt_dlp_ejs = _has_module("yt_dlp_ejs")
    js_runtimes = find_ytdlp_js_runtimes()
    has_js_runtime = bool(js_runtimes)
    has_audio_sep = _has_module("audio_separator") and _has_module("audioread")
    has_pypdfium2 = _has_module("pypdfium2")
    has_homr = has_homr_cli()
    has_uvx = (find_uvx_exe() is not None) or (find_uv_exe() is not None)
    has_matchmaker = _has_module("matchmaker")
    has_salamander_sf = (SOUNDFONTS_DIR / "SalamanderGrandPiano.sf3").exists() or (
        SOUNDFONTS_DIR / "SalamanderGrandPiano.sf2"
    ).exists()
    has_gm_sf = (SOUNDFONTS_DIR / "MuseScore_General.sf3").exists()
    has_all_sfs = has_salamander_sf and has_gm_sf

    amd_hint = _amd_setup_hint()
    amd_manual_hint = _amd_manual_hint()

    with _install_lock:
        jobs_snap = {k: dict(v) for k, v in _install_jobs.items()}

    def _attach_job(item: Dict[str, Any]) -> Dict[str, Any]:
        job = jobs_snap.get(item["id"])
        if job:
            item["install_status"] = job.get("status")
            item["install_message"] = job.get("message")
        else:
            item["install_status"] = None
            item["install_message"] = None
        return item

    plugins: List[Dict[str, Any]] = [
        {
            "id": "resona_amt",
            "name": "Resona-AMT V1.0",
            "category": "Core",
            "description": "Solo-piano Audio-to-MIDI transcription with 3-pedal & velocity modeling.",
            "status": "ready" if has_resona else "not_installed",
            "size_label": "39 MB + PyTorch",
            "can_install": (not has_resona) or amd_hint is not None,
            "detail": amd_hint
            or amd_manual_hint
            or (
                "Local weights ready"
                if (has_resona and has_ckpt)
                else (
                    "Installed — weights download from Hugging Face on first transcription"
                    if has_resona
                    else "Click Install to add Resona-AMT V1.0 + PyTorch (auto-detects NVIDIA GPU, AMD GPU on Linux, or CPU)"
                )
            ),
            "help_url": "https://github.com/MorsusDev/resona-amt",
            "setup_guide_url": _AMD_GUIDE_URL if amd_manual_hint else None,
        },
        {
            "id": "piano_soundfonts",
            "name": "Offline Concert Grand SoundFonts",
            "category": "Audio",
            "description": "Yamaha C5 Salamander Grand (16 velocity layers) + MuseScore studio bank for 100% offline playback.",
            "status": "ready" if has_all_sfs else ("optional" if (has_salamander_sf or has_gm_sf) else "not_installed"),
            "size_label": "~142 MB",
            "can_install": not has_all_sfs,
            "detail": (
                "Salamander C5 Grand + Studio GM banks cached locally"
                if has_all_sfs
                else (
                    "Studio GM bank ready — click Install to add Salamander C5 Concert Grand"
                    if has_gm_sf
                    else (
                        "Salamander C5 ready — click Install to add Electric Piano & Harpsichord bank"
                        if has_salamander_sf
                        else "Optional offline banks (streams online SplendidGrandPiano fallback until installed)"
                    )
                )
            ),
            "help_url": "https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html",
        },
        {
            "id": "pm2s_hands",
            "name": "Neural Hand & Beat Split",
            "category": "Core",
            "description": "Assigns realistic Left/Right hands and MIDI beats using PM2S ONNX models.",
            "status": "ready" if (has_pm2s_hand and has_pm2s_beat) else "optional",
            "size_label": "~59 MB",
            "can_install": not (has_pm2s_hand and has_pm2s_beat),
            "detail": "Hands + MIDI Beat models cached" if (has_pm2s_hand and has_pm2s_beat) else "Downloads compact ONNX weights automatically",
            "help_url": None,
        },
        {
            "id": "beat_this",
            "name": "Rubato Beat-Tracking",
            "category": "Engraving",
            "description": "Tracks expressive rubato tempo changes so sheet music barlines stay locked to the pianist.",
            "status": "ready" if has_beat_this else "not_installed",
            "size_label": "~78 MB",
            "can_install": not has_beat_this,
            "detail": "CPJKU Beat This! ready (MIT)" if has_beat_this else "Install to enable variable-tempo rubato sheet music",
            "help_url": "https://github.com/CPJKU/beat_this",
        },
        {
            "id": "url_import",
            "name": "YouTube & Web Link Import",
            "category": "Input",
            "description": "Paste a YouTube or SoundCloud link to fetch audio and transcribe it in one click.",
            "status": "ready" if (has_yt_dlp and ffmpeg_exe) else ("needs_ffmpeg" if has_yt_dlp else "not_installed"),
            "size_label": "~45 MB",
            "can_install": not (has_yt_dlp and ffmpeg_exe and has_yt_dlp_ejs and has_js_runtime),
            "detail": (
                f"yt-dlp + FFmpeg + {', '.join(js_runtimes.keys())} ready"
                if (has_yt_dlp and ffmpeg_exe and has_yt_dlp_ejs and has_js_runtime)
                else (
                    "yt-dlp + FFmpeg ready (click Install to add YouTube JS challenge solver for better reliability)"
                    if (has_yt_dlp and ffmpeg_exe)
                    else (
                        "yt-dlp installed, but FFmpeg is missing - click Install to bundle FFmpeg automatically"
                        if has_yt_dlp
                        else "Install yt-dlp[default] + bundled FFmpeg & JS runtime for 1-click link import"
                    )
                )
            ),
            "help_url": "https://ffmpeg.org/download.html",
        },
        {
            "id": "stem_separator",
            "name": "Full-Mix Piano Isolation",
            "category": "AI Audio",
            "description": "Separates piano out of pop, anime, or orchestral songs with vocals and drums before transcribing.",
            "status": "ready" if (has_audio_sep and ffmpeg_exe) else "not_installed",
            "size_label": "~350 MB",
            "can_install": not (has_audio_sep and ffmpeg_exe),
            "detail": "audio-separator ready (BS-RoFormer-SW & HTDemucs 6s)" if has_audio_sep else "Optional add-on for non-solo full-band recordings",
            "help_url": "https://github.com/nomadkaraoke/python-audio-separator",
        },
        {
            "id": "omr_scanner",
            "name": "PDF & Photo Sheet Scanner",
            "category": "Input",
            "description": "Converts sheet music PDFs and photos into playable interactive Grand Staff scores.",
            "status": "ready" if (has_pypdfium2 and (has_homr or has_uvx)) else "not_installed",
            "size_label": "~220 MB",
            "can_install": not (has_pypdfium2 and has_homr),
            "detail": (
                "homr OMR + PDF rasterizer ready"
                if (has_pypdfium2 and has_homr)
                else (
                    "PDF rasterizer + uvx homr[cpu] ready (click Install to cache homr locally)"
                    if (has_pypdfium2 and has_uvx)
                    else "Install pypdfium2 + isolated homr[cpu] scanner plugin"
                )
            ),
            "help_url": "https://github.com/liebharc/homr",
        },
        {
            "id": "score_follower",
            "name": "Hands-Free Score Following",
            "category": "Practice",
            "description": "Listens to your USB MIDI keyboard or acoustic piano mic and turns pages at your rubato speed.",
            "status": "ready",
            "size_label": "Built-in",
            "can_install": False,
            "detail": "MIDI + Acoustic CQT-Chroma OLTW ready" + (" (pymatchmaker active)" if has_matchmaker else " (built-in engine)"),
            "help_url": None,
        },
    ]
    return [_attach_job(p) for p in plugins]


def _find_nvidia_smi() -> Optional[str]:
    found = shutil.which("nvidia-smi")
    if found:
        return found
    if sys.platform == "win32":
        for cand in (
            Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "nvidia-smi.exe",
            Path(r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"),
        ):
            if cand.exists():
                return str(cand)
    return None


def _has_nvidia_gpu() -> bool:
    # 1. Query the OS NVIDIA CUDA driver directly via ctypes (works on 100% of Windows DCH drivers
    #    even when `nvidia-smi.exe` is missing from PATH and System32, and on Linux via libcuda.so.1)
    try:
        import ctypes

        lib = None
        if sys.platform == "win32":
            lib = ctypes.WinDLL("nvcuda.dll")
        elif sys.platform.startswith("linux"):
            lib = ctypes.CDLL("libcuda.so.1")
        if lib is not None and lib.cuInit(0) == 0:
            cnt = ctypes.c_int(0)
            if lib.cuDeviceGetCount(ctypes.byref(cnt)) == 0 and cnt.value > 0:
                return True
    except Exception:
        pass

    # 2. Fallback to nvidia-smi CLI
    nvsmi = _find_nvidia_smi()
    if nvsmi:
        kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "timeout": 10}
        if sys.platform == "win32":
            kwargs["creationflags"] = 0x08000000
        try:
            proc = subprocess.run([nvsmi, "-L"], **kwargs)
            if proc.returncode == 0 and "GPU" in (proc.stdout or ""):
                return True
        except Exception:
            pass

    # 3. Last-resort Windows Display Adapter check (PowerShell CIM)
    if sys.platform == "win32":
        try:
            proc = subprocess.run(
                ["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"],
                capture_output=True,
                text=True,
                timeout=8,
                creationflags=0x08000000,
            )
            if proc.returncode == 0 and "nvidia" in (proc.stdout or "").lower():
                return True
        except Exception:
            pass
    return False


def _torch_has_cuda() -> bool:
    """Check in a quick subprocess whether the active venv's PyTorch build has CUDA enabled."""
    if not _has_module("torch"):
        return False
    kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "timeout": 20}
    if sys.platform == "win32":
        kwargs["creationflags"] = 0x08000000
    try:
        proc = subprocess.run(
            [sys.executable, "-c", "import torch; print('1' if torch.cuda.is_available() else '0')"],
            **kwargs,
        )
        return proc.returncode == 0 and (proc.stdout or "").strip().endswith("1")
    except Exception:
        return False


# First `resona-amt` release with chunked attention, which keeps ROCm APUs from running out of memory
_AMD_MIN_AMT_VERSION = (1, 0, 1)
# AMD's own index (https://rocm.docs.amd.com/projects/ai-ecosystem). PyTorch's ROCm wheels have no kernels
# for some GPUs (gfx1152, gfx1153); AMD's `device-gfx...` extras add exactly the ones a GPU needs.
_ROCM_INDEX_URL = "https://stable.repo.amd.com/rocm/whl-next/"
_ROCM_BUILD = "rocm10.2.0"
# Versions have to match each other. Confirmed on a Radeon 860M in issue #9.
_ROCM_TORCH_VERSION = "2.14.0"
_ROCM_TORCHVISION_VERSION = "0.29.0"
_ROCM_TORCHAUDIO_VERSION = "2.11.0.3"
# uv 0.14+ rejects AMD's published `rocm-sdk-core` wheels because of their `amdclang++` command
# (https://github.com/ROCm/TheRock/issues/10863), so ROCm installs run through this uv release
_ROCM_UV_VERSION = "0.13.17"
# RX 6600 series (confirmed on an RX 6600 in issue #9) / RX 7000 / RX 9000 / Ryzen AI
_ROCM_AUTO_TARGETS = (
    "gfx1032",
    "gfx1100", "gfx1101", "gfx1102", "gfx1103",
    "gfx1150", "gfx1151", "gfx1152", "gfx1153",
    "gfx1200", "gfx1201",
)
# RX 6700 / 6800 / 6900 series: AMD publishes packages, but nobody has confirmed them with the app yet,
# so the app points to the manual command in the README instead of downloading 1.9 GB on its own
_ROCM_MANUAL_TARGETS = ("gfx1030", "gfx1031")
_AMD_GUIDE_URL = "https://github.com/MorsusDev/resona-studio/blob/main/README.md#amd-gpus-linux-experimental"


def detect_amd_gfx_targets(
    kfd_nodes: Path = Path("/sys/class/kfd/kfd/topology/nodes"),
    supported: tuple[str, ...] = _ROCM_AUTO_TARGETS,
) -> List[str]:
    """ROCm targets (e.g. `gfx1152`) of installed AMD GPUs, by default those 1-click ROCm setup supports.

    Reads the Linux `amdgpu` driver's topology directly, so no ROCm install or `rocminfo` is needed.
    """
    if not sys.platform.startswith("linux"):
        return []
    found: List[str] = []
    try:
        for props in sorted(kfd_nodes.glob("*/properties")):
            for line in props.read_text(encoding="utf-8", errors="ignore").splitlines():
                key, _, raw = line.partition(" ")
                if key != "gfx_target_version" or not raw.strip().isdigit():
                    continue
                ver = int(raw)  # major * 10000 + minor * 100 + stepping; 0 for CPU nodes
                target = f"gfx{ver // 10000}{ver // 100 % 100:x}{ver % 100:x}"
                if target in supported and target not in found:
                    found.append(target)
    except OSError:
        return found
    return found


def _can_access_amd_driver(kfd: Path = Path("/dev/kfd")) -> bool:
    return os.access(kfd, os.R_OK | os.W_OK)


def _rocm_failure_marker() -> Path:
    return DATA_DIR / "rocm_setup_failed.json"


def _rocm_setup_failed(targets: List[str]) -> bool:
    try:
        data = json.loads(_rocm_failure_marker().read_text(encoding="utf-8"))
        return data.get("targets") == targets and data.get("build") == _ROCM_BUILD
    except (OSError, ValueError, AttributeError):
        return False


def _torch_gpu_smoke_test() -> tuple[bool, str]:
    """Run real GPU work in a subprocess, since an unsupported AMD GPU can crash the interpreter."""
    code = (
        "import torch, torch.nn.functional as F\n"
        "assert torch.cuda.is_available(), 'PyTorch cannot see the GPU'\n"
        "x = torch.randn(2, 4, 64, 32, device='cuda')\n"
        "y = F.scaled_dot_product_attention(x, x, x)\n"
        "z = F.conv2d(y, torch.randn(4, 4, 3, 3, device='cuda'))\n"
        "assert torch.isfinite(torch.fft.rfft(z.float())).all().item(), 'GPU returned invalid results'\n"
    )
    kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "timeout": 180}
    if sys.platform == "win32":
        kwargs["creationflags"] = 0x08000000
    try:
        proc = subprocess.run([sys.executable, "-c", code], **kwargs)
    except (OSError, subprocess.SubprocessError) as exc:
        return False, str(exc)
    if proc.returncode == 0:
        return True, "GPU test passed."
    lines = [line.strip() for line in (proc.stderr or "").splitlines() if line.strip()]
    # HIP errors end with generic hint lines, so prefer the line that names the exception
    errors = [line for line in lines if re.match(r"[\w.]+(Error|Exception)\b", line)]
    found = errors or lines
    return False, found[-1] if found else f"GPU test exited with code {proc.returncode}"


def _install_rocm_torch(targets: List[str], *, replace: bool, on_msg: Any) -> tuple[bool, str]:
    """Install PyTorch for ROCm and prove it works, otherwise fall back to CPU PyTorch."""
    label = ", ".join(targets)
    if not _can_access_amd_driver():
        msg = (
            "Using CPU: this user cannot access the AMD GPU driver. "
            "Run: sudo usermod -aG render,video $USER, then log out, log back in and click Install."
        )
        if replace:
            return True, msg
        ok, err = _install_packages(["torch"], extra_args=["--index-url", "https://download.pytorch.org/whl/cpu"])
        return ok, msg if ok else err
    companions = [name for name in ("torchvision", "torchaudio") if _has_module(name)]
    if not _is_rocm_torch_installed():
        _remove_rocm_packages()  # left behind by an earlier failed setup

    extras = ",".join(f"device-{t}" for t in targets)
    on_msg(f"Installing PyTorch for AMD GPUs ({label}, about 1.9 GB)...")
    # No `--force-reinstall`: the exact versions already replace CPU PyTorch, and forcing would also
    # swap shared packages such as numpy for the versions on AMD's index
    installed, last_err = _install_packages(
        [
            f"torch[{extras}]=={_ROCM_TORCH_VERSION}+{_ROCM_BUILD}",
            f"torchvision[{extras}]=={_ROCM_TORCHVISION_VERSION}+{_ROCM_BUILD}",
            f"torchaudio=={_ROCM_TORCHAUDIO_VERSION}+{_ROCM_BUILD}",
        ],
        extra_args=["--index-url", _ROCM_INDEX_URL],
        timeout=3600,
        uv_version=_ROCM_UV_VERSION,
    )
    if installed:
        on_msg(f"Testing your AMD GPU ({label})...")
        ok, last_err = _torch_gpu_smoke_test()
        if ok:
            _rocm_failure_marker().unlink(missing_ok=True)
            return True, "PyTorch for AMD GPUs ready."
        # Only a failed GPU test is remembered; a failed download should be retried next time
        _rocm_failure_marker().write_text(
            json.dumps({"targets": targets, "build": _ROCM_BUILD, "error": last_err}), encoding="utf-8"
        )

    on_msg("AMD GPU setup did not work, installing CPU PyTorch...")
    _remove_rocm_packages()
    # torchvision / torchaudio only work with the PyTorch they were built for, so put them back too
    ok, msg = _install_packages(
        ["torch", *companions], extra_args=["--index-url", "https://download.pytorch.org/whl/cpu"]
    )
    return ok, (f"Using CPU. AMD GPU setup failed: {last_err}" if ok else msg)


def _remove_rocm_packages() -> None:
    """Uninstall ROCm builds (PyTorch included) and their support packages. Best effort."""
    found = set()
    for dist in importlib.metadata.distributions():
        name = (dist.metadata["Name"] or "").lower().replace("_", "-")
        is_support = name in ("rocm", "rocm-bootstrap", "triton-rocm") or name.startswith("rocm-sdk-")
        if name and (is_support or "rocm" in (dist.metadata["Version"] or "")):
            found.add(name)
    if not found:
        return
    uv_exe = _find_uv()
    if uv_exe:
        cmd = [uv_exe, "pip", "uninstall", "--python", sys.executable, *sorted(found)]
    else:
        cmd = [sys.executable, "-m", "pip", "uninstall", "-y", *sorted(found)]
    try:
        subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    except (OSError, subprocess.SubprocessError):
        pass
    importlib.invalidate_caches()


def _amt_version() -> tuple[int, ...]:
    try:
        # The version is briefly None while the package is being replaced
        parts = (importlib.metadata.version("resona-amt") or "").split(".")[:3]
        return tuple(int(p) for p in parts)
    except (importlib.metadata.PackageNotFoundError, ValueError):
        return ()


def _amd_setup_hint() -> Optional[str]:
    """Explain what clicking Install would improve on an AMD Linux system, or None if nothing would."""
    targets = detect_amd_gfx_targets()
    if not targets or not _has_module("resona_amt"):
        return None
    if _is_rocm_torch_installed():
        if _amt_version() < _AMD_MIN_AMT_VERSION:
            return "Update available: lower GPU memory use on AMD. Click Install to update."
        return None
    if _has_nvidia_gpu():
        return None
    if _rocm_setup_failed(targets):
        return "Running on CPU: the AMD GPU test failed on this system. Click Install to try again."
    return f"AMD GPU found ({', '.join(targets)}). Click Install to add GPU acceleration (about 1.9 GB)."


def _amd_manual_hint() -> Optional[str]:
    """Say that an AMD GPU needs the manual README steps, or None if it does not."""
    if not _has_module("resona_amt") or _is_rocm_torch_installed() or _has_nvidia_gpu():
        return None
    if detect_amd_gfx_targets():
        return None
    targets = detect_amd_gfx_targets(supported=_ROCM_MANUAL_TARGETS)
    if not targets:
        return None
    return f"Running on CPU. Your AMD GPU ({', '.join(targets)}) needs a manual setup step."


def _is_rocm_torch_installed() -> bool:
    """Check installed package metadata, without importing torch into the server process."""
    if not _has_module("torch"):
        return False
    try:
        # The version is briefly None while PyTorch is being replaced
        return "rocm" in (importlib.metadata.version("torch") or "")
    except importlib.metadata.PackageNotFoundError:
        return False


def _find_uv() -> Optional[str]:
    return find_uv_exe()


def _install_isolated_homr(on_msg: Any = None) -> tuple[bool, str]:
    """Install `homr[cpu]` (or `RESONA_HOMR_EXTRA=cuda`) in an isolated tool environment.

    Keeps AGPL-3.0 `homr` and its pinned `onnxruntime` / `numpy>=2.4` dependencies completely
    separate from `~/.resona-studio/venv` so it never conflicts with Studio's `onnxruntime`
    or `torch` packages.
    """
    ensure_data_dirs()
    homr_spec = get_homr_package_spec()
    bin_dir = DATA_DIR / "bin"
    tools_dir = homr_tool_dir()
    bin_dir.mkdir(parents=True, exist_ok=True)
    tools_dir.mkdir(parents=True, exist_ok=True)

    kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "timeout": 900}
    if sys.platform == "win32":
        kwargs["creationflags"] = 0x08000000

    uv_exe = _find_uv()
    if uv_exe:
        env = dict(os.environ)
        env["UV_TOOL_DIR"] = str(tools_dir)
        env["UV_TOOL_BIN_DIR"] = str(bin_dir)
        env["UV_PYTHON_DOWNLOADS"] = "automatic"
        if on_msg:
            on_msg(f"Installing isolated {homr_spec} OMR engine...")
        proc = subprocess.run(
            [uv_exe, "tool", "install", "--python", "3.12", "--force", homr_spec],
            env=env,
            **kwargs,
        )
        if proc.returncode != 0:
            proc = subprocess.run(
                [uv_exe, "tool", "install", "--force", homr_spec],
                env=env,
                **kwargs,
            )
        clear_homr_cache()
        if proc.returncode == 0 and has_homr_cli():
            return True, f"PDF rasterizer & isolated {homr_spec} scanner ready."
        err = (proc.stderr or proc.stdout or f"Failed to install {homr_spec}").strip().splitlines()
        return False, err[-1] if err else f"Failed to install {homr_spec}."

    # Fallback when `uv` is unavailable: dedicated stdlib venv under `~/.resona-studio/tools/homr-venv`
    venv_dir = homr_venv_dir()
    if on_msg:
        on_msg(f"Creating isolated environment for {homr_spec}...")
    mk = subprocess.run([sys.executable, "-m", "venv", str(venv_dir)], **kwargs)
    if mk.returncode != 0:
        err = (mk.stderr or mk.stdout or "Failed to create isolated homr venv").strip().splitlines()
        return False, err[-1] if err else "Failed to create isolated homr venv."

    scripts = "Scripts" if sys.platform == "win32" else "bin"
    py_name = "python.exe" if sys.platform == "win32" else "python"
    venv_py = venv_dir / scripts / py_name
    if on_msg:
        on_msg(f"Installing {homr_spec} into isolated environment...")
    inst = subprocess.run([str(venv_py), "-m", "pip", "install", "--upgrade", homr_spec], **kwargs)
    clear_homr_cache()
    if inst.returncode == 0 and has_homr_cli():
        return True, f"PDF rasterizer & isolated {homr_spec} scanner ready."
    err = (inst.stderr or inst.stdout or f"Failed to install {homr_spec}").strip().splitlines()
    return False, err[-1] if err else f"Failed to install {homr_spec}."


def _install_packages(
    packages: List[str],
    extra_args: Optional[List[str]] = None,
    timeout: int = 900,
    uv_version: Optional[str] = None,
) -> tuple[bool, str]:
    uv_exe = _find_uv()
    extra = extra_args or []
    if uv_exe:
        # `uv tool run uv@X` fetches and runs that exact uv release without touching the installed one
        pinned = ["tool", "run", "--python", sys.executable, f"uv@{uv_version}"] if uv_version else []
        cmd = [uv_exe, *pinned, "pip", "install", "--python", sys.executable, *extra, *packages]
    else:
        cmd = [sys.executable, "-m", "pip", "install", *extra, *packages]
    kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "timeout": timeout}
    if sys.platform == "win32":
        kwargs["creationflags"] = 0x08000000
    proc = subprocess.run(cmd, **kwargs)
    importlib.invalidate_caches()
    if proc.returncode == 0:
        return True, "Installed successfully."
    err = (proc.stderr or proc.stdout or "Installation failed").strip().splitlines()
    return False, err[-1] if err else "Installation failed."


def _download_file_atomic(urls: List[str], dest: Path, label: str, on_msg: Any = None) -> tuple[bool, str]:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    last_err = "Download failed"
    for url in urls:
        try:
            if on_msg:
                on_msg(f"Downloading {label}...")
            req = urllib.request.Request(url, headers={"User-Agent": "ResonaStudio/1.0"})
            with urllib.request.urlopen(req, timeout=180) as resp, tmp.open("wb") as out:
                total = int(resp.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    done += len(chunk)
                    if total > 0 and on_msg:
                        pct = min(99, int((done * 100) / total))
                        on_msg(f"Downloading {label}... {pct}%")
            if tmp.exists() and tmp.stat().st_size > 100_000:
                tmp.replace(dest)
                return True, f"{label} downloaded."
            tmp.unlink(missing_ok=True)
        except Exception as exc:
            tmp.unlink(missing_ok=True)
            last_err = str(exc)
    return False, f"Could not download {label}: {last_err}"


def _download_freepats_salamander_sf2(dest_sf2: Path, on_msg: Any = None) -> tuple[bool, str]:
    """Fallback public mirror: downloads official FreePats Salamander Grand Piano V3 (.tar.xz)
    and extracts its .sf2 directly to `dest_sf2` using Python stdlib tarfile/lzma."""
    url = "https://freepats.zenvoid.org/Piano/SalamanderGrandPiano/SalamanderGrandPiano-SF2-V3+20200602.tar.xz"
    archive_tmp = dest_sf2.with_suffix(".tar.xz.part")
    ok, msg = _download_file_atomic([url], archive_tmp, "Salamander C5 Concert Grand (FreePats SF2)", on_msg)
    if not ok:
        return False, msg
    try:
        if on_msg:
            on_msg("Extracting Salamander C5 Concert Grand...")
        with tarfile.open(archive_tmp, mode="r:xz") as tf:
            sf2_member = next((m for m in tf.getmembers() if m.isfile() and m.name.lower().endswith(".sf2")), None)
            if sf2_member is None:
                return False, "No .sf2 file found inside Salamander archive."
            src = tf.extractfile(sf2_member)
            if src is None:
                return False, "Could not read .sf2 from Salamander archive."
            part_sf2 = dest_sf2.with_suffix(".sf2.part")
            with part_sf2.open("wb") as out:
                shutil.copyfileobj(src, out, length=1024 * 1024)
            part_sf2.replace(dest_sf2)
        return True, "Salamander C5 Concert Grand ready."
    except Exception as exc:
        return False, f"Could not extract Salamander archive: {exc}"
    finally:
        archive_tmp.unlink(missing_ok=True)


def start_plugin_install(plugin_id: str) -> Dict[str, Any]:
    """Install an optional local add-on in the background with safe status reporting."""
    valid_ids = {"resona_amt", "piano_soundfonts", "pm2s_hands", "beat_this", "url_import", "stem_separator", "omr_scanner"}
    if plugin_id not in valid_ids:
        return {"plugin_id": plugin_id, "status": "error", "message": f"Unknown installable add-on: {plugin_id}"}

    with _install_lock:
        cur = _install_jobs.get(plugin_id)
        if cur and cur.get("status") == "installing":
            return dict(cur)
        _install_jobs[plugin_id] = {
            "plugin_id": plugin_id,
            "status": "installing",
            "message": "Installing add-on in background...",
        }

    def _worker() -> None:
        def _set_msg(m: str) -> None:
            with _install_lock:
                _install_jobs[plugin_id] = {
                    "plugin_id": plugin_id,
                    "status": "installing",
                    "message": m,
                }

        try:
            if plugin_id == "resona_amt":
                ensure_data_dirs()
                ok = True
                msg = "Resona-AMT V1.0 ready."
                has_nv = _has_nvidia_gpu()
                has_torch = _has_module("torch")
                needs_cuda_upgrade = has_nv and has_torch and not _torch_has_cuda()
                amd_targets = [] if has_nv else detect_amd_gfx_targets()
                amt_was_installed = _has_module("resona_amt")
                needs_rocm = bool(amd_targets) and not (has_torch and _torch_has_cuda())
                if has_torch and not amt_was_installed and _rocm_setup_failed(amd_targets):
                    needs_rocm = False  # automatic first-run retry: don't download ROCm again
                done_msg = "Resona-AMT V1.0 installed and ready."

                if needs_rocm:
                    # A running server keeps its old PyTorch in memory until it restarts
                    torch_loaded = "torch" in sys.modules
                    ok, msg = _install_rocm_torch(amd_targets, replace=has_torch, on_msg=_set_msg)
                    if ok:
                        done_msg = msg if msg.startswith("Using CPU") else "Resona-AMT V1.0 ready on your AMD GPU."
                        if torch_loaded:
                            done_msg += " Restart Resona Studio to finish."
                elif (not has_torch) or needs_cuda_upgrade:
                    if has_nv:
                        ok = False
                        force_flags = ["--force-reinstall"] if needs_cuda_upgrade else []
                        for cu_tag in ("cu128", "cu126", "cu124"):
                            _set_msg(f"Installing PyTorch with NVIDIA CUDA ({cu_tag.upper()}) acceleration...")
                            ok, msg = _install_packages(
                                ["torch"],
                                extra_args=[*force_flags, "--index-url", f"https://download.pytorch.org/whl/{cu_tag}"],
                            )
                            if ok:
                                break
                        if not ok:
                            _set_msg("CUDA wheel unavailable - installing standard PyTorch...")
                            ok, msg = _install_packages(["torch"])
                    else:
                        _set_msg("Installing PyTorch (CPU)...")
                        ok, msg = _install_packages(["torch"])
                if ok:
                    _set_msg("Installing Resona-AMT V1.0 dependencies...")
                    # Install non-torch dependencies separately so uv/pip NEVER overwrites the
                    # CUDA PyTorch wheel with a newer CPU-only PyPI PyTorch wheel!
                    ok, msg = _install_packages(
                        [
                            "mido>=1.3.2",
                            "pretty_midi>=0.2.10",
                            "mir_eval>=0.7",
                            "safetensors>=0.4.3",
                            "huggingface-hub>=0.25.0",
                            "tqdm>=4.66.0",
                            "pyyaml>=6.0.1",
                        ]
                    )
                if ok:
                    _set_msg("Installing Resona-AMT V1.0 transcription engine...")
                    local_amt = os.environ.get("RESONA_AMT_REPO_DIR", "").strip()
                    sibling_amt = Path(__file__).resolve().parents[4] / "resona-amt"
                    if local_amt and Path(local_amt).exists():
                        amt_spec = local_amt
                    elif (sibling_amt / "pyproject.toml").exists():
                        amt_spec = str(sibling_amt)
                    else:
                        amt_spec = "https://github.com/MorsusDev/resona-amt/archive/refs/heads/main.zip"
                    amt_flags = ["--no-deps"]
                    if amt_was_installed:
                        # The archive URL never changes, so force a fresh copy instead of a cached build
                        amt_flags += (
                            ["--reinstall-package", "resona-amt", "--refresh-package", "resona-amt"]
                            if _find_uv()
                            else ["--force-reinstall", "--no-cache-dir"]
                        )
                    ok, msg = _install_packages([amt_spec], extra_args=amt_flags)
                if ok:
                    _set_msg("Caching Resona-AMT V1.0 weights (39 MB)...")
                    try:
                        from huggingface_hub import hf_hub_download

                        ckpt_dir = DATA_DIR / "checkpoints"
                        ckpt_dir.mkdir(parents=True, exist_ok=True)
                        for fname in ("resona_amt_v1.0.safetensors", "resona_amt_v1.0.json"):
                            hf_hub_download(repo_id="Morsus/resona-amt", filename=fname, local_dir=str(ckpt_dir))
                    except Exception:
                        pass
                    ok, msg = True, done_msg
            elif plugin_id == "piano_soundfonts":
                ensure_data_dirs()

                gm_dest = SOUNDFONTS_DIR / "MuseScore_General.sf3"
                ok_gm = gm_dest.exists()
                msg_gm = "Studio GM bank ready."
                if not ok_gm:
                    ok_gm, msg_gm = _download_file_atomic(
                        [
                            "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3",
                            "https://raw.githubusercontent.com/musescore/MuseScore/v4.0/share/sound/MS%20Basic.sf3",
                        ],
                        gm_dest,
                        "MuseScore Studio Bank (38 MB)",
                        _set_msg,
                    )

                sal_dest = SOUNDFONTS_DIR / "SalamanderGrandPiano.sf3"
                sal_sf2_dest = SOUNDFONTS_DIR / "SalamanderGrandPiano.sf2"
                ok_sal = sal_dest.exists() or sal_sf2_dest.exists()
                msg_sal = "Salamander C5 Grand ready."
                if not ok_sal:
                    sal_urls = []
                    env_url = os.environ.get("RESONA_SALAMANDER_SF3_URL", "").strip()
                    if env_url:
                        sal_urls.append(env_url)
                    sal_urls.extend(
                        [
                            "https://github.com/MorsusDev/resona-studio/releases/download/v1.0.0/SalamanderGrandPiano.sf3",
                            "https://huggingface.co/Morsus/resona-amt/resolve/main/SalamanderGrandPiano.sf3",
                        ]
                    )
                    ok_sal, msg_sal = _download_file_atomic(
                        sal_urls,
                        sal_dest,
                        "Salamander C5 Concert Grand (104 MB)",
                        _set_msg,
                    )
                    if not ok_sal:
                        ok_sal, msg_sal = _download_freepats_salamander_sf2(sal_sf2_dest, _set_msg)

                if ok_gm and ok_sal:
                    ok, msg = True, "Salamander C5 Grand & Studio banks ready."
                elif ok_gm:
                    ok, msg = True, f"Studio GM bank installed! (Salamander C5 optional: {msg_sal})"
                else:
                    ok, msg = False, msg_gm
            elif plugin_id == "pm2s_hands":
                if not _has_module("huggingface_hub") or not _has_module("onnxruntime"):
                    _set_msg("Installing ONNX Runtime & Hugging Face Hub...")
                    ok_deps, msg_deps = _install_packages(["onnxruntime", "huggingface-hub"])
                    if not ok_deps:
                        ok, msg = False, msg_deps
                        raise RuntimeError(msg)
                from huggingface_hub import hf_hub_download

                ensure_data_dirs()
                _set_msg("Downloading PM2S hand & beat ONNX models (~59 MB)...")
                for fname in ("pm2s-hand.onnx", "pm2s-beat.onnx", "pm2s-timesig.onnx"):
                    hf_hub_download(repo_id="bulpara/piano-to-score-onnx", filename=fname, local_dir=str(MODELS_DIR))
                ok, msg = True, "PM2S Hand & Beat models ready."
            elif plugin_id == "beat_this":
                ok, msg = _install_packages(["https://github.com/CPJKU/beat_this/archive/refs/heads/main.zip"])
            elif plugin_id == "url_import":
                _set_msg("Installing yt-dlp[default] & bundled FFmpeg...")
                ok, msg = _install_packages(["yt-dlp[default]", "imageio-ffmpeg"], extra_args=["--upgrade"])
                if not ok:
                    ok, msg = _install_packages(["yt-dlp", "imageio-ffmpeg"], extra_args=["--upgrade"])
                if ok:
                    ensure_ffmpeg_on_path()
                    if not find_ytdlp_js_runtimes():
                        ensure_deno_runtime_for_ytdlp(_set_msg)
                    rt_names = list(find_ytdlp_js_runtimes().keys())
                    rt_note = f" ({', '.join(rt_names)} JS solver ready)" if rt_names else ""
                    msg = f"YouTube & Web Link Import ready{rt_note}."
            elif plugin_id == "stem_separator":
                ok, msg = _install_packages(["audio-separator", "audioread", "imageio-ffmpeg"])
            elif plugin_id == "omr_scanner":
                _set_msg("Installing PDF rasterizer (pypdfium2)...")
                ok, msg = _install_packages(["pypdfium2"])
                if ok and not has_homr_cli():
                    ok2, msg2 = _install_isolated_homr(_set_msg)
                    if not ok2:
                        ok, msg = False, msg2
                    else:
                        msg = msg2
            else:
                ok, msg = False, "Unsupported add-on."
            with _install_lock:
                _install_jobs[plugin_id] = {
                    "plugin_id": plugin_id,
                    "status": "done" if ok else "error",
                    "message": msg,
                }
        except Exception as exc:
            with _install_lock:
                _install_jobs[plugin_id] = {
                    "plugin_id": plugin_id,
                    "status": "error",
                    "message": str(exc),
                }

    threading.Thread(target=_worker, daemon=True).start()
    with _install_lock:
        return dict(_install_jobs[plugin_id])

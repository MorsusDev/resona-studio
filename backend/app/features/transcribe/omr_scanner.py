"""PDF & Photo Sheet Music Scanner (OMR) via `pypdfium2` + external `homr` CLI.

License hygiene:
- `pypdfium2` is Apache-2.0 and rasterizes multi-page PDFs cleanly on Windows with zero Poppler.
- `homr` is AGPL-3.0 (code) / CC BY-SA 4.0 (weights); it is NEVER imported in Python and is
  strictly invoked as an optional user-installed external CLI subprocess (`homr` or `uvx --from homr homr`).
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from app.core import config as _cfg

SUPPORTED_OMR_EXTS = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}

_STEP_TO_PC: Dict[str, int] = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_HOMR_ORT_CACHE: Dict[Tuple[str, int], bool] = {}

_NO_STAVES_MARKERS = (
    "no staffs found",
    "no staves found",
    "no staff found",
    "no systems found",
    "0 staffs",
    "0 staves",
)


def _is_no_staves_omr_error(combined_err: str) -> bool:
    low = (combined_err or "").lower()
    return any(marker in low for marker in _NO_STAVES_MARKERS)


def _musicxml_has_notes(xml_text: str) -> bool:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return False
    return any(True for _ in root.iter("note"))


def extract_tempo_from_pdf_text(text: str) -> Optional[float]:
    """Conservatively extract a printed numeric quarter-note BPM from digital PDF text."""
    if not text or not text.strip():
        return None

    def _valid_bpm(val: float) -> Optional[float]:
        if 30.0 <= val <= 240.0:
            return round(val, 1)
        return None

    # 1. Explicit dotted-quarter / eighth / half / quarter metronome marks
    explicit_patterns: List[Tuple[str, float]] = [
        (r"(?:[♩𝅘𝅥]\s*\.|\bq\.)\s*=\s*(?:ca?\.?\s*)?(\d{2,3})\b", 1.5),
        (r"[♪𝅘𝅥𝅮]\s*=\s*(?:ca?\.?\s*)?(\d{2,3})\b", 0.5),
        (r"[𝅗𝅥]\s*=\s*(?:ca?\.?\s*)?(\d{2,3})\b", 2.0),
        (r"[♩𝅘𝅥]\s*=\s*(?:ca?\.?\s*)?(\d{2,3})\b", 1.0),
        (r"(?i)(?:tempo|bpm)\s*[:=]\s*(\d{2,3})\b", 1.0),
        (r"(?i)\b(\d{2,3})\s*bpm\b", 1.0),
        (r"(?i)(?:^|[\s(\[])q\s*=\s*(?:ca?\.?\s*)?(\d{2,3})\b", 1.0),
    ]
    for pat, mult in explicit_patterns:
        m = re.search(pat, text)
        if m:
            bpm = _valid_bpm(float(m.group(1)) * mult)
            if bpm is not None:
                return bpm

    # 2. Musicnotes / Maestro / SMuFL embedded font glyphs often decode as private-use chars
    #    (or a short tempo word + `= 65`) near the top of page 1 of the score.
    top_lines = [ln.strip() for ln in text.splitlines() if ln.strip()][:18]
    for ln in top_lines:
        # Private-use note glyph followed by `= 65`
        m_pua = re.search(r"[\ue000-\uf8ff]\s*=\s*(?:ca?\.?\s*)?(\d{2,3})\b", ln)
        if m_pua:
            bpm = _valid_bpm(float(m_pua.group(1)))
            if bpm is not None:
                return bpm
        # Tempo expression or bare `= 65` line at top of score (ignore URLs / key=val metadata)
        if "http" in ln.lower() or "www." in ln.lower():
            continue
        m_top = re.match(
            r"^(?:[A-Za-zÀ-ÿ\s,.'\"()\-]{0,42})?(?:[^\w/=]\s*)?=\s*(?:ca?\.?\s*|about\s+)?(\d{2,3})(?:\s*[-–]\s*(\d{2,3}))?\s*$",
            ln,
        )
        if m_top:
            v1 = float(m_top.group(1))
            v2 = float(m_top.group(2)) if m_top.group(2) else None
            val = (v1 + v2) * 0.5 if (v2 is not None and 30.0 <= v2 <= 240.0) else v1
            bpm = _valid_bpm(val)
            if bpm is not None:
                return bpm

    return None


def extract_pdf_page_texts(pdf_path: Path, *, max_pages: int = 24) -> List[str]:
    """Read embedded text per PDF page via `pypdfium2` (best-effort, never raises)."""
    try:
        import pypdfium2 as pdfium  # type: ignore
    except ImportError:
        return []

    texts: List[str] = []
    try:
        doc = pdfium.PdfDocument(str(pdf_path))
        try:
            total = min(len(doc), max_pages)
            for idx in range(total):
                page = doc[idx]
                try:
                    tp = page.get_textpage()
                    try:
                        texts.append(tp.get_text_range() or "")
                    finally:
                        tp.close()
                except Exception:
                    texts.append("")
                finally:
                    page.close()
        finally:
            doc.close()
    except Exception:
        return []
    return texts


def inject_musicxml_tempo_if_missing(xml_text: str, bpm: float) -> str:
    """Insert a Measure 1 `<metronome>` and `<sound tempo>` when OMR XML lacks any tempo tag."""
    if not (20.0 <= bpm <= 280.0):
        return xml_text
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return xml_text

    # Do not overwrite if a tempo marking already exists
    for el in root.iter():
        if el.tag.endswith("metronome"):
            return xml_text
        if el.tag.endswith("sound") and el.attrib.get("tempo"):
            return xml_text

    first_part = root.find("part")
    if first_part is None:
        return xml_text
    first_measure = first_part.find("measure")
    if first_measure is None:
        return xml_text

    direction = ET.Element("direction", {"placement": "above"})
    dtype = ET.SubElement(direction, "direction-type")
    metro = ET.SubElement(dtype, "metronome")
    ET.SubElement(metro, "beat-unit").text = "quarter"
    ET.SubElement(metro, "per-minute").text = str(int(round(bpm)))
    ET.SubElement(direction, "sound", {"tempo": str(round(float(bpm), 1))})

    # Place immediately after <attributes> (or at index 0)
    insert_idx = 0
    for idx, child in enumerate(list(first_measure)):
        if child.tag.endswith("attributes"):
            insert_idx = idx + 1
            break
    first_measure.insert(insert_idx, direction)

    xml_body = ET.tostring(root, encoding="unicode")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml_body


def _clef_signature(clef_el: ET.Element) -> Tuple[str, str, str, str]:
    staff_num = clef_el.attrib.get("number", "1")
    sign = (clef_el.findtext("sign") or "G").strip().upper()
    line = (clef_el.findtext("line") or ("4" if sign == "F" else "2")).strip()
    oct_chg = (clef_el.findtext("clef-octave-change") or "0").strip()
    return staff_num, sign, line, oct_chg


def _extract_measure_clefs(measure_el: ET.Element) -> Dict[str, Tuple[str, str, str]]:
    out: Dict[str, Tuple[str, str, str]] = {}
    for attrs in measure_el.findall("attributes"):
        for clef in attrs.findall("clef"):
            s_num, sign, line, oct_chg = _clef_signature(clef)
            out[s_num] = (sign, line, oct_chg)
    return out


def sanitize_omr_musicxml(xml_text: str) -> str:
    """Clamp extreme OMR pitch/octave/clef glitches so Verovio never draws infinite ledger lines.

    `homr` occasionally misreads dense bass ledger lines or staff-line offsets into out-of-range
    octaves (e.g. `<octave>-1</octave>` or `<octave>9</octave>`) or extreme clef-relative offsets.
    This sanitizer keeps every pitch inside playable 88-key piano bounds (`A0=21..C8=108`) and
    folds extreme >9-ledger-line single-note outliers back into realistic staff range while leaving
    normal notes and cross-staff passages untouched.
    """
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return xml_text

    changed = False
    for part in root.findall("part"):
        active_clefs: Dict[str, str] = {"1": "G", "2": "F"}
        for measure in part.findall("measure"):
            for attrs in measure.findall("attributes"):
                for clef in attrs.findall("clef"):
                    s_num = clef.attrib.get("number", "1")
                    sign = (clef.findtext("sign") or "G").strip().upper()
                    active_clefs[s_num] = sign
                    oct_el = clef.find("clef-octave-change")
                    if oct_el is not None and oct_el.text:
                        try:
                            oc = int(oct_el.text.strip())
                            if oc < -1 or oc > 1:
                                oct_el.text = str(max(-1, min(1, oc)))
                                changed = True
                        except ValueError:
                            attrs.remove(clef)
                            changed = True

            for note in measure.findall("note"):
                pitch_el = note.find("pitch")
                if pitch_el is None:
                    continue
                step_el = pitch_el.find("step")
                oct_el = pitch_el.find("octave")
                if step_el is None or oct_el is None or not step_el.text or not oct_el.text:
                    continue
                step = step_el.text.strip().upper()
                pc = _STEP_TO_PC.get(step)
                if pc is None:
                    continue
                try:
                    octave = int(oct_el.text.strip())
                except ValueError:
                    continue
                alter = 0
                alter_el = pitch_el.find("alter")
                if alter_el is not None and alter_el.text:
                    try:
                        alter = int(round(float(alter_el.text.strip())))
                    except ValueError:
                        alter = 0

                midi = (octave + 1) * 12 + pc + alter
                orig_octave = octave

                # Hard-guard playable 88-key piano range (A0=21 .. C8=108)
                while midi < 21:
                    midi += 12
                    octave += 1
                while midi > 108:
                    midi -= 12
                    octave -= 1

                # Guard extreme clef-relative ledger-line hallucinations (>6 ledger lines off staff)
                staff_num = (note.findtext("staff") or "1").strip()
                clef_sign = active_clefs.get(staff_num, "F" if staff_num == "2" else "G")
                if clef_sign == "G":
                    while midi < 40:  # Below E2 on treble clef (>6 ledger lines)
                        midi += 12
                        octave += 1
                elif clef_sign == "F":
                    while midi > 79:  # Above G5 on bass clef (>6 ledger lines)
                        midi -= 12
                        octave -= 1

                if octave != orig_octave:
                    oct_el.text = str(octave)
                    changed = True

    if not changed:
        return xml_text
    xml_body = ET.tostring(root, encoding="unicode")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml_body


def get_homr_package_spec() -> str:
    """Return the `homr` package spec including its required ONNX Runtime extra.

    `homr` declares `onnxruntime` strictly under optional extras (`[cpu]` / `[cuda]`).
    Installing or running bare `homr` omits `onnxruntime` and fails with
    `ModuleNotFoundError: No module named 'onnxruntime'`. Defaults to `homr[cpu]` for
    cross-platform reliability (including macOS and Windows systems without CUDA 12 /
    cuDNN 9 DLLs on PATH); set `RESONA_HOMR_EXTRA=cuda` on NVIDIA Windows/Linux to opt in.
    """
    extra = os.environ.get("RESONA_HOMR_EXTRA", "").strip().lower()
    if extra == "cuda" and sys.platform != "darwin":
        return "homr[cuda]"
    return "homr[cpu]"


def homr_tool_dir() -> Path:
    return _cfg.DATA_DIR / "tools"


def homr_tool_bin_path() -> Path:
    return _cfg.DATA_DIR / "bin" / ("homr.exe" if sys.platform == "win32" else "homr")


def homr_venv_dir() -> Path:
    return homr_tool_dir() / "homr-venv"


def homr_venv_bin_path() -> Path:
    scripts = "Scripts" if sys.platform == "win32" else "bin"
    exe = "homr.exe" if sys.platform == "win32" else "homr"
    return homr_venv_dir() / scripts / exe


def find_uv_exe() -> Optional[str]:
    bundled = _cfg.DATA_DIR / "bin" / ("uv.exe" if sys.platform == "win32" else "uv")
    if bundled.exists():
        return str(bundled)
    return shutil.which("uv")


def find_uvx_exe() -> Optional[str]:
    bundled = _cfg.DATA_DIR / "bin" / ("uvx.exe" if sys.platform == "win32" else "uvx")
    if bundled.exists():
        return str(bundled)
    return shutil.which("uvx")


def _python_for_homr_exe(homr_exe: Path) -> Optional[Path]:
    """Locate the Python interpreter backing a `homr` CLI script, if discoverable."""
    py_name = "python.exe" if sys.platform == "win32" else "python"
    scripts = "Scripts" if sys.platform == "win32" else "bin"

    # 1. Isolated `uv tool install` environment under DATA_DIR/tools/homr
    try:
        if homr_exe.resolve() == homr_tool_bin_path().resolve():
            tool_py = homr_tool_dir() / "homr" / scripts / py_name
            if tool_py.exists():
                return tool_py
    except OSError:
        pass

    # 2. Sibling python inside the same venv Scripts/ or bin/ directory
    sibling_py = homr_exe.parent / py_name
    if sibling_py.exists():
        return sibling_py

    # 3. POSIX shebang inspection (`#!/path/to/python`)
    if sys.platform != "win32":
        try:
            with homr_exe.open("rb") as f:
                first_line = f.readline(512).decode("utf-8", errors="ignore").strip()
            if first_line.startswith("#!"):
                parts = first_line[2:].strip().split()
                if parts:
                    cand = Path(parts[0])
                    if cand.exists() and "python" in cand.name.lower():
                        return cand
        except OSError:
            pass

    return None


def homr_exe_has_onnxruntime(homr_exe: Path) -> bool:
    """Verify that a discovered `homr` executable's Python environment has `onnxruntime`."""
    try:
        mtime_ns = homr_exe.stat().st_mtime_ns
    except OSError:
        return False

    cache_key = (str(homr_exe), mtime_ns)
    cached = _HOMR_ORT_CACHE.get(cache_key)
    if cached is not None:
        return cached

    py_exe = _python_for_homr_exe(homr_exe)
    if py_exe is None:
        # External wrapper/binary with no discoverable Python interpreter; trust it
        _HOMR_ORT_CACHE[cache_key] = True
        return True

    kwargs: Dict[str, object] = {"capture_output": True, "text": True, "timeout": 15}
    if sys.platform == "win32":
        kwargs["creationflags"] = 0x08000000
    try:
        proc = subprocess.run([str(py_exe), "-c", "import onnxruntime"], **kwargs)  # type: ignore[arg-type]
        ok = proc.returncode == 0
    except Exception:
        ok = False

    if ok:
        _HOMR_ORT_CACHE[cache_key] = True
    return ok


def clear_homr_cache() -> None:
    _HOMR_ORT_CACHE.clear()


def find_working_homr_exe() -> Optional[Path]:
    """Locate an installed `homr` CLI binary whose environment has `onnxruntime`."""
    candidates: List[Path] = [homr_tool_bin_path(), homr_venv_bin_path()]
    sys_homr = shutil.which("homr")
    if sys_homr:
        candidates.append(Path(sys_homr))
    venv_homr = Path(sys.executable).parent / ("homr.exe" if sys.platform == "win32" else "homr")
    candidates.append(venv_homr)

    seen: set[str] = set()
    for cand in candidates:
        key = str(cand).lower() if sys.platform == "win32" else str(cand)
        if key in seen:
            continue
        seen.add(key)
        if cand.exists() and homr_exe_has_onnxruntime(cand):
            return cand
    return None


def resolve_homr_command() -> Optional[List[str]]:
    """Locate isolated/user-installed `homr` CLI or `uvx`/`uv` runner without importing AGPL code."""
    working = find_working_homr_exe()
    if working is not None:
        return [str(working)]

    homr_spec = get_homr_package_spec()
    uvx_exe = find_uvx_exe()
    if uvx_exe:
        return [uvx_exe, "--from", homr_spec, "homr"]

    uv_exe = find_uv_exe()
    if uv_exe:
        return [uv_exe, "tool", "run", "--from", homr_spec, "homr"]

    return None


def rasterize_pdf_to_images(
    pdf_path: Path,
    out_dir: Path,
    *,
    dpi: int = 300,
    max_pages: int = 24,
) -> List[Path]:
    """Render PDF pages to high-DPI PNGs via `pypdfium2` (zero Poppler required on Windows)."""
    try:
        import pypdfium2 as pdfium  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "PDF rasterizer (pypdfium2) is not installed. "
            "Open the AI tab -> Local Add-Ons and click 'Install' on PDF & Photo Sheet Scanner first."
        ) from exc

    out_dir.mkdir(parents=True, exist_ok=True)
    doc = pdfium.PdfDocument(str(pdf_path))
    image_paths: List[Path] = []
    scale = float(dpi) / 72.0
    try:
        total = min(len(doc), max_pages)
        if total == 0:
            raise RuntimeError("The PDF contains no pages to scan.")
        for idx in range(total):
            page = doc[idx]
            try:
                bitmap = page.render(scale=scale)
                try:
                    pil_img = bitmap.to_pil()
                    img_path = out_dir / f"page_{idx + 1:03d}.png"
                    pil_img.save(str(img_path), format="PNG")
                    image_paths.append(img_path)
                finally:
                    bitmap.close()
            finally:
                page.close()
    finally:
        doc.close()

    return image_paths


def merge_musicxml_pages(xml_texts: List[str], title: str = "Scanned Sheet Music") -> str:
    """Stitch multi-page MusicXML documents into one continuous Verovio-ready Grand Staff score.

    Preserves real cross-page clef changes (only stripping redundant identical clef declarations)
    and runs `sanitize_omr_musicxml` to guard extreme OMR octave/ledger-line outliers.
    """
    cleaned = [x.strip() for x in xml_texts if x and x.strip()]
    if not cleaned:
        raise RuntimeError("No MusicXML content was produced by the sheet scanner.")
    if len(cleaned) == 1:
        return sanitize_omr_musicxml(cleaned[0])

    base_root = ET.fromstring(cleaned[0])
    # Ensure a readable work-title is present
    work = base_root.find("work")
    if work is None:
        work = ET.Element("work")
        base_root.insert(0, work)
    wt = work.find("work-title")
    if wt is None:
        wt = ET.SubElement(work, "work-title")
    if not (wt.text and wt.text.strip()):
        wt.text = title

    base_parts = base_root.findall("part")
    if not base_parts:
        return sanitize_omr_musicxml(cleaned[0])

    # Track the latest active clef per (part_idx, staff_num) and staves count across page 1
    active_clefs_by_part: List[Dict[str, Tuple[str, str, str]]] = []
    staves_by_part: List[Optional[str]] = []
    for bp in base_parts:
        c_map: Dict[str, Tuple[str, str, str]] = {}
        staves_val: Optional[str] = None
        for m in bp.findall("measure"):
            c_map.update(_extract_measure_clefs(m))
            for attrs in m.findall("attributes"):
                st = attrs.findtext("staves")
                if st and st.strip():
                    staves_val = st.strip()
        active_clefs_by_part.append(c_map)
        staves_by_part.append(staves_val)

    for extra_xml in cleaned[1:]:
        try:
            extra_root = ET.fromstring(extra_xml)
        except ET.ParseError:
            continue
        extra_parts = extra_root.findall("part")
        for p_idx, base_part in enumerate(base_parts):
            if p_idx >= len(extra_parts):
                continue
            extra_measures = extra_parts[p_idx].findall("measure")
            cur_clefs = active_clefs_by_part[p_idx]
            cur_staves = staves_by_part[p_idx]
            for m_idx, measure in enumerate(extra_measures):
                # On page 2+ measure 1, drop only REDUNDANT print/staves/clef attributes so real clef changes survive
                if m_idx == 0:
                    for pr in list(measure.findall("print")):
                        measure.remove(pr)
                    attrs = measure.find("attributes")
                    if attrs is not None:
                        for st_node in list(attrs.findall("staves")):
                            if cur_staves is not None and (st_node.text or "").strip() == cur_staves:
                                attrs.remove(st_node)
                        for clef_node in list(attrs.findall("clef")):
                            s_num, sign, line, oct_chg = _clef_signature(clef_node)
                            if cur_clefs.get(s_num) == (sign, line, oct_chg):
                                attrs.remove(clef_node)
                        if len(attrs) == 0:
                            measure.remove(attrs)
                cur_clefs.update(_extract_measure_clefs(measure))
                base_part.append(measure)

    # Renumber all measures sequentially per part
    for base_part in base_parts:
        for num, measure in enumerate(base_part.findall("measure"), start=1):
            measure.set("number", str(num))

    xml_body = ET.tostring(base_root, encoding="unicode")
    return sanitize_omr_musicxml('<?xml version="1.0" encoding="UTF-8"?>\n' + xml_body)


def scan_sheet_to_musicxml(
    input_path: Path,
    *,
    title: str = "Scanned Sheet Music",
    on_progress: Optional[Callable[[int, str], None]] = None,
    skipped_pages_out: Optional[List[int]] = None,
) -> str:
    """Scan a PDF or photo of piano sheet music into a single continuous MusicXML string.

    Automatically skips non-music pages (cover pages, title pages, blank pages) on multi-page
    PDFs when `homr` reports no staves found, and reads embedded digital PDF text to recover
    printed tempo markings (e.g. Musicnotes `= 65` / `65 bpm`) when OMR emits no tempo tag.
    """
    ext = input_path.suffix.lower()
    if ext not in SUPPORTED_OMR_EXTS:
        raise RuntimeError(f"Unsupported sheet format '{ext}'. Try PDF, PNG, JPG, or WEBP.")

    homr_cmd = resolve_homr_command()
    if not homr_cmd:
        raise RuntimeError(
            "Sheet scanner (homr / uvx) is not installed yet. "
            "Open the AI tab -> Local Add-Ons and click 'Install' on PDF & Photo Sheet Scanner first."
        )

    pdf_texts: List[str] = []
    with tempfile.TemporaryDirectory(prefix="resona_omr_") as td:
        tmp_dir = Path(td)
        if ext == ".pdf":
            if on_progress:
                on_progress(12, "Rendering PDF pages at 300 DPI...")
            page_images = rasterize_pdf_to_images(input_path, tmp_dir / "pages", dpi=300)
            pdf_texts = extract_pdf_page_texts(input_path, max_pages=len(page_images))
        else:
            img_copy = tmp_dir / f"page_001{ext}"
            shutil.copy2(str(input_path), str(img_copy))
            page_images = [img_copy]

        total_pages = len(page_images)
        page_xmls: List[str] = []
        music_page_indices: List[int] = []
        skipped_pages: List[int] = []

        for idx, img_path in enumerate(page_images):
            pct = 18 + int((idx / max(1, total_pages)) * 64)
            if on_progress:
                on_progress(pct, f"Scanning sheet music page {idx + 1}/{total_pages} (OMR)...")

            run_kwargs: Dict[str, object] = {
                "cwd": str(img_path.parent),
                "capture_output": True,
                "text": True,
                "timeout": 360,
            }
            if sys.platform == "win32":
                run_kwargs["creationflags"] = 0x08000000
            proc = subprocess.run([*homr_cmd, str(img_path)], **run_kwargs)  # type: ignore[arg-type]
            if proc.returncode != 0:
                combined_err = (proc.stderr or proc.stdout or "OMR scan failed").strip()
                err_lines = combined_err.splitlines()
                tail = err_lines[-1] if err_lines else "OMR scan failed"
                if "onnxruntime" in combined_err.lower():
                    raise RuntimeError(
                        f"OMR failed on page {idx + 1}/{total_pages}: {tail}. "
                        "Reinstall 'PDF & Photo Sheet Scanner' in the AI tab so homr[cpu] includes onnxruntime."
                    )
                if total_pages > 1 and _is_no_staves_omr_error(combined_err):
                    skipped_pages.append(idx + 1)
                    if on_progress:
                        on_progress(
                            pct,
                            f"Page {idx + 1}/{total_pages} has no staves (cover/title page) - skipping...",
                        )
                    continue
                raise RuntimeError(f"OMR failed on page {idx + 1}/{total_pages}: {tail}")

            # homr writes `<stem>.musicxml` beside the image
            candidates = [
                img_path.with_suffix(".musicxml"),
                img_path.with_suffix(".xml"),
                img_path.parent / f"{img_path.stem}.musicxml",
            ]
            xml_file = next((c for c in candidates if c.exists()), None)
            if xml_file is None:
                found = sorted(img_path.parent.glob(f"{img_path.stem}*.musicxml")) + sorted(
                    img_path.parent.glob(f"{img_path.stem}*.xml")
                )
                xml_file = found[0] if found else None
            if xml_file is None:
                if total_pages > 1:
                    skipped_pages.append(idx + 1)
                    continue
                raise RuntimeError(f"Sheet scanner finished page {idx + 1} without writing a MusicXML file.")

            page_text = xml_file.read_text(encoding="utf-8", errors="replace")
            if total_pages > 1 and not _musicxml_has_notes(page_text):
                skipped_pages.append(idx + 1)
                if on_progress:
                    on_progress(
                        pct,
                        f"Page {idx + 1}/{total_pages} had no music notes - skipping...",
                    )
                continue

            page_xmls.append(page_text)
            music_page_indices.append(idx)

        if skipped_pages_out is not None:
            skipped_pages_out.clear()
            skipped_pages_out.extend(skipped_pages)

        if not page_xmls:
            raise RuntimeError("No sheet music staves were found on any page of this file.")

        if on_progress:
            scanned_n = len(page_xmls)
            skip_note = (
                f" (skipped non-music page{'s' if len(skipped_pages) != 1 else ''} {', '.join(str(p) for p in skipped_pages)})"
                if skipped_pages
                else ""
            )
            on_progress(
                86,
                f"Stitching {scanned_n} scanned page{'s' if scanned_n != 1 else ''} into Grand Staff{skip_note}...",
            )

        merged = merge_musicxml_pages(page_xmls, title=title)

        # Recover printed numeric tempo from embedded digital PDF text if OMR omitted tempo
        if pdf_texts:
            detected_bpm: Optional[float] = None
            check_order = list(music_page_indices[:1]) + [
                i for i in range(len(pdf_texts)) if i not in music_page_indices[:1]
            ]
            for p_idx in check_order:
                if 0 <= p_idx < len(pdf_texts):
                    detected_bpm = extract_tempo_from_pdf_text(pdf_texts[p_idx])
                    if detected_bpm is not None:
                        break
            if detected_bpm is not None:
                merged = inject_musicxml_tempo_if_missing(merged, detected_bpm)

        return merged

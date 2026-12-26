"""PDF & Photo Sheet Music Scanner (OMR) via `pypdfium2` + external `homr` CLI.

License hygiene:
- `pypdfium2` is Apache-2.0 and rasterizes multi-page PDFs cleanly on Windows with zero Poppler.
- `homr` is AGPL-3.0 (code) / CC BY-SA 4.0 (weights); it is NEVER imported in Python and is
  strictly invoked as an optional user-installed external CLI subprocess (`homr` or `uvx --from homr homr`).
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

SUPPORTED_OMR_EXTS = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}

_STEP_TO_PC: Dict[str, int] = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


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


def resolve_homr_command() -> Optional[List[str]]:
    """Locate user-installed `homr` CLI or `uvx` runner without importing AGPL code."""
    sys_homr = shutil.which("homr")
    if sys_homr:
        return [sys_homr]
    venv_homr = Path(sys.executable).parent / ("homr.exe" if sys.platform == "win32" else "homr")
    if venv_homr.exists():
        return [str(venv_homr)]
    uvx_exe = shutil.which("uvx")
    if uvx_exe:
        return [uvx_exe, "--from", "homr", "homr"]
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
) -> str:
    """Scan a PDF or photo of piano sheet music into a single continuous MusicXML string."""
    ext = input_path.suffix.lower()
    if ext not in SUPPORTED_OMR_EXTS:
        raise RuntimeError(f"Unsupported sheet format '{ext}'. Try PDF, PNG, JPG, or WEBP.")

    homr_cmd = resolve_homr_command()
    if not homr_cmd:
        raise RuntimeError(
            "Sheet scanner (homr / uvx) is not installed yet. "
            "Open the AI tab -> Local Add-Ons and click 'Install' on PDF & Photo Sheet Scanner first."
        )

    with tempfile.TemporaryDirectory(prefix="resona_omr_") as td:
        tmp_dir = Path(td)
        if ext == ".pdf":
            if on_progress:
                on_progress(12, "Rendering PDF pages at 300 DPI...")
            page_images = rasterize_pdf_to_images(input_path, tmp_dir / "pages", dpi=300)
        else:
            img_copy = tmp_dir / f"page_001{ext}"
            shutil.copy2(str(input_path), str(img_copy))
            page_images = [img_copy]

        total_pages = len(page_images)
        page_xmls: List[str] = []

        for idx, img_path in enumerate(page_images):
            pct = 18 + int((idx / max(1, total_pages)) * 64)
            if on_progress:
                on_progress(pct, f"Scanning sheet music page {idx + 1}/{total_pages} (OMR)...")

            proc = subprocess.run(
                [*homr_cmd, str(img_path)],
                cwd=str(img_path.parent),
                capture_output=True,
                text=True,
                timeout=360,
            )
            if proc.returncode != 0:
                err_lines = (proc.stderr or proc.stdout or "OMR scan failed").strip().splitlines()
                tail = err_lines[-1] if err_lines else "OMR scan failed"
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
                raise RuntimeError(f"Sheet scanner finished page {idx + 1} without writing a MusicXML file.")

            page_xmls.append(xml_file.read_text(encoding="utf-8", errors="replace"))

        if on_progress:
            on_progress(86, f"Stitching {total_pages} scanned page{'s' if total_pages != 1 else ''} into Grand Staff...")

        return merge_musicxml_pages(page_xmls, title=title)

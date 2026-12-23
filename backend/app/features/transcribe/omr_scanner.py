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
from typing import Callable, List, Optional

SUPPORTED_OMR_EXTS = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}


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
    """Stitch multi-page MusicXML documents into one continuous Verovio-ready Grand Staff score."""
    cleaned = [x.strip() for x in xml_texts if x and x.strip()]
    if not cleaned:
        raise RuntimeError("No MusicXML content was produced by the sheet scanner.")
    if len(cleaned) == 1:
        return cleaned[0]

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
        return cleaned[0]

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
            for m_idx, measure in enumerate(extra_measures):
                # On page 2+ measure 1, drop redundant initial clef/staves/key/time attributes if identical
                if m_idx == 0:
                    for pr in list(measure.findall("print")):
                        measure.remove(pr)
                    attrs = measure.find("attributes")
                    if attrs is not None:
                        # Keep divisions/key/time if changed; remove duplicate staves/clef declarations that confuse page joins
                        for tag in ("staves", "clef"):
                            for node in list(attrs.findall(tag)):
                                attrs.remove(node)
                        if len(attrs) == 0:
                            measure.remove(attrs)
                base_part.append(measure)

    # Renumber all measures sequentially per part
    for base_part in base_parts:
        for num, measure in enumerate(base_part.findall("measure"), start=1):
            measure.set("number", str(num))

    xml_body = ET.tostring(base_root, encoding="unicode")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml_body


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

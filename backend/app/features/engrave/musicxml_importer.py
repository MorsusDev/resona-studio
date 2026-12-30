"""Lossless Direct MusicXML (`.musicxml` / `.xml` / `.mxl`) Importer for Resona Studio.

Key Craft Rule:
- Preserves the ORIGINAL MusicXML document verbatim for Verovio rendering (so slurs, beams,
  repeats, articulations, pedal brackets, and publisher layout from MuseScore / Dorico / IMSLP
  remain 100% intact).
- Extracts exact timed `notes`, `hand` (`<staff>1` -> RH, `<staff>2` -> LH), `finger` (`1..5`),
  `measures` (`start_sec`, `end_sec`, `bpm`), `bpm`, `key_signature`, and `time_signature` via
  `music21` for Piano Roll, SpessaSynth playback, Wait Mode, and Play-Along grading.
"""

from __future__ import annotations

import math
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional


@dataclass
class ImportedMusicXML:
    musicxml: str
    title: str
    bpm: float
    key_signature: str
    time_signature: str
    duration_sec: float
    notes: List[Dict[str, Any]]
    measures: List[Dict[str, Any]]
    waveform: List[float]


def read_musicxml_text(file_path: Path) -> str:
    """Read plain `.musicxml`/`.xml` OR extract the root score XML from a compressed `.mxl` archive."""
    ext = file_path.suffix.lower()
    if ext == ".mxl" or zipfile.is_zipfile(file_path):
        with zipfile.ZipFile(file_path, "r") as zf:
            names = zf.namelist()
            root_entry: Optional[str] = None
            if "META-INF/container.xml" in names:
                try:
                    c_root = ET.fromstring(zf.read("META-INF/container.xml"))
                    for el in c_root.iter():
                        if el.tag.endswith("rootfile") and el.attrib.get("full-path"):
                            root_entry = el.attrib["full-path"]
                            break
                except Exception:
                    pass
            if not root_entry or root_entry not in names:
                xml_candidates = [
                    n for n in names if not n.startswith("META-INF/") and n.lower().endswith((".musicxml", ".xml"))
                ]
                if not xml_candidates:
                    raise ValueError("Compressed .mxl file does not contain a MusicXML score.")
                root_entry = xml_candidates[0]
            raw = zf.read(root_entry)
            return raw.decode("utf-8", errors="replace")
    return file_path.read_text(encoding="utf-8", errors="replace")


def _extract_title_from_xml(xml_text: str, fallback: str) -> str:
    try:
        root = ET.fromstring(xml_text)
        for tag in ("work-title", "movement-title"):
            for el in root.iter():
                if el.tag.endswith(tag) and el.text and el.text.strip():
                    return el.text.strip()
    except Exception:
        pass
    return fallback


def _extract_xml_sound_tempo(xml_text: str) -> Optional[float]:
    """Read the first valid `<sound tempo="..."/>` value directly from MusicXML as a fallback."""
    try:
        root = ET.fromstring(xml_text)
        for el in root.iter():
            if el.tag.endswith("sound"):
                raw = el.attrib.get("tempo")
                if raw:
                    val = float(raw)
                    if 20.0 <= val <= 280.0:
                        return round(val, 1)
    except Exception:
        pass
    return None


def update_musicxml_tempo(
    xml_text: str,
    new_bpm: float,
    old_bpm: Optional[float] = None,
    new_title: Optional[str] = None,
) -> str:
    """Losslessly update `<metronome>` and `<sound tempo>` in an existing MusicXML score.

    Preserves all original beams, slurs, repeats, articulations, and page formatting. If multiple
    tempo markings exist and `old_bpm` is provided, scales secondary tempo marks proportionally.
    """
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return xml_text

    if new_title and new_title.strip():
        work = root.find("work")
        if work is None:
            work = ET.Element("work")
            root.insert(0, work)
        wt = work.find("work-title")
        if wt is None:
            wt = ET.SubElement(work, "work-title")
        wt.text = new_title.strip()

    ratio = (float(new_bpm) / float(old_bpm)) if (old_bpm and old_bpm > 0) else 1.0
    updated_any_sound = False
    updated_any_metro = False

    for el in root.iter():
        if el.tag.endswith("sound") and el.attrib.get("tempo"):
            try:
                cur_t = float(el.attrib["tempo"])
                target_t = float(new_bpm) if not updated_any_sound else max(20.0, min(280.0, cur_t * ratio))
                el.set("tempo", str(round(target_t, 1)))
                updated_any_sound = True
            except ValueError:
                pass
        elif el.tag.endswith("metronome"):
            pm = el.find("per-minute")
            if pm is not None and pm.text:
                try:
                    cur_pm = float(pm.text.strip())
                    target_pm = float(new_bpm) if not updated_any_metro else max(20.0, min(280.0, cur_pm * ratio))
                    pm.text = str(int(round(target_pm)))
                    updated_any_metro = True
                except ValueError:
                    pass

    if not updated_any_sound and not updated_any_metro:
        first_part = root.find("part")
        if first_part is not None:
            first_measure = first_part.find("measure")
            if first_measure is not None:
                direction = ET.Element("direction", {"placement": "above"})
                dtype = ET.SubElement(direction, "direction-type")
                metro = ET.SubElement(dtype, "metronome")
                ET.SubElement(metro, "beat-unit").text = "quarter"
                ET.SubElement(metro, "per-minute").text = str(int(round(float(new_bpm))))
                ET.SubElement(direction, "sound", {"tempo": str(round(float(new_bpm), 1))})
                insert_idx = 0
                for idx, child in enumerate(list(first_measure)):
                    if child.tag.endswith("attributes"):
                        insert_idx = idx + 1
                        break
                first_measure.insert(insert_idx, direction)

    xml_body = ET.tostring(root, encoding="unicode")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml_body


def _expand_score_repeats_safe(score: Any, music21: Any) -> Any:
    """Expand MusicXML repeats, voltas, D.C., and D.S. into a linear playback stream safely."""
    try:
        has_repeats = bool(
            list(score.recurse().getElementsByClass(music21.bar.Repeat))
            or list(score.recurse().getElementsByClass(music21.spanner.RepeatBracket))
            or list(score.recurse().getElementsByClass(music21.repeat.RepeatExpression))
        )
        if not has_repeats:
            return score
        orig_note_count = len(list(score.flatten().notes))
        expanded = score.expandRepeats()
        exp_note_count = len(list(expanded.flatten().notes))
        if exp_note_count >= orig_note_count and exp_note_count > 0:
            return expanded
    except Exception:
        pass
    return score


def import_musicxml_file(file_path: Path, fallback_title: str = "Imported Score") -> ImportedMusicXML:
    """Parse a `.musicxml` / `.xml` / `.mxl` score preserving original MusicXML verbatim.

    Expands repeats/voltas for playback notes & measure timings (matching MuseScore and
    Verovio's expanded timemap) while keeping the original compact MusicXML for SVG display.
    """
    import music21  # type: ignore

    xml_text = read_musicxml_text(file_path)
    title = _extract_title_from_xml(xml_text, fallback_title)

    # Parse via music21 directly from the extracted XML string
    score = music21.converter.parseData(xml_text, format="musicxml")
    playback_score = _expand_score_repeats_safe(score, music21)

    # Build piecewise tempo-aware seconds map.
    # Standard MusicXML / MIDI / music21 / MuseScore default when no tempo marking exists is 120 BPM.
    # Important: `score.metronomeMarkBoundaries()` synthesizes a default 120 BPM mark when none exists,
    # so only trust boundary segments when explicit MetronomeMarks are present in the score.
    bpm = 120.0
    tempo_segments: List[tuple[float, float, float]] = []  # (start_ql, end_ql, qpm)
    try:
        mm_list = [
            mm
            for mm in playback_score.recurse().getElementsByClass(music21.tempo.MetronomeMark)
            if mm.getQuarterBPM() is not None and 20.0 <= float(mm.getQuarterBPM()) <= 280.0
        ]
        if mm_list:
            bpm = round(float(mm_list[0].getQuarterBPM()), 1)
            bounds = playback_score.metronomeMarkBoundaries()
            for start_ql, end_ql, mm_obj in bounds:
                qpm_val = mm_obj.getQuarterBPM() if mm_obj is not None else None
                eff_qpm = float(qpm_val) if (qpm_val and 20.0 <= float(qpm_val) <= 280.0) else bpm
                s_q = float(start_ql)
                e_q = float(end_ql) if end_ql is not None and math.isfinite(float(end_ql)) else float("inf")
                if e_q > s_q:
                    tempo_segments.append((s_q, e_q, eff_qpm))
        else:
            xml_bpm = _extract_xml_sound_tempo(xml_text)
            if xml_bpm is not None:
                bpm = xml_bpm
    except Exception:
        tempo_segments = []

    sec_per_quarter = 60.0 / bpm

    # Time signature
    time_sig = "4/4"
    try:
        ts_list = list(playback_score.recurse().getElementsByClass(music21.meter.TimeSignature))
        if ts_list:
            time_sig = str(ts_list[0].ratioString)
    except Exception:
        pass

    # Key signature
    key_sig = "C Major"
    try:
        ks_list = list(playback_score.recurse().getElementsByClass(music21.key.KeySignature))
        if ks_list:
            k = ks_list[0].asKey()
            tonic = k.tonic.name.replace("-", "b")
            mode = "Minor" if k.mode == "minor" else "Major"
            key_sig = f"{tonic} {mode}"
        else:
            k = score.analyze("key")
            tonic = k.tonic.name.replace("-", "b")
            mode = "Minor" if k.mode == "minor" else "Major"
            key_sig = f"{tonic} {mode}"
    except Exception:
        pass

    # Piecewise quarterLength -> seconds converter honoring mid-score tempo changes
    def _ql_to_sec(ql: float) -> float:
        target = max(0.0, float(ql))
        if not tempo_segments:
            return target * sec_per_quarter
        acc_sec = 0.0
        cursor = 0.0
        for seg_s, seg_e, seg_qpm in tempo_segments:
            if target <= cursor:
                break
            if seg_s > cursor:
                gap = min(target, seg_s) - cursor
                acc_sec += gap * sec_per_quarter
                cursor += gap
            if target <= cursor:
                break
            if seg_e > cursor:
                span = min(target, seg_e) - cursor
                acc_sec += span * (60.0 / seg_qpm)
                cursor += span
        if target > cursor:
            last_qpm = tempo_segments[-1][2] if tempo_segments else bpm
            acc_sec += (target - cursor) * (60.0 / last_qpm)
        return acc_sec

    def _infer_part_hand(part_obj: Any, p_idx: int, total_parts: int) -> Optional[str]:
        """Resolve piano hand ('R' / 'L') from music21 PartStaff ID, part order, or primary clef."""
        pid = str(getattr(part_obj, "id", "") or "")
        if pid.endswith("Staff1") or pid.endswith("-1"):
            return "R"
        if pid.endswith("Staff2") or pid.endswith("-2"):
            return "L"

        # Inspect clefs declared in this part
        first_clef = None
        try:
            clefs = list(part_obj.recurse().getElementsByClass(music21.clef.Clef))
            if clefs:
                first_clef = clefs[0]
        except Exception:
            first_clef = None

        if total_parts == 2:
            # Handle standard Grand Staff (Part 0 = RH, Part 1 = LH), including inverted clef order
            if p_idx == 0 and isinstance(first_clef, music21.clef.BassClef):
                try:
                    other_clefs = list(parts[1].recurse().getElementsByClass(music21.clef.Clef))
                    if other_clefs and isinstance(other_clefs[0], music21.clef.TrebleClef):
                        return "L"
                except Exception:
                    pass
            if p_idx == 1 and isinstance(first_clef, music21.clef.TrebleClef):
                try:
                    other_clefs = list(parts[0].recurse().getElementsByClass(music21.clef.Clef))
                    if other_clefs and isinstance(other_clefs[0], music21.clef.BassClef):
                        return "R"
                except Exception:
                    pass
            return "R" if p_idx == 0 else "L"

        if total_parts > 2:
            if isinstance(first_clef, music21.clef.BassClef):
                return "L"
            if isinstance(first_clef, music21.clef.TrebleClef):
                return "R"
            return "R" if p_idx == 0 else "L"

        # Single-part score: only assign fixed hand if exclusively bass clef; else split by pitch
        if isinstance(first_clef, music21.clef.BassClef):
            return "L"
        return None

    # Extract per-part / per-staff timed notes from the repeat-expanded playback score
    raw_notes: List[Dict[str, Any]] = []
    parts = (
        list(playback_score.parts)
        if hasattr(playback_score, "parts") and len(playback_score.parts) > 0
        else [playback_score]
    )

    for p_idx, part in enumerate(parts):
        part_default_hand = _infer_part_hand(part, p_idx, len(parts))
        flat_part = part.flatten()

        for el in flat_part.notes:
            # ChordSymbol subclasses Chord in music21; never turn printed <harmony> labels into played notes
            if isinstance(el, music21.harmony.Harmony):
                continue
            onset_ql = float(el.offset)
            onset_sec = round(_ql_to_sec(onset_ql), 4)
            dur_ql = max(0.0625, float(el.quarterLength))
            end_sec = _ql_to_sec(onset_ql + dur_ql)
            offset_sec = round(max(onset_sec + 0.06, end_sec), 4)

            # Determine staff -> hand (music21 splits Grand Staff into PartStaffs rather than setting el.staff)
            staff_num = getattr(el, "staff", None)
            if staff_num in (2, "2"):
                hand = "L"
            elif staff_num in (1, "1"):
                hand = "R"
            elif part_default_hand is not None:
                hand = part_default_hand
            else:
                # Single-staff fallback by pitch
                first_midi = el.pitch.midi if isinstance(el, music21.note.Note) else el.pitches[0].midi
                hand = "L" if first_midi < 60 else "R"

            # Extract fingering if present
            fingers: List[Optional[int]] = []
            for art in getattr(el, "articulations", []) or []:
                if isinstance(art, music21.articulations.Fingering):
                    try:
                        f_int = int(str(art.fingerNumber).strip())
                        if 1 <= f_int <= 5:
                            fingers.append(f_int)
                    except Exception:
                        pass

            vel = 78
            try:
                if el.volume and el.volume.velocity is not None:
                    vel = int(max(18, min(127, el.volume.velocity)))
            except Exception:
                pass

            if isinstance(el, music21.note.Note):
                # Skip tied continuation notes so playback doesn't re-strike tied notes
                if el.tie and el.tie.type in ("stop", "continue"):
                    continue
                midi_p = int(max(21, min(108, el.pitch.midi)))
                raw_notes.append(
                    {
                        "pitch": midi_p,
                        "onset": onset_sec,
                        "offset": offset_sec,
                        "velocity": vel,
                        "hand": hand,
                        "hand_locked": True,
                        "finger": fingers[0] if fingers else None,
                        "finger_locked": bool(fingers),
                    }
                )
            elif isinstance(el, music21.chord.Chord):
                for idx_c, n_obj in enumerate(el.notes):
                    if n_obj.tie and n_obj.tie.type in ("stop", "continue"):
                        continue
                    midi_p = int(max(21, min(108, n_obj.pitch.midi)))
                    f_val = fingers[idx_c] if idx_c < len(fingers) else None
                    raw_notes.append(
                        {
                            "pitch": midi_p,
                            "onset": onset_sec,
                            "offset": offset_sec,
                            "velocity": vel,
                            "hand": hand,
                            "hand_locked": True,
                            "finger": f_val,
                            "finger_locked": f_val is not None,
                        }
                    )

    raw_notes.sort(key=lambda x: (float(x["onset"]), int(x["pitch"])))
    for idx, n in enumerate(raw_notes):
        n["id"] = f"n_{idx}"

    duration_sec = round(max((float(n["offset"]) for n in raw_notes), default=4.0) + 0.4, 3)

    # Extract measure boundaries from the first part (using piecewise tempo-aware timings)
    measures: List[Dict[str, Any]] = []
    try:
        m_elems = list(parts[0].getElementsByClass(music21.stream.Measure))
        for m_i, m in enumerate(m_elems):
            m_ql_start = float(m.offset)
            m_dur_ql = float(m.barDuration.quarterLength) if m.barDuration else max(0.5, float(m.quarterLength))
            m_start = _ql_to_sec(m_ql_start)
            m_end = _ql_to_sec(m_ql_start + m_dur_ql)
            m_dur_sec = max(0.1, m_end - m_start)
            m_bpm = round((m_dur_ql * 60.0) / m_dur_sec, 1)
            m_num = int(m.number) if isinstance(m.number, int) and m.number > 0 else (m_i + 1)
            measures.append(
                {
                    "number": m_num,
                    "start_sec": round(m_start, 4),
                    "end_sec": round(max(m_start + 0.1, m_end), 4),
                    "bpm": m_bpm,
                }
            )
    except Exception:
        measures = []

    if not measures:
        try:
            beats_num, beat_type = [int(x) for x in time_sig.split("/", 1)]
        except Exception:
            beats_num, beat_type = 4, 4
        m_dur = beats_num * (4.0 / beat_type) * sec_per_quarter
        n_m = max(1, int(math.ceil(duration_sec / max(0.5, m_dur))))
        for i in range(n_m):
            measures.append(
                {
                    "number": i + 1,
                    "start_sec": round(i * m_dur, 4),
                    "end_sec": round((i + 1) * m_dur, 4),
                    "bpm": bpm,
                }
            )

    # Synthesize visual density waveform for the timeline scrubber
    n_bars = 240
    density = [0.06] * n_bars
    for n in raw_notes:
        b = min(n_bars - 1, max(0, int((float(n["onset"]) / max(duration_sec, 0.2)) * n_bars)))
        density[b] += 1.0
    mx = max(density) or 1.0
    waveform = [round(min(1.0, d / mx), 3) for d in density]

    return ImportedMusicXML(
        musicxml=xml_text,
        title=title,
        bpm=bpm,
        key_signature=key_sig,
        time_signature=time_sig,
        duration_sec=duration_sec,
        notes=raw_notes,
        measures=measures,
        waveform=waveform,
    )

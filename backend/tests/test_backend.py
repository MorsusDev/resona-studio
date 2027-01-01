"""Vertical-slice verification tests for Resona Studio backend."""

from __future__ import annotations

import io
import os
import xml.etree.ElementTree as ET
from pathlib import Path

import pretty_midi
from fastapi.testclient import TestClient

from app.features.engrave.service import engrave_piano_score, split_hands_dp


def test_split_hands_inverted_onset_chords_and_trill() -> None:
    """High melody note landing 20ms BEFORE low bass note must still split cleanly (RH=high, LH=low)."""
    notes = [
        # Inverted onset: A5 (81) lands 22ms BEFORE A2 (45)
        {"id": "hi1", "pitch": 81, "onset": 1.000, "offset": 1.300, "velocity": 60},
        {"id": "lo1", "pitch": 45, "onset": 1.022, "offset": 1.700, "velocity": 45},
        # Held C#4 + fast E4/F4 trill on RH
        {"id": "tr0", "pitch": 65, "onset": 2.000, "offset": 2.060, "velocity": 65},
        {"id": "tr1", "pitch": 61, "onset": 2.008, "offset": 2.600, "velocity": 62},
        {"id": "tr2", "pitch": 64, "onset": 2.070, "offset": 2.120, "velocity": 58},
        {"id": "tr3", "pitch": 65, "onset": 2.130, "offset": 2.180, "velocity": 58},
        {"id": "tr4", "pitch": 64, "onset": 2.190, "offset": 2.240, "velocity": 58},
        # Inverted onset: Bb5 (82) lands 3ms BEFORE G2 (43)
        {"id": "hi2", "pitch": 82, "onset": 3.000, "offset": 3.500, "velocity": 76},
        {"id": "lo2", "pitch": 43, "onset": 3.003, "offset": 3.500, "velocity": 49},
    ]
    out = {n["id"]: n["hand"] for n in split_hands_dp(notes, split_point=60)}
    assert out["hi1"] == "R"
    assert out["lo1"] == "L"
    assert out["hi2"] == "R"
    assert out["lo2"] == "L"
    assert out["tr2"] == "R" and out["tr3"] == "R" and out["tr4"] == "R"


def _make_sample_midi_bytes() -> bytes:
    pm = pretty_midi.PrettyMIDI(initial_tempo=120.0)
    piano = pretty_midi.Instrument(program=0)
    # 2 bars of C major LH bass + RH arpeggio melody
    lh_pitches = [48, 55, 48, 55, 45, 52, 43, 50]
    rh_pitches = [64, 67, 72, 71, 69, 72, 71, 67]
    for i in range(8):
        t = i * 0.5
        piano.notes.append(pretty_midi.Note(velocity=75, pitch=lh_pitches[i], start=t, end=t + 0.45))
        piano.notes.append(pretty_midi.Note(velocity=92, pitch=rh_pitches[i], start=t, end=t + 0.45))
    pm.instruments.append(piano)
    buf = io.BytesIO()
    pm.write(buf)
    return buf.getvalue()


def test_engraver_grand_staff_valid_musicxml() -> None:
    notes = [
        {"id": "n0", "pitch": 48, "onset": 0.0, "offset": 0.5, "velocity": 80, "hand": "L"},
        {"id": "n1", "pitch": 64, "onset": 0.0, "offset": 0.5, "velocity": 90, "hand": "R"},
        {"id": "n2", "pitch": 67, "onset": 0.0, "offset": 0.5, "velocity": 88, "hand": "R"},
        {"id": "n3", "pitch": 55, "onset": 0.5, "offset": 1.0, "velocity": 78, "hand": "L"},
        {"id": "n4", "pitch": 72, "onset": 0.5, "offset": 1.0, "velocity": 95, "hand": "R"},
    ]
    res = engrave_piano_score(notes, title="Test Piece", bpm=120.0, time_signature="4/4", quantize_grid=4)
    assert res.bpm == 120.0
    assert len(res.measures) >= 1
    assert any(n["hand"] == "L" for n in res.notes)
    assert any(n["hand"] == "R" for n in res.notes)

    root = ET.fromstring(res.musicxml)
    assert root.tag == "score-partwise"
    assert root.find(".//staves").text == "2"
    measures = root.findall(".//measure")
    assert len(measures) == len(res.measures)


def test_midi_import_edit_reengrave_and_exports(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import importlib
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.transcribe.router as tr_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(tr_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        # 1. System info
        r_sys = client.get("/api/system")
        assert r_sys.status_code == 200
        assert "model_version" in r_sys.json()

        # 2. Import MIDI directly
        mid_bytes = _make_sample_midi_bytes()
        r_up = client.post(
            "/api/transcribe",
            files={"file": ("chopin_test.mid", mid_bytes, "audio/midi")},
            data={"title": "Chopin Study Test", "quantize_grid": "4"},
        )
        assert r_up.status_code == 200
        job = r_up.json()
        assert job["status"] == "done"
        song_id = job["song_id"]

        # 3. Fetch full song & verify Grand Staff MusicXML
        r_song = client.get(f"/api/songs/{song_id}")
        assert r_song.status_code == 200
        song = r_song.json()
        assert song["note_count"] == 16
        assert "<staves>2</staves>" in song["musicxml"]

        # 4. Flip a note's hand + re-engrave
        notes = song["notes"]
        notes[0]["hand"] = "R" if notes[0]["hand"] == "L" else "L"
        notes[0]["hand_locked"] = True
        r_upd = client.put(f"/api/songs/{song_id}/notes", json={"notes": notes, "re_engrave": True})
        assert r_upd.status_code == 200
        assert r_upd.json()["notes"][0]["hand_locked"] is True

        # 5. Export MIDI + MusicXML
        r_mid = client.get(f"/api/songs/{song_id}/export/midi")
        assert r_mid.status_code == 200
        assert r_mid.content[:4] == b"MThd"

        r_xml = client.get(f"/api/songs/{song_id}/export/musicxml")
        assert r_xml.status_code == 200
        assert b"<score-partwise" in r_xml.content

        # 6. Delete cleanup
        r_del = client.delete(f"/api/songs/{song_id}")
        assert r_del.status_code == 200


def test_rubato_beat_grid_engraving_and_musicxml_import(tmp_path: Path, monkeypatch) -> None:
    """Verify variable-tempo rubato beat-grid engraving, lossless MusicXML import, and /api/plugins."""
    from app.features.engrave.beat_tracker import build_rubato_beat_grid

    # Construct a 4-bar 3/4 rubato waltz accelerating from 100 BPM to 135 BPM
    downbeats = [0.0, 1.80, 3.45, 4.90, 6.23]
    beats = [0.0, 0.60, 1.20, 1.80, 2.35, 2.90, 3.45, 3.93, 4.42, 4.90, 5.34, 5.79, 6.23]
    grid = build_rubato_beat_grid(
        beats,
        downbeats,
        duration_sec=6.23,
        requested_time_sig="3/4",
        source="beat_this",
    )
    assert grid is not None
    assert grid["time_signature"] == "3/4"
    assert len(grid["measures"]) >= 4
    # First bar slower than fourth bar
    assert grid["measures"][0]["bpm"] < grid["measures"][3]["bpm"]

    notes = [
        {"id": "n0", "pitch": 45, "onset": 0.01, "offset": 0.55, "velocity": 72},
        {"id": "n1", "pitch": 64, "onset": 0.60, "offset": 1.15, "velocity": 84},
        {"id": "n2", "pitch": 69, "onset": 1.20, "offset": 1.75, "velocity": 86},
        {"id": "n3", "pitch": 45, "onset": 1.80, "offset": 2.30, "velocity": 75},
        {"id": "n4", "pitch": 72, "onset": 3.45, "offset": 4.20, "velocity": 92},
        {"id": "n5", "pitch": 52, "onset": 4.90, "offset": 5.50, "velocity": 78},
    ]
    engraved = engrave_piano_score(notes, title="Rubato Waltz", time_signature="3/4", beat_grid=grid)
    assert engraved.time_signature == "3/4"
    assert engraved.beat_grid is not None
    root = ET.fromstring(engraved.musicxml)
    sounds = root.findall(".//sound[@tempo]")
    assert len(sounds) >= 4  # Per-measure variable tempo tags emitted for Verovio sync

    # Round-trip the generated MusicXML through the direct MusicXML importer endpoint
    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import importlib
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.core.plugins as plug_mod
    import app.features.transcribe.router as tr_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(plug_mod)
    importlib.reload(tr_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        r_plug = client.get("/api/plugins")
        assert r_plug.status_code == 200
        plugs = {p["id"]: p for p in r_plug.json()}
        assert "beat_this" in plugs and "url_import" in plugs and "stem_separator" in plugs

        r_xml_up = client.post(
            "/api/transcribe",
            files={"file": ("waltz.musicxml", engraved.musicxml.encode("utf-8"), "application/xml")},
            data={"title": "Imported Waltz"},
        )
        assert r_xml_up.status_code == 200
        job = r_xml_up.json()
        assert job["status"] == "done"
        song = client.get(f"/api/songs/{job['song_id']}").json()
        assert song["note_count"] == 6
        assert song["time_signature"] == "3/4"
        assert "Rubato Waltz" in song["musicxml"]  # Original MusicXML preserved verbatim


def test_stem_isolation_dual_audio_and_cleanup(tmp_path: Path, monkeypatch) -> None:
    """Verify dual-audio storage (?source=mix|piano), stem isolation wiring, and clean file deletion."""
    import importlib
    import time
    from types import SimpleNamespace
    import numpy as np
    import soundfile as sf

    from app.features.transcribe.stem_separator import get_stem_model_label, normalize_stem_model

    assert normalize_stem_model("bs_roformer_sw") == "bs_roformer_sw"
    assert normalize_stem_model("htdemucs_6s") == "htdemucs_6s"
    assert normalize_stem_model("unknown_model") == "bs_roformer_sw"
    assert "HTDemucs" in get_stem_model_label("htdemucs_6s")

    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.transcribe.router as tr_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(tr_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    sr = 16000
    t = np.linspace(0, 1.0, sr, endpoint=False, dtype=np.float32)
    mix_wav = 0.25 * np.sin(2 * np.pi * 440.0 * t)
    stem_wav = 0.25 * np.sin(2 * np.pi * 523.25 * t)

    mix_buf = io.BytesIO()
    sf.write(mix_buf, mix_wav, sr, format="WAV")
    mix_bytes = mix_buf.getvalue()

    seen_calls: dict[str, object] = {}

    def _fake_isolate(input_audio: Path, output_path: Path, *, model_key: str, device: str, on_progress=None) -> Path:
        seen_calls["stem_input"] = input_audio
        seen_calls["stem_model"] = model_key
        sf.write(output_path, stem_wav, sr, format="FLAC")
        return output_path

    class _FakeTranscriber:
        device = "cpu"
        cfg = SimpleNamespace(
            calibrated_note_bias=1.2,
            audio=SimpleNamespace(frame_duration_sec=0.02),
        )

        def transcribe(self, audio_path: Path, **_kwargs):
            seen_calls["amt_input"] = Path(audio_path)
            return SimpleNamespace(
                notes=[
                    SimpleNamespace(pitch=60, onset=0.0, offset=0.5, velocity=84),
                    SimpleNamespace(pitch=64, onset=0.5, offset=1.0, velocity=88),
                ],
                pedals=np.zeros((50, 3), dtype=np.float32),
                duration_sec=1.0,
                elapsed_sec=0.1,
                realtime_factor=10.0,
            )

    monkeypatch.setattr(tr_mod, "isolate_piano_stem", _fake_isolate)
    monkeypatch.setattr(tr_mod, "get_transcriber", lambda device="cpu": _FakeTranscriber())

    with TestClient(main_mod.app) as client:
        r_up = client.post(
            "/api/transcribe",
            files={"file": ("band_track.wav", mix_bytes, "audio/wav")},
            data={
                "title": "Full Mix Song",
                "isolate_piano": "true",
                "stem_model": "htdemucs_6s",
                "rubato_beat_track": "false",
                "device": "cpu",
            },
        )
        assert r_up.status_code == 200
        job_id = r_up.json()["job_id"]

        final = None
        for _ in range(600):
            final = client.get(f"/api/transcribe/{job_id}").json()
            if final["status"] in ("done", "error"):
                break
            time.sleep(0.05)
        assert final is not None and final["status"] == "done", f"Unexpected job state: {final}"
        song_id = final["song_id"]

        # Resona-AMT must have received the isolated piano stem, NOT the raw full mix
        assert seen_calls["stem_model"] == "htdemucs_6s"
        assert str(seen_calls["amt_input"]).endswith("_piano.flac")

        song = client.get(f"/api/songs/{song_id}").json()
        assert song["has_audio"] is True
        assert song["has_piano_stem"] is True
        assert "piano_stem_path" not in song
        assert song["settings"]["isolate_piano"] is True
        assert song["settings"]["stem_model"] == "htdemucs_6s"

        # Both full mix and isolated piano stem stream cleanly via ?source=mix|piano
        r_mix = client.get(f"/api/songs/{song_id}/audio?source=mix")
        r_piano = client.get(f"/api/songs/{song_id}/audio?source=piano")
        assert r_mix.status_code == 200 and len(r_mix.content) > 100
        assert r_piano.status_code == 200 and r_piano.content[:4] == b"fLaC"

        # Deleting the song removes both audio files from disk
        stem_file = cfg_mod.AUDIO_DIR / f"{song_id}_piano.flac"
        mix_file = cfg_mod.AUDIO_DIR / f"{song_id}.wav"
        assert stem_file.exists() and mix_file.exists()
        assert client.delete(f"/api/songs/{song_id}").status_code == 200
        assert not stem_file.exists() and not mix_file.exists()


def test_omr_scan_merge_and_acoustic_ws_follower(tmp_path: Path, monkeypatch) -> None:
    """Verify multi-page MusicXML stitching, /api/transcribe/scan, and WS /ws/follow/{song_id} OLTW."""
    import importlib
    import time
    import numpy as np

    from app.features.transcribe.omr_scanner import merge_musicxml_pages

    # Build two single-page MusicXML docs and verify continuous multi-page stitching
    page1_notes = [
        {"id": "p1_0", "pitch": 60, "onset": 0.0, "offset": 0.5, "velocity": 85},
        {"id": "p1_1", "pitch": 64, "onset": 0.5, "offset": 1.0, "velocity": 85},
        {"id": "p1_2", "pitch": 67, "onset": 1.0, "offset": 1.5, "velocity": 85},
        {"id": "p1_3", "pitch": 72, "onset": 1.5, "offset": 2.0, "velocity": 85},
    ]
    page2_notes = [
        {"id": "p2_0", "pitch": 69, "onset": 0.0, "offset": 0.5, "velocity": 85},
        {"id": "p2_1", "pitch": 65, "onset": 0.5, "offset": 1.0, "velocity": 85},
        {"id": "p2_2", "pitch": 62, "onset": 1.0, "offset": 1.5, "velocity": 85},
        {"id": "p2_3", "pitch": 60, "onset": 1.5, "offset": 2.0, "velocity": 85},
    ]
    xml1 = engrave_piano_score(page1_notes, title="Page 1", bpm=120.0, time_signature="4/4").musicxml
    xml2 = engrave_piano_score(page2_notes, title="Page 2", bpm=120.0, time_signature="4/4").musicxml
    merged = merge_musicxml_pages([xml1, xml2], title="Scanned 2-Page Etude")
    root = ET.fromstring(merged)
    measures = root.findall(".//part/measure")
    assert len(measures) >= 2
    assert [m.get("number") for m in measures] == [str(i + 1) for i in range(len(measures))]

    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.transcribe.router as tr_mod
    import app.features.practice.router as prac_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(tr_mod)
    importlib.reload(prac_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    monkeypatch.setattr(tr_mod, "scan_sheet_to_musicxml", lambda *_a, **_kw: merged)

    with TestClient(main_mod.app) as client:
        # 1. Scan a PNG via POST /api/transcribe/scan
        r_scan = client.post(
            "/api/transcribe/scan",
            files={"file": ("etude_p1.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
            data={"title": "Scanned 2-Page Etude"},
        )
        assert r_scan.status_code == 200
        job_id = r_scan.json()["job_id"]

        final = None
        for _ in range(50):
            final = client.get(f"/api/transcribe/{job_id}").json()
            if final["status"] in ("done", "error"):
                break
            time.sleep(0.05)
        assert final is not None and final["status"] == "done", f"Unexpected OMR job: {final}"
        song_id = final["song_id"]

        song = client.get(f"/api/songs/{song_id}").json()
        assert song["note_count"] == 8
        assert song["settings"]["source"] == "omr_scan"

        # 2. Stream synthesized acoustic audio of the exact 8 notes (played at ~0.85x rubato) over WS /ws/follow/{song_id}
        sr = 16000
        played_pitches = [60, 64, 67, 72, 69, 65, 62, 60]
        segs = []
        for p in played_pitches:
            n_samp = 9600  # 0.60s exact multiple of 1600-sample (100ms) WS chunk
            tt = np.arange(n_samp, dtype=np.float32) / sr
            f0 = 440.0 * (2.0 ** ((p - 69) / 12.0))
            env = np.exp(-tt * 2.0)
            seg = 0.35 * env * (np.sin(2 * np.pi * f0 * tt) + 0.35 * np.sin(2 * np.pi * 2 * f0 * tt))
            segs.append(seg)
        pcm_f32 = np.concatenate(segs)
        pcm_i16 = np.clip(pcm_f32 * 32767.0, -32768, 32767).astype(np.int16)

        with client.websocket_connect(f"/ws/follow/{song_id}?sr={sr}&transpose=0&start=0") as ws:
            init_msg = ws.receive_json()
            assert init_msg["ready"] is True
            assert init_msg["measure"] == 1

            last_state = init_msg
            chunk = 1600  # 100ms chunks
            for i in range(0, len(pcm_i16), chunk):
                ws.send_bytes(pcm_i16[i : i + chunk].tobytes())
                last_state = ws.receive_json()

            # Cursor must have tracked smoothly forward across bar 1 -> bar 2
            assert last_state["time_sec"] > 2.2
            assert last_state["measure"] >= 2
            assert last_state["confidence"] > 0.3

            # Verify seek command resets cursor cleanly
            ws.send_json({"type": "seek", "time_sec": 0.0})
            reset_state = ws.receive_json()
            assert reset_state["time_sec"] == 0.0
            assert reset_state["measure"] == 1


def test_annotations_meta_tags_and_dtw_compare(tmp_path: Path, monkeypatch) -> None:
    """Verify score annotations, piece status/tags, and pure-Python DTW take comparison."""
    import importlib

    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.transcribe.router as tr_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(tr_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        # 1. Create reference piece via MIDI import
        r_ref = client.post(
            "/api/transcribe",
            files={"file": ("ref_study.mid", _make_sample_midi_bytes(), "audio/midi")},
            data={"title": "Reference Study"},
        )
        assert r_ref.status_code == 200
        ref_id = r_ref.json()["song_id"]
        ref_song = client.get(f"/api/songs/{ref_id}").json()

        # 2. Persist measure annotations and verify round-trip
        annots = [
            {"id": "a1", "measure": 1, "text": "bring out melody", "color": "amber"},
            {"id": "a2", "measure": 2, "text": "rit.", "color": "blue"},
        ]
        r_ann = client.put(f"/api/songs/{ref_id}/annotations", json={"annotations": annots})
        assert r_ann.status_code == 200
        assert len(client.get(f"/api/songs/{ref_id}").json()["annotations"]) == 2

        # 3. Update status + custom tags and verify list & detail
        r_meta = client.put(
            f"/api/songs/{ref_id}/meta",
            json={"status": "polishing", "tags": ["Chopin", "Recital", "chopin"]},
        )
        assert r_meta.status_code == 200
        assert r_meta.json()["status"] == "polishing"
        assert r_meta.json()["tags"] == ["Chopin", "Recital"]  # deduplicated case-insensitively

        # 4. Create a simulated user MIDI take played ~15% slower with 1 missed note
        take_notes = []
        for idx, n in enumerate(ref_song["notes"]):
            if idx == 3:
                continue  # Simulate 1 missed note
            take_notes.append(
                {
                    "id": f"tk_{idx}",
                    "pitch": n["pitch"],
                    "onset": round(n["onset"] * 1.15 + 0.01 * (idx % 3), 4),
                    "offset": round(n["offset"] * 1.15, 4),
                    "velocity": n["velocity"],
                    "hand": n["hand"],
                }
            )
        r_take = client.post("/api/songs/midi-take", json={"title": "My Take 1", "notes": take_notes})
        assert r_take.status_code == 200
        take_id = r_take.json()["id"]

        # 5. Run DTW comparison against reference
        r_cmp = client.post(f"/api/songs/{ref_id}/compare-take", json={"take_song_id": take_id})
        assert r_cmp.status_code == 200
        cmp_res = r_cmp.json()
        assert cmp_res["accuracy_pct"] >= 85.0
        assert cmp_res["matched_count"] >= 14
        assert cmp_res["missed_count"] >= 1
        assert 1.05 <= cmp_res["tempo_ratio"] <= 1.25
        assert len(cmp_res["per_bar"]) >= 1


def test_blank_song_and_soundfont_addon(tmp_path, monkeypatch):
    """Verify creating a blank composition track and offline SoundFont add-on listing."""
    import app.core.config as cfg
    import app.core.db as db_mod
    import app.features.library.router as lib_mod
    from app.main import app

    monkeypatch.setattr(cfg, "DATA_DIR", tmp_path)
    monkeypatch.setattr(cfg, "AUDIO_DIR", tmp_path / "audio")
    monkeypatch.setattr(cfg, "SCORES_DIR", tmp_path / "scores")
    monkeypatch.setattr(cfg, "SOUNDFONTS_DIR", tmp_path / "soundfonts")
    monkeypatch.setattr(cfg, "DB_PATH", tmp_path / "library.sqlite3")
    monkeypatch.setattr(db_mod, "DB_PATH", tmp_path / "library.sqlite3")
    monkeypatch.setattr(lib_mod, "SCORES_DIR", tmp_path / "scores")
    cfg.ensure_data_dirs()
    db_mod.init_db()

    with TestClient(app) as client:
        r = client.post("/api/songs/blank", json={"title": "Sketch 1", "bpm": 120, "time_signature": "3/4", "bars": 8})
        assert r.status_code == 200
        song = r.json()
        assert song["title"] == "Sketch 1"
        assert song["note_count"] == 0
        assert len(song["measures"]) == 8
        assert "<measure number=\"8\">" in song["musicxml"]

        r_plug = client.get("/api/plugins")
        assert r_plug.status_code == 200
        ids = {p["id"] for p in r_plug.json()}
        assert "piano_soundfonts" in ids


def test_ensure_ffmpeg_on_path_shims_versioned_binary(tmp_path: Path, monkeypatch) -> None:
    """Versioned imageio-ffmpeg binaries (e.g. ffmpeg-win-x86_64-v7.1.exe) must be shimmed to `ffmpeg(.exe)` on PATH."""
    import shutil
    import sys
    import app.core.plugins as plug_mod

    fake_versioned = tmp_path / "site-packages" / "imageio_ffmpeg" / "binaries" / (
        "ffmpeg-win-x86_64-v7.1.exe" if sys.platform == "win32" else "ffmpeg-linux-x86_64-v7.1"
    )
    fake_versioned.parent.mkdir(parents=True, exist_ok=True)
    fake_versioned.write_bytes(b"MZ-fake-ffmpeg-binary-payload")

    monkeypatch.setattr(plug_mod, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(plug_mod, "resolve_ffmpeg_exe", lambda: str(fake_versioned))
    monkeypatch.setenv("PATH", "")

    resolved = plug_mod.ensure_ffmpeg_on_path()
    assert resolved is not None
    expected_name = "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"
    assert Path(resolved).name == expected_name
    assert Path(resolved).exists()
    assert Path(resolved).read_bytes() == fake_versioned.read_bytes()
    which_ff = shutil.which("ffmpeg")
    assert which_ff is not None
    assert Path(which_ff).resolve() == Path(resolved).resolve()


def test_stem_separator_normalizes_non_pcm_subtype_before_separate(tmp_path: Path, monkeypatch) -> None:
    """Non-PCM_16/24 inputs (MP3/OGG/32-bit float WAV) must be converted to PCM_16 WAV before audio-separator."""
    import sys
    import types
    import numpy as np
    import soundfile as sf
    import app.features.transcribe.stem_separator as sep_mod

    sr = 16000
    wave = 0.2 * np.sin(2 * np.pi * 440.0 * np.linspace(0, 0.25, sr // 4, dtype=np.float32))
    float_wav = tmp_path / "float32_mix.wav"
    sf.write(str(float_wav), wave, sr, format="WAV", subtype="FLOAT")
    assert sf.info(str(float_wav)).subtype == "FLOAT"

    seen: dict[str, object] = {}

    class _FakeSeparator:
        def __init__(self, **kwargs):
            self.output_dir = Path(kwargs["output_dir"])

        def load_model(self, model_filename: str):
            seen["model_filename"] = model_filename

        def separate(self, path_str: str):
            p = Path(path_str)
            seen["sep_input_subtype"] = sf.info(str(p)).subtype
            out_file = self.output_dir / "track_(piano)_BS-Roformer-SW.flac"
            sf.write(str(out_file), wave, sr, format="FLAC", subtype="PCM_16")
            return [out_file.name]

    fake_audio_sep = types.ModuleType("audio_separator")
    fake_sep_sub = types.ModuleType("audio_separator.separator")
    fake_sep_sub.Separator = _FakeSeparator  # type: ignore[attr-defined]
    fake_audioread = types.ModuleType("audioread")

    monkeypatch.setitem(sys.modules, "audio_separator", fake_audio_sep)
    monkeypatch.setitem(sys.modules, "audio_separator.separator", fake_sep_sub)
    monkeypatch.setitem(sys.modules, "audioread", fake_audioread)
    monkeypatch.setattr(sep_mod, "MODELS_DIR", tmp_path / "models")
    monkeypatch.setattr(sep_mod, "ensure_data_dirs", lambda: None)
    monkeypatch.setattr(sep_mod, "ensure_ffmpeg_on_path", lambda: "ffmpeg")
    monkeypatch.setattr(sep_mod, "release_gpu_transcriber", lambda: None)

    out_flac = tmp_path / "out_piano.flac"
    res = sep_mod.isolate_piano_stem(float_wav, out_flac, model_key="bs_roformer_sw", device="cpu")
    assert res == out_flac
    assert out_flac.exists()
    assert seen["sep_input_subtype"] == "PCM_16"


def test_musicxml_importer_preserves_grand_staff_hands_and_piecewise_tempo(tmp_path: Path) -> None:
    """Treble-staff notes below C4 must remain RH, bass-staff notes above C4 must remain LH, and tempo changes must apply."""
    from app.features.engrave.musicxml_importer import import_musicxml_file

    xml = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>60</per-minute></metronome></direction-type><sound tempo="60"/></direction>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>A</step><octave>3</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/></direction>
      <note><pitch><step>B</step><octave>3</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>16</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>"""
    xml_path = tmp_path / "grand_staff_hands.musicxml"
    xml_path.write_text(xml, encoding="utf-8")

    imported = import_musicxml_file(xml_path, fallback_title="Grand Staff Test")
    by_pitch = {n["pitch"]: n for n in imported.notes}
    # Staff 1 notes below Middle C (G3=55, A3=57, B3=59) must stay Right Hand
    assert by_pitch[55]["hand"] == "R"
    assert by_pitch[57]["hand"] == "R"
    assert by_pitch[59]["hand"] == "R"
    # Staff 2 note above Middle C (E4=64) must stay Left Hand
    assert by_pitch[64]["hand"] == "L"
    assert by_pitch[48]["hand"] == "L"
    # Measure 1 @ 60 BPM = 4.0s, Measure 2 @ 120 BPM = 2.0s (ends at 6.0s)
    assert abs(imported.measures[0]["end_sec"] - 4.0) < 0.05
    assert abs(imported.measures[1]["end_sec"] - 6.0) < 0.05


def test_omr_page_merge_preserves_clef_changes_and_sanitizes_extreme_octaves() -> None:
    """Multi-page OMR merge must keep cross-page clef changes and clamp extreme ledger-line octave glitches."""
    from app.features.transcribe.omr_scanner import merge_musicxml_pages, sanitize_omr_musicxml

    page1 = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions><staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>C</step><octave>-1</octave></pitch><duration>16</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <attributes><clef number="2"><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>16</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>"""

    # Page 2 resets staff 2 back to F clef (must be KEPT!) while staff 1 stays G clef (redundant, dropped)
    page2 = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions><staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>C</step><octave>2</octave></pitch><duration>16</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>"""

    merged = merge_musicxml_pages([page1, page2], title="Claudio Test")
    root = ET.fromstring(merged)
    measures = root.findall(".//part/measure")
    assert len(measures) == 3

    # Measure 1 had <octave>-1</octave> -> must be clamped into playable piano range (>= octave 1 for C)
    m1_octaves = [int(el.text) for el in measures[0].findall(".//pitch/octave") if el.text]
    assert all(o >= 1 for o in m1_octaves)

    # Measure 3 (first bar of page 2) must KEEP the F clef on staff 2 because page 1 ended in G clef on staff 2
    m3_clefs = {(c.attrib.get("number"), c.findtext("sign")) for c in measures[2].findall(".//attributes/clef")}
    assert ("2", "F") in m3_clefs
    assert ("1", "G") not in m3_clefs

    # Standalone extreme bass-clef high outlier (>C6 on F clef) also gets folded cleanly
    wild = sanitize_omr_musicxml(
        """<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list>
        <part id="P1"><measure number="1"><attributes><divisions>4</divisions><staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>
        <note><pitch><step>C</step><octave>9</octave></pitch><duration>16</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
        </measure></part></score-partwise>"""
    )
    wild_oct = int(ET.fromstring(wild).findtext(".//pitch/octave") or "9")
    assert wild_oct <= 5


def test_engraver_auto_32nd_runs_and_per_bar_grid() -> None:
    """Slow 60 BPM score with a rapid ~125ms descending/ascending run must upgrade to divisions=8 (32nd notes)."""
    notes = []
    # Sparse 4-bar intro (quarter/half notes at 60 BPM)
    for b in range(4):
        t = b * 4.0
        notes.append({"id": f"i_{b}", "pitch": 64 + b, "onset": t, "offset": t + 1.8, "velocity": 75, "hand": "R"})
        notes.append({"id": f"ib_{b}", "pitch": 45, "onset": t, "offset": t + 3.5, "velocity": 70, "hand": "L"})
    # Bar 5: fast 16-note descending/ascending run (~125ms per note = 32nd notes at 60 BPM)
    run_pitches = [76, 74, 72, 71, 69, 67, 65, 64, 65, 67, 69, 71, 72, 74, 76, 79]
    for idx, p in enumerate(run_pitches):
        t = 16.0 + idx * 0.125
        notes.append({"id": f"r_{idx}", "pitch": p, "onset": t, "offset": t + 0.115, "velocity": 88, "hand": "R"})

    engraved = engrave_piano_score(notes, title="Ko Ki Run Test", bpm=60.0, time_signature="4/4", quantize_grid=4)
    root = ET.fromstring(engraved.musicxml)
    assert root.findtext(".//attributes/divisions") == "8"
    types = [el.text for el in root.findall(".//note/type")]
    assert "32nd" in types
    beams3 = [el.text for el in root.findall(".//beam[@number='3']")]
    assert len(beams3) >= 4


def test_ensure_decodable_audio_normalizes_mp3_via_ffmpeg(tmp_path: Path, monkeypatch) -> None:
    """Lossy .mp3 uploads must be decoded to lossless .flac via FFmpeg when available to strip priming delay."""
    import numpy as np
    import soundfile as sf
    import app.features.transcribe.router as tr_mod

    monkeypatch.setattr(tr_mod, "AUDIO_DIR", tmp_path)
    fake_mp3 = tmp_path / "song123.mp3"
    fake_mp3.write_bytes(b"fake-mp3")

    # Simulate soundfile succeeding on .mp3 (libsndfile/libmpg123) while FFmpeg is installed
    monkeypatch.setattr(tr_mod.sf, "info", lambda p: object())
    monkeypatch.setattr(tr_mod, "resolve_ffmpeg_exe", lambda: "ffmpeg")

    called = {"ffmpeg": False}

    def _fake_run(cmd, capture_output=True, text=True):
        called["ffmpeg"] = True
        out_p = Path(cmd[-1])
        sr = 16000
        sf.write(str(out_p), np.zeros(sr // 10, dtype=np.float32), sr, format="FLAC")
        return type("P", (), {"returncode": 0, "stderr": ""})()

    monkeypatch.setattr(tr_mod.subprocess, "run", _fake_run)
    out = tr_mod._ensure_decodable_audio(fake_mp3, "song123", "job1")
    assert called["ffmpeg"] is True
    assert out.suffix == ".flac"
    assert out.exists()
    assert not fake_mp3.exists()


def test_engraver_accidentals_24_keys_and_polyphony_accuracy() -> None:
    """Every printed note across all 24 keys must visually read to its exact MIDI pitch."""
    from app.features.engrave.notation import (
        _ALTER_TO_ACCIDENTAL,
        build_key_spelling,
        key_signature_alters,
        midi_to_step_alter_octave,
    )
    from app.features.engrave.service import _MAJOR_KEYS, _MINOR_KEYS

    nat_pc = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    acc_to_alt = {v: k for k, v in _ALTER_TO_ACCIDENTAL.items()}

    # 1. All 24 keys round-trip MIDI pitches 21..108 identically (including E#, B#, Cb wraps)
    for key_name, fifths, _ in _MAJOR_KEYS + _MINOR_KEYS:
        is_min = "Minor" in key_name
        sp = build_key_spelling(fifths, is_minor=is_min)
        ka = key_signature_alters(fifths)
        for mp in range(21, 109):
            step, alter, octv = midi_to_step_alter_octave(mp, sp)
            assert (octv + 1) * 12 + nat_pc[step] + alter == mp
        for step, alter in ka.items():
            assert sp[(nat_pc[step] + alter) % 12] == (step, alter)

    # 2. A Major key signature (F#, C#, G#) with F natural + C natural + F# sharp + F natural cancellation
    notes = [
        {"id": "n0", "pitch": 65, "onset": 0.0, "offset": 0.5, "velocity": 80, "hand": "R"},  # F4 natural
        {"id": "n1", "pitch": 66, "onset": 0.5, "offset": 1.0, "velocity": 80, "hand": "R"},  # F#4 sharp
        {"id": "n2", "pitch": 65, "onset": 1.0, "offset": 1.5, "velocity": 80, "hand": "R"},  # F4 natural again
        {"id": "n3", "pitch": 60, "onset": 1.5, "offset": 2.0, "velocity": 80, "hand": "R"},  # C4 natural
        {"id": "n4", "pitch": 41, "onset": 0.0, "offset": 1.0, "velocity": 75, "hand": "L"},  # F2 natural (bass)
        {"id": "n5", "pitch": 48, "onset": 0.0, "offset": 1.0, "velocity": 75, "hand": "L"},  # C3 natural (bass)
    ]
    eng = engrave_piano_score(
        notes, title="Accidental Test", bpm=120.0, key_signature="A Major", time_signature="4/4", skip_hand_split=True
    )
    root = ET.fromstring(eng.musicxml)
    fifths = int(root.findtext(".//key/fifths") or "0")
    assert fifths == 3
    key_alters = key_signature_alters(fifths)

    # Verify visual reading matches sounding <alter> on every single note and <accidental> precedes <staff>
    m_el = root.find(".//measure")
    assert m_el is not None
    staff_state: dict[int, dict[tuple[str, int], int]] = {1: {}, 2: {}}
    printed_accs: list[tuple[int, str, str]] = []
    for n_el in m_el.findall("note"):
        p_el = n_el.find("pitch")
        if p_el is None:
            continue
        tags = [c.tag for c in list(n_el)]
        if "accidental" in tags:
            assert tags.index("type") < tags.index("accidental") < tags.index("staff")
        st = int(n_el.findtext("staff") or "1")
        step = p_el.findtext("step") or "C"
        alter = int(p_el.findtext("alter") or "0")
        octv = int(p_el.findtext("octave") or "4")
        acc_txt = n_el.findtext("accidental")
        if acc_txt is not None:
            vis_alt = acc_to_alt[acc_txt]
            staff_state[st][(step, octv)] = vis_alt
            printed_accs.append((st, f"{step}{octv}", acc_txt))
        else:
            vis_alt = staff_state[st].get((step, octv), key_alters[step])
        assert vis_alt == alter

    assert (1, "F4", "natural") in printed_accs
    assert (1, "F4", "sharp") in printed_accs
    assert (1, "C4", "natural") in printed_accs
    assert (2, "F2", "natural") in printed_accs
    assert (2, "C3", "natural") in printed_accs


def test_opening_aware_key_detection_and_cluster_barline_alignment() -> None:
    """Modulating A Minor -> A Major piece must detect A Minor; chord straddling barline stays unified."""
    from app.features.engrave.service import detect_key_signature

    notes = []
    idx = 0
    # First 40s: clear A minor (A-C-E, D-F-A, E-G#-B)
    am_chords = [(45, 60, 64, 69), (50, 62, 65, 69), (52, 64, 68, 71), (45, 60, 64, 69)]
    for bar in range(40):
        t = bar * 1.0
        for p in am_chords[bar % 4]:
            notes.append({"id": f"a_{idx}", "pitch": p, "onset": t, "offset": t + 0.9, "velocity": 80})
            idx += 1
    # Next 80s: loud A major Trio + Coda (A-C#-E, D-F#-A, E-G#-B)
    amaj_chords = [(45, 61, 64, 69), (50, 62, 66, 69), (52, 64, 68, 71), (45, 61, 64, 69)]
    for bar in range(80):
        t = 40.0 + bar * 1.0
        for p in amaj_chords[bar % 4]:
            notes.append({"id": f"m_{idx}", "pitch": p, "onset": t, "offset": t + 0.9, "velocity": 96})
            idx += 1

    key_name, fifths, _ = detect_key_signature(notes)
    assert key_name == "A Minor"
    assert fifths == 0

    # Downbeat chord struck over 16ms straddling barline at t=2.000s (120 BPM, 4/4) must not split across bars
    bar_notes = [
        {"id": "b0", "pitch": 45, "onset": 0.0, "offset": 1.8, "velocity": 78, "hand": "L"},
        {"id": "b1", "pitch": 69, "onset": 0.0, "offset": 1.8, "velocity": 82, "hand": "R"},
        {"id": "c0", "pitch": 38, "onset": 1.988, "offset": 2.95, "velocity": 80, "hand": "L"},
        {"id": "c1", "pitch": 45, "onset": 1.994, "offset": 2.95, "velocity": 80, "hand": "L"},
        {"id": "c2", "pitch": 65, "onset": 2.004, "offset": 2.95, "velocity": 85, "hand": "R"},
    ]
    eng = engrave_piano_score(
        bar_notes, title="Cluster Snap", bpm=120.0, key_signature="A Minor", time_signature="4/4", skip_hand_split=True
    )
    root = ET.fromstring(eng.musicxml)
    measures = root.findall(".//measure")
    assert len(measures) >= 2
    m2_steps = [n.findtext("pitch/step") for n in measures[1].findall("note") if n.find("pitch") is not None]
    assert "D" in m2_steps and "A" in m2_steps and "F" in m2_steps


def test_legacy_song_auto_upgrade_preserves_musicxml_imports(tmp_path: Path, monkeypatch) -> None:
    """Opening an older v1 Resona-engraved song auto-upgrades accidentals; MusicXML imports remain verbatim."""
    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import importlib
    import time
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.transcribe.router as tr_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(tr_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        # Save a simulated legacy v1 song with stale accidental-less XML
        legacy_xml = "<score-partwise version=\"3.1\"><part-list><score-part id=\"P1\"><part-name>Piano</part-name></score-part></part-list><part id=\"P1\"><measure number=\"1\"/></part></score-partwise>"
        legacy_path = cfg_mod.SCORES_DIR / "legacy01.musicxml"
        legacy_path.write_text(legacy_xml, encoding="utf-8")
        db_mod.save_song(
            {
                "id": "legacy01",
                "title": "Legacy Song",
                "created_at": time.time(),
                "duration_sec": 2.0,
                "bpm": 120.0,
                "key_signature": "A Major",
                "time_signature": "4/4",
                "note_count": 3,
                "has_audio": False,
                "settings": {"quantize_grid": 4, "show_chords": True},
                "notes": [
                    {"id": "n0", "pitch": 45, "onset": 0.0, "offset": 1.0, "velocity": 80, "hand": "L"},
                    {"id": "n1", "pitch": 60, "onset": 0.0, "offset": 1.0, "velocity": 84, "hand": "R"},
                    {"id": "n2", "pitch": 68, "onset": 1.0, "offset": 2.0, "velocity": 84, "hand": "R"},
                ],
                "pedals": [],
                "measures": [{"number": 1, "start_sec": 0.0, "end_sec": 2.0, "bpm": 120.0}],
                "waveform": [0.5] * 10,
                "musicxml_path": str(legacy_path),
            }
        )

        # Fetching detail upgrades it to ENGRAVER_VERSION with proper <accidental> tags
        r_leg = client.get("/api/songs/legacy01")
        assert r_leg.status_code == 200
        upgraded = r_leg.json()
        assert upgraded["settings"]["engraver_version"] >= 2
        assert "<accidental>" in upgraded["musicxml"]

        # Save a verbatim MusicXML import without engraver_version and ensure it is NEVER rewritten
        verbatim_xml = legacy_xml.replace("Piano", "Verbatim Publisher")
        verb_path = cfg_mod.SCORES_DIR / "import01.musicxml"
        verb_path.write_text(verbatim_xml, encoding="utf-8")
        db_mod.save_song(
            {
                "id": "import01",
                "title": "Publisher Score",
                "created_at": time.time(),
                "duration_sec": 2.0,
                "bpm": 120.0,
                "key_signature": "C Major",
                "time_signature": "4/4",
                "note_count": 1,
                "has_audio": False,
                "settings": {"source": "musicxml_import"},
                "notes": [{"id": "n0", "pitch": 60, "onset": 0.0, "offset": 1.0, "velocity": 80, "hand": "R"}],
                "pedals": [],
                "measures": [{"number": 1, "start_sec": 0.0, "end_sec": 2.0, "bpm": 120.0}],
                "waveform": [0.5] * 10,
                "musicxml_path": str(verb_path),
            }
        )
        r_imp = client.get("/api/songs/import01")
        assert r_imp.status_code == 200
        assert "Verbatim Publisher" in r_imp.json()["musicxml"]


def test_meter_aware_easy_beginner_arranger_and_exports(tmp_path: Path, monkeypatch) -> None:
    """Verify 3/4 waltz & 4/4 meter-aware Easy/Beginner arrangements and MIDI/MusicXML export endpoints."""
    from app.features.engrave.arranger import simplify_song_arrangement

    # Build a 4-bar 3/4 waltz (120 BPM -> 0.5s/beat, 1.5s/bar) with wide bass (A1=33) + upper chord
    waltz_measures = [
        {"number": i + 1, "start_sec": i * 1.5, "end_sec": (i + 1) * 1.5, "bpm": 120.0} for i in range(4)
    ]
    waltz_notes = []
    chords = [
        (33, (57, 60, 64), 76),  # Am (A1 bass + A3-C4-E4 + E5 melody)
        (38, (57, 62, 65), 77),  # Dm
        (43, (59, 62, 67), 74),  # G
        (48, (55, 60, 64), 72),  # C
    ]
    idx = 0
    for b, (bass, mid, mel) in enumerate(chords):
        t0 = b * 1.5
        waltz_notes.append({"id": f"w{idx}", "pitch": bass, "onset": t0, "offset": t0 + 0.45, "velocity": 78, "hand": "L"})
        idx += 1
        for beat in (1, 2):
            for p in mid:
                waltz_notes.append({"id": f"w{idx}", "pitch": p, "onset": t0 + beat * 0.5, "offset": t0 + beat * 0.5 + 0.4, "velocity": 68, "hand": "L"})
                idx += 1
        # Dense RH ornament cluster + melody
        for sub in range(6):
            waltz_notes.append({"id": f"w{idx}", "pitch": mel + (sub % 2), "onset": t0 + sub * 0.25, "offset": t0 + sub * 0.25 + 0.2, "velocity": 86, "hand": "R"})
            idx += 1

    easy_notes, eff_k = simplify_song_arrangement(
        waltz_notes, waltz_measures, mode="block_chords", time_signature="3/4", key_signature="A Minor"
    )
    assert eff_k == "A Minor"
    easy_lh = [n for n in easy_notes if n["hand"] == "L"]
    assert len(easy_lh) > 0
    # In 3/4 waltz, LH beats must fall cleanly on beats 1, 2, 3 (0.0, 0.5, 1.0 mod 1.5) — NEVER beat 2.5 (0.75)!
    for n in easy_lh:
        rel = n["onset"] % 1.5
        assert min(abs(rel - 0.0), abs(rel - 0.5), abs(rel - 1.0), abs(rel - 1.5)) < 0.03, f"Off-beat 3/4 LH onset: {n}"
    # Chord tones on beat 2 must NEVER be muddy below C3 (48) and must stay below RH melody (<= 70)
    beat2_lh = [n["pitch"] for n in easy_lh if abs((n["onset"] % 1.5) - 0.5) < 0.03]
    assert len(beat2_lh) >= 8  # Voice-led triads preserved even when bar bass was A1 (33)!
    assert min(beat2_lh) >= 48
    assert max(beat2_lh) <= 70

    beg_notes, _ = simplify_song_arrangement(
        waltz_notes, waltz_measures, mode="simple_bass", time_signature="3/4", key_signature="A Minor"
    )
    beg_lh = [n for n in beg_notes if n["hand"] == "L"]
    assert len(beg_lh) == 4  # Exactly 1 smooth sustained root bass note per bar in 3/4 Beginner mode
    assert len(beg_notes) < len(easy_notes) < len(waltz_notes)

    # End-to-end API export check for Easy & Beginner MIDI + MusicXML
    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import importlib
    import time
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.export.router as exp_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(exp_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        eng = engrave_piano_score(
            waltz_notes, title="Waltz Export", bpm=120.0, key_signature="A Minor", time_signature="3/4", skip_hand_split=True
        )
        xml_p = cfg_mod.SCORES_DIR / "waltz01.musicxml"
        xml_p.write_text(eng.musicxml, encoding="utf-8")
        db_mod.save_song(
            {
                "id": "waltz01",
                "title": "Waltz Export",
                "created_at": time.time(),
                "duration_sec": 6.0,
                "bpm": 120.0,
                "key_signature": "A Minor",
                "time_signature": "3/4",
                "note_count": len(waltz_notes),
                "has_audio": False,
                "settings": {"quantize_grid": 4, "show_chords": True, "engraver_version": 2},
                "notes": waltz_notes,
                "pedals": [],
                "measures": waltz_measures,
                "waveform": [0.5] * 20,
                "musicxml_path": str(xml_p),
            }
        )

        r_orig = client.get("/api/songs/waltz01/export/midi?arrangement=original")
        r_easy = client.get("/api/songs/waltz01/export/midi?arrangement=block_chords")
        r_beg = client.get("/api/songs/waltz01/export/midi?arrangement=simple_bass")
        assert r_orig.status_code == 200 and r_orig.content[:4] == b"MThd"
        assert r_easy.status_code == 200 and r_easy.content[:4] == b"MThd"
        assert r_beg.status_code == 200 and r_beg.content[:4] == b"MThd"
        assert "_easy.mid" in r_easy.headers["content-disposition"]
        assert "_beginner.mid" in r_beg.headers["content-disposition"]

        pm_orig = pretty_midi.PrettyMIDI(io.BytesIO(r_orig.content))
        pm_easy = pretty_midi.PrettyMIDI(io.BytesIO(r_easy.content))
        pm_beg = pretty_midi.PrettyMIDI(io.BytesIO(r_beg.content))
        n_orig = sum(len(inst.notes) for inst in pm_orig.instruments)
        n_easy = sum(len(inst.notes) for inst in pm_easy.instruments)
        n_beg = sum(len(inst.notes) for inst in pm_beg.instruments)
        assert n_beg < n_easy < n_orig

        r_xml_easy = client.get("/api/songs/waltz01/export/musicxml?arrangement=block_chords")
        assert r_xml_easy.status_code == 200
        assert "_easy.musicxml" in r_xml_easy.headers["content-disposition"]
        assert b"<score-partwise" in r_xml_easy.content


def test_engraver_multi_genre_regression_suite() -> None:
    """Guard all major piano genres against cross-song engraving regressions.

    Covers:
    1. All 5 quantized starter pieces (Bach 16ths + true 2-voice LH, Satie lyrical 3/4,
       Beethoven Für Elise, Chopin chords, Joplin ragtime 16th syncopations).
    2. Fast rubato 165 BPM 3/4 waltz with leading audio silence, rolled chords, RH stagger,
       and sustain-pedal-extended offsets (no silent Bar 1, no fake 2-voice rest soup, pinky 5 bass).
    3. Mixed human-rubato 4/4 pop/anime ballad containing lyrical bars, dotted-8th+16th bars,
       and fast 16th arpeggio bars under active sustain pedal (preserves real 16ths & dotted rhythms
       while cleaning isolated rubato jitter).
    """
    import random
    from collections import Counter
    from app.features.engrave.beat_tracker import build_rubato_beat_grid
    from app.features.engrave.notation import _ALTER_TO_ACCIDENTAL, key_signature_alters
    from app.features.library.starter_pack import (
        _bach_prelude_c,
        _beethoven_fur_elise,
        _chopin_prelude_em,
        _joplin_entertainer,
        _satie_gymnopedie_1,
    )

    acc_to_alt = {v: k for k, v in _ALTER_TO_ACCIDENTAL.items()}

    def _audit_xml(xml_str: str) -> dict[str, object]:
        root = ET.fromstring(xml_str)
        measures = root.findall(".//part/measure")
        divs = int(root.findtext(".//attributes/divisions") or "4")
        bnum = int(root.findtext(".//attributes/time/beats") or "4")
        btype = int(root.findtext(".//attributes/time/beat-type") or "4")
        fifths = int(root.findtext(".//attributes/key/fifths") or "0")
        ka = key_signature_alters(fifths)
        expected_ticks = int(round(bnum * divs * (4.0 / btype)))

        rests: Counter[str] = Counter()
        notes_c: Counter[str] = Counter()
        fingers: Counter[str] = Counter()
        ties = two_rh = two_lh = empty_lead = 0
        started = False

        for m in measures:
            vd: Counter[str] = Counter()
            events_by_staff: dict[int, list] = {1: [], 2: []}
            cur_tick = 0
            last_dur = 0
            has_note = False
            for child in list(m):
                if child.tag == "backup":
                    cur_tick -= int(child.findtext("duration") or "0")
                elif child.tag == "forward":
                    cur_tick += int(child.findtext("duration") or "0")
                elif child.tag == "note":
                    v = child.findtext("voice") or "1"
                    d = int(child.findtext("duration") or "0")
                    is_ch = child.find("chord") is not None
                    t_pos = cur_tick - last_dur if is_ch else cur_tick
                    if not is_ch:
                        vd[v] += d
                        cur_tick += d
                        last_dur = d
                    ntype = child.findtext("type") or "whole-rest"
                    if child.find("rest") is not None:
                        rests[ntype] += 1
                    else:
                        has_note = True
                        notes_c[ntype] += 1
                        if any(ti.attrib.get("type") == "start" for ti in child.findall("tie")):
                            ties += 1
                        f = child.findtext(".//fingering")
                        if f:
                            fingers[f] += 1
                        p_el = child.find("pitch")
                        if p_el is not None:
                            st = int(child.findtext("staff") or "1")
                            step = p_el.findtext("step") or "C"
                            alter = int(p_el.findtext("alter") or "0")
                            octv = int(p_el.findtext("octave") or "4")
                            acc_txt = child.findtext("accidental")
                            tie_stop = any(ti.attrib.get("type") == "stop" for ti in child.findall("tie"))
                            events_by_staff[st].append((t_pos, v, step, octv, alter, acc_txt, tie_stop))

            if m.attrib.get("implicit") != "yes":
                for val in vd.values():
                    assert val == expected_ticks, f"Voice duration {val} != {expected_ticks}"

            for st, evs in events_by_staff.items():
                evs.sort(key=lambda x: (x[0], x[1]))
                state: dict[tuple[str, int], int] = {}
                for _t, _v, step, octv, alter, acc_txt, tie_stop in evs:
                    if acc_txt is not None:
                        vis = acc_to_alt[acc_txt]
                        state[(step, octv)] = vis
                    elif not tie_stop:
                        vis = state.get((step, octv), ka[step])
                    else:
                        vis = alter
                    assert vis == alter, f"Visual accidental mismatch on {step}{octv}: {vis} != {alter}"

            if not started:
                if not has_note:
                    empty_lead += 1
                else:
                    started = True
            if "2" in vd:
                two_rh += 1
            if "6" in vd:
                two_lh += 1

        return {
            "bars": len(measures),
            "empty_lead": empty_lead,
            "two_rh": two_rh,
            "two_lh": two_lh,
            "ties": ties,
            "rests": rests,
            "notes": notes_c,
            "fingers": fingers,
        }

    # 1. Starter repertoire invariants (must NEVER regress)
    t, bpm, ks, ts, ns = _bach_prelude_c()
    bach = _audit_xml(engrave_piano_score(ns, title=t, bpm=bpm, key_signature=ks, time_signature=ts, skip_hand_split=True).musicxml)
    assert bach["notes"]["16th"] == 112
    assert bach["two_lh"] == 8  # True non-pedal 2-voice bass polyphony preserved

    t, bpm, ks, ts, ns = _satie_gymnopedie_1()
    satie = _audit_xml(engrave_piano_score(ns, title=t, bpm=bpm, key_signature=ks, time_signature=ts, skip_hand_split=True).musicxml)
    assert satie["ties"] == 0 and satie["rests"]["16th"] == 0
    assert satie["fingers"]["5"] >= 10 and satie["fingers"]["3"] <= 2  # Low bass gets pinky 5, not 3

    t, bpm, ks, ts, ns = _beethoven_fur_elise()
    elise = _audit_xml(engrave_piano_score(ns, title=t, bpm=bpm, key_signature=ks, time_signature=ts, skip_hand_split=True).musicxml)
    assert elise["ties"] == 0 and elise["notes"]["eighth"] == 44

    t, bpm, ks, ts, ns = _chopin_prelude_em()
    chopin = _audit_xml(engrave_piano_score(ns, title=t, bpm=bpm, key_signature=ks, time_signature=ts, skip_hand_split=True).musicxml)
    assert chopin["ties"] == 0 and chopin["notes"]["eighth"] == 192

    t, bpm, ks, ts, ns = _joplin_entertainer()
    joplin = _audit_xml(engrave_piano_score(ns, title=t, bpm=bpm, key_signature=ks, time_signature=ts, skip_hand_split=True).musicxml)
    assert joplin["notes"]["16th"] == 76  # Ragtime syncopations preserved verbatim

    # 2. Fast rubato 165 BPM 3/4 waltz with 0.65s leading silence + sustain-pedal-stretched notes + 48ms RH stagger
    beat = 60.0 / 165.0
    lead_silence = 0.65
    downbeats = [lead_silence + i * 3 * beat for i in range(9)]
    beats_list = [lead_silence + i * beat for i in range(25)]
    grid = build_rubato_beat_grid(
        beats_list, downbeats, downbeats[-1], requested_time_sig="3/4", source="dp_rubato", first_note_sec=lead_silence
    )
    assert grid is not None
    assert grid["measures"][0]["start_sec"] >= 0.55  # No bogus empty 240 BPM Bar 1!

    w_notes = []
    w_pedals = []
    idx = 0
    for bar in range(8):
        t0 = downbeats[bar]
        for k in range(12):
            w_pedals.append({"time": round(t0 + k * (beat / 4), 3), "cc64": 0.9 if k < 11 else 0.0})
        # Beat 1 low bass (pedal stretched across entire bar!) + beats 2 & 3 chords
        w_notes.append({"id": f"wb{idx}", "pitch": 33 if bar % 2 == 0 else 38, "onset": t0, "offset": t0 + 2.9 * beat, "velocity": 76, "hand": "L"}); idx += 1
        for b in (1, 2):
            for cp in (57, 60, 64):
                w_notes.append({"id": f"wc{idx}", "pitch": cp, "onset": t0 + b * beat + 0.012, "offset": t0 + 2.9 * beat, "velocity": 66, "hand": "L"}); idx += 1
        # Expressive RH melody delayed +48ms behind LH (rubato stagger!) and pedal-stretched across beats
        w_notes.append({"id": f"wm{idx}", "pitch": 76, "onset": t0 + 0.048, "offset": t0 + 2.9 * beat, "velocity": 86, "hand": "R"}); idx += 1
        w_notes.append({"id": f"wm{idx}", "pitch": 72, "onset": t0 + 2 * beat + 0.045, "offset": t0 + 2.9 * beat, "velocity": 84, "hand": "R"}); idx += 1

    eng_waltz = engrave_piano_score(
        w_notes, title="Fast Rubato Waltz", time_signature="3/4", pedals=w_pedals, beat_grid=grid, skip_hand_split=True
    )
    waltz_stats = _audit_xml(eng_waltz.musicxml)
    assert waltz_stats["empty_lead"] == 0
    assert waltz_stats["two_rh"] == 0  # Pedal-stretched RH melody must NOT shatter into fake 2-voice rest soup
    assert waltz_stats["rests"]["16th"] == 0  # 48ms RH stagger must NOT spawn 16th-rest soup
    assert all(n["finger"] == 5 for n in eng_waltz.notes if n["pitch"] in (33, 38))  # Low LH waltz bass gets pinky 5

    # 3. Mixed human-rubato 4/4 pop/anime ballad (lyrical + dotted-8th+16th + fast 16th runs + sustain pedal)
    random.seed(42)
    p_notes, p_pedals = [], []
    p_beat = 60.0 / 130.0
    p_s16 = p_beat / 4.0
    idx = 0
    for bar in range(8):
        t0 = bar * 4 * p_beat
        for k in range(16):
            p_pedals.append({"time": round(t0 + k * p_s16, 3), "cc64": 0.9 if k < 15 else 0.0})
        for b in (0, 2):
            p_notes.append({"id": f"p{idx}", "pitch": 48 if bar % 2 == 0 else 45, "onset": max(0.0, t0 + b * p_beat + random.uniform(-0.022, 0.022)), "offset": t0 + (b + 2) * p_beat, "velocity": 76, "hand": "L"}); idx += 1
            for cp in (55, 60):
                p_notes.append({"id": f"p{idx}", "pitch": cp, "onset": max(0.0, t0 + (b + 1) * p_beat + random.uniform(-0.018, 0.022)), "offset": t0 + (b + 2) * p_beat, "velocity": 66, "hand": "L"}); idx += 1
        if bar in (0, 1, 4, 5):
            for b, mp in ((0, 72), (1, 74), (2, 76), (3, 72)):
                p_notes.append({"id": f"p{idx}", "pitch": mp, "onset": t0 + b * p_beat + 0.042, "offset": t0 + (b + 1.8) * p_beat, "velocity": 86, "hand": "R"}); idx += 1
        elif bar in (2, 6):
            for b in (0, 2):
                p_notes.append({"id": f"p{idx}", "pitch": 76, "onset": t0 + b * p_beat + 0.008, "offset": t0 + b * p_beat + 3 * p_s16, "velocity": 88, "hand": "R"}); idx += 1
                p_notes.append({"id": f"p{idx}", "pitch": 74, "onset": t0 + b * p_beat + 3 * p_s16 + 0.005, "offset": t0 + (b + 1) * p_beat, "velocity": 84, "hand": "R"}); idx += 1
                p_notes.append({"id": f"p{idx}", "pitch": 72, "onset": t0 + (b + 1) * p_beat + 0.006, "offset": t0 + (b + 2) * p_beat, "velocity": 86, "hand": "R"}); idx += 1
        else:
            arp = [64, 67, 72, 74, 76, 74, 72, 67, 64, 67, 72, 76, 79, 76, 72, 67]
            for k, mp in enumerate(arp):
                p_notes.append({"id": f"p{idx}", "pitch": mp, "onset": t0 + k * p_s16 + random.uniform(-0.012, 0.012), "offset": t0 + (k + 1.5) * p_s16, "velocity": 90, "hand": "R"}); idx += 1

    eng_pop = engrave_piano_score(
        p_notes, title="Mixed Anime Pop Ballad", bpm=130.0, time_signature="4/4", pedals=p_pedals, skip_hand_split=True
    )
    pop_stats = _audit_xml(eng_pop.musicxml)
    assert pop_stats["two_rh"] == 0
    assert pop_stats["notes"]["16th"] >= 32  # Genuine fast 16th arpeggio bars + dotted-8th+16th preserved!
    assert pop_stats["rests"]["16th"] <= 2  # Lyrical bars stayed clean without 16th-rest soup


def test_engraver_v4_halftime_doubling_lh_clef_and_fingering_cooldown() -> None:
    """Verify v4 invariants: half-time tempo doubling, Staff 2 treble clef switch, and octave fingering cooldown."""
    from app.features.engrave.beat_tracker import build_rubato_beat_grid

    # 1. Half-time 69 BPM beat grid on a real 138 BPM 16th-note piece must auto-double to ~138 BPM (divisions=4)
    #    AND high-register LH intro (G5/A5) must open in Treble Clef then switch to Bass Clef cleanly.
    ht_beat = 60.0 / 69.0
    ht_beats = [i * ht_beat for i in range(17)]
    ht_dbs = [0.0, 4 * ht_beat, 8 * ht_beat, 12 * ht_beat, 16 * ht_beat]
    ht_grid = build_rubato_beat_grid(ht_beats, ht_dbs, ht_dbs[-1], requested_time_sig="4/4", source="dp_rubato")
    assert ht_grid is not None

    s16_true = (60.0 / 138.0) / 4.0  # ~108.7ms
    ht_notes = []
    idx = 0
    for k in range(64):
        t = k * s16_true
        # First half: high music-box intro (LH at G5=79, RH at D6=86); second half: low bass LH (G2=43)
        lh_p = 79 if k < 32 else (43 if k % 2 == 0 else 55)
        rh_p = 86 - (k % 4) if k < 32 else 74 + (k % 5)
        ht_notes.append({"id": f"ht{idx}", "pitch": lh_p, "onset": t, "offset": t + s16_true * 0.9, "velocity": 76, "hand": "L"}); idx += 1
        ht_notes.append({"id": f"ht{idx}", "pitch": rh_p, "onset": t, "offset": t + s16_true * 0.9, "velocity": 86, "hand": "R"}); idx += 1

    eng_ht = engrave_piano_score(ht_notes, title="Half-Time Anime Test", time_signature="4/4", beat_grid=ht_grid, skip_hand_split=True)
    assert eng_ht.bpm >= 130.0  # Doubled from 69 -> ~138 BPM!
    root_ht = ET.fromstring(eng_ht.musicxml)
    assert root_ht.findtext(".//attributes/divisions") == "4"  # Crisp 16th grid, not 32nd soup!
    assert root_ht.findtext(".//measure[@number='1']//clef[@number='2']/sign") == "G"  # High intro uses Treble Clef
    later_clefs = [c.findtext("sign") for c in root_ht.findall(".//measure//clef[@number='2']") if c.findtext("sign")]
    assert "F" in later_clefs  # Switched cleanly back to Bass Clef when low bass entered!

    # 2. Oscillating octave ostinato (Moonlight 3rd style) must NOT spam fingerings on every note
    ost_notes = []
    step = (60.0 / 160.0) / 2.0  # 8th notes
    for k in range(32):
        t = k * step
        ost_notes.append({"id": f"o{k}", "pitch": 37 if k % 2 == 0 else 49, "onset": t, "offset": t + step * 0.85, "velocity": 80, "hand": "L"})
        ost_notes.append({"id": f"or{k}", "pitch": 61 + (k % 4) * 3, "onset": t, "offset": t + step * 0.85, "velocity": 84, "hand": "R"})
    eng_ost = engrave_piano_score(ost_notes, title="Octave Ostinato", bpm=160.0, time_signature="4/4", skip_hand_split=True)
    root_ost = ET.fromstring(eng_ost.musicxml)
    lh_fings = [n.findtext(".//fingering") for n in root_ost.findall(".//note") if n.findtext("staff") == "2" and n.findtext(".//fingering")]
    assert len(lh_fings) <= 4  # Sparse editorial anchor instead of 32 repeated `5 1 5 1...` numbers!


def test_issue2_quantize_64th_divisions_and_beams() -> None:
    """Explicit 1/64 grid (`quantize_grid=16`) must emit divisions=16, 64th notes, beam=4, and exact bar tick sums."""
    # 120 BPM (0.5s per quarter -> 0.03125s per 64th note)
    step64 = 0.5 / 16.0
    notes = []
    # 8 consecutive 64th notes on beat 1 (covering an 8th note) + quarter notes for the rest of bar 1
    for i in range(8):
        notes.append(
            {
                "id": f"s64_{i}",
                "pitch": 60 + i,
                "onset": i * step64,
                "offset": (i + 0.9) * step64,
                "velocity": 84,
                "hand": "R",
            }
        )
    notes.append({"id": "q1", "pitch": 72, "onset": 0.5, "offset": 2.0, "velocity": 82, "hand": "R"})
    notes.append({"id": "b1", "pitch": 48, "onset": 0.0, "offset": 2.0, "velocity": 76, "hand": "L"})

    eng = engrave_piano_score(
        notes,
        title="64th Grid Test",
        bpm=120.0,
        key_signature="C Major",
        time_signature="4/4",
        quantize_grid=16,
        skip_hand_split=True,
    )
    root = ET.fromstring(eng.musicxml)
    assert root.findtext(".//attributes/divisions") == "16"
    types = [el.text for el in root.findall(".//note/type")]
    assert types.count("64th") >= 8
    beams4 = [el.text for el in root.findall(".//beam[@number='4']")]
    assert "begin" in beams4 and "end" in beams4
    # Verify exact measure tick sum (4 * 16 = 64 ticks per voice)
    m1 = root.find(".//measure[@number='1']")
    assert m1 is not None
    v_sums: dict[str, int] = {}
    for n_el in m1.findall("note"):
        if n_el.find("chord") is not None:
            continue
        v = n_el.findtext("voice") or "1"
        v_sums[v] = v_sums.get(v, 0) + int(n_el.findtext("duration") or "0")
    assert all(tot == 64 for tot in v_sums.values())


def test_issue2_auto_ottava_8va_8vb_15ma_15mb() -> None:
    """Extreme high treble & low bass passages must emit 8va/15ma/8vb/15mb octave-shift start/stop pairs."""
    # 120 BPM, 4/4 -> 2.0s per bar
    # Bar 1: normal middle register (no shift)
    # Bar 2: high treble E6-A6 (88-93) -> 8va (type="down", size="8"), low bass A1-C2 (33-36) -> 8vb (type="up", size="8")
    # Bar 3: ultra-high C7-G7 (96-103) -> 15ma (type="down", size="15"), ultra-low C1-E1 (24-28) -> 15mb (type="up", size="15")
    # Bar 4: back to normal middle register (shifts must stop!)
    notes = [
        {"id": "m1r", "pitch": 67, "onset": 0.0, "offset": 1.8, "velocity": 80, "hand": "R"},
        {"id": "m1l", "pitch": 48, "onset": 0.0, "offset": 1.8, "velocity": 76, "hand": "L"},
        {"id": "m2r", "pitch": 89, "onset": 2.0, "offset": 3.8, "velocity": 82, "hand": "R"},
        {"id": "m2l", "pitch": 33, "onset": 2.0, "offset": 3.8, "velocity": 76, "hand": "L"},
        {"id": "m3r", "pitch": 98, "onset": 4.0, "offset": 5.8, "velocity": 84, "hand": "R"},
        {"id": "m3l", "pitch": 26, "onset": 4.0, "offset": 5.8, "velocity": 76, "hand": "L"},
        {"id": "m4r", "pitch": 64, "onset": 6.0, "offset": 7.8, "velocity": 80, "hand": "R"},
        {"id": "m4l", "pitch": 48, "onset": 6.0, "offset": 7.8, "velocity": 76, "hand": "L"},
    ]
    eng = engrave_piano_score(
        notes,
        title="Ottava Test",
        bpm=120.0,
        key_signature="C Major",
        time_signature="4/4",
        auto_ottava=True,
        skip_hand_split=True,
    )
    root = ET.fromstring(eng.musicxml)
    shifts = [
        (
            m.attrib["number"],
            d.findtext("staff"),
            os_el.attrib.get("type"),
            os_el.attrib.get("size"),
        )
        for m in root.findall(".//measure")
        for d in m.findall("direction")
        for os_el in d.findall(".//octave-shift")
    ]
    assert ("2", "1", "down", "8") in shifts
    assert ("2", "1", "stop", "8") in shifts
    assert ("2", "2", "up", "8") in shifts
    assert ("2", "2", "stop", "8") in shifts
    assert ("3", "1", "down", "15") in shifts
    assert ("3", "1", "stop", "15") in shifts
    assert ("3", "2", "up", "15") in shifts
    assert ("3", "2", "stop", "15") in shifts

    # Disabling auto_ottava emits zero octave-shift tags
    eng_off = engrave_piano_score(
        notes, title="No Ottava", bpm=120.0, key_signature="C Major", time_signature="4/4", auto_ottava=False, skip_hand_split=True
    )
    assert "<octave-shift" not in eng_off.musicxml


def test_issue2_permanent_and_temp_per_measure_clefs() -> None:
    """Permanent starting clefs apply across the song; temporary clefs apply on chosen bars then revert."""
    notes = []
    for bar in range(4):
        t = bar * 2.0
        notes.append({"id": f"r{bar}", "pitch": 64, "onset": t, "offset": t + 1.8, "velocity": 80, "hand": "R"})
        notes.append({"id": f"l{bar}", "pitch": 48, "onset": t, "offset": t + 1.8, "velocity": 76, "hand": "L"})

    eng = engrave_piano_score(
        notes,
        title="Temp Clefs Test",
        bpm=120.0,
        key_signature="C Major",
        time_signature="4/4",
        staff1_clef="G",
        staff2_clef="F",
        measure_clefs=[
            {"start_bar": 2, "end_bar": 3, "staff": 2, "clef": "G"},
            {"start_bar": 2, "end_bar": 2, "staff": 1, "clef": "F"},
        ],
        skip_hand_split=True,
    )
    root = ET.fromstring(eng.musicxml)
    clefs_by_bar: dict[str, list[tuple[str, str]]] = {}
    for m in root.findall(".//measure"):
        cs = [(c.attrib["number"], c.findtext("sign") or "") for c in m.findall("attributes/clef")]
        if cs:
            clefs_by_bar[m.attrib["number"]] = cs

    assert ("1", "G") in clefs_by_bar["1"] and ("2", "F") in clefs_by_bar["1"]
    assert ("1", "F") in clefs_by_bar["2"] and ("2", "G") in clefs_by_bar["2"]
    # Bar 3: Staff 1 reverts to permanent G, Staff 2 stays temp G (no duplicate clef2 tag)
    assert ("1", "G") in clefs_by_bar["3"]
    assert ("2", "G") not in clefs_by_bar["3"]
    # Bar 4: Staff 2 reverts to permanent F
    assert ("2", "F") in clefs_by_bar["4"]


def test_issue2_per_measure_manual_split_points() -> None:
    """Different manual split points in Bar 1 vs Bar 2 must split identical pitches into opposite hands."""
    # Bar 1 (0..2s) and Bar 2 (2..4s) both play E4 (64)
    # Bar 1 split=60 (C4) -> E4 is RH; Bar 2 split=67 (G4) -> E4 is LH
    notes = [
        {"id": "b1_low", "pitch": 48, "onset": 0.0, "offset": 1.8, "velocity": 76},
        {"id": "b1_mid", "pitch": 64, "onset": 0.0, "offset": 1.8, "velocity": 82},
        {"id": "b2_low", "pitch": 48, "onset": 2.0, "offset": 3.8, "velocity": 76},
        {"id": "b2_mid", "pitch": 64, "onset": 2.0, "offset": 3.8, "velocity": 82},
        {"id": "b2_hi", "pitch": 72, "onset": 2.0, "offset": 3.8, "velocity": 84},
    ]
    eng = engrave_piano_score(
        notes,
        title="Multi Split Test",
        bpm=120.0,
        key_signature="C Major",
        time_signature="4/4",
        split_point=60,
        measure_split_points=[
            {"start_bar": 1, "end_bar": 1, "split_point": 60},
            {"start_bar": 2, "end_bar": 2, "split_point": 67},
        ],
    )
    by_id = {n["id"]: n["hand"] for n in eng.notes}
    assert by_id["b1_low"] == "L"
    assert by_id["b1_mid"] == "R"
    assert by_id["b2_low"] == "L"
    assert by_id["b2_mid"] == "L"
    assert by_id["b2_hi"] == "R"


def test_issue2_transpose_re_engrave_and_musicxml_export(tmp_path: Path, monkeypatch) -> None:
    """Setting Transpose +2 and Re-Engraving must transpose MusicXML pitches, auto-shift key, and match export."""
    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import importlib
    import time
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.export.router as exp_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(exp_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        notes = [
            {"id": "n0", "pitch": 60, "onset": 0.0, "offset": 0.5, "velocity": 82, "hand": "R"},  # C4
            {"id": "n1", "pitch": 64, "onset": 0.5, "offset": 1.0, "velocity": 82, "hand": "R"},  # E4
            {"id": "n2", "pitch": 67, "onset": 1.0, "offset": 1.5, "velocity": 82, "hand": "R"},  # G4
            {"id": "n3", "pitch": 48, "onset": 0.0, "offset": 1.5, "velocity": 76, "hand": "L"},  # C3
        ]
        eng0 = engrave_piano_score(notes, title="Transpose Song", bpm=120.0, key_signature="C Major", time_signature="4/4", skip_hand_split=True)
        xml_p = cfg_mod.SCORES_DIR / "tr01.musicxml"
        xml_p.write_text(eng0.musicxml, encoding="utf-8")
        db_mod.save_song(
            {
                "id": "tr01",
                "title": "Transpose Song",
                "created_at": time.time(),
                "duration_sec": 2.0,
                "bpm": 120.0,
                "key_signature": "C Major",
                "time_signature": "4/4",
                "note_count": 4,
                "has_audio": False,
                "settings": {"quantize_grid": 4, "split_point": 60, "transpose": 0, "engraver_version": 5},
                "notes": eng0.notes,
                "pedals": [],
                "measures": eng0.measures,
                "waveform": [0.5] * 10,
                "musicxml_path": str(xml_p),
            }
        )

        # Re-engrave with transpose=+2 while leaving key_signature on previous "C Major" -> must become D Major + D4/F#4/A4!
        resp = client.post(
            "/api/songs/tr01/engrave",
            json={
                "bpm": 120.0,
                "key_signature": "C Major",
                "time_signature": "4/4",
                "quantize_grid": 4,
                "split_point": 60,
                "transpose": 2,
            },
        )
        assert resp.status_code == 200
        upd = resp.json()
        assert upd["key_signature"] == "D Major"
        assert upd["settings"]["transpose"] == 2
        # Raw stored concert pitches remain intact (non-destructive)
        assert [n["pitch"] for n in upd["notes"] if n["id"] == "n0"] == [60]
        # Engraved MusicXML pitches are shifted +2 (D4, F#4, A4, D3) with fifths=2
        root = ET.fromstring(upd["musicxml"])
        assert root.findtext(".//key/fifths") == "2"
        steps = [p.findtext("step") for p in root.findall(".//note/pitch")]
        assert "D" in steps and "F" in steps and "A" in steps and "C" not in steps

        # MusicXML export endpoint with explicit transpose=+4 shifts to E Major on the fly
        exp_resp = client.get("/api/songs/tr01/export/musicxml?transpose=4")
        assert exp_resp.status_code == 200
        exp_root = ET.fromstring(exp_resp.text)
        assert exp_root.findtext(".//key/fifths") == "4"


def test_issue2_wrong_note_cleanup_deactivate_restore_and_delete(tmp_path: Path, monkeypatch) -> None:
    """Same-stem wrong/ghost notes must preview, deactivate (hide from MusicXML & MIDI), restore, and delete cleanly."""
    monkeypatch.setenv("RESONA_STUDIO_DATA_DIR", str(tmp_path))
    import importlib
    import time
    import pretty_midi
    import app.core.config as cfg_mod
    import app.core.db as db_mod
    import app.features.export.router as exp_mod
    import app.features.library.router as lib_mod
    import app.main as main_mod

    importlib.reload(cfg_mod)
    importlib.reload(db_mod)
    importlib.reload(exp_mod)
    importlib.reload(lib_mod)
    importlib.reload(main_mod)

    with TestClient(main_mod.app) as client:
        # Bar 1 (0..2s @ 120 BPM): 4 melodic 8ths where beat 1 has a quiet adjacent-key brush (C#4 vel 24)
        # and beat 2 has a quiet harmonic ghost (E5 vel 28) sharing the exact same vertical stem!
        notes = [
            {"id": "good_1", "pitch": 60, "onset": 0.0, "offset": 0.24, "velocity": 88, "hand": "R"},
            {"id": "ghost_brush", "pitch": 61, "onset": 0.004, "offset": 0.20, "velocity": 24, "hand": "R"},
            {"id": "good_2", "pitch": 64, "onset": 0.25, "offset": 0.49, "velocity": 86, "hand": "R"},
            {"id": "ghost_overtone", "pitch": 76, "onset": 0.252, "offset": 0.35, "velocity": 28, "hand": "R"},
            {"id": "good_3", "pitch": 67, "onset": 0.50, "offset": 0.95, "velocity": 85, "hand": "R"},
            # Real loud chord on beat 3 (C4+E4+G4 all vel ~84 -> MUST NOT be flagged in safe stem_ghosts mode!)
            {"id": "ch_1", "pitch": 60, "onset": 1.0, "offset": 1.9, "velocity": 84, "hand": "R"},
            {"id": "ch_2", "pitch": 64, "onset": 1.0, "offset": 1.9, "velocity": 82, "hand": "R"},
            {"id": "ch_3", "pitch": 67, "onset": 1.0, "offset": 1.9, "velocity": 86, "hand": "R"},
        ]
        eng = engrave_piano_score(notes, title="Cleanup Song", bpm=120.0, key_signature="C Major", time_signature="4/4", skip_hand_split=True)
        xml_p = cfg_mod.SCORES_DIR / "cl01.musicxml"
        xml_p.write_text(eng.musicxml, encoding="utf-8")
        db_mod.save_song(
            {
                "id": "cl01",
                "title": "Cleanup Song",
                "created_at": time.time(),
                "duration_sec": 2.0,
                "bpm": 120.0,
                "key_signature": "C Major",
                "time_signature": "4/4",
                "note_count": len(notes),
                "has_audio": False,
                "settings": {"quantize_grid": 4, "split_point": 60, "engraver_version": 5},
                "notes": eng.notes,
                "pedals": [],
                "measures": eng.measures,
                "waveform": [0.5] * 10,
                "musicxml_path": str(xml_p),
            }
        )

        # 1. Preview in safe `stem_ghosts` mode -> flags ONLY the 2 ghost notes, spares the real triad!
        prev_r = client.post(
            "/api/songs/cl01/cleanup-notes",
            json={"start_bar": 1, "end_bar": 1, "staff": "R", "mode": "stem_ghosts", "action": "preview"},
        )
        assert prev_r.status_code == 200
        assert set(prev_r.json()["matched_ids"]) == {"ghost_brush", "ghost_overtone"}

        # 2. Deactivate -> hides both from MusicXML & MIDI export while preserving them in song.notes
        deact_r = client.post(
            "/api/songs/cl01/cleanup-notes",
            json={"start_bar": 1, "end_bar": 1, "staff": "R", "mode": "stem_ghosts", "action": "deactivate"},
        )
        assert deact_r.status_code == 200
        song_deact = deact_r.json()["song"]
        assert song_deact["note_count"] == 6
        assert len(song_deact["notes"]) == 8
        assert sum(1 for n in song_deact["notes"] if n.get("deactivated")) == 2
        # C#4 (alter=1) must be gone from printed MusicXML!
        root_d = ET.fromstring(song_deact["musicxml"])
        alters = [p.findtext("alter") for p in root_d.findall(".//note/pitch") if p.findtext("alter")]
        assert alters == []
        # Exported MIDI must also contain only the 6 active notes
        midi_r = client.get("/api/songs/cl01/export/midi")
        assert midi_r.status_code == 200
        pm = pretty_midi.PrettyMIDI(io.BytesIO(midi_r.content))
        assert sum(len(inst.notes) for inst in pm.instruments) == 6

        # 3. Restore -> brings both back
        rest_r = client.post(
            "/api/songs/cl01/cleanup-notes",
            json={"start_bar": 1, "end_bar": 1, "staff": "R", "mode": "stem_ghosts", "action": "restore"},
        )
        assert rest_r.status_code == 200
        assert rest_r.json()["song"]["note_count"] == 8

        # 4. Delete -> permanently removes the 2 wrong notes
        del_r = client.post(
            "/api/songs/cl01/cleanup-notes",
            json={"start_bar": 1, "end_bar": 1, "staff": "R", "mode": "stem_ghosts", "action": "delete"},
        )
        assert del_r.status_code == 200
        assert len(del_r.json()["song"]["notes"]) == 6
        assert del_r.json()["song"]["note_count"] == 6

        # 5. Regression: rapid chromatic 1/64 run (31.25ms spacing) must NEVER be merged as same-stem ghosts!
        from app.features.engrave.cleanup import detect_wrong_notes_in_measures

        step64 = 0.5 / 16.0
        run64 = [
            {"id": f"r64_{i}", "pitch": 60 + i, "onset": i * step64, "offset": (i + 0.9) * step64, "velocity": 86, "hand": "R"}
            for i in range(8)
        ]
        m_meta = [{"number": 1, "start_sec": 0.0, "end_sec": 2.0}]
        assert detect_wrong_notes_in_measures(run64, m_meta, start_bar=1, end_bar=1, quantize_grid=16, bpm=120.0) == []


def test_ottava_bidirectional_bass_high_and_midbar_mixed_register() -> None:
    """Bass-clef high passages (Screenshot 2) and mid-bar climbs must emit 8va/15ma cleanly without ledger spam."""
    # Reproduces Screenshot 2 (120 BPM, 4/4 -> 2.0s/bar, Staff 2 locked to Bass Clef "F"):
    # - Bar 1: Staff 1 climbs from G3 (55) to E6-G6 (88, 91); Staff 2 holds low A2 (45) whole note
    #          while beats 3-4 play high F5-G5-A5-C6 (77-84) in Voice 1.
    # - Bar 2: Staff 1 has C7-G7 (96-103 -> 15ma); Staff 2 (locked Bass F!) has E6-B6 (88-95 -> 15ma!).
    # - Bar 3: Staff 1 locked Treble G over low G2-C3 (43-48 -> 15mb!).
    notes = [
        # Bar 1 RH climb
        {"id": "b1r0", "pitch": 55, "onset": 0.0, "offset": 0.5, "velocity": 80, "hand": "R"},
        {"id": "b1r1", "pitch": 67, "onset": 0.5, "offset": 1.0, "velocity": 82, "hand": "R"},
        {"id": "b1r2", "pitch": 88, "onset": 1.0, "offset": 1.5, "velocity": 85, "hand": "R"},
        {"id": "b1r3", "pitch": 91, "onset": 1.5, "offset": 1.95, "velocity": 85, "hand": "R"},
        # Bar 1 LH: low A2 whole note + high F5-G5-A5-C6 on beats 3-4
        {"id": "b1l0", "pitch": 45, "onset": 0.0, "offset": 1.95, "velocity": 76, "hand": "L"},
        {"id": "b1l1", "pitch": 77, "onset": 1.0, "offset": 1.25, "velocity": 78, "hand": "L"},
        {"id": "b1l2", "pitch": 79, "onset": 1.25, "offset": 1.5, "velocity": 78, "hand": "L"},
        {"id": "b1l3", "pitch": 81, "onset": 1.5, "offset": 1.75, "velocity": 78, "hand": "L"},
        {"id": "b1l4", "pitch": 84, "onset": 1.75, "offset": 1.95, "velocity": 80, "hand": "L"},
        # Bar 2: High notes on BOTH Staff 1 and locked-Bass Staff 2
        {"id": "b2r0", "pitch": 96, "onset": 2.0, "offset": 3.0, "velocity": 86, "hand": "R"},
        {"id": "b2r1", "pitch": 103, "onset": 3.0, "offset": 3.95, "velocity": 86, "hand": "R"},
        {"id": "b2l0", "pitch": 88, "onset": 2.0, "offset": 3.0, "velocity": 80, "hand": "L"},
        {"id": "b2l1", "pitch": 95, "onset": 3.0, "offset": 3.95, "velocity": 80, "hand": "L"},
        # Bar 3: Very low notes on locked-Treble Staff 1
        {"id": "b3r0", "pitch": 43, "onset": 4.0, "offset": 5.0, "velocity": 78, "hand": "R"},
        {"id": "b3r1", "pitch": 48, "onset": 5.0, "offset": 5.95, "velocity": 78, "hand": "R"},
        {"id": "b3l0", "pitch": 48, "onset": 4.0, "offset": 5.95, "velocity": 76, "hand": "L"},
    ]
    eng = engrave_piano_score(
        notes,
        title="Bidirectional & Midbar Ottava",
        bpm=120.0,
        key_signature="C Major",
        time_signature="4/4",
        staff1_clef="G",
        staff2_clef="F",
        auto_ottava=True,
        skip_hand_split=True,
    )
    root = ET.fromstring(eng.musicxml)
    shifts = [
        (
            m.attrib["number"],
            d.findtext("staff"),
            os_el.attrib.get("type"),
            os_el.attrib.get("size"),
        )
        for m in root.findall(".//measure")
        for d in m.findall("direction")
        for os_el in d.findall(".//octave-shift")
    ]
    # Bar 1: mid-bar 8va on Staff 1 AND mid-bar 15ma on Staff 2 Voice 1!
    assert ("1", "1", "down", "8") in shifts and ("1", "1", "stop", "8") in shifts
    assert ("1", "2", "down", "15") in shifts and ("1", "2", "stop", "15") in shifts
    # Bar 2: whole-bar 15ma on BOTH Staff 1 and locked-Bass Staff 2!
    assert ("2", "1", "down", "15") in shifts and ("2", "1", "stop", "15") in shifts
    assert ("2", "2", "down", "15") in shifts and ("2", "2", "stop", "15") in shifts
    # Bar 3: whole-bar 15mb on locked-Treble Staff 1!
    assert ("3", "1", "up", "15") in shifts and ("3", "1", "stop", "15") in shifts


def test_resolve_homr_command_uses_cpu_extra_and_prefers_isolated_tool(tmp_path: Path, monkeypatch) -> None:
    """Issue #3 regression: uvx/uv runners must request homr[cpu] (never bare homr) and prefer isolated tool bin."""
    from app.core import config as cfg_mod
    from app.features.transcribe import omr_scanner

    monkeypatch.setattr(cfg_mod, "DATA_DIR", tmp_path)
    monkeypatch.delenv("RESONA_HOMR_EXTRA", raising=False)
    omr_scanner.clear_homr_cache()

    # 1. No installed homr binary -> uvx fallback must use `--from homr[cpu]` (never bare `homr`)
    monkeypatch.setattr(omr_scanner.shutil, "which", lambda name: "/fake/uvx" if name == "uvx" else None)
    monkeypatch.setattr(omr_scanner, "find_working_homr_exe", lambda: None)
    cmd = omr_scanner.resolve_homr_command()
    assert cmd == ["/fake/uvx", "--from", "homr[cpu]", "homr"]

    # 2. Only `uv` available (no `uvx`) -> falls back to `uv tool run --from homr[cpu] homr`
    monkeypatch.setattr(omr_scanner.shutil, "which", lambda name: "/fake/uv" if name == "uv" else None)
    cmd_uv = omr_scanner.resolve_homr_command()
    assert cmd_uv == ["/fake/uv", "tool", "run", "--from", "homr[cpu]", "homr"]

    # 3. Isolated tool binary in DATA_DIR/bin/homr(.exe) takes precedence when onnxruntime is available
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    fake_homr = bin_dir / ("homr.exe" if os.name == "nt" else "homr")
    fake_homr.write_bytes(b"fake")
    monkeypatch.setattr(omr_scanner, "find_working_homr_exe", lambda: fake_homr)
    assert omr_scanner.resolve_homr_command() == [str(fake_homr)]


def test_omr_installer_uses_isolated_uv_tool_with_cpu_extra(tmp_path: Path, monkeypatch) -> None:
    """Issue #3 regression: omr_scanner add-on installs pypdfium2 in venv + isolated homr[cpu] via uv tool."""
    import types
    from app.core import config as cfg_mod, plugins as plugins_mod
    from app.features.transcribe import omr_scanner

    monkeypatch.setattr(cfg_mod, "DATA_DIR", tmp_path)
    monkeypatch.setattr(plugins_mod, "DATA_DIR", tmp_path)
    monkeypatch.delenv("RESONA_HOMR_EXTRA", raising=False)
    omr_scanner.clear_homr_cache()

    venv_pkg_calls: list[list[str]] = []
    uv_tool_calls: list[tuple[list[str], dict[str, str]]] = []
    installed_flag = {"done": False}

    def fake_install_packages(pkgs, extra_args=None):
        venv_pkg_calls.append(list(pkgs))
        return True, "ok"

    def fake_subprocess_run(cmd, **kwargs):
        uv_tool_calls.append((list(cmd), dict(kwargs.get("env") or {})))
        installed_flag["done"] = True
        return types.SimpleNamespace(returncode=0, stdout="installed", stderr="")

    monkeypatch.setattr(plugins_mod, "_install_packages", fake_install_packages)
    monkeypatch.setattr(plugins_mod, "_find_uv", lambda: "/fake/uv")
    monkeypatch.setattr(plugins_mod, "has_homr_cli", lambda: installed_flag["done"])
    monkeypatch.setattr(plugins_mod.subprocess, "run", fake_subprocess_run)

    ok, msg = plugins_mod._install_isolated_homr()
    assert ok is True
    assert "homr[cpu]" in msg
    assert venv_pkg_calls == []  # homr must NEVER be installed into main Resona venv
    assert len(uv_tool_calls) == 1
    cmd, env = uv_tool_calls[0]
    assert cmd[:4] == ["/fake/uv", "tool", "install", "--python"]
    assert cmd[-1] == "homr[cpu]"
    assert env["UV_TOOL_DIR"] == str(tmp_path / "tools")
    assert env["UV_TOOL_BIN_DIR"] == str(tmp_path / "bin")


def test_issue7_omr_skips_cover_page_and_recovers_pdf_tempo(tmp_path: Path, monkeypatch) -> None:
    """Issue #7 regression: multi-page PDF with cover page ('No staffs found on any page') must skip cover & inject PDF tempo."""
    import types
    import xml.etree.ElementTree as ET
    from app.features.transcribe import omr_scanner

    page1 = tmp_path / "page_001.png"
    page2 = tmp_path / "page_002.png"
    page1.write_bytes(b"cover")
    page2.write_bytes(b"music")
    fake_pdf = tmp_path / "musicnotes_score.pdf"
    fake_pdf.write_bytes(b"%PDF-1.4")

    music_xml = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>G</step><octave>5</octave></pitch><duration>8</duration><type>half</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>"""

    monkeypatch.setattr(omr_scanner, "resolve_homr_command", lambda: ["fake-homr"])
    monkeypatch.setattr(omr_scanner, "rasterize_pdf_to_images", lambda _p, _d, dpi=300: [page1, page2])
    monkeypatch.setattr(
        omr_scanner,
        "extract_pdf_page_texts",
        lambda _p, max_pages=24: ["Cover Title\nMusicnotes", "Adagio\n\u2669 = 65\nPiano"],
    )

    def fake_run(cmd, **kwargs):
        img = Path(cmd[-1])
        if img.name == "page_001.png":
            return types.SimpleNamespace(returncode=1, stdout="", stderr="Exception: No staffs found on any page")
        img.with_suffix(".musicxml").write_text(music_xml, encoding="utf-8")
        return types.SimpleNamespace(returncode=0, stdout="ok", stderr="")

    monkeypatch.setattr(omr_scanner.subprocess, "run", fake_run)

    skipped: list[int] = []
    out_xml = omr_scanner.scan_sheet_to_musicxml(fake_pdf, title="Cover Test", skipped_pages_out=skipped)
    assert skipped == [1]
    root = ET.fromstring(out_xml)
    sound_el = root.find(".//sound")
    metro_pm = root.findtext(".//metronome/per-minute")
    assert sound_el is not None and float(sound_el.attrib["tempo"]) == 65.0
    assert metro_pm == "65"

    # Also verify Musicnotes private-use glyph / bare `= 65` text patterns
    assert omr_scanner.extract_tempo_from_pdf_text("Slowly\n\ue1d5 = 65\n") == 65.0
    assert omr_scanner.extract_tempo_from_pdf_text("Moderato = 72\n") == 72.0
    assert omr_scanner.extract_tempo_from_pdf_text("Tempo: 84 bpm") == 84.0


def test_issue6_musicxml_default_tempo_consistency_no_110_vs_120_split(tmp_path: Path) -> None:
    """Issue #6.6 regression: MusicXML without tempo marking must display & play at the exact same tempo (120 BPM)."""
    from app.features.engrave.musicxml_importer import import_musicxml_file

    no_tempo_xml = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef number="1"><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>"""
    p = tmp_path / "no_tempo.musicxml"
    p.write_text(no_tempo_xml, encoding="utf-8")

    imp = import_musicxml_file(p)
    assert imp.bpm == 120.0
    assert len(imp.notes) == 4
    # At 120 BPM, each quarter note is 0.5s (never 110 vs 120 split)
    assert abs(imp.notes[1]["onset"] - 0.5) < 1e-3
    assert abs(imp.notes[2]["onset"] - 1.0) < 1e-3
    assert abs(imp.measures[0]["end_sec"] - 2.0) < 1e-3
    assert imp.measures[0]["bpm"] == 120.0


def test_issue6_musicxml_importer_expands_repeats_and_voltas(tmp_path: Path) -> None:
    """Issue #6.4 regression: MusicXML repeat barlines must expand into playback notes & measures while keeping compact SVG XML."""
    from app.features.engrave.musicxml_importer import import_musicxml_file

    repeat_xml = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>
      <attributes>
        <divisions>1</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef number="1"><sign>G</sign><line>2</line></clef>
      </attributes>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
      <barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>
    </measure>
    <measure number="3">
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>"""
    p = tmp_path / "repeat_test.musicxml"
    p.write_text(repeat_xml, encoding="utf-8")

    imp = import_musicxml_file(p)
    # Compact original XML keeps repeat barlines for Verovio display
    assert '<repeat direction="backward"' in imp.musicxml
    # Expanded playback plays Bar 1, Bar 2, Bar 1, Bar 2, Bar 3 (5 notes, 5 expanded measures)
    pitches = [n["pitch"] for n in imp.notes]
    assert pitches == [72, 74, 72, 74, 76]
    assert [m["number"] for m in imp.measures] == [1, 2, 1, 2, 3]
    assert abs(imp.notes[2]["onset"] - 4.0) < 1e-3  # Repeated Bar 1 starts at 4.0s
    assert abs(imp.notes[4]["onset"] - 8.0) < 1e-3  # Bar 3 starts at 8.0s


def test_issue7_re_engrave_bpm_rescales_non_audio_playback_and_preserves_audio_songs(tmp_path: Path, monkeypatch) -> None:
    """Issue #7 regression: changing BPM on OMR/MusicXML rescales playback timings losslessly; audio-backed songs stay audio-locked."""
    from fastapi.testclient import TestClient
    from app.core import config as cfg_mod, db as db_mod
    from app.features.library import router as lib_router
    from app.main import app

    monkeypatch.setattr(cfg_mod, "DATA_DIR", tmp_path)
    monkeypatch.setattr(cfg_mod, "DB_PATH", tmp_path / "lib.sqlite3")
    monkeypatch.setattr(cfg_mod, "SCORES_DIR", tmp_path / "scores")
    monkeypatch.setattr(db_mod, "DB_PATH", tmp_path / "lib.sqlite3")
    monkeypatch.setattr(lib_router, "SCORES_DIR", tmp_path / "scores")
    (tmp_path / "scores").mkdir(parents=True, exist_ok=True)
    db_mod.init_db()

    orig_xml = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef number="1"><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><type>half</type><staff>1</staff></note>
      <note><pitch><step>G</step><octave>5</octave></pitch><duration>2</duration><type>half</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>"""
    xml_path = tmp_path / "scores" / "omr1.musicxml"
    xml_path.write_text(orig_xml, encoding="utf-8")

    db_mod.save_song(
        {
            "id": "omr1",
            "title": "OMR Song",
            "created_at": 1.0,
            "duration_sec": 2.4,
            "bpm": 120.0,
            "key_signature": "C Major",
            "time_signature": "4/4",
            "note_count": 2,
            "has_audio": False,
            "audio_path": None,
            "settings": {"source": "omr_scan", "quantize_grid": 4, "split_point": 60, "show_chords": True, "rubato_beat_track": False},
            "notes": [
                {"id": "n_0", "pitch": 72, "onset": 0.0, "offset": 1.0, "velocity": 80, "hand": "R"},
                {"id": "n_1", "pitch": 79, "onset": 1.0, "offset": 2.0, "velocity": 80, "hand": "R"},
            ],
            "pedals": [],
            "measures": [{"number": 1, "start_sec": 0.0, "end_sec": 2.0, "bpm": 120.0}],
            "waveform": [0.5],
            "musicxml_path": str(xml_path),
        }
    )

    client = TestClient(app)
    res = client.post(
        "/api/songs/omr1/engrave",
        json={
            "bpm": 60.0,
            "key_signature": "C Major",
            "time_signature": "4/4",
            "quantize_grid": 4,
            "split_point": 60,
            "show_chords": True,
            "show_fingerings": True,
            "show_dynamics": True,
            "rubato_beat_track": False,
            "transpose": 0,
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["bpm"] == 60.0
    # Half tempo (120 -> 60) must double note timestamps & measure duration for playback!
    assert abs(body["notes"][1]["onset"] - 2.0) < 1e-3
    assert abs(body["notes"][1]["offset"] - 4.0) < 1e-3
    assert abs(body["measures"][0]["end_sec"] - 4.0) < 1e-3
    assert body["duration_sec"] >= 4.0
    assert 'tempo="60.0"' in body["musicxml"]

    # Audio-backed song must NOT rescale note onsets when BPM changes
    xml_audio = tmp_path / "scores" / "aud1.musicxml"
    xml_audio.write_text(orig_xml, encoding="utf-8")
    db_mod.save_song(
        {
            "id": "aud1",
            "title": "Audio Song",
            "created_at": 2.0,
            "duration_sec": 2.4,
            "bpm": 120.0,
            "key_signature": "C Major",
            "time_signature": "4/4",
            "note_count": 2,
            "has_audio": True,
            "audio_path": str(tmp_path / "dummy.flac"),
            "settings": {"quantize_grid": 4, "split_point": 60, "show_chords": True, "rubato_beat_track": False},
            "notes": [
                {"id": "n_0", "pitch": 72, "onset": 0.0, "offset": 1.0, "velocity": 80, "hand": "R"},
                {"id": "n_1", "pitch": 79, "onset": 1.0, "offset": 2.0, "velocity": 80, "hand": "R"},
            ],
            "pedals": [],
            "measures": [{"number": 1, "start_sec": 0.0, "end_sec": 2.0, "bpm": 120.0}],
            "waveform": [0.5],
            "musicxml_path": str(xml_audio),
        }
    )
    res2 = client.post(
        "/api/songs/aud1/engrave",
        json={"bpm": 60.0, "time_signature": "4/4", "quantize_grid": 4, "split_point": 60, "rubato_beat_track": False},
    )
    assert res2.status_code == 200
    assert abs(res2.json()["notes"][1]["onset"] - 1.0) < 1e-3


def test_issue6_lan_companion_app_isolation_pin_enforcement_and_restart_race(tmp_path: Path, monkeypatch) -> None:
    """Issue #6.1 & #6.8 regression: LAN sub-app must hide /docs & /api/songs, enforce PIN, and survive rapid off->on."""
    import socket
    from fastapi.testclient import TestClient
    from app.core import config as cfg_mod, db as db_mod
    from app.features.companion.router import CompanionHub, create_lan_companion_app

    monkeypatch.setattr(cfg_mod, "DATA_DIR", tmp_path)
    monkeypatch.setattr(cfg_mod, "DB_PATH", tmp_path / "comp.sqlite3")
    monkeypatch.setattr(db_mod, "DB_PATH", tmp_path / "comp.sqlite3")
    db_mod.init_db()

    xml_p = tmp_path / "s1.musicxml"
    xml_p.write_text("<score-partwise version='3.1'/>", encoding="utf-8")
    db_mod.save_song(
        {
            "id": "active_song",
            "title": "Active Piece",
            "created_at": 1.0,
            "duration_sec": 10.0,
            "bpm": 100.0,
            "key_signature": "C Major",
            "time_signature": "4/4",
            "note_count": 0,
            "has_audio": False,
            "notes": [],
            "measures": [],
            "waveform": [],
            "musicxml_path": str(xml_p),
        }
    )

    dist = tmp_path / "frontend_dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html><body>Resona Stand</body></html>", encoding="utf-8")

    test_hub = CompanionHub()
    test_hub.enabled = True
    test_hub.pin = "4242"
    test_hub.latest_state["song_id"] = "active_song"

    lan_app = create_lan_companion_app(dist, test_hub)
    lan_client = TestClient(lan_app)

    # 1. Static frontend loads (no 404), while /docs and studio CRUD routes are completely absent
    assert lan_client.get("/").status_code == 200
    assert "Resona Stand" in lan_client.get("/").text
    assert lan_client.get("/docs").status_code == 404
    assert lan_client.get("/openapi.json").status_code == 404
    assert lan_client.get("/api/songs").status_code == 404
    assert lan_client.delete("/api/songs/active_song").status_code in (404, 405)

    # 2. Song endpoint requires valid PIN and rejects non-active songs
    assert lan_client.get("/api/companion/song/active_song").status_code == 401
    assert lan_client.get("/api/companion/song/active_song", headers={"X-Companion-Pin": "0000"}).status_code == 401
    assert lan_client.get("/api/companion/song/other_song", headers={"X-Companion-Pin": "4242"}).status_code == 403
    ok_res = lan_client.get("/api/companion/song/active_song", headers={"X-Companion-Pin": "4242"})
    assert ok_res.status_code == 200
    assert ok_res.json()["id"] == "active_song"
    assert "audio_path" not in ok_res.json()

    # 3. LAN WebSocket rejects role=host and invalid PIN, accepts role=tablet with valid PIN
    with lan_client.websocket_connect("/ws/companion?role=host") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "auth_error"
    with lan_client.websocket_connect("/ws/companion?role=tablet&pin=9999") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "auth_error"
    with lan_client.websocket_connect("/ws/companion?role=tablet&pin=4242") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "state"
        assert msg["data"]["song_id"] == "active_song"

    # 4. Rapid off -> on lifecycle race test on a free ephemeral port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        free_port = s.getsockname()[1]

    live_hub = CompanionHub()
    live_hub.lan_port = free_port
    try:
        st1 = live_hub.start_lan_listener(frontend_dist_dir=dist)
        assert st1["enabled"] is True and st1["error"] is None
        st_off = live_hub.stop_lan_listener()
        assert st_off["enabled"] is False
        # Immediately turn back on -> must cleanly rebind and actually listen!
        st2 = live_hub.start_lan_listener(frontend_dist_dir=dist)
        assert st2["enabled"] is True and st2["error"] is None
        with socket.create_connection(("127.0.0.1", free_port), timeout=1.5):
            pass
    finally:
        live_hub.stop_lan_listener()


def test_youtube_url_import_options_js_runtimes_and_no_ffprobe_postprocessor(tmp_path: Path, monkeypatch) -> None:
    """YouTube import regression: pass detected JS runtimes, omit ffprobe-requiring FFmpegExtractAudio, strip ANSI."""
    from app.features.transcribe import router as tr_router

    monkeypatch.setattr(tr_router, "find_ytdlp_js_runtimes", lambda: {"node": {"path": "/usr/bin/node"}})
    fake_ff = tmp_path / "ffmpeg.exe"
    fake_ff.write_bytes(b"ff")

    opts = tr_router._build_ytdlp_options(str(tmp_path / "out.%(ext)s"), str(fake_ff))
    assert "postprocessors" not in opts  # conversion happens via _ensure_decodable_audio without ffprobe
    assert opts["js_runtimes"] == {"node": {"path": "/usr/bin/node"}}
    assert opts["ffmpeg_location"] == str(tmp_path)
    assert tr_router._strip_ansi("\x1b[0;31mERROR:\x1b[0m bad link") == "ERROR: bad link"






def _score_note_ids(musicxml: str) -> list[str]:
    return [n.get("id") for n in ET.fromstring(musicxml).iter("note") if n.find("rest") is None]


def test_staff_editing_note_ids_link_every_notehead_to_a_song_note() -> None:
    """Every printed notehead carries its song note id: unique, tie-aware, and merge-aware."""
    notes = [
        {"id": "n_0", "pitch": 72, "onset": 0.0, "offset": 0.48, "velocity": 80, "hand": "R"},
        # Off-beat dotted-half: engraved as tied noteheads
        {"id": "n_1", "pitch": 76, "onset": 0.5, "offset": 1.75, "velocity": 80, "hand": "R"},
        # Two detections of the same key on one tick collapse into a single notehead
        {"id": "n_2", "pitch": 48, "onset": 0.0, "offset": 0.98, "velocity": 70, "hand": "L"},
        {"id": "ed_x9", "pitch": 48, "onset": 0.01, "offset": 0.98, "velocity": 60, "hand": "L"},
        {"id": "n_3", "pitch": 50, "onset": 1.0, "offset": 1.98, "velocity": 70, "hand": "L"},
        {"id": "n_4", "pitch": 52, "onset": 1.5, "offset": 1.98, "velocity": 70, "hand": "L", "deactivated": True},
    ]
    res = engrave_piano_score(notes, bpm=120.0, time_signature="4/4", preserve_manual_hands=True, skip_hand_split=True)
    ids = _score_note_ids(res.musicxml)
    assert None not in ids
    assert len(ids) == len(set(ids)), "MusicXML ids must be unique"
    assert "n_2..ed_x9" in ids
    assert "n_4" not in ids
    linked = {part for i in ids for part in i.split(".s")[0].split("..")}
    assert linked == {"n_0", "n_1", "n_2", "ed_x9", "n_3"}
    tied = [i for i in ids if i.startswith("n_1")]
    assert len(tied) >= 2 and tied[0] == "n_1" and all(".s" in t for t in tied[1:])

    # Duplicate or XML-unsafe ids are left off instead of producing an invalid document
    odd = [dict(notes[0], id="1 bad id"), dict(notes[2], id="dup"), dict(notes[4], id="dup")]
    odd_ids = _score_note_ids(engrave_piano_score(odd, bpm=120.0, time_signature="4/4").musicxml)
    assert [i for i in odd_ids if i] == ["dup"]


def _isolated_library(tmp_path: Path, monkeypatch):
    import app.core.db as db_mod
    import app.features.library.router as lib_mod

    for name in ("SCORES_DIR", "AUDIO_DIR"):
        d = tmp_path / name.lower()
        d.mkdir()
        if hasattr(lib_mod, name):
            monkeypatch.setattr(lib_mod, name, d)
    monkeypatch.setattr(db_mod, "DB_PATH", tmp_path / "library.sqlite3")
    db_mod.init_db()
    from app.main import app

    return db_mod, TestClient(app)


def _save_scale_song(db_mod, song_id: str, **settings) -> list[dict]:
    notes = [
        {"id": f"n_{i}", "pitch": 48 + i, "onset": i * 0.5, "offset": i * 0.5 + 0.45, "velocity": 80,
         "hand": "L" if i < 12 else "R", "hand_locked": False}
        for i in range(24)
    ]
    res = engrave_piano_score(notes, bpm=120.0, time_signature="4/4", preserve_manual_hands=True, skip_hand_split=True)
    xml_path = Path(db_mod.DB_PATH).parent / f"{song_id}.musicxml"
    xml_path.write_text(res.musicxml, encoding="utf-8")
    db_mod.save_song(
        {
            "musicxml_path": str(xml_path),
            "id": song_id, "title": song_id, "created_at": 1.0, "duration_sec": 12.0, "bpm": 120.0,
            "key_signature": res.key_signature, "time_signature": "4/4", "note_count": len(notes),
            "has_audio": False, "settings": {"quantize_grid": 4, "split_point": 60, **settings},
            "notes": res.notes, "pedals": [], "measures": res.measures, "waveform": [],
        }
    )
    return res.notes


def test_note_edit_saves_clef_and_split_rules_so_undo_restores_both(tmp_path: Path, monkeypatch) -> None:
    db_mod, client = _isolated_library(tmp_path, monkeypatch)
    notes = _save_scale_song(db_mod, "rules1")
    default_rules = {"staff1_clef": "G", "staff2_clef": "auto", "measure_clefs": [], "measure_split_points": []}
    base = client.put("/api/songs/rules1/notes", json={"notes": notes, "rules": default_rules}).json()

    edited = [dict(n, hand="R") if n["id"] in ("n_8", "n_9") else n for n in base["notes"]]
    rules = {
        **default_rules,
        "measure_clefs": [{"start_bar": 2, "end_bar": 2, "staff": 2, "clef": "G"}],
        "measure_split_points": [{"start_bar": 3, "end_bar": 3, "split_point": 56}],
    }
    changed = client.put("/api/songs/rules1/notes", json={"notes": edited, "rules": rules}).json()
    assert changed["settings"]["measure_clefs"] == rules["measure_clefs"]
    assert changed["settings"]["measure_split_points"] == rules["measure_split_points"]
    bar2 = ET.fromstring(changed["musicxml"]).findall(".//measure")[1]
    assert any(c.get("number") == "2" and c.findtext("sign") == "G" for c in bar2.iter("clef"))
    assert {n["id"]: n["hand"] for n in changed["notes"]}["n_8"] == "R"

    # A plain note edit must not drop saved rules
    kept = client.put("/api/songs/rules1/notes", json={"notes": changed["notes"]}).json()
    assert kept["settings"]["measure_clefs"] == rules["measure_clefs"]

    undone = client.put("/api/songs/rules1/notes", json={"notes": base["notes"], "rules": default_rules}).json()
    assert undone["musicxml"] == base["musicxml"]
    assert [n["hand"] for n in undone["notes"]] == [n["hand"] for n in base["notes"]]


def test_import_bpm_change_keeps_edited_clef_rule(tmp_path: Path, monkeypatch) -> None:
    """Changing BPM and an existing clef rule together must not silently drop the clef change."""
    db_mod, client = _isolated_library(tmp_path, monkeypatch)
    old = [{"start_bar": 1, "end_bar": 1, "staff": 2, "clef": "G"}]
    new = [{"start_bar": 2, "end_bar": 3, "staff": 2, "clef": "G"}]
    _save_scale_song(db_mod, "imp1", source="musicxml_import", measure_clefs=old)
    out = client.post(
        "/api/songs/imp1/engrave",
        json={"bpm": 90.0, "time_signature": "4/4", "quantize_grid": 4, "split_point": 60, "measure_clefs": new},
    ).json()
    assert out["settings"]["measure_clefs"] == new
    assert abs(out["bpm"] - 90.0) < 0.1


class _FakeDevice:
    def __init__(self, kind: str) -> None:
        self.type = kind


class _FakeTranscriber:
    def __init__(self, kind: str, fail_at: tuple = (), error: str = "CUDA out of memory. Tried to allocate 5.69 GiB") -> None:
        self.device = _FakeDevice(kind)
        self.fail_at = fail_at
        self.error = error
        self.batches: list[int] = []

    def transcribe(self, _path, *, batch_size: int, **_kw):
        self.batches.append(batch_size)
        if batch_size in self.fail_at:
            raise RuntimeError(self.error)
        return f"{self.device.type}:{batch_size}"


def test_issue9_out_of_memory_steps_down_to_smaller_batch_then_cpu(monkeypatch) -> None:
    import pytest

    from app.core import engine

    cpu = _FakeTranscriber("cpu")
    low_memory: list[bool] = []
    monkeypatch.setattr(engine, "get_transcriber", lambda device=None: cpu)
    monkeypatch.setattr(engine, "release_gpu_transcriber", lambda: None)
    monkeypatch.setattr(engine, "_set_low_memory_attention", low_memory.append)

    ok = _FakeTranscriber("cuda")
    assert engine.transcribe_with_fallback(ok, Path("a.wav")) == ("cuda:2", ok)
    assert low_memory == []

    msgs: list[str] = []
    tight = _FakeTranscriber("cuda", fail_at=(2,))
    assert engine.transcribe_with_fallback(tight, Path("a.wav"), on_retry=msgs.append) == ("cuda:1", tight)
    assert tight.batches == [2, 1] and low_memory == [True, False] and len(msgs) == 1

    msgs.clear()
    full = _FakeTranscriber("cuda", fail_at=(2, 1), error="HIP out of memory")
    assert engine.transcribe_with_fallback(full, Path("a.wav"), on_retry=msgs.append) == ("cpu:1", cpu)
    assert len(msgs) == 2 and "CPU" in msgs[-1]

    # Real bugs still surface instead of being retried
    broken = _FakeTranscriber("cuda", fail_at=(2,), error="shape mismatch")
    with pytest.raises(RuntimeError, match="shape mismatch"):
        engine.transcribe_with_fallback(broken, Path("a.wav"))
    assert broken.batches == [2]


def test_issue9_idle_model_unloads_but_never_during_a_job(monkeypatch) -> None:
    import time

    from app.core import engine

    monkeypatch.setattr(engine, "IDLE_RELEASE_SEC", 0.05)
    monkeypatch.setattr(engine, "_empty_gpu_cache", lambda: None)
    monkeypatch.setattr(engine, "_transcribers", {"cuda": object()})
    with engine.transcriber_session():
        with engine.transcriber_session():
            pass
        time.sleep(0.15)
        assert engine._transcribers, "must stay loaded while another job runs"
    deadline = time.time() + 3
    while engine._transcribers and time.time() < deadline:
        time.sleep(0.02)
    assert not engine._transcribers


def _fake_kfd(tmp_path: Path, *versions: int) -> Path:
    root = tmp_path / "nodes"
    for i, ver in enumerate(versions):
        (root / str(i)).mkdir(parents=True)
        (root / str(i) / "properties").write_text(f"cpu_cores_count 0\ngfx_target_version {ver}\nvendor_id 4098\n")
    return root


def test_issue9_detects_supported_amd_gpus_on_linux_only(tmp_path: Path, monkeypatch) -> None:
    from app.core import plugins

    # CPU node, Radeon 860M, RX 9070 XT, RX 6800 (manual setup only), RX 6600
    nodes = _fake_kfd(tmp_path, 0, 110502, 120001, 100300, 100302)
    monkeypatch.setattr(plugins.sys, "platform", "linux")
    assert plugins.detect_amd_gfx_targets(nodes) == ["gfx1152", "gfx1201", "gfx1032"]
    assert plugins.detect_amd_gfx_targets(nodes, plugins._ROCM_MANUAL_TARGETS) == ["gfx1030"]
    assert plugins.detect_amd_gfx_targets(tmp_path / "missing") == []
    monkeypatch.setattr(plugins.sys, "platform", "win32")
    assert plugins.detect_amd_gfx_targets(nodes) == []


def test_issue9_manual_amd_cards_get_a_guide_link(monkeypatch) -> None:
    from app.core import plugins

    gpu = {"target": "gfx1031"}
    state = {"rocm": False, "nvidia": False}
    monkeypatch.setattr(
        plugins,
        "detect_amd_gfx_targets",
        lambda supported=plugins._ROCM_AUTO_TARGETS: [gpu["target"]] if gpu["target"] in supported else [],
    )
    monkeypatch.setattr(plugins, "_has_module", lambda _name: True)
    monkeypatch.setattr(plugins, "_is_rocm_torch_installed", lambda: state["rocm"])
    monkeypatch.setattr(plugins, "_has_nvidia_gpu", lambda: state["nvidia"])
    monkeypatch.setattr(plugins, "_rocm_setup_failed", lambda _targets: False)
    monkeypatch.setattr(plugins, "_amt_version", lambda: (1, 0, 1))

    def _amt() -> dict:
        return next(p for p in plugins.get_plugins_status() if p["id"] == "resona_amt")

    item = _amt()
    assert "gfx1031" in item["detail"] and item["setup_guide_url"] and not item["can_install"]
    state["rocm"] = True  # manual setup done
    assert _amt()["setup_guide_url"] is None
    state.update(rocm=False, nvidia=True)
    assert _amt()["setup_guide_url"] is None
    state["nvidia"] = False
    gpu["target"] = "gfx1032"  # RX 6600: 1-click setup, no guide
    item = _amt()
    assert item["can_install"] and "gfx1032" in item["detail"] and item["setup_guide_url"] is None


def test_issue9_rocm_install_uses_device_kernels_and_falls_back_to_cpu(tmp_path: Path, monkeypatch) -> None:
    import json

    from app.core import plugins

    calls: list[tuple] = []
    removals: list[int] = []
    modules = {"torchvision": False, "torchaudio": False}
    install_ok = {"value": True}
    gpu_ok = {"value": True}

    def _fake_install(packages, extra_args=None, timeout=900, uv_version=None):
        calls.append((list(packages), list(extra_args or []), uv_version))
        if uv_version and not install_ok["value"]:
            return False, "network down"
        return True, "ok"

    monkeypatch.setattr(plugins, "DATA_DIR", tmp_path)
    monkeypatch.setattr(plugins, "_install_packages", _fake_install)
    monkeypatch.setattr(plugins, "_has_module", lambda name: modules.get(name, True))
    monkeypatch.setattr(plugins, "_is_rocm_torch_installed", lambda: False)
    monkeypatch.setattr(plugins, "_can_access_amd_driver", lambda: True)
    monkeypatch.setattr(plugins, "_torch_gpu_smoke_test", lambda: (gpu_ok["value"], "device kernel image is invalid"))
    monkeypatch.setattr(plugins, "_remove_rocm_packages", lambda: removals.append(len(calls)))

    def _setup(targets, replace=True):
        calls.clear()
        removals.clear()
        return plugins._install_rocm_torch(targets, replace=replace, on_msg=lambda _m: None)

    # A failed GPU test saved by v1.2.1 must not block the new setup
    plugins._rocm_failure_marker().write_text(
        json.dumps({"targets": ["gfx1152"], "tags": ["rocm7.14", "rocm10.1"], "error": "x"}), encoding="utf-8"
    )
    assert not plugins._rocm_setup_failed(["gfx1152"])

    ok, msg = _setup(["gfx1152"])
    assert ok and "AMD" in msg and len(calls) == 1
    packages, args, uv_version = calls[0]
    assert packages == [
        "torch[device-gfx1152]==2.14.0+rocm10.2.0",
        "torchvision[device-gfx1152]==0.29.0+rocm10.2.0",
        "torchaudio==2.11.0.3+rocm10.2.0",
    ]
    assert args == ["--index-url", "https://stable.repo.amd.com/rocm/whl-next/"] and uv_version == "0.13.17"
    assert not plugins._rocm_failure_marker().exists()

    _setup(["gfx1101", "gfx1152"])
    assert calls[0][0][0].startswith("torch[device-gfx1101,device-gfx1152]==")

    # Failed GPU test: remembered, ROCm removed first, then CPU PyTorch with the add-ons that were there
    gpu_ok["value"] = False
    modules["torchvision"] = True
    ok, msg = _setup(["gfx1152"])
    assert ok and msg == "Using CPU. AMD GPU setup failed: device kernel image is invalid"
    assert calls[1] == (["torch", "torchvision"], ["--index-url", "https://download.pytorch.org/whl/cpu"], None)
    assert removals == [0, 1]
    assert plugins._rocm_setup_failed(["gfx1152"]) and not plugins._rocm_setup_failed(["gfx1201"])

    # Failed download: not remembered, so the next try downloads again
    plugins._rocm_failure_marker().unlink()
    install_ok["value"] = False
    ok, msg = _setup(["gfx1152"])
    assert ok and "network down" in msg and not plugins._rocm_setup_failed(["gfx1152"])

    # Without driver access, never replace a working environment
    monkeypatch.setattr(plugins, "_can_access_amd_driver", lambda: False)
    ok, msg = _setup(["gfx1152"])
    assert ok and "render" in msg and calls == [] and removals == []


def test_issue9_gpu_test_reports_the_real_error(monkeypatch) -> None:
    from types import SimpleNamespace

    from app.core import plugins

    stderr = {"value": ""}
    monkeypatch.setattr(
        plugins.subprocess, "run", lambda *_a, **_k: SimpleNamespace(returncode=1, stdout="", stderr=stderr["value"])
    )
    stderr["value"] = (
        "Traceback (most recent call last):\n"
        '  File "<string>", line 3, in <module>\n'
        "torch.AcceleratorError: CUDA error: device kernel image is invalid\n"
        "Search for `hipErrorInvalidImage' in https://rocm.docs.amd.com/ for more information.\n"
        "Device-side assertion tracking was not enabled by user.\n\n"
    )
    assert plugins._torch_gpu_smoke_test() == (
        False,
        "torch.AcceleratorError: CUDA error: device kernel image is invalid",
    )
    stderr["value"] = "Segmentation fault\n"
    assert plugins._torch_gpu_smoke_test() == (False, "Segmentation fault")
    stderr["value"] = ""
    assert plugins._torch_gpu_smoke_test() == (False, "GPU test exited with code 1")


def test_issue9_pinned_uv_command_and_rocm_removal(monkeypatch) -> None:
    from types import SimpleNamespace

    from app.core import plugins

    cmds: list[list[str]] = []

    def _fake_run(cmd, **_kwargs):
        cmds.append(cmd)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(plugins, "_find_uv", lambda: "uv")
    monkeypatch.setattr(plugins.subprocess, "run", _fake_run)
    py = plugins.sys.executable

    assert plugins._install_packages(["torch"], uv_version="0.13.17")[0]
    assert plugins._install_packages(["torch"])[0]
    assert cmds[0] == ["uv", "tool", "run", "--python", py, "uv@0.13.17", "pip", "install", "--python", py, "torch"]
    assert cmds[1] == ["uv", "pip", "install", "--python", py, "torch"]

    def _dists(*items):
        return [SimpleNamespace(metadata={"Name": n, "Version": v}) for n, v in items]

    cmds.clear()
    installed = _dists(
        ("torch", "2.14.0+rocm10.2.0"),
        ("torchvision", "0.29.0+rocm10.2.0"),
        ("amd_torch_device_gfx115x", "2.14.0+rocm10.2.0"),
        ("triton", "3.9.0+git0a6e13e6.rocm10.2.0"),
        ("rocm_sdk_core", "10.2.0"),
        ("rocm-bootstrap", "0.3.0"),
        ("numpy", "2.6.0"),
        (None, None),
    )
    monkeypatch.setattr(plugins.importlib.metadata, "distributions", lambda: installed)
    plugins._remove_rocm_packages()
    assert cmds[0][5:] == [
        "amd-torch-device-gfx115x", "rocm-bootstrap", "rocm-sdk-core", "torch", "torchvision", "triton",
    ]

    cmds.clear()
    installed[:] = _dists(("torch", "2.16.0+cpu"), ("torchvision", "0.29.2"), ("numpy", "2.6.0"))
    plugins._remove_rocm_packages()
    assert cmds == []


def test_issue9_plugin_status_survives_packages_being_replaced(monkeypatch) -> None:
    from app.core import plugins

    monkeypatch.setattr(plugins, "_has_module", lambda _name: True)
    monkeypatch.setattr(plugins.importlib.metadata, "version", lambda _name: None)
    assert plugins._is_rocm_torch_installed() is False
    assert plugins._amt_version() == ()


def test_engraver_human_timing_random_pieces_keep_unique_note_ids() -> None:
    """Dense rubato material exercises every quantization branch that carries note ids."""
    import random

    for seed in range(6):
        rng = random.Random(seed)
        t, raw = 0.0, []
        for k in range(200):
            t += 0.3 * rng.choice([0.25, 0.5, 0.5, 1, 1]) * (1 + rng.uniform(-0.06, 0.06))
            raw += [(p, t, t + rng.uniform(0.08, 0.9)) for p in rng.sample(range(60, 90), rng.choice([1, 2, 3]))]
            if k % 4 == 0:
                raw.append((rng.randrange(28, 58), t, t + rng.uniform(0.3, 1.8)))
        notes = [
            {"id": f"n_{i}", "pitch": p, "onset": on, "offset": off, "velocity": 80}
            for i, (p, on, off) in enumerate(raw)
        ]
        for grid in (4, 8, 16):
            ids = _score_note_ids(engrave_piano_score(notes, time_signature="auto", quantize_grid=grid).musicxml)
            assert None not in ids and len(ids) == len(set(ids))

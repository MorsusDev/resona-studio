<p align="center">
  <img src="frontend/public/resona-icon-192.png" alt="Resona Studio" width="80" height="80" />
</p>

<h1 align="center">Resona Studio</h1>

<p align="center">
  A local desktop app for transcribing, reading, and practicing piano, built around <a href="https://github.com/MorsusDev/resona-amt">Resona-AMT</a>.
</p>

<p align="center">
  <a href="#what-it-does">What It Does</a> •
  <a href="#connecting-a-piano">Piano & Hardware</a> •
  <a href="#running-it">Running It</a> •
  <a href="#add-ons">Add-Ons</a> •
  <a href="#shortcuts">Shortcuts</a> •
  <a href="#project-layout">Layout</a> •
  <a href="#license-and-credits">Credits</a>
</p>

<p align="center">
  <img src="assets/resona_studio_preview.png" alt="Resona Studio split view showing Grand Staff sheet music, falling-notes piano roll, concert-grand keyboard, and playback dock" width="100%" />
</p>

---

I built Resona Studio so I wouldn't have to bounce between four different apps just to learn a piano piece. Usually you end up using one site to transcribe an mp3, MuseScore to read or fix the sheet music, Synthesia or a video player for falling notes, and another app for sight-reading, slowing down tricky bars, or connecting a keyboard. Most of those either charge a subscription or send your audio to a server.

Resona Studio keeps all of it in one desktop window and runs locally on your own GPU or CPU. Open the app and you can start playing immediately with the built-in 5-piece classical starter pack, or drop in an audio file, a YouTube link, a MIDI/MusicXML file, or a sheet music PDF to get synced sheet music, falling notes, and full practice tools right away.

## What It Does

**Import & transcription**
- Drag and drop `.mp3`, `.wav`, `.flac`, `.m4a`, `.ogg`, `.webm`, `.mid`, or `.musicxml`/`.mxl` files, or load the built-in **Classical Starter Pack** (Bach, Satie, Beethoven, Chopin, Joplin) to start playing in a few seconds.
- Audio files are transcribed locally with [Resona-AMT V1.0](https://github.com/MorsusDev/resona-amt) (~12x real-time on a 6 GB RTX 3050 laptop GPU, with optional 3-pass TTA, adjustable note sensitivity, and sustain pedal prediction). On first launch, Resona Studio automatically downloads both Resona-AMT V1.0 (with NVIDIA GPU auto-detection, plus AMD on Linux) and the Salamander C5 Concert Grand soundfont in the background.
- If a track has vocals, drums, or strings alongside the piano, turn on piano stem isolation (`BS-Roformer-SW` or `HTDemucs 6s`) before transcribing and switch between the full mix and isolated piano stem later.
- You can also paste a YouTube/audio URL, scan a sheet music PDF/photo into a playable score (`pypdfium2` + `homr`), record straight from a USB keyboard or mic, or open a blank track to compose from scratch.

**Sheet music & piano roll**
- Grand staff rendered with Verovio (`Leland`, `Bravura`, or `Petaluma` fonts, ivory or dark paper) with live note highlighting, chord symbols, dynamics, pedal marks, fingerings, and **Half-Page Turns** (forScore-style split horizon that works with Bluetooth foot pedals).
- Hand separation uses `PM2S` ONNX + two-hand Viterbi DP, and stores per-note confidence so the **Review Uncertain Hands** stepper can jump straight to ambiguous bars for quick `Flip` / `OK` cleanup.
- Rubato beat-tracking (`beat_this` + `PM2S`) keeps barlines aligned on expressive performances. If the beat grid ever drifts on heavy rubato, **Tap-to-Fix Beat Grid** lets you tap `T` on beats while listening and snaps barlines cleanly to note onsets without touching audio.
- Edit right on the staff: right-click a note to flip its hand, change its pitch or finger, hide it, or delete it. Click a bar (Shift+click for a range) and right-click to change clefs, move the hand split, hide ghost notes, or loop it. Undo covers all of it.
- Falling-notes canvas (PixiJS 8) + 88-key keyboard where you can click/drag notes to fix timing, flip hands (`H`), join chopped transcription fragments (`J` or 1-click auto-join), override fingerings, undo/redo, or write bar cues and colored highlights right onto measures in Pencil mode.
- Automatic **Henle 1-9 / ABRSM difficulty estimate** with a per-bar **Difficulty Heatmap** on the timeline scrubber, plus **Auto-Detect Sections** to drop structural bookmarks (`Intro`, `Section A/B`, `Coda`) automatically.

**Practice stage & musicianship**
- **Distraction-free Practice Stage:** hides sidebars and editing chrome into a clean stage with a live **"To Play → You Play"** chord/note bar, **Play Along** (hand isolation, Wait Mode, bar-range loops), and **Spotlight** performance tiers (*Rehearsal*, *Interpretation*, *Recital*).
- **Post-Run Piano Roll Review:** your playing is captured silently during Practice runs. Hit Stop to see every note color-coded directly on the piano roll (*On Time*, *Early*, *Late*, *Missed*, *Extra*), replay **My Take / Score / Both**, read RH/LH voicing balance and sustain pedal cleanliness feedback, and click **Revisit Weak Bars** to loop the roughest measures immediately.
- **Easy Piano Auto-Simplification:** switch any piece non-destructively between **Original**, **Easy (Chords)** (melody + LH block chords), and **Beginner (Bass)** (melody + simple root bass) at the same measure.
- **Conservatory drills:** **Backwards Chaining** loops (master the last bar first, then auto-expand 1 bar earlier after each clean pass), **Rhythmic Variation** drills (*Long-Short*, *Short-Long*, *4+1 Pause*), **Clean-Round Auto-Ramp** (+5% speed only after clean passes), **Step-Through (`←`/`→`)** chord walking, **Memory Fade**, and a **FSRS Spaced Repetition** repertoire queue with a 20-minute interleaved session builder.
- **Trainers:** **SASR-style Adaptive Sight-Reading Benchmark** (20-second silent scan countdown, strict non-pausing tempo, 15 tiers, 3-strike ceiling, and persistent 100-1900 rating chart), Ear Trainer (intervals, chords, progressions playable on MIDI), Circle of Fifths, jazz/classical Voicing Explorer, fingered Scales & Arpeggios, and a Polyrhythm Metronome (`3:2`, `4:3`, `5:4`, `5:3`, `7:4`).

**Make it yours**
- **Appearance panel:** light, dark, or match your system, with six ready-made looks (*Studio*, *Daylight*, *Midnight*, *Rosewood*, *Conservatory*, *High contrast*). You can also pick hand colors (or your own two), accent, paper, the color behind the falling notes, and how clear the glass is.

<p align="center">
  <img src="assets/resona_studio_light.png" alt="Resona Studio in light mode with the Appearance panel open" width="100%" />
</p>

**Second screen, streaming & export**
- **Wireless Tablet / iPad Music Stand:** opt-in LAN companion mode (`port 8743`, 4-digit PIN) turns an iPad or phone on your piano stand into a live synced Verovio sheet-music reader with large touch half-page turns and remote Play/Restart controls.
- **OBS Transparent Overlay:** point an OBS Browser Source at `http://127.0.0.1:8742/?mode=overlay` (or `&bg=green` for chroma key) for live alpha-transparent falling notes, glowing keys, and a chord banner.
- **Local Webcam Hand-Posture Mirror:** private in-app camera view (nothing ever leaves your machine) with mirror flip, adjustable wrist-height guide, and an 88-key overhead alignment grid.
- **Exports:** `.mid`, `.musicxml`, print-ready `.pdf`, offline `.wav` audio, and **16:9 Landscape** or **9:16 Vertical Shorts/Reels** 1080p60 `.mp4` videos with selectable particle styles (*Embers*, *Comets*, *Ripples*, *Glow*).

---

## Connecting a Piano

Plug in any class-compliant USB or Bluetooth MIDI keyboard (88, 73, 61, or 49 keys, like a Casio CT-S300, Yamaha P-series, Roland FP-series, or Kawai ES-series) and open **Keyboard** on the left panel:

- **Compact keyboards (`49 / 61 / 73` keys):** pick a preset or run the 2-key **Learn Range** wizard and turn on **Octave-In Out-of-Range** so Wait Mode never gets stuck on notes outside your physical keybed.
- **Low-latency sound:** uses a zero-delay soft-clip live WebAudio path by default (skipping Chromium's 6 ms limiter delay) with a live Key → Speaker latency readout. On desktop you can also switch to the built-in **Native Rust Synth** (`cpal` + `rustysynth`) with any `.sf2` soundfont.
- **MIDI-Out & Local Control (`CC122`):** route playback back out through your digital piano's own speakers, Pianoteq/DAW virtual ports, or lighted-keyboard guide channels, with a 1-click **Local Control Off** toggle that automatically restores Local Control when you quit.
- **Touch, pedals & accessibility:** Soft/Linear/Heavy touch curves, double-note debounce (fixes aging keybed double-triggers), sustain pedal polarity invert + half-pedal curve + live `CC64` bar, Bluetooth foot-pedal page-turn debounce (`150-500 ms`), **English / German (`H`) / Solfège** note naming, and colorblind-safe hand palettes with optional `L`/`R` badges.
- **Acoustic uprights:** run the 3-second **Play A4 to Calibrate** mic tuner (`±60 cents`) so both Mic Follow and playback synth detune cleanly to match a slightly flat upright piano.
- **DIY LED strips:** stream live per-key hand colors over Wi-Fi UDP (`DRGB`, port `21324`) directly to an ESP32 running **WLED**.

---

## Running It

### Desktop app (Tauri 2)

To build the native Windows (`.exe` / `.msi`), macOS (`.dmg`), or Linux (`.AppImage` / `.deb`) app from source, you'll need Node + `pnpm`, Rust, and Python 3.10+ (or `uv`). On Ubuntu/Debian Linux, also install `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libasound2-dev patchelf`:

```bash
git clone https://github.com/MorsusDev/resona-studio.git
cd resona-studio

cd frontend
pnpm install
cd ..

# Windows
.\frontend\node_modules\.bin\tauri.cmd build

# macOS / Linux
./frontend/node_modules/.bin/tauri build
```

On first launch, the desktop app sets up an isolated Python venv in `~/.resona-studio/venv` (using `uv` if available, else `python -m venv`), starts the local backend on `127.0.0.1:8742`, and downloads the Salamander C5 Concert Grand soundfont and Resona-AMT V1.0 automatically in the background.

### macOS Gatekeeper note

Prebuilt macOS `.dmg` releases are ad-hoc signed without Apple notarization. On macOS Sequoia and later, after dragging `Resona Studio.app` into `/Applications`, clear the download quarantine flag once in Terminal:

```bash
xattr -dr com.apple.quarantine "/Applications/Resona Studio.app"
```

Alternatively, try opening the app once, click **Done**, then open **System Settings -> Privacy & Security** and click **Open Anyway**.

### Linux AppImage and `.deb` note

Prebuilt Linux x64 releases include a universal `.AppImage` (built on Ubuntu 22.04 for broad `glibc 2.35+` compatibility across Ubuntu 22.04+, Debian 12+, Fedora, Arch, and Mint) and a `.deb` package for Debian/Ubuntu distros.

To run the AppImage:

```bash
chmod +x Resona.Studio_*.AppImage
./Resona.Studio_*.AppImage
```

If your distro lacks FUSE2, install `libfuse2t64` (or `libfuse2`) or run with `--appimage-extract-and-run`. NVIDIA DMA-BUF fallback is handled automatically on Linux; if you hit Wayland compositor quirks, launch with `GDK_BACKEND=x11`. AppImages also include embedded `X-AppImage-*` metadata, `gh-releases-zsync` update info, and a companion `.AppImage.zsync` release asset for delta updates via AppManager or AppImageUpdate.

### AMD GPUs (Linux, experimental)

Resona Studio detects RX 6600 series, RX 7000, RX 9000, and Ryzen AI graphics on Linux and installs AMD's ROCm build of PyTorch with the files for your GPU (about 1.9 GB). It runs a short GPU test afterwards and goes back to CPU if that test fails. Your user needs access to `/dev/kfd`, which usually means being in the `render` group.

The RX 6700, RX 6800, and RX 6900 series are not set up automatically yet because nobody has confirmed them. You can try the ROCm build by hand, then restart the app. This example is for the RX 6700 series. Use `gfx1030` for the RX 6800 and RX 6900 series:

```bash
uv tool run uv@0.13.17 pip install --python ~/.resona-studio/venv/bin/python --index-url https://stable.repo.amd.com/rocm/whl-next/ "torch[device-gfx1031]==2.14.0+rocm10.2.0" "torchvision[device-gfx1031]==0.29.0+rocm10.2.0" "torchaudio==2.11.0.3+rocm10.2.0"
```

AMD GPUs on Windows use the CPU for now.

### Browser / dev mode

```bash
# Terminal 1 - backend (install resona-amt in the same venv for audio transcription)
cd backend
pip install -e ".[dev]"
PYTHONPATH=. uvicorn app.main:app --host 127.0.0.1 --port 8742

# Terminal 2 - frontend
cd frontend
pnpm install
pnpm run dev
```

On Windows, once `frontend/` is built (`pnpm run build`), you can also double-click `start_studio.bat`.

---

## Add-Ons

The core piano soundfont (**Salamander C5 Grand + Studio GM bank**) and **Resona-AMT V1.0** install automatically on first launch. Everything else is optional and installable in one click from **AI -> Local Add-Ons**:

| Add-On | What it adds | Under the hood |
| :--- | :--- | :--- |
| Offline Piano SoundFonts *(auto)* | 16-layer Yamaha C5 Salamander Grand + studio GM tones | `SalamanderGrandPiano.sf3` + `MuseScore_General.sf3` |
| Resona-AMT V1.0 *(auto)* | Local GPU/CPU solo-piano Audio-to-MIDI transcription | `resona-amt` + PyTorch (CUDA auto-detect, ROCm on Linux) |
| Rubato Beat-Tracking | Variable-tempo barlines for expressive solo piano | `beat-this` + `PM2S` ONNX |
| YouTube & Web Link Import | Paste a URL to download and transcribe | `yt-dlp` + `imageio-ffmpeg` |
| Full-Mix Piano Isolation | Pull piano out of songs with vocals/drums/strings | `audio-separator` (`BS-Roformer-SW`, `HTDemucs 6s`) |
| PDF & Photo Sheet Scanner | Convert printed PDFs/photos into playable scores | `pypdfium2` + external `homr` CLI |

---

## Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` | Step forward / backward one chord at a time |
| `[` / `]` | Set A-B loop start / end |
| `B` | Drop bookmark at playhead |
| `L` / `R` | Mute / unmute Left or Right hand |
| `M` | Toggle metronome |
| `H` / `J` / `Del` | Flip hand, join selected notes, or delete note(s) |
| `Alt + 1..5` | Set fingering on selected note |
| `T` | Tap beat while Tap-to-Fix Beat Grid is active |
| `PageUp` / `PageDown` | Half-page turn (keyboard or Bluetooth foot pedal) |
| `1` / `2` / `3` | Switch view (Split / Sheet / Falling Roll) |
| `Esc` | Exit Practice Stage or close active modal |
| `Ctrl+K` / `Ctrl+B` | Command palette / toggle left sidebar |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo note edits |

---

## Project Layout

```text
resona-studio/
├── src-tauri/          # Tauri 2 Rust shell (midir MIDI In/Out, cpal+rustysynth native synth, WLED UDP, backend lifecycle)
├── frontend/           # React 19, TypeScript, Zustand, PixiJS 8, Verovio 6.5, SpessaSynth 4.4, Signalsmith Stretch
├── backend/            # FastAPI, SQLite (WAL), Resona-AMT runner, engraving, OLTW/DTW, FSRS, LAN companion & starter pack
├── packaging/winget/   # Windows Package Manager (winget) manifest
└── .github/workflows/  # CI checks and Windows/macOS/Linux Tauri release builds
```

---

## License and Credits

- **Resona Studio** code is licensed under [GNU GPLv3](LICENSE).
- Audio-to-MIDI engine: [Resona-AMT V1.0](https://github.com/MorsusDev/resona-amt).
- **Salamander Grand Piano V3**: sampled by Alexander Holm, licensed under [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/) (hosted via FreePats / GitHub release).
- Built with [Tauri](https://tauri.app/), [Verovio](https://www.verovio.org/), [PixiJS](https://pixijs.com/), [SpessaSynth](https://github.com/spessasus/SpessaSynth), [Signalsmith Stretch](https://signalsmith-audio.co.uk/), [`rustysynth`](https://github.com/sinshu/rustysynth), [`cpal`](https://github.com/RustAudio/cpal), and [FastAPI](https://fastapi.tiangolo.com/). The optional sheet-music scanner runs [`homr`](https://github.com/liebharc/homr) as an external CLI subprocess.

<p align="center">
  <img src="frontend/public/resona-icon-192.png" alt="Resona Studio icon" width="80" height="80" />
</p>

<h1 align="center">Resona Studio</h1>

<p align="center">
  Turn a piano recording into sheet music and falling notes, then practice it. Free, open source, and it runs on your own computer.
</p>

<p align="center">
  <a href="https://github.com/MorsusDev/resona-studio/releases/latest"><b>Download for Windows, macOS and Linux</b></a>
</p>

<p align="center">
  <img src="assets/resona_studio_preview.png" alt="Resona Studio with sheet music on top, falling notes and a piano keyboard below, and the playback dock at the bottom" width="100%" />
</p>

I made Resona Studio because learning one piano piece kept taking me four apps: a website to transcribe the mp3, MuseScore to read it, Synthesia for the falling notes, and something else to slow down the hard bars. Most of them wanted a subscription or wanted me to upload my audio.

This puts it all in one window. Drop in a recording and it gets transcribed on your own GPU or CPU by [Resona-AMT](https://github.com/MorsusDev/resona-amt), a piano transcription model I trained myself. If you just want to look around first, the app comes with five short classical pieces.

## Download

Get the latest version from the [releases page](https://github.com/MorsusDev/resona-studio/releases/latest).

| System | File |
| :--- | :--- |
| Windows (64-bit) | `.exe` installer, or `.msi` |
| macOS 11 or newer (Apple Silicon) | `.dmg` |
| Linux (64-bit) | `.AppImage`, or `.deb` for Ubuntu, Debian and Mint |

The first launch takes a while. The app sets up its own Python environment in `~/.resona-studio` and downloads the transcription model, PyTorch and a concert grand sound. After that you only need the internet for things like YouTube links, add-ons and update checks.

**On macOS**, the app isn't notarized by Apple, so macOS blocks it the first time. Drag it into Applications, then run this once in Terminal:

```bash
xattr -dr com.apple.quarantine "/Applications/Resona Studio.app"
```

You can also try to open it, click **Done**, then go to **System Settings > Privacy & Security** and click **Open Anyway**.

**On Linux**, make the AppImage executable first:

```bash
chmod +x Resona.Studio_*.AppImage
./Resona.Studio_*.AppImage
```

It needs glibc 2.35 or newer (Ubuntu 22.04, Debian 12, and recent Fedora, Arch or Mint). If it complains about FUSE, install `libfuse2t64` (or `libfuse2`), or start it with `--appimage-extract-and-run`. If the window misbehaves on Wayland, try `GDK_BACKEND=x11`.

## What you can do with it

### Get a piece in

- Drop in audio (`.mp3`, `.wav`, `.flac`, `.m4a`, `.ogg`, `.webm`), MIDI or MusicXML.
- Paste a YouTube link, or scan a sheet music PDF or photo.
- Record from your keyboard or microphone, or start with an empty page.
- If the song has vocals or drums, the app can pull the piano out first and transcribe only that.

### Read and fix the score

- You get a grand staff with fingerings, chord symbols, dynamics and pedal marks. It follows along as the piece plays.
- Right-click a note to change its hand, pitch or finger, or to hide or delete it. Right-click a bar to change the clef, move the hand split or loop it.
- You can also drag notes around on the falling-notes view. Undo works for all of it.
- **Review Uncertain Hands** takes you through the bars where the app wasn't sure which hand plays what.
- If the barlines drift on a very free performance, press `T` along with the beat and they line up again.
- Every piece gets a difficulty estimate, with the hard bars marked on the timeline.

Transcription isn't perfect. Fast passages and heavy pedal are still the hardest parts, so expect to fix a few things on difficult pieces.

### Practice

- **Play along:** loop bars, slow down, practice one hand, or turn on Wait Mode so the music waits for you to hit the right notes.
- **Spotlight:** play the piece through. When you stop, you see which notes were early, late, missed or extra, and you can jump straight to your weak bars.
- **Easier versions:** switch any piece to simple chords or a single bass note without losing the original.
- **Drills:** learn a passage from the last bar backwards, change the rhythm, speed up only after clean rounds, or let the notes fade as you memorize them.
- **Review schedule:** the app keeps track of which pieces are due for another look.
- **Trainers:** sight-reading, ear training, scales, chords, and a metronome that does polyrhythms.

### Make it look how you want

Open **Appearance** for light mode, dark mode, or whatever your system uses. There are six ready-made looks, and you can change the hand colors, accent, paper and background yourself.

### Use it with other things

- **Tablet or phone:** put the sheet music on your piano stand over Wi-Fi. It's off by default and protected with a PIN.
- **OBS:** add `http://127.0.0.1:8742/?mode=overlay` as a browser source for transparent falling notes. Add `&bg=green` if you'd rather use a green screen.
- **Webcam:** check your hand position in a mirrored view. The video never leaves your computer.
- **Export:** MIDI, MusicXML, PDF, WAV, and falling-notes videos in landscape or vertical.

## Connecting a piano

Plug in any USB or Bluetooth MIDI keyboard and open **Keyboard** on the left.

- **Smaller keyboards:** choose 49, 61 or 73 keys, or let the app learn your range. It can move notes you don't have into the octaves you do have, so Wait Mode never gets stuck.
- **Sound from your piano:** send playback to your piano's own speakers, or to software like Pianoteq. If you hear every note twice, turn Local Control off.
- **Lower delay:** the desktop app has a built-in synth that works with any `.sf2` soundfont.
- **Feel:** change the touch curve, fix keys that trigger twice, flip a reversed sustain pedal, or turn pages with a Bluetooth pedal.
- **Acoustic pianos:** the app can follow you through the microphone. Play an A4 first so it can match your tuning. Wait Mode is much more reliable with a MIDI cable.
- **LED strips:** if you have an ESP32 running WLED, the app can light up the keys over Wi-Fi.

## Graphics cards

Transcription works without a graphics card, just slower. On my laptop's RTX 3050 (6 GB), a 3-minute song takes about 15 seconds. The model on its own takes about 2 minutes for that on the CPU.

- **NVIDIA:** set up automatically.
- **AMD on Linux (experimental):** RX 6600 series, RX 7000, RX 9000 and Ryzen AI graphics get an Install button under **Transcribe**. It downloads about 1.9 GB, tests your GPU, and goes back to the CPU if the test fails. Your user needs access to `/dev/kfd`, which usually means being in the `render` group.
- **AMD on Windows:** uses the CPU for now.

### AMD GPUs (Linux, experimental)

RX 6700, 6800 and 6900 cards aren't set up automatically, because nobody has confirmed them yet. You can try it by hand and then restart the app. This is for the RX 6700 series. For the RX 6800 and 6900 series, use `gfx1030` instead of `gfx1031`:

```bash
uv tool run uv@0.13.17 pip install --python ~/.resona-studio/venv/bin/python --index-url https://stable.repo.amd.com/rocm/whl-next/ "torch[device-gfx1031]==2.14.0+rocm10.2.0" "torchvision[device-gfx1031]==0.29.0+rocm10.2.0" "torchaudio==2.11.0.3+rocm10.2.0"
```

If it works for you, please [open an issue](https://github.com/MorsusDev/resona-studio/issues) and tell me which card you have, so I can add it.

## Add-ons

The piano sound and the transcription model install on their own. The rest is optional. You'll find it under **Transcribe > Local Add-Ons**.

| Add-on | What it's for |
| :--- | :--- |
| Rubato beat tracking | Better barlines when the tempo moves around |
| YouTube and web links | Paste a link instead of a file |
| Piano isolation | Get the piano out of a full song |
| PDF and photo scanner | Turn printed sheet music into a playable score |

## Shortcuts

On a Mac, use `Cmd` instead of `Ctrl`.

| Key | What it does |
| :--- | :--- |
| `Space` | Play or pause |
| `←` `→` | Go back or forward one chord |
| `[` `]` | Set the start and end of a loop |
| `1` `2` `3` | Split, sheet only, falling notes only |
| `L` `R` | Mute the left or right hand |
| `M` | Metronome |
| `B` | Add a bookmark |
| `T` | Tap the beat while fixing barlines |
| `H` | Move the selected notes to the other hand |
| `J` | Join the selected notes |
| `Alt` + `1` to `5` | Set the finger for the selected note |
| `Del` | Delete the selected notes |
| `PageUp` `PageDown` | Turn half a page |
| `Ctrl+K` | Find a command or a piece |
| `Ctrl+B` | Show or hide the left panel |
| `Ctrl+Z` `Ctrl+Y` | Undo and redo |
| `Esc` | Leave practice or close a window |

## Building it yourself

You need Node with `pnpm`, Rust, and Python 3.10 or newer (or `uv`). On Ubuntu or Debian, install these too:

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libasound2-dev patchelf
```

Then:

```bash
git clone https://github.com/MorsusDev/resona-studio.git
cd resona-studio
pnpm --dir frontend install

# Windows
.\frontend\node_modules\.bin\tauri.cmd build

# macOS and Linux
./frontend/node_modules/.bin/tauri build
```

To work on it in a browser, run the two halves separately. Install `resona-amt` in the same Python environment if you want transcription.

```bash
# Terminal 1
cd backend
pip install -e ".[dev]"
PYTHONPATH=. uvicorn app.main:app --host 127.0.0.1 --port 8742

# Terminal 2
cd frontend
pnpm install
pnpm run dev
```

Where things are:

| Folder | What's in it |
| :--- | :--- |
| `frontend/` | The interface (React, TypeScript, PixiJS, Verovio) |
| `backend/` | Transcription, score engraving, practice and the library (Python, FastAPI, SQLite) |
| `src-tauri/` | The desktop app, MIDI and low-latency audio (Rust, Tauri 2) |

## Bugs and ideas

Please [open an issue](https://github.com/MorsusDev/resona-studio/issues). A lot of what's in the app now came from people doing that. For a bug, your system, the app version and a screenshot help the most.

## License and credits

The app is [GPL-3.0](LICENSE). The Resona-AMT model weights it downloads are [CC BY-NC-SA 4.0](https://github.com/MorsusDev/resona-amt/blob/main/LICENSE-WEIGHTS.md), so they're for non-commercial use.

The piano sound is the Salamander Grand Piano V3 by Alexander Holm ([CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)).

Resona Studio is built on [Tauri](https://tauri.app/), [Verovio](https://www.verovio.org/), [PixiJS](https://pixijs.com/), [SpessaSynth](https://github.com/spessasus/SpessaSynth), [Signalsmith Stretch](https://signalsmith-audio.co.uk/), [rustysynth](https://github.com/sinshu/rustysynth), [cpal](https://github.com/RustAudio/cpal) and [FastAPI](https://fastapi.tiangolo.com/). The sheet music scanner uses [homr](https://github.com/liebharc/homr).

# vhs-decode-web

A browser port of [oyvindln/vhs-decode](https://github.com/oyvindln/vhs-decode):
decodes VHS/S-VHS RF captures to TBC video entirely in JavaScript — no
backend, no build step.

## Quick start

Serve the directory with any static file server and open `index.html`:

```sh
python3 -m http.server 8000 --bind 0.0.0.0
# → http://localhost:8000/
```

- **Decode capture**: drop an RF capture — `.wav` (PCM/float) or raw
  int16le sampled at >= 10 MHz (40 MHz typical; it is resampled to 40 MHz
  internally) — pick the tape format (or use *Auto-detect format*), and
  press **Decode capture**. Regular audio files (44.1/48 kHz music, video
  soundtracks) cannot contain the ~4 MHz FM carrier and are refused with an
  explanatory message; compressed audio (.mp3/.m4a/...) is preview-only.
  Ordinary audio files can instead be **converted to a synthetic tape**:
  load the audio WAV, press *Convert audio to synthetic tape & decode*, and
  the waveform (wrapped into the picture, amplitude-colored) is FM-encoded
  as a VHS RF waveform, decoded through the normal pipeline, and shown in
  the viewer — the converted 40 MHz RF can also be exported like a capture.
  (Audio is time-scaled to fit the generated fields.)
- **No capture handy?** *Generate synthetic RF & decode* synthesizes a
  color-bars VHS RF waveform (FM-modulated at 40 MHz) and decodes it through
  the same pipeline.
- The viewer plays woven frames or single fields (toggle), with scrubbing,
  stepping, an active-picture crop (or full field height), and per-field
  sync metadata.
- **Export**: TBC video as `.wav` (16-bit mono at 4·f<sub>sc</sub>, ld-decode
  uint16→int16 wrap convention), color-under chroma as `.bin` (int16le), or
  the current picture as `.png`.

## Pipeline

`src/` mirrors the upstream Python/Rust architecture:

| Module | Role |
| --- | --- |
| `fft.js` | radix-2 FFT, real FFT helpers |
| `filters.js` | Butterworth SOS, shelf/peaking, FIR, filtfilt, Hilbert |
| `formats.js` | PAL/NTSC × VHS/S-VHS system & RF parameters |
| `demod.js` | FM demodulation, video de-emphasis, chroma block filter |
| `sync.js` | pulse detection, vblank state machine, line locations |
| `field.js` | field lock, wow resampling (TBC), IRE level calibration |
| `chroma.js` | color-under heterodyne, comb filters, AGC, RGB render |
| `resample.js` | Kaiser-sinc resampler to 40 MHz |
| `synth.js` | synthetic VHS RF generator (bars) for tests/demo |
| `decoder.js` | WAV/raw parsing + `decodeRF()` orchestration |

Notes on deliberate deviations from upstream (all documented in-code):

- Chroma is extracted from the demodulated signal rather than the raw RF
  block; the raw path relies on tape distortion products and yields ~no
  signal for ideal FM.
- Heterodyne track selection uses a comb-friendliness criterion (lag-2 /
  lag-1 burst-phase repeatability) instead of upstream's delta-bucket vote,
  whose expectations depend on its Gauss–Newton phase convention.
- PAL U-axis tracking anchors per line to the measured burst phase and the
  frame-line V-switch parity (Δ≈−2.9°/line heterodyne drift is absorbed).
- Luma/chroma combs, `y_comb`, CTI, chroma AFC tracking and the Rust/C++
  kernels are simplified or omitted in the JS reference path.

## Tests

```sh
node tests/test_decode.mjs PAL-VHS     # also: NTSC-VHS, PAL-SVHS, NTSC-SVHS
node tests/test_ui.mjs                 # headless DOM-shim UI integration test
node tests/test_ui_worker.mjs          # UI + real Worker path (env: BROKEN_WORKER=1 / MISSING_CANCEL=1 / STRAY_MESSAGES=1)
node tests/test_worker.mjs             # worker protocol end-to-end
node tests/test_rates_wav.mjs          # sample-rate policy + WAV variants
node tests/test_fft_packed.mjs         # packed real-FFT equivalence vs plain FFT
node tests/test_audio2tape.mjs         # audio -> synthetic tape conversion
node tests/debug_fft.mjs               # FFT/filter sanity checks
```

End-to-end tests synthesize an RF capture and verify the decoded color bars
and luma levels. PAL-VHS, NTSC-VHS and PAL-SVHS pass; NTSC-SVHS is marginal
(one sampled bar at 78/255 vs the 70 threshold — hues all correct).
`tests/debug_*.mjs` are stage-by-stage diagnostic scripts used during
development; `tests/make_preview.mjs` renders woven-frame PNG previews.

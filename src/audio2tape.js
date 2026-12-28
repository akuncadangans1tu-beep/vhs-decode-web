// Convert ordinary audio (e.g. a 44.1/48 kHz music WAV) into a synthetic
// VHS tape picture: the waveform is wrapped into the active picture area
// (successive lines continue the waveform, like a raster-scanned
// oscilloscope), with amplitude mapped through a viridis-style palette so
// both luma and chroma carry the signal. Feed the returned pictureFn to
// generateSyntheticRF() to get a real decodable RF waveform at 40 MHz —
// the audio is time-scaled to fit the generated fields.

const PALETTE = [
  [0.00, [68, 1, 84]],
  [0.25, [59, 82, 139]],
  [0.50, [33, 145, 140]],
  [0.75, [94, 201, 98]],
  [1.00, [253, 231, 37]],
];

function palette(t) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 1; i < PALETTE.length; i++) {
    if (t <= PALETTE[i][0]) {
      const [t1, c1] = PALETTE[i - 1];
      const [t2, c2] = PALETTE[i];
      const f = (t - t1) / (t2 - t1);
      return [
        (c1[0] + (c2[0] - c1[0]) * f) / 255,
        (c1[1] + (c2[1] - c1[1]) * f) / 255,
        (c1[2] + (c2[2] - c1[2]) * f) / 255,
      ];
    }
  }
  return [1, 0.91, 0.15];
}

/**
 * Build a pictureFn for generateSyntheticRF from mono audio samples.
 * fmt: format object (needs .system), nFields: fields that will be generated.
 * Returns { pictureFn, peak }.
 */
export function makeAudioPicture(samples, sampleRate, fmt, nFields) {
  const isPAL = fmt.system === 'PAL';
  const activeLo = isPAL ? 24 : 21;
  const activeHi = isPAL ? 310 : 242;
  const activePerField = activeHi - activeLo + 1;
  const totalLines = Math.max(1, nFields * activePerField);
  const last = Math.max(0, samples.length - 1);

  // Peak normalization (strided scan keeps this cheap on long files).
  let peak = 0;
  const stride = Math.max(1, Math.floor(samples.length / 200000));
  for (let i = 0; i < samples.length; i += stride) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }
  if (!(peak > 0)) peak = 1;

  const pictureFn = (fieldIndex, localLine, xFrac) => {
    const lineIdx = fieldIndex * activePerField + (localLine - activeLo);
    const frac = Math.min(1, Math.max(0, (lineIdx + xFrac) / totalLines));
    const pos = frac * last;
    const i0 = Math.floor(pos);
    const f = pos - i0;
    const a = samples[i0] || 0;
    const b = samples[i0 + 1] || 0;
    let v = Math.abs(a + (b - a) * f) / peak;
    v = Math.min(1, v * 1.15); // slight lift so quiet passages still show
    return palette(v);
  };
  return { pictureFn, peak };
}

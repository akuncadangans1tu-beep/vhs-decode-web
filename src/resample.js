// Windowed-sinc resampling (Kaiser window). Used to bring arbitrary input
// rates to the 40 MHz operating point upstream uses (its ffmpeg loader does
// the equivalent resampling), and by the synthetic generator.
//
// Performance: the sinc×Kaiser weights depend only on the fractional part
// of the output position, so they are precomputed into a phase table
// (1024 phases × taps) once per call. The inner loop is then a pure
// multiply-accumulate with table lookups (the previous implementation
// evaluated a Bessel series per tap per sample and took ~9 s per
// megasample).

function besselI0(x) {
  let sum = 1, term = 1;
  const y = (x * x) / 4;
  for (let k = 1; k < 30; k++) {
    term *= y / (k * k);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

/** Hard cap on resampled length (float32 samples) to fail loudly instead of
 *  dying with an opaque allocation error on pathological rate ratios. */
export const MAX_RESAMPLED_SAMPLES = 400_000_000;

/**
 * Resample `data` from inRate to outRate (Hz). Anti-aliasing: cutoff at
 * min(inRate, outRate)/2 with a Kaiser-windowed sinc (beta 8.6, 32 zero
 * crossings each side of the main lobe scaled for decimation).
 */
export function resample(data, inRate, outRate) {
  if (Math.abs(inRate - outRate) < 1) return Float32Array.from(data);
  const ratio = inRate / outRate;
  const outLen = Math.floor(data.length / ratio);
  if (outLen > MAX_RESAMPLED_SAMPLES) {
    throw new Error(
      `Resampling ${data.length.toLocaleString()} samples from ${(inRate / 1e6).toFixed(3)} MHz ` +
      `to ${(outRate / 1e6).toFixed(3)} MHz would need ${outLen.toLocaleString()} samples — ` +
      `file too large for this rate conversion; please trim the capture first.`);
  }
  const out = new Float32Array(outLen);
  const cutoff = Math.min(1, 1 / ratio) * 0.5; // cycles per input sample (Nyquist=0.5)
  const halfTaps = 32;
  const beta = 8.6;
  const i0beta = besselI0(beta);
  const R = (halfTaps / cutoff) * 0.5; // tap radius in input samples
  const M = Math.ceil(R) + 1;          // integer offsets -M..M
  const PHASES = 1024;
  // table[p * (2M+1) + (m+M)] = weight for offset m at fractional phase p/PHASES
  const table = new Float64Array(PHASES * (2 * M + 1));
  for (let p = 0; p < PHASES; p++) {
    const frac = p / PHASES;
    for (let m = -M; m <= M; m++) {
      const d = m - frac; // k - center
      if (Math.abs(d) > R) continue;
      const x = d * cutoff * 2;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const r = d / (halfTaps / cutoff);
      const win = Math.abs(r) < 1 ? besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0beta : 0;
      table[p * (2 * M + 1) + (m + M)] = sinc * win * cutoff * 2;
    }
  }
  const n = data.length;
  const tw = 2 * M + 1;
  for (let i = 0; i < outLen; i++) {
    const center = i * ratio;
    let base = Math.floor(center);
    let p = Math.round((center - base) * PHASES);
    if (p >= PHASES) { p = 0; base += 1; }
    const row = p * tw;
    let acc = 0;
    for (let m = -M; m <= M; m++) {
      const k = base + m;
      if (k < 0 || k >= n) continue;
      acc += data[k] * table[row + m + M];
    }
    out[i] = acc;
  }
  return out;
}

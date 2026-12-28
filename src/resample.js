// Windowed-sinc resampling (Kaiser window). Used to bring arbitrary input
// rates to the 40 MHz operating point upstream uses (its ffmpeg loader does
// the equivalent resampling), and by the synthetic generator.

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

/**
 * Resample `data` from inRate to outRate (Hz). Anti-aliasing: cutoff at
 * min(inRate, outRate)/2 with a Kaiser-windowed sinc (beta 8.6, 32 zero
 * crossings each side of the main lobe scaled for decimation).
 */
export function resample(data, inRate, outRate) {
  if (Math.abs(inRate - outRate) < 1) return Float32Array.from(data);
  const ratio = inRate / outRate;
  const outLen = Math.floor(data.length / ratio);
  const out = new Float32Array(outLen);
  const cutoff = Math.min(1, 1 / ratio) * 0.5; // cycles per input sample (Nyquist=0.5)
  const halfTaps = 32;
  const beta = 8.6;
  const i0beta = besselI0(beta);
  for (let i = 0; i < outLen; i++) {
    const center = i * ratio;
    const start = Math.max(0, Math.ceil(center - halfTaps / Math.max(cutoff, 1e-9) * 0.5));
    const end = Math.min(data.length - 1, Math.floor(center + halfTaps / Math.max(cutoff, 1e-9) * 0.5));
    let acc = 0, wsum = 0;
    for (let k = start; k <= end; k++) {
      const x = (k - center) * cutoff * 2; // sinc argument in "cycles"
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const r = (k - center) / (halfTaps / cutoff);
      const win = r >= -1 && r <= 1 ? besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0beta : 0;
      const w = sinc * win * cutoff * 2;
      acc += data[k] * w;
      wsum += w;
    }
    out[i] = wsum !== 0 ? acc : data[Math.round(center)] || 0;
  }
  return out;
}

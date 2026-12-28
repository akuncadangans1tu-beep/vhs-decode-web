// Iterative radix-2 FFT (complex, Float64) — the browser equivalent of the
// numpy/scipy FFTs used by upstream ld-decode / vhs-decode block processing.
// Ported behaviour: same overlap-save block size (32768) and filter math;
// only the transform engine differs (scipy pocketfft -> this implementation).

const revCache = new Map();
const twiddleCache = new Map();

function bitReverseTable(n) {
  let t = revCache.get(n);
  if (t) return t;
  const log2 = Math.log2(n);
  t = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0, x = i;
    for (let k = 0; k < log2; k++) { r = (r << 1) | (x & 1); x >>= 1; }
    t[i] = r;
  }
  revCache.set(n, t);
  return t;
}

function stageTwiddles(n) {
  let t = twiddleCache.get(n);
  if (t) return t;
  t = [];
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const wre = new Float64Array(half), wim = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      const a = (-2 * Math.PI * k) / len;
      wre[k] = Math.cos(a); wim[k] = Math.sin(a);
    }
    t.push({ len, half, wre, wim });
  }
  twiddleCache.set(n, t);
  return t;
}

/** In-place complex FFT. re/im are Float64Array(n), n a power of two. */
export function fft(re, im, inverse = false) {
  const n = re.length;
  const rev = bitReverseTable(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  const stages = stageTwiddles(n);
  for (let s = 0; s < stages.length; s++) {
    const { len, half, wre, wim } = stages[s];
    for (let base = 0; base < n; base += len) {
      for (let k = 0; k < half; k++) {
        const i1 = base + k, i2 = i1 + half;
        const wr = wre[k], wi = inverse ? -wim[k] : wim[k];
        const xr = re[i2], xi = im[i2];
        const tr = xr * wr - xi * wi;
        const ti = xr * wi + xi * wr;
        re[i2] = re[i1] - tr; im[i2] = im[i1] - ti;
        re[i1] += tr; im[i1] += ti;
      }
    }
  }
  if (inverse) {
    const inv = 1 / n;
    for (let i = 0; i < n; i++) { re[i] *= inv; im[i] *= inv; }
  }
}

/** FFT of a real Float32/64Array -> {re, im} (full spectrum). */
export function fftReal(data, n = data.length) {
  const re = new Float64Array(n), im = new Float64Array(n);
  const m = Math.min(n, data.length);
  re.set(data.subarray(0, m));
  fft(re, im, false);
  return { re, im };
}

/** Inverse FFT, real part only -> Float64Array(n). */
export function ifftReal(re, im) {
  const n = re.length;
  const r = new Float64Array(re), i2 = new Float64Array(im);
  fft(r, i2, true);
  return r;
}

/**
 * Real FFT half-spectrum (bins 0..n/2) like np.fft.rfft, computed with a
 * full FFT for clarity/accuracy (block sizes here are small enough).
 * Returns {re, im} of length n/2+1.
 */
export function rfft(data, n = data.length) {
  const { re, im } = fftReal(data, n);
  const h = n / 2 + 1;
  return { re: re.slice(0, h), im: im.slice(0, h) };
}

/** Inverse of rfft: half spectrum -> real time signal of length n. */
export function irfft(halfRe, halfIm, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  const h = n / 2 + 1;
  re.set(halfRe.subarray(0, h)); im.set(halfIm.subarray(0, h));
  for (let k = 1; k < n / 2; k++) {
    re[n - k] = halfRe[k];
    im[n - k] = -halfIm[k];
  }
  fft(re, im, true);
  return re;
}

export function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

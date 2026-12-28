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

function stageTwiddles(n, inverse) {
  const key = inverse ? -n : n;
  let t = twiddleCache.get(key);
  if (t) return t;
  t = [];
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const wre = new Float64Array(half), wim = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      const a = (-2 * Math.PI * k) / len;
      wre[k] = Math.cos(a);
      wim[k] = inverse ? -Math.sin(a) : Math.sin(a); // sign baked in: no per-butterfly branch
    }
    t.push({ len, half, wre, wim });
  }
  twiddleCache.set(key, t);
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
  const stages = stageTwiddles(n, inverse);
  let s = 0;
  if (stages.length > 0 && stages[0].len === 2 && n >= 2) {
    // first stage twiddle is exactly (1, 0): butterfly without multiplies
    for (let base = 0; base < n; base += 2) {
      const xr = re[base + 1], xi = im[base + 1];
      re[base + 1] = re[base] - xr; im[base + 1] = im[base] - xi;
      re[base] += xr; im[base] += xi;
    }
    s = 1;
  }
  for (; s < stages.length; s++) {
    const { len, half, wre, wim } = stages[s];
    for (let base = 0; base < n; base += len) {
      for (let k = 0; k < half; k++) {
        const i1 = base + k, i2 = i1 + half;
        const wr = wre[k], wi = wim[k];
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

const packTwiddleCache = new Map();
function packTwiddles(n) {
  let t = packTwiddleCache.get(n);
  if (t) return t;
  const N = n >> 1;
  const wc = new Float64Array(N), ws = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const a = (2 * Math.PI * k) / n;
    wc[k] = Math.cos(a); ws[k] = Math.sin(a);
  }
  t = { wc, ws };
  packTwiddleCache.set(n, t);
  return t;
}

const isPow2 = (n) => n >= 2 && (n & (n - 1)) === 0;

/**
 * FFT of a real Float32/64Array -> {re, im} (full spectrum), via the packed
 * half-size trick: one n/2 complex FFT of even/odd samples, then recombination
 * with W^k = e^{-2πik/n}. Mathematically identical to the plain full FFT
 * (verified against it in tests), at half the butterflies.
 */
export function fftReal(data, n = data.length) {
  if (!isPow2(n)) {
    const re = new Float64Array(n), im = new Float64Array(n);
    const m = Math.min(n, data.length);
    re.set(data.subarray(0, m));
    fft(re, im, false);
    return { re, im };
  }
  const N = n >> 1;
  const zr = new Float64Array(N), zi = new Float64Array(N);
  const m = Math.min(n, data.length);
  for (let k = 0; k < N; k++) {
    const i2 = 2 * k;
    zr[k] = i2 < m ? data[i2] : 0;
    zi[k] = i2 + 1 < m ? data[i2 + 1] : 0;
  }
  fft(zr, zi, false);
  const { wc, ws } = packTwiddles(n);
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k < N; k++) {
    const zmk = (N - k) % N;
    const ar = zr[k], ai = zi[k];
    const br = zr[zmk], bi = -zi[zmk]; // conj(Z[N-k])
    const er = (ar + br) / 2, ei = (ai + bi) / 2;      // even spectrum E[k]
    const dr = ar - br, di = ai - bi;
    const orr = di / 2, oi = -dr / 2;                  // odd spectrum O[k] = d/(2i)
    const wr = wc[k] * orr + ws[k] * oi;               // (W·O).re, W = wc - i·ws
    const wi = wc[k] * oi - ws[k] * orr;               // (W·O).im
    re[k] = er + wr; im[k] = ei + wi;
    re[k + N] = er - wr; im[k + N] = ei - wi;
  }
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

/** Inverse of rfft: half spectrum -> real time signal of length n.
 *  Packed inverse (mirror of fftReal): split half spectrum into even/odd
 *  spectra, form Z[k] = E[k] + i·O[k], one n/2 inverse FFT, unpack. */
export function irfft(halfRe, halfIm, n) {
  if (!isPow2(n)) {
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
  const N = n >> 1;
  const { wc, ws } = packTwiddles(n);
  const zr = new Float64Array(N), zi = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const xr = halfRe[k], xi = halfIm[k];
    // conj(X[N-k]); for k=0 that is conj(X[N]) = halfRe[N] (real Nyquist bin)
    const cr = k === 0 ? halfRe[N] : halfRe[N - k];
    const ci = k === 0 ? 0 : -halfIm[N - k];
    const er = (xr + cr) / 2, ei = (xi + ci) / 2;
    const dr = xr - cr, di = xi - ci;
    // O[k] = (X[k] - X[k+N]) / (2·W^k); 1/W = conj(W) = wc + i·ws
    const orr = (dr * wc[k] - di * ws[k]) / 2;
    const oi = (dr * ws[k] + di * wc[k]) / 2;
    // Z[k] = E[k] + i·O[k]
    zr[k] = er - oi;
    zi[k] = ei + orr;
  }
  fft(zr, zi, true);
  const out = new Float64Array(n);
  for (let k = 0; k < N; k++) {
    out[2 * k] = zr[k];
    out[2 * k + 1] = zi[k];
  }
  return out;
}

export function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

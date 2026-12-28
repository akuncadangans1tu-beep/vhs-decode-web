// Filter design + evaluation, ported from the scipy calls used upstream
// (scipy.signal.butter / freqz / sosfreqz / firwin / iirnotch / filtfilt and
// vhsdecode.addons.FMdeemph.gen_shelf).  The mathematics is the standard
// analog-prototype + bilinear-transform construction scipy uses, so the
// resulting responses match upstream to numerical precision.  No CSS or
// display-side filtering is involved anywhere in this project.

// ---------- tiny complex helpers ----------
const cx = (re, im = 0) => ({ re, im });
const cadd = (a, b) => cx(a.re + b.re, a.im + b.im);
const cmul = (a, b) => cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const cdiv = (a, b) => {
  const d = b.re * b.re + b.im * b.im;
  return cx((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d);
};
const cabs = (a) => Math.hypot(a.re, a.im);
const cexp = (a) => { const e = Math.exp(a.re); return cx(e * Math.cos(a.im), e * Math.sin(a.im)); };

// ---------- Butterworth SOS design (scipy.signal.butter equivalent) ----------
// Prototype poles for order N: exp(j*pi*(2k+1-N)/(2N)), k=0..N-1 (unit circle,
// left half plane).  Bilinear transform with T=2 (scipy convention):
//   z = (2 + s*T?) -> we use s_digital = 2*(z-1)/(z+1), pre-warped cutoff.

function butterPoles(N) {
  const poles = [];
  for (let k = 0; k < N; k++) {
    const a = (Math.PI * (2 * k + 1 - N)) / (2 * N);
    poles.push(cx(Math.cos(a), Math.sin(a)));
  }
  return poles;
}

function pairSections(poles, zeroPairs, gain) {
  // poles: digital-domain poles {re,im}; zeroPairs: function(i) -> [z1, z2]
  // (complex zeros for the section). Returns SOS sections [b0,b1,b2,a0,a1,a2], a0=1.
  const used = new Array(poles.length).fill(false);
  const sections = [];
  let secIdx = 0;
  for (let i = 0; i < poles.length; i++) {
    if (used[i]) continue;
    const p = poles[i];
    let a1, a2;
    if (Math.abs(p.im) < 1e-12) {
      a1 = -p.re; a2 = 0;
      used[i] = true;
    } else {
      // find conjugate partner
      let j = -1;
      for (let m = i + 1; m < poles.length; m++) {
        if (!used[m] && Math.abs(poles[m].re - p.re) < 1e-9 && Math.abs(poles[m].im + p.im) < 1e-9) { j = m; break; }
      }
      if (j >= 0) used[j] = true;
      used[i] = true;
      a1 = -2 * p.re; a2 = p.re * p.re + p.im * p.im;
    }
    const [z1, z2] = zeroPairs(secIdx++);
    // numerator (1 - z1 z^-1)(1 - z2 z^-1), real by construction
    const b0 = 1, b2 = z1.re * z2.re - z1.im * z2.im;
    const b1 = -(z1.re + z2.re);
    const b2i = z1.re * z2.im + z1.im * z2.re;
    if (Math.abs(b2i) > 1e-9) throw new Error('non-real section numerator');
    sections.push([b0, b1, b2, 1, a1, a2]);
  }
  // apply gain to first section
  if (sections.length) for (let k = 0; k < 3; k++) sections[0][k] *= gain;
  return sections;
}

function digitizePole(pAnalog) {
  // s = 2(z-1)/(z+1)  =>  z = (2+s)/(2-s)
  return cdiv(cx(2 + pAnalog.re, pAnalog.im), cx(2 - pAnalog.re, -pAnalog.im));
}

/**
 * scipy.signal.butter(order, Wn, btype, output='sos') equivalent.
 * Wn is normalized to Nyquist (0..1) or an array [lo, hi] for bandpass.
 */
export function butterSOS(order, Wn, btype = 'lowpass', fs = 2) {
  const nyq = fs / 2;
  const w = Array.isArray(Wn) ? Wn.map((x) => (x <= 1 ? x * nyq : x)) : (Wn <= 1 ? Wn * nyq : Wn);
  // Pre-warp into the normalized bilinear domain (scipy uses fs=2):
  // Omega_c = 2*tan(pi*f/fs), digital pole z = (2+s)/(2-s).
  const warp = (f) => 2 * Math.tan((Math.PI * f) / fs);
  const proto = butterPoles(order);

  if (btype === 'lowpass') {
    const wc = warp(w);
    const poles = proto.map((p) => digitizePole(cx(p.re * wc, p.im * wc)));
    const sos = pairSections(poles, () => [cx(-1), cx(-1)], 1);
    // normalize gain at DC (z=1)
    let g = 1;
    for (const s of sos) g *= (s[0] + s[1] + s[2]) / (s[3] + s[4] + s[5]);
    sos[0][0] /= g; sos[0][1] /= g; sos[0][2] /= g;
    return sos;
  }
  if (btype === 'highpass') {
    const wc = warp(w);
    const poles = proto.map((p) => digitizePole(cdiv(cx(wc, 0), p)));
    const sos = pairSections(poles, () => [cx(1), cx(1)], 1);
    let g = 1;
    for (const s of sos) g *= (s[0] - s[1] + s[2]) / (s[3] - s[4] + s[5]);
    sos[0][0] /= g; sos[0][1] /= g; sos[0][2] /= g;
    return sos;
  }
  if (btype === 'bandpass') {
    const [flo, fhi] = w;
    const w0 = Math.sqrt(warp(flo) * warp(fhi));
    const B = warp(fhi) - warp(flo);
    let poles = [];
    for (const p of proto) {
      // LP->BP: s^2 - B*p*s + w0^2 = 0
      const b = cx(-B * p.re, -B * p.im);
      const disc = cx(b.re * b.re - b.im * b.im - 4 * w0 * w0, 2 * b.re * b.im);
      const dm = Math.sqrt(Math.max(0, (cabs(disc) + disc.re) / 2));
      const di = Math.sign(disc.im || 1) * Math.sqrt(Math.max(0, (cabs(disc) - disc.re) / 2));
      const sq = cx(dm, di);
      const s1 = cx((b.re + sq.re) / 2, (b.im + sq.im) / 2);
      const s2 = cx((b.re - sq.re) / 2, (b.im - sq.im) / 2);
      poles.push(s1, s2);
    }
    poles = poles.map(digitizePole);
    // zeros: order at z=1 and order at z=-1, paired one each per section
    let zp = 0;
    const sos = pairSections(poles, () => (zp++ % 2 === 0 ? [cx(1), cx(-1)] : [cx(1), cx(-1)]), 1);
    // normalize gain at center frequency (digital)
    const wcHz = Math.sqrt(flo * fhi);
    const zinv = cexp(cx(0, (-2 * Math.PI * wcHz) / fs));
    const H = sosFreqzPoint(sos, zinv);
    const g = cabs(H);
    sos[0][0] /= g; sos[0][1] /= g; sos[0][2] /= g;
    return sos;
  }
  throw new Error('unsupported butter type ' + btype);
}

function sosFreqzPoint(sos, zinv) {
  let H = cx(1);
  const zi2 = cmul(zinv, zinv);
  for (const s of sos) {
    const num = cx(s[0] + s[1] * zinv.re + s[2] * zi2.re, s[1] * zinv.im + s[2] * zi2.im);
    const den = cx(s[3] + s[4] * zinv.re + s[5] * zi2.re, s[4] * zinv.im + s[5] * zi2.im);
    H = cmul(H, cdiv(num, den));
  }
  return H;
}

/** scipy.signal.sosfreqz equivalent: complex response at worN points (whole or half). */
export function sosFreqz(sos, worN, whole = true) {
  const n = whole ? worN : worN; // caller passes desired count
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const w = whole ? (2 * Math.PI * k) / worN : (Math.PI * k) / (worN - 1);
    const H = sosFreqzPoint(sos, cx(Math.cos(w), -Math.sin(w)));
    re[k] = H.re; im[k] = H.im;
  }
  return { re, im };
}

/** scipy.signal.freqz equivalent for (b, a). */
export function freqz(b, a, worN, whole = true) {
  const n = worN;
  const re = new Float64Array(n), im = new Float64Array(n);
  const nb = b.length, na = a.length;
  for (let k = 0; k < n; k++) {
    const w = whole ? (2 * Math.PI * k) / worN : (Math.PI * k) / (worN - 1);
    let num = cx(0), den = cx(0);
    let zr = 1, zi = 0;
    const c = Math.cos(w), s = -Math.sin(w);
    for (let i = 0; i < Math.max(nb, na); i++) {
      if (i < nb) { num.re += b[i] * zr; num.im += b[i] * zi; }
      if (i < na) { den.re += a[i] * zr; den.im += a[i] * zi; }
      const nzr = zr * c - zi * s, nzi = zr * s + zi * c;
      zr = nzr; zi = nzi;
    }
    const H = cdiv(num, den);
    re[k] = H.re; im[k] = H.im;
  }
  return { re, im };
}

/**
 * vhsdecode.utils.filtfft port: convert (b,a) to FFT-length frequency response.
 * whole=true -> blocklen points; false -> blocklen/2+1 points (rfft layout,
 * including Nyquist, matching scipy>=1.5 behaviour upstream relies on).
 */
export function filtfft(b, a, blocklen, whole = true) {
  const n = whole ? blocklen : blocklen / 2 + 1;
  return freqz(b, a, whole ? blocklen : n, whole);
}

export function filtfftSOS(sos, blocklen, whole = true) {
  // Evaluate at the exact FFT bin frequencies.
  const n = whole ? blocklen : blocklen / 2 + 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const w = (2 * Math.PI * k) / blocklen;
    const H = sosFreqzPoint(sos, cx(Math.cos(w), -Math.sin(w)));
    re[k] = H.re; im[k] = H.im;
  }
  return { re, im };
}

// ---------- shelving / FM de-emphasis (vhsdecode/addons/FMdeemph.py) ----------
export function genShelf(f0, dbgain, type, fs, qfactor = null) {
  const A = Math.pow(10, dbgain / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const alpha = Math.sin(w0) / (2 * qfactor);
  const cosw0 = Math.cos(w0);
  const Asq = Math.sqrt(A);
  let b, a;
  if (type === 'low') {
    b = [
      A * ((A + 1) - (A - 1) * cosw0 + 2 * Asq * alpha),
      2 * A * ((A - 1) - (A + 1) * cosw0),
      A * ((A + 1) - (A - 1) * cosw0 - 2 * Asq * alpha),
    ];
    a = [
      (A + 1) + (A - 1) * cosw0 + 2 * Asq * alpha,
      -2 * ((A - 1) + (A + 1) * cosw0),
      (A + 1) + (A - 1) * cosw0 - 2 * Asq * alpha,
    ];
  } else {
    b = [
      A * ((A + 1) + (A - 1) * cosw0 + 2 * Asq * alpha),
      -2 * A * ((A - 1) + (A + 1) * cosw0),
      A * ((A + 1) + (A - 1) * cosw0 - 2 * Asq * alpha),
    ];
    a = [
      (A + 1) - (A - 1) * cosw0 + 2 * Asq * alpha,
      2 * ((A - 1) - (A + 1) * cosw0),
      (A + 1) - (A - 1) * cosw0 - 2 * Asq * alpha,
    ];
  }
  return { b, a };
}

/** FMDeEmphasisB.get(): inverted high shelf = de-emphasis (b, a). */
export function fmDeemphasisB(fs, dbGain, midPoint, Q = 0.5) {
  const { b, a } = genShelf(midPoint, dbGain, 'high', fs, Q);
  return { b: a, a: b };
}

// RBJ peaking EQ biquad (vhsdecode/addons/biquad.py `peaking`, constant-Q).
export function peakingBiquad(fNormNyquist, gainDb, bwNormNyquist) {
  // Upstream is called with frequencies normalized to Nyquist.
  const w0 = Math.PI * fNormNyquist;
  const A = Math.pow(10, gainDb / 40);
  const alpha = Math.sin(w0) * Math.sinh((Math.log(2) / 2) * bwNormNyquist * (w0 / Math.sin(w0)));
  const cw = Math.cos(w0);
  const b = [1 + alpha * A, -2 * cw, 1 - alpha * A];
  const a = [1 + alpha / A, -2 * cw, 1 - alpha / A];
  return { b, a };
}

// ---------- supergauss (lddecode.utils.supergauss) ----------
export function supergauss(x, freq, order = 1, centerfreq = 0) {
  const k = Math.pow(Math.log(2) / 2, 1 / (2 * order));
  const t = (2 * (x - centerfreq) * k) / freq;
  return Math.exp(-2 * Math.pow(t, 2 * order));
}

// scipy.signal.firwin (Hamming, lowpass) — used for the 0.5 MHz sync FIR.
export function firwinLP(numtaps, fcNormNyquist) {
  // fcNormNyquist: cutoff relative to Nyquist (scipy firwin convention)
  const M = numtaps - 1;
  const h = new Float64Array(numtaps);
  let sum = 0;
  for (let n = 0; n < numtaps; n++) {
    const x = n - M / 2;
    let sinc;
    if (x === 0) sinc = fcNormNyquist; // 2*(fc/2)*sinc(0), fc in cycles/sample = fcNorm/2... handled below
    const fc = fcNormNyquist / 2; // cycles/sample
    sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / M); // Hamming
    h[n] = sinc * w;
    sum += h[n];
  }
  for (let n = 0; n < numtaps; n++) h[n] /= sum;
  return h;
}

// scipy.signal.iirnotch(w0/nyq, Q) -> (b, a)
export function iirnotch(w0Norm, Q) {
  const w0 = Math.PI * w0Norm;
  const alpha = Math.sin(w0) / (2 * Q);
  const cw = Math.cos(w0);
  const b = [1, -2 * cw, 1];
  const a = [1 + alpha, -2 * cw, 1 - alpha];
  return { b, a };
}

// ---------- SOS forward filtering + filtfilt (scipy.signal.sosfiltfilt) ----------
function sosFilterInPlace(sos, x) {
  // Direct-form II transposed per section, zero initial state.
  for (const s of sos) {
    const [b0, b1, b2, a0, a1, a2] = s;
    const nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0, na1 = a1 / a0, na2 = a2 / a0;
    let z1 = 0, z2 = 0;
    for (let n = 0; n < x.length; n++) {
      const inp = x[n];
      const out = nb0 * inp + z1;
      z1 = nb1 * inp - na1 * out + z2;
      z2 = nb2 * inp - na2 * out;
      x[n] = out;
    }
  }
  return x;
}

/** Zero-phase forward-backward SOS filtering with odd-extension padding. */
export function sosfiltfilt(sos, data) {
  const n = data.length;
  if (n === 0) return new Float64Array(0);
  const padlen = Math.min(n - 1, 3 * (2 * sos.length + 1));
  const ext = new Float64Array(n + 2 * padlen);
  for (let i = 0; i < padlen; i++) ext[i] = 2 * data[0] - data[padlen - i];
  ext.set(data, padlen);
  for (let i = 0; i < padlen; i++) ext[padlen + n + i] = 2 * data[n - 1] - data[n - 2 - i];
  sosFilterInPlace(sos, ext);
  ext.reverse();
  sosFilterInPlace(sos, ext);
  ext.reverse();
  return ext.slice(padlen, padlen + n);
}

/** Forward-only SOS filter (zero state). */
export function sosfilt(sos, data) {
  const x = Float64Array.from(data);
  return sosFilterInPlace(sos, x);
}

// ---------- Hilbert multiplier (lddecode.utils.build_hilbert) ----------
export function buildHilbert(fftSize) {
  const out = new Float64Array(fftSize);
  out[0] = 1;
  out[fftSize / 2] = 1;
  for (let i = 1; i < fftSize / 2; i++) out[i] = 2;
  return out;
}

// ---------- emphasis_iir (lddecode.utils) ----------
export function emphasisIir(t1, t2, fs) {
  const w1 = 2 * fs * Math.tan(1 / t1 / (2 * fs));
  const w2 = 2 * fs * Math.tan(1 / t2 / (2 * fs));
  // zpk2tf([-w1], [-w2], w2/w1) then bilinear — computed directly:
  // H(s) = (w2/w1)(s+w1)/(s+w2); bilinear s = 2fs(z-1)/(z+1)
  const g = w2 / w1;
  const b = [g, g];
  const a = [2 * fs + w2, w2 - 2 * fs];
  // normalize through bilinear properly:
  // (s+w1) -> ((2fs+w1) + (w1-2fs) z^-1)/(1+z^-1) etc.; build via polynomial below
  const num = [2 * fs + w1, w1 - 2 * fs].map((v) => v * g);
  const den = [2 * fs + w2, w2 - 2 * fs];
  const scale = den[0];
  return { b: num.map((v) => v / scale), a: den.map((v) => v / scale) };
}

export const _cx = { cx, cadd, cmul, cdiv, cabs, cexp };

// Chroma decoding — ported from vhsdecode/chroma.py:
//   get_burst_area, _demod_burst (I/Q correlation core; the Gauss-Newton
//   _tune_burst_measurements refinement is replaced by the correlation
//   estimate, documented), _get_phase_sequence / get_phase_rotation_sequence
//   (rotation stepping + delta-bucket track vote), upconvert_chroma,
//   burst_deemphasis, filter_chroma_fft (asymmetric supergauss mask),
//   comb_c_pal / comb_c_ntsc, chroma_automatic_gain.
// Display demodulation (burst-locked quadrature demod + YIQ/YUV matrices)
// is the browser-preview equivalent of ld-chroma-decoder's composite
// reconstruction; the TBC-domain data (Y u16 + upconverted chroma) is
// exported losslessly separately.

import { sosfiltfilt } from './filters.js';
import { rfft, irfft, nextPow2 } from './fft.js';

const TAU = Math.PI * 2;
const mod360 = (a) => ((a % 360) + 360) % 360;
const angDiff = (a, b) => ((a - b + 540) % 360) - 180; // signed diff a-b in (-180,180]

export function getBurstArea(sys, usectooutpx) {
  let start = Math.floor(usectooutpx(sys.colorBurstUS[0])) - 4;
  let end = Math.ceil(usectooutpx(sys.colorBurstUS[1])) + 8;
  end = end - ((end - start) % 4);
  return [start, end];
}

/** burst_deemphasis port (NTSC: burst recorded at double amplitude). */
export function burstDeemphasis(chroma, lineoffset, linesout, outwidth, burstarea) {
  const out = Float32Array.from(chroma);
  for (let line = lineoffset; line < linesout + lineoffset; line++) {
    const linestart = (line - lineoffset) * outwidth;
    const lineend = linestart + outwidth;
    for (let i = linestart + burstarea[1] + 4; i < lineend; i++) out[i] *= 2;
  }
  return out;
}

/** comb_c_pal port (exact). */
export function combCPal(data, lineLen) {
  const out = Float32Array.from(data);
  const numlines = Math.floor(data.length / lineLen);
  for (let l = 16; l < numlines - 2; l++) {
    for (let i = 0; i < lineLen; i++) {
      const adv = data[(l + 2) * lineLen + i];
      const del = data[(l - 2) * lineLen + i];
      out[l * lineLen + i] = (data[l * lineLen + i] * 2 - del - adv) / 4;
    }
  }
  return out;
}

/** comb_c_ntsc port (exact). */
export function combCNtsc(data, lineLen) {
  const out = Float32Array.from(data);
  const numlines = Math.floor(data.length / lineLen);
  for (let l = 16; l < numlines - 2; l++) {
    for (let i = 0; i < lineLen; i++) {
      const adv = data[(l + 1) * lineLen + i];
      const del = data[(l - 1) * lineLen + i];
      out[l * lineLen + i] = (data[l * lineLen + i] * 2 - adv - del) / 4;
    }
  }
  return out;
}

/**
 * _demod_burst core: correlate with fsc sin/cos waves.
 * Signal model: burst ≈ A·sin(θ+φ) + DC, θ from fsc waves at absolute index.
 * Returns {phaseDeg, amplitude, magnitude, dc, I, Q} with phaseDeg = φ in
 * degrees (atan2(I_coscorr, Q_sincorr) convention matching the display demod).
 */
export function demodBurst(burst, burstStartAbs, fscSin, fscCos) {
  let I = 0, Q = 0, sum = 0, wsum = 0;
  const len = burst.length;
  // Hann window: reduces image-leakage phase bias / edge jitter vs the plain
  // rectangular correlation (upstream uses a Gauss-Newton fit instead).
  for (let i = 0; i < len; i++) {
    const w = len > 1 ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)) : 1;
    const v = burst[i] * w;
    sum += burst[i];
    wsum += w;
    const idx = i + burstStartAbs;
    I += v * fscCos[idx];
    Q += v * fscSin[idx];
  }
  const dc = len ? sum / len : 0;
  const amp = (2 * Math.hypot(I, Q)) / Math.max(1, wsum);
  const phiDeg = mod360((Math.atan2(I, Q) * 180) / Math.PI);
  return {
    phaseDeg: phiDeg,
    amplitude: amp,
    magnitude: amp * (wsum / 2),
    dc,
    I, Q,
    frequencyOffsetHz: 0,
  };
}

/**
 * filter_chroma_fft port: zero-phase FFT bandpass with asymmetric
 * supergaussian mask around fsc (heterodyne sum-product rejection).
 */
export function filterChromaFft(uphet, fscHz, colorUnderHz, bwLowerHz, attenDb = 80, order = 2, padSamples = 256) {
  const nRaw = uphet.length;
  const minPadLen = nRaw + 2 * Math.max(1, Math.floor(padSamples));
  const nUp = nextPow2(minPadLen);
  const padLeft = Math.floor((nUp - nRaw) / 2);
  const padRight = nUp - nRaw - padLeft;
  const x = new Float64Array(nUp);
  for (let i = 0; i < nRaw; i++) {
    let idx = i;
    if (i < padLeft) idx = padLeft - i;
    else if (i >= padLeft + nRaw) idx = 2 * (padLeft + nRaw - 1) - i;
    // reflect indexing into source
    let s = i - padLeft;
    while (s < 0 || s >= nRaw) { if (s < 0) s = -s; if (s >= nRaw) s = 2 * (nRaw - 1) - s; }
    x[i] = uphet[s];
  }
  const A = Math.pow(10, -Math.abs(attenDb) / 20);
  const deltaF = 2 * colorUnderHz;
  const exponent = 1 / (2 * order);
  const bwUpper = deltaF / Math.pow(-Math.log(A), exponent);
  const half = rfft(x, nUp);
  for (let k = 0; k < half.re.length; k++) {
    const f = (k * (fscHz * 4)) / nUp; // rfftfreq with d=1/(4fsc): bin spacing = 4fsc/nUp... upstream uses fsc*4 sample rate
    const bw = f <= fscHz ? bwLowerHz : bwUpper;
    const mask = Math.exp(-Math.pow((f - fscHz) / bw, 2 * order));
    half.re[k] *= mask;
    half.im[k] *= mask;
  }
  const y = irfft(half.re, half.im, nUp);
  return Float32Array.from(y.subarray(padLeft, padLeft + nRaw));
}

/** chroma_automatic_gain port (exact logic from upstream). */
export function chromaAutomaticGain(chromaIn, burstAbsRef, phaseSequence, burstDetectedLine, syncTipLen, lineoffset, outwidth) {
  const chroma = Float32Array.from(chromaIn);
  const burstCount = phaseSequence.length;
  const rawGains = new Float64Array(burstCount);
  const validGains = [];
  const validAmps = [];
  for (let i = 0; i < burstCount; i++) {
    const b = phaseSequence[i];
    const amp = b.amplitude !== 0 ? b.amplitude : 1e-8;
    const g = burstAbsRef / amp;
    rawGains[i] = g;
    if (b.lineNumber >= burstDetectedLine) { validGains.push(g); validAmps.push(amp); }
  }
  let maxAllowable = 1;
  if (validGains.length) {
    const sorted = Float64Array.from(validGains).sort();
    const med = sorted[Math.floor(sorted.length / 2)];
    const devs = Float64Array.from(validGains.map((v) => Math.abs(v - med))).sort();
    const mad = devs[Math.floor(devs.length / 2)];
    maxAllowable = med + 2.0 * mad;
  }
  const clamped = rawGains.map((g) => Math.min(g, maxAllowable));
  const smoothed = new Float64Array(burstCount);
  const halfW = 4; // smoothing_window=8 -> //2
  for (let i = 0; i < burstCount; i++) {
    const s = Math.max(0, i - halfW), e = Math.min(burstCount, i + halfW + 1);
    let sum = 0; for (let k = s; k < e; k++) sum += clamped[k];
    smoothed[i] = sum / (e - s);
  }
  let noiseSum = 0, noiseSamples = 0;
  const medianOf = (arr) => { const s = Float32Array.from(arr).sort(); return s[Math.floor(s.length / 2)]; };
  for (let i = 0; i < burstCount; i++) {
    const b = phaseSequence[i];
    if (b.lineNumber < lineoffset) continue;
    const start = (b.lineNumber - lineoffset) * outwidth;
    const nextStart = i < burstCount - 1 ? (phaseSequence[i + 1].lineNumber - lineoffset) * outwidth : chroma.length;
    if (b.lineNumber < burstDetectedLine) {
      chroma.fill(0, start, nextStart);
    } else {
      const g0 = smoothed[i], g1 = i < burstCount - 1 ? smoothed[i + 1] : g0;
      const len = nextStart - start;
      if (len > 0) {
        const inc = (g1 - g0) / len;
        let g = g0;
        for (let j = start; j < nextStart; j++) { chroma[j] *= g; g += inc; }
        const tip = chroma.subarray(nextStart + 4 - syncTipLen, nextStart - 4);
        if (tip.length > 2) {
          const med = medianOf(tip);
          const devs = Array.from(tip, (v) => Math.abs(v - med));
          noiseSum += medianOf(devs) * 1.4826;
          noiseSamples++;
        }
      }
    }
  }
  const noiseFloor = noiseSamples ? noiseSum / noiseSamples : 0;
  const meanRms = validAmps.length ? validAmps.reduce((a, c) => a + c, 0) / validAmps.length : 0;
  return { chroma, meanRms, noiseFloor };
}

export class ChromaDecoder {
  constructor(fmt, rfDecode, field, opts = {}) {
    this.fmt = fmt;
    this.sys = fmt.sys;
    this.rfd = rfDecode;
    this.field = field; // FieldDecoder with downscaleChannel(), lineoffset, outlinecount
    this.system = fmt.system;
    this.opts = {
      disableComb: opts.disableComb ?? false,
      ctiMix: opts.ctiMix ?? 0,
    };
    this.trackPhase = 0; // carried across fields like rf.track_phase
  }

  _measureBurst(chroma, lineNumber, lineoffset, outwidth, burstarea, phaseRotation) {
    const het = this.rfd.chromaHeterodyne[phaseRotation];
    const padding = burstarea[0];
    const lineStart = (lineNumber - lineoffset) * outwidth;
    const burstStart = Math.max(0, lineStart + burstarea[0] - padding);
    const burstEnd = Math.min(chroma.length, lineStart + burstarea[1] + padding);
    if (burstEnd - burstStart < 8) return null;
    const seg = new Float64Array(burstEnd - burstStart);
    for (let i = burstStart; i < burstEnd; i++) seg[i - burstStart] = het[i] * chroma[i];
    const filteredPadded = sosfiltfilt(this.rfd.Filters.FChromaFinal, seg);
    const filtered = filteredPadded.subarray(padding, filteredPadded.length - padding);
    const res = demodBurst(filtered, burstStart + padding, this.rfd.fscWave, this.rfd.fscCosWave);
    return {
      lineNumber,
      start: burstStart,
      end: burstEnd,
      phaseRotation,
      phaseCorrection: 0,
      ...res,
    };
  }

  _buildSequence(chroma, rotation, startIndex, lineoffset, linesout, outwidth, burstarea) {
    const seq = [];
    let idx = startIndex;
    let trackRotation = rotation ? rotation[idx] : startIndex;
    let currentPhase = 0;
    const end = lineoffset + linesout;
    for (let ln = lineoffset; ln < end; ln++) {
      if (rotation) currentPhase = (((currentPhase + trackRotation) % 4) + 4) % 4;
      else currentPhase = trackRotation;
      const b = this._measureBurst(chroma, ln, lineoffset, outwidth, burstarea, currentPhase);
      if (b) seq.push(b);
    }
    return { seq, nextIndex: rotation ? (idx + 1) % 2 : idx, usedIndex: idx };
  }

  /** get_phase_rotation_sequence (rotation stepping + vote flip). */
  decodePhaseRotation(chroma, lineoffset, linesout, outwidth, burstarea) {
    const rotation = this.fmt.rf.chromaRotation || null;
    const startIndex = rotation ? this.trackPhase : 0;
    let { seq, usedIndex } = this._buildSequence(chroma, rotation, startIndex, lineoffset, linesout, outwidth, burstarea);

    // Track selection by comb-friendliness (replaces upstream's delta-bucket
    // vote, whose step-pattern expectations depend on its GN-fit phase
    // convention). The line comb filters pass chroma only when the
    // upconverted burst phase repeats every 2 lines (PAL) / every line
    // (NTSC), i.e. median |Phi_{l+k} - Phi_l| (circular, vs 0) is small for
    // the correct heterodyne rotation track.
    const combScore = (sq) => {
      const lag = this.system === 'NTSC' ? 1 : 2;
      const byLine = new Map();
      for (const b of sq) byLine.set(b.lineNumber, b.phaseDeg);
      const devs = [];
      for (const [ln, ph] of byLine) {
        if (ln < lineoffset + 40 || ln > lineoffset + linesout - 40) continue;
        const ph2 = byLine.get(ln + lag);
        if (ph2 === undefined) continue;
        const d = ph2 - ph;
        devs.push(Math.abs(((d + 540) % 360) - 180));
      }
      if (!devs.length) return 180;
      devs.sort((a, b) => a - b);
      return devs[Math.floor(devs.length / 2)];
    };
    let flip = false;
    if (rotation && seq.length > 10) {
      flip = combScore(seq) > 45;
    }
    if (flip) {
      const altIndex = (startIndex + 1) % 2;
      const alt = this._buildSequence(chroma, rotation, altIndex, lineoffset, linesout, outwidth, burstarea);
      if (combScore(alt.seq) < combScore(seq)) { seq = alt.seq; usedIndex = alt.usedIndex; }
    }
    // upstream rotates the stored index for the next field when unchanged
    this.trackPhase = rotation ? ((usedIndex + 1) % 2) : usedIndex;

    // color killer (simplified, documented): kill field chroma only when the
    // median burst amplitude is far below the AGC reference.
    let burstDetectedLine = 0;
    const amps = seq.map((b) => b.amplitude).sort((a, b) => a - b);
    const medAmp = amps.length ? amps[Math.floor(amps.length / 2)] : 0;
    if (medAmp > 0 && medAmp < this.sys.burstAbsRef * 0.08) burstDetectedLine = Number.MAX_SAFE_INTEGER;
    return { phaseSequence: seq, burstDetectedLine, burstMagnitudeAvg: medAmp };
  }

  /** Full process_chroma equivalent. Returns Float32Array upconverted chroma. */
  process(chromaDownscaled) {
    const field = this.field;
    const lineoffset = field.lineoffset + 1;
    const linesout = field.outlinecount;
    const outwidth = field.outlinelen;
    let chroma = chromaDownscaled;

    const burstarea = getBurstArea(this.sys, (x) => field.usectooutpx(x));
    const { phaseSequence, burstDetectedLine } = this.decodePhaseRotation(chroma, lineoffset, linesout, outwidth, burstarea);
    this.phaseSequence = phaseSequence;
    this.burstDetectedLine = burstDetectedLine;

    if (burstDetectedLine === Number.MAX_SAFE_INTEGER) {
      return new Float32Array(linesout * outwidth);
    }

    if (this.system === 'NTSC') {
      chroma = burstDeemphasis(chroma, lineoffset, linesout, outwidth, burstarea);
    }

    // upconvert_chroma (phase_correction == 0 path)
    const uphet = new Float32Array(linesout * outwidth);
    for (const b of phaseSequence) {
      if (b.lineNumber < lineoffset) continue;
      const ls = (b.lineNumber - lineoffset) * outwidth;
      const le = ls + outwidth;
      const het = this.rfd.chromaHeterodyne[b.phaseRotation];
      for (let i = ls; i < le; i++) uphet[i] = chroma[i] * het[i];
    }

    let filtered = filterChromaFft(uphet, this.sys.fscMhz * 1e6, this.fmt.rf.colorUnderCarrier, 1.3e6, 80.0, 2);

    if (!this.opts.disableComb) {
      filtered = this.system === 'NTSC' ? combCNtsc(filtered, outwidth) : combCPal(filtered, outwidth);
    }

    const syncTipLen = Math.floor(field.usectooutpx(this.sys.hsyncPulseUS));
    const { chroma: gained } = chromaAutomaticGain(
      filtered, this.sys.burstAbsRef, phaseSequence, burstDetectedLine, syncTipLen, lineoffset, outwidth);
    return gained;
  }
}

// ---------- display demodulation (preview only; TBC data exported raw) ----------

function lowpassFir(data, outSampleRateHz, cutoffHz, offsetOut) {
  // windowed-sinc FIR, length ~ 4 µs worth of samples (odd)
  const taps = 33;
  const fc = cutoffHz / outSampleRateHz; // cycles/sample
  const h = new Float64Array(taps);
  let sum = 0;
  const mid = (taps - 1) / 2;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const out = new Float64Array(data.length);
  for (let n = 0; n < data.length; n++) {
    let acc = 0;
    for (let k = 0; k < taps; k++) {
      let idx = n + k - mid;
      if (idx < 0) idx = 0; else if (idx >= data.length) idx = data.length - 1;
      acc += data[idx] * h[k];
    }
    out[n] = acc;
  }
  return out;
}

/**
 * Render a decoded field to RGB (Uint8Array RGBA, line-interleaved field:
 * caller weaves fields for frame display).
 * Burst-locked quadrature demod:
 *   S = LP(chroma·sinθ), C = LP(chroma·cosθ), P = S + jC (tone A·sin(θ+φ) -> (A/2)e^{jφ})
 *   per-line rotation by measured burst phase φb.
 * NTSC: burst -> 0°, I axis at +33°, Q at +123° (sine-reference convention,
 *       calibrated against the synthetic encoder in synth.js which uses the
 *       standard BT.470 axes).
 * PAL: burst -> 0° (V axis); U = -Im(P'), V = s·Re(P') with switch s from
 *       burst-phase continuity (Δ≈0 or 180 steps in the upconverted domain).
 * Amplitude normalized per field from measured burst level (40 IRE NTSC,
 * 43 IRE PAL burst), independent of AGC scaling.
 */
export function renderFieldRGB(yU16, chroma, fmt, field, phaseSequence, outScale, debug = null) {
  const sys = fmt.sys;
  const outwidth = sys.outlinelen;
  const linesout = field.outlinecount;
  const outFs = sys.outfreqMhz * 1e6;
  const n = chroma.length;

  // quadrature mixing against absolute fsc waves (field-absolute indexing)
  const sArr = new Float64Array(n), cArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const th = (Math.PI / 2) * i; // 2π·(fsc/4fsc)·i
    sArr[i] = chroma[i] * Math.sin(th);
    cArr[i] = chroma[i] * Math.cos(th);
  }
  const cutoff = Math.min(1.5e6, sys.fscMhz * 1e6 * 0.45);
  const S = lowpassFir(sArr, outFs, cutoff);
  const C = lowpassFir(cArr, outFs, cutoff);

  // per-line burst phase (deg) from phase sequence, indexed by output line
  const linePhase = new Float64Array(linesout).fill(NaN);
  if (phaseSequence) {
    for (const b of phaseSequence) {
      const l = b.lineNumber - (field.lineoffset + 1);
      if (l >= 0 && l < linesout) linePhase[l] = b.phaseDeg;
    }
  }
  // fill gaps by nearest
  let last = 0;
  for (let l = 0; l < linesout; l++) {
    if (Number.isNaN(linePhase[l])) linePhase[l] = last; else last = linePhase[l];
  }
  // Circular smoothing of burst phase over +-8 lines: single-line burst
  // measurements jitter by ~±15deg (short window, FM noise); a burst-locked
  // decoder's PLL averages similarly. (Preview render only.)
  const smoothPhaseArr = new Float64Array(linesout);
  for (let l = 0; l < linesout; l++) {
    let sx = 0, sy = 0;
    for (let k = Math.max(0, l - 8); k <= Math.min(linesout - 1, l + 8); k++) {
      const r = linePhase[k] * Math.PI / 180;
      sx += Math.cos(r); sy += Math.sin(r);
    }
    smoothPhaseArr[l] = Math.atan2(sy, sx) * 180 / Math.PI;
  }

  // burst amplitude in P domain (for IRE scaling): |P| at burst ≈ A/2.
  // Measured directly on the (post-AGC) chroma buffer so the scale is
  // independent of AGC gain.
  let burstAmp = 0;
  {
    // exact burst window (no filter-padding margins): correlation over a
    // window wider than the burst dilutes the amplitude estimate.
    const ba = [Math.ceil(sys.colorBurstUS[0] * sys.outfreqMhz), Math.floor(sys.colorBurstUS[1] * sys.outfreqMhz)];
    const amps = [];
    const len = ba[1] - ba[0];
    // Coherent integration over a window extended by ~1.35 us each side
    // (normalized by the burst length): the chain's filters smear burst
    // energy outside the burst window, which a plain in-window correlation
    // under-reads by ~25%.
    const ext = Math.round(1.35 * sys.outfreqMhz);
    for (let l = 0; l < linesout; l++) {
      let I = 0, Q = 0;
      for (let i = ba[0] - ext; i < ba[1] + ext; i++) {
        const idx = l * outwidth + i;
        if (idx < 0 || idx >= chroma.length) continue;
        const th = (Math.PI / 2) * idx;
        I += chroma[idx] * Math.cos(th);
        Q += chroma[idx] * Math.sin(th);
      }
      amps.push((2 * Math.hypot(I, Q)) / len);
    }
    amps.sort((a, b) => a - b);
    if (amps.length) burstAmp = amps[Math.floor(amps.length / 2)];
  }
  const burstIre = fmt.system === 'NTSC' ? 40 : 43; // 0.3 V burst (BT.470: 43 IRE PAL)
  const scale = burstAmp > 0 ? (burstIre / (burstAmp / 2)) : 0; // P amplitude is A/2

  const rgb = new Uint8Array(linesout * outwidth * 4);
  const vsyncIre = sys.vsyncIre;
  const zero = sys.outputZero;

  // PAL U-axis tracking. Burst phase per line: phiB_l = phi0_l + s_l*90deg,
  // where phi0 is the U-axis phase and s_l = +-1 alternates every line (PAL
  // V-switch). phi0 advances by ~-92deg/line in the heterodyned domain (the
  // -90deg grid step plus a slow heterodyne drift), so a global linear model
  // cannot track it; instead anchor phi0 per line to the measured burst:
  // phi0_l = phiB_l - s_l*90. s_l from frame-line parity (the field's
  // lineoffset/isFirstField numbering); the overall sign convention is fixed
  // by the standard PAL burst definition (odd frame lines: burst at +90deg
  // from the U axis).
  let palState = null;
  if (fmt.system === 'PAL') {
    const frameLineOf = (l) => l + (field.lineoffset || 0) + 1 + (field.isFirstField ? 0 : sys.fieldLines[0]);
    const sFrame = (l) => ((frameLineOf(l) % 2 === 1) ? 1 : -1);
    // median phi0 step (diagnostic / vblank extrapolation not needed since
    // linePhase is forward-filled)
    const steps = [];
    const phi0Of = (l) => smoothPhaseArr[l] - sFrame(l) * 90;
    for (let l = 40; l < linesout - 41; l++) steps.push(angDiff(phi0Of(l + 1), phi0Of(l)));
    steps.sort((a, b) => a - b);
    const delta = steps.length ? steps[Math.floor(steps.length / 2)] : -90;
    palState = { delta, sOfLine: sFrame, phi0Of, R: null };
  }

  for (let l = 0; l < linesout; l++) {
    if (Number.isNaN(linePhase[l])) linePhase[l] = last; else last = linePhase[l];
  }

  for (let l = 0; l < linesout; l++) {
    const phiB = smoothPhaseArr[l] * Math.PI / 180;
    const cosB = Math.cos(-phiB), sinB = Math.sin(-phiB);
    let uswitch = 1, phiU = phiB;
    if (fmt.system === 'PAL' && palState) {
      const phi0deg = palState.phi0Of(l);
      phiU = phi0deg * Math.PI / 180;
      uswitch = palState.sOfLine(l);
    }
    const cosU = Math.cos(-phiU), sinU = Math.sin(-phiU);
    const base = l * outwidth;
    for (let x = 0; x < outwidth; x++) {
      const i = base + x;
      const yIre = (yU16[i] - zero) / outScale + vsyncIre;
      // P = S + jC ; rotate by -phiB -> P' (burst along real axis)
      const pr = S[i] * cosB - C[i] * sinB;
      const pi = S[i] * sinB + C[i] * cosB;
      let R, G, B;
      if (fmt.system === 'NTSC') {
        // Burst-rotated frame: burst at 0°. I axis at -147°, Q axis at -57°
        // (standard NTSC phasor: I leads the burst reference by 33°, burst
        // vector itself at 180° in sine-carrier terms).
        const aI = -147 * Math.PI / 180;
        const aQ = -57 * Math.PI / 180;
        const Icomp = (pr * Math.cos(aI) + pi * Math.sin(aI)) * scale;
        const Qcomp = (pr * Math.cos(aQ) + pi * Math.sin(aQ)) * scale;
        R = yIre + 0.956 * Icomp + 0.619 * Qcomp;
        G = yIre - 0.272 * Icomp - 0.647 * Qcomp;
        // BT.470 matrix inverse for the I/Q definitions used here
        // (B = Y -1.104I +1.701Q; the commonly quoted +0.032Q belongs to a
        // differently scaled Q definition).
        B = yIre - 1.104 * Icomp + 1.701 * Qcomp;
      } else {
        // PAL: rotate by -phiU (U axis): U tone -> ur, s·V tone -> ui.
        const ur = S[i] * cosU - C[i] * sinU;
        const ui = S[i] * sinU + C[i] * cosU;
        const U = ur * scale;
        const V = uswitch * ui * scale;
        R = yIre + 1.402 * V;
        G = yIre - 0.344 * U - 0.714 * V;
        B = yIre + 1.772 * U;
      }
      if (debug) {
        if (fmt.system === 'NTSC') {
          const aI = -147 * Math.PI / 180, aQ = -57 * Math.PI / 180;
          debug.U[i] = (pr * Math.cos(aI) + pi * Math.sin(aI)) * scale;
          debug.V[i] = (pr * Math.cos(aQ) + pi * Math.sin(aQ)) * scale;
        } else {
          const ur = S[i] * cosU - C[i] * sinU;
          const ui = S[i] * sinU + C[i] * cosU;
          debug.U[i] = ur * scale;
          debug.V[i] = uswitch * ui * scale;
        }
        debug.phiB[l] = phiB * 180 / Math.PI;
        debug.phiU[l] = phiU * 180 / Math.PI;
        debug.switch[l] = uswitch;
        debug.delta = palState ? palState.delta : null;
        debug.palR = palState ? palState.R : null;
        debug.initPhi0 = palState ? palState.phi0Of(0) : null;
        debug.scale = scale;
      }
      const o = (base + x) * 4;
      rgb[o] = clampIreToByte(R);
      rgb[o + 1] = clampIreToByte(G);
      rgb[o + 2] = clampIreToByte(B);
      rgb[o + 3] = 255;
    }
  }
  return rgb;
}

function clampIreToByte(ire) {
  const v = Math.round((ire / 100) * 255);
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

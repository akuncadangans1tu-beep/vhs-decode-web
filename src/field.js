// Field processing: sync lock, TBC downscale (Kaiser-sinc scale_field port),
// and Hz -> 16-bit output scaling (hz_to_output_array port).
// Sources: lddecode/core.py Field.downscale/computewow_scaled/process,
// lddecode/utils.py scale_field/build_kaiser_lut/hz_to_output_array,
// vhsdecode/field.py FieldShared.hz_to_output (ire0_adjust measurements).

import {
  findpulses, getTimings, refinepulses, processVBlank, computeLineLen,
  validPulsesToLinelocs, refineLinelocsHsync, computeDerivError,
  fixBadlines, boxcarSmooth, percentiles, HSYNC, EQPL1, VSYNC, EQPL2,
} from './sync.js';

const SINC_TAPS = 16;
const SINC_PHASES = 65536;
const KAISER_BETA = 5;

// I0 Bessel (series) for the Kaiser window LUT.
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

let sincLutCache = null;
export function buildSincLut() {
  if (sincLutCache) return sincLutCache;
  const a = SINC_TAPS / 2;
  const i0beta = besselI0(KAISER_BETA);
  const lut = new Float32Array(SINC_PHASES * SINC_TAPS);
  const offsets = [];
  for (let j = a - 1; j >= -a; j--) offsets.push(j);
  const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
  const kaiser = (x) => {
    const r = x / a;
    if (r < -1 || r > 1) return 0;
    return besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / i0beta;
  };
  for (let i = 0; i < SINC_PHASES; i++) {
    const phase = i / SINC_PHASES;
    let s = 0;
    const row = i * SINC_TAPS;
    for (let j = 0; j < SINC_TAPS; j++) {
      const x = offsets[j] + phase;
      const w = sinc(x) * kaiser(x);
      lut[row + j] = w;
      s += w;
    }
    for (let j = 0; j < SINC_TAPS; j++) lut[row + j] /= s;
  }
  sincLutCache = lut;
  return lut;
}

/** y_comb port (vhsdecode/field.py), limit in Hz-domain units. */
export function yComb(data, lineLen, limit) {
  const out = Float32Array.from(data);
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const diffb = out[i] - (i + lineLen < n ? data[i + lineLen] : data[i]);
    const difff = out[i] - (i - lineLen >= 0 ? data[i - lineLen] : data[i]);
    let c = (diffb + difff) / 2;
    if (c > limit) c = limit; else if (c < -limit) c = -limit;
    out[i] = data[i] - c;
  }
  return out;
}

export class FieldDecoder {
  constructor(fmt, rfDecode, opts = {}) {
    this.fmt = fmt;
    this.sys = fmt.sys;
    this.rfParams = fmt.rf;
    this.rfd = rfDecode;
    this.system = fmt.system;
    this.fs = rfDecode.fs;
    this.freqMHz = this.fs / 1e6;
    this.inlinelen = Math.round(this.sys.linePeriodUs * this.freqMHz);
    this.outlinelen = this.sys.outlinelen;
    this.outlinecount = Math.floor(this.sys.frameLines / 2) + 1;
    this.ire0Backporch = this.system === 'PAL' ? [96, 160] : [74, 124];
    this.opts = {
      ire0Adjust: opts.ire0Adjust ?? '',
      yComb: opts.yComb ?? 0,
      skipHsyncRefine: opts.skipHsyncRefine ?? false,
    };
    // per-field output scale (lddecode FieldPAL/FieldNTSC.process)
    this.outScale = this.system === 'PAL'
      ? (0xD300 - 0x0100) / (100 - this.sys.vsyncIre)
      : (0xC800 - 0x0400) / (100 - this.sys.vsyncIre);
    buildSincLut();
  }

  usectoinpx(x) { return x * this.freqMHz; }
  // upstream Field.usectooutpx(x_us) = x * outfreq(MHz): MHz == samples/µs,
  // so this returns output pixels at the 4fsc TBC rate.
  usectooutpx(x) { return x * this.sys.outfreqMhz; }

  /**
   * Try to lock a field in a demodulated segment.
   * segment: {demod, demod05, demodBurst} Float32Arrays covering rf[segStart..]
   * Returns {valid:true, ...} or {valid:false, needMore:bool, nextOffset}
   */
  process(segment) {
    const sys = this.sys;
    const demod05 = segment.demod05;

    // --- pulse extraction (vhsdecode get_pulses level-detect variant) ---
    const approxTransition = this.usectoinpx(0.22);
    let windowSize = Math.max(3, Math.round(approxTransition));
    if (windowSize % 2 === 0) windowSize += 1;
    const filtered = boxcarSmooth(demod05, windowSize);
    const [syncTipEst, blankingEst] = percentiles(filtered, [0.05, 0.25]);
    const slicer = (syncTipEst + blankingEst) / 2;
    let rawpulses = findpulses(filtered, slicer);
    this.syncTipLevel = syncTipEst;
    this.blankingLevel = blankingEst;
    if (rawpulses.length < 50) {
      // fall back to nominal levels (params)
      const slicer2 = (this.rfd.iretohz(0) + this.rfd.iretohz(sys.vsyncIre)) / 2;
      rawpulses = findpulses(filtered, slicer2);
    }
    if (rawpulses.length === 0) return { valid: false, nextOffset: this.inlinelen * 200, reason: 'no pulses' };

    const LT = getTimings(sys, this.freqMHz, rawpulses);
    this.LT = LT;
    const validpulses = refinepulses(rawpulses, LT, sys.numPulses, this.getLineLenNominal());
    this.validpulses = validpulses;
    if (validpulses.length < 30) return { valid: false, nextOffset: this.inlinelen * 100, reason: 'few valid pulses' };

    const meanlinelen = computeLineLen(validpulses, this.getLineLenNominal());
    this.meanlinelen = meanlinelen;

    const vb = processVBlank(validpulses, sys, this.system, this.freqMHz, this.getLineLenNominal());
    if (!vb) {
      // fallback: locate first VSYNC run and back off by the vblank length
      const fb = this._fallbackLine0(validpulses, meanlinelen);
      if (!fb) return { valid: false, nextOffset: this.inlinelen * 100, reason: 'no vblank' };
      Object.assign(vb ?? {}, fb);
      if (!fb.line0) return { valid: false, nextOffset: this.inlinelen * 100, reason: 'no vblank' };
      return this._finishLock(segment, validpulses, meanlinelen, fb.line0, fb.isFirstField);
    }
    return this._finishLock(segment, validpulses, meanlinelen, vb.line0, vb.isFirstField);
  }

  getLineLenNominal() { return this.inlinelen; }

  _fallbackLine0(validpulses, meanlinelen) {
    // Find first VSYNC-type pulse; line0 sits (numPulses*0.5 + eqgap) lines before it.
    let idx = -1;
    for (let i = 0; i < validpulses.length; i++) if (validpulses[i].type === VSYNC) { idx = i; break; }
    if (idx < 0) return null;
    const core = this.sys.numPulses * 3 * 0.5;
    const vlen = this.system === 'NTSC' ? core + 1 : core + 0.5;
    const line0 = validpulses[idx].pulse.start - (this.sys.numPulses * 0.5) * meanlinelen
      - (vlen - this.sys.numPulses * 1.5) * meanlinelen;
    return { line0: Math.round(line0), isFirstField: false };
  }

  _finishLock(segment, validpulses, meanlinelen, line0loc, isFirstField) {
    this.isFirstField = isFirstField;
    this.lineoffset = this.system === 'PAL' ? (isFirstField ? 2 : 3) : 0;
    this.linecount = this.system === 'PAL' ? (isFirstField ? 312 : 313) : (isFirstField ? 263 : 262);
    // first real HSYNC after vblank
    let firstHsyncLoc = null;
    if (line0loc >= 0) {
      for (const vp of validpulses) {
        if (vp.type === HSYNC && vp.pulse.start >= line0loc) { firstHsyncLoc = vp.pulse.start; break; }
      }
    }
    if (firstHsyncLoc === null) firstHsyncLoc = line0loc;
    const firstHsyncLine = Math.round((firstHsyncLoc - line0loc) / meanlinelen);

    const proclines = this.outlinecount + this.lineoffset + 10;
    const lastline = (segment.demod.length - line0loc) / meanlinelen - 1;
    if (lastline < proclines) return { valid: false, needMore: true, reason: 'short segment' };

    const { locs, errs } = validPulsesToLinelocs(validpulses, firstHsyncLoc, firstHsyncLine, meanlinelen, proclines);
    let linebad = computeDerivError(locs, errs);
    let linelocs = locs;
    if (!this.opts.skipHsyncRefine) {
      const threshold = this.rfd.iretohz(this.sys.vsyncIre / 2);
      linelocs = refineLinelocsHsync(segment.demod05, locs, linebad, this.sys, this.system, this.freqMHz, threshold);
      linebad = computeDerivError(linelocs, linebad);
    }
    const fixed = fixBadlines(linelocs, linebad, this.system, this.lineoffset);
    this.linelocs = fixed.linelocs;
    this.linebad = fixed.linebad;
    this.line0loc = line0loc;
    this.segment = segment;
    this.valid = true;
    // sync confidence: fraction of good lines (upstream compute_syncconf analogue)
    let bad = 0;
    for (const b of this.linebad) bad += b;
    this.syncConfidence = Math.max(0, 100 - (100 * bad) / this.linebad.length);
    // next field starts ~8 lines before the following vblank
    const nextIdx = Math.min(this.linelocs.length - 1, this.outlinecount - 7 + this.lineoffset);
    this.nextFieldOffset = Math.round(this.linelocs[nextIdx] - 8 * meanlinelen);
    if (this.nextFieldOffset <= 0) this.nextFieldOffset = Math.round(this.outlinecount * meanlinelen);
    return { valid: true };
  }

  /**
   * computewow_scaled (linear spline) + scale_field port for one channel.
   * channel: Float32Array demod segment. shift in input samples.
   */
  downscaleChannel(channel, shift = 0) {
    const outwidth = this.outlinelen;
    const linesout = this.outlinecount;
    const totalOut = outwidth * (this.lineoffset + 1) + linesout * outwidth;
    const outscale = this.inlinelen / outwidth;
    const linelocs = this.linelocs;

    // wow level adjust (median/MAD clamp, scale_field port)
    // wowfactors per absolute output sample:
    const wowAt = (absIdx) => {
      const expected = absIdx * outscale;
      const k = Math.max(0, Math.min(linelocs.length - 2, Math.floor(expected / this.inlinelen)));
      const span = linelocs[k + 1] - linelocs[k];
      return span > 0 ? span / this.inlinelen : 1;
    };
    // collect wow sample for median (stride for speed on long fields)
    const wowSamples = [];
    for (let i = 0; i < totalOut; i += 97) wowSamples.push(wowAt(i));
    wowSamples.sort((a, b) => a - b);
    const median = wowSamples[Math.floor(wowSamples.length / 2)] || 1;
    const devs = wowSamples.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
    const mad = devs[Math.floor(devs.length / 2)] || 0;
    const threshold = mad > 0 ? 15 * mad : 0.001;

    const lut = buildSincLut();
    const halfTapsM1 = SINC_TAPS / 2 - 1;
    const dsout = new Float32Array(linesout * outwidth);
    const bufLen = channel.length;
    const dsoutStart = outwidth * (this.lineoffset + 1);
    const inlinelen = this.inlinelen;
    const kMax = linelocs.length - 2;
    for (let i = dsoutStart; i < dsoutStart + dsout.length; i++) {
      const expected = i * outscale;
      let k = Math.floor(expected / inlinelen);
      if (k < 0) k = 0; else if (k > kMax) k = kMax;
      // wow level for this output sample (same formula as wowAt, reusing k)
      const span = linelocs[k + 1] - linelocs[k];
      let levelAdjust = span > 0 ? span / inlinelen : 1;
      if (Math.abs(levelAdjust - median) > threshold) levelAdjust = median;
      const fracK = (expected - k * inlinelen) / inlinelen;
      const coord = (linelocs[k] + (linelocs[k + 1] - linelocs[k]) * Math.min(1, Math.max(0, fracK))) + shift;
      const coordInt = Math.floor(coord);
      const frac = coord - coordInt;
      let phase = Math.round(frac * SINC_PHASES);
      if (phase > SINC_PHASES - 1) phase = SINC_PHASES - 1;
      const wOff = phase * SINC_TAPS;
      const start = coordInt - halfTapsM1;
      let result = 0;
      for (let t = 0; t < SINC_TAPS; t++) {
        let idx = start + t;
        if (idx < 0) idx = 0; else if (idx >= bufLen) idx = bufLen - 1;
        result += channel[idx] * lut[wOff + t];
      }
      dsout[i - dsoutStart] = levelAdjust * result;
    }
    return dsout;
  }

  /** Compute the effective ire0/hzIre for a downscaled field (ire0_adjust). */
  computeIreLevels(input) {
    let ire0 = this.rfd.sys.ire0;
    let hzIre = this.rfd.sys.hzIre;
    const mode = this.opts.ire0Adjust || '';
    if (mode && input.length === this.outlinecount * this.outlinelen) {
      // FieldShared.hz_to_output uses segment-relative line indexing on the
      // downscaled field (which starts at lineoffset+1 internally upstream;
      // our buffer starts at output line 0 = field line lineoffset+1).
      const ol = this.outlinelen;
      const medianOf = (arr) => { const s = Float32Array.from(arr).sort(); return s[Math.floor(s.length / 2)]; };
      const middleThirdMean = (vals) => {
        const s = Float32Array.from(vals).sort();
        const a = Math.floor(s.length / 3), b = Math.floor((s.length * 2) / 3);
        let sum = 0; for (let i = a; i < b; i++) sum += s[i];
        return sum / Math.max(1, b - a);
      };
      if (mode.includes('backporch')) {
        const bp0 = this.ire0Backporch[0] + 4, bp1 = this.ire0Backporch[1] - 4;
        const levels = [];
        for (let l = 0; l < this.outlinecount; l++) {
          const line = input.subarray(l * ol + bp0, l * ol + bp1);
          if (line.length) levels.push(medianOf(line));
        }
        if (levels.length) ire0 = middleThirdMean(levels);
      }
      if (mode.includes('hsync')) {
        const hs0 = 4, hs1 = this.ire0Backporch[0] - 4;
        const levels = [];
        for (let l = 0; l < this.outlinecount; l++) {
          const line = input.subarray(l * ol + hs0, l * ol + hs1);
          if (line.length) levels.push(medianOf(line));
        }
        if (levels.length) {
          const hsyncLevel = middleThirdMean(levels);
          const calc = (ire0 - hsyncLevel) / -this.rfd.sys.vsyncIre;
          if (Number.isFinite(calc) && calc !== 0) hzIre = calc;
        }
      }
    }
    this.usedIre0 = ire0;
    this.usedHzIre = hzIre;
    return {
      ire0, hzIre,
      outputZero: this.sys.outputZero,
      vsyncIre: this.sys.vsyncIre,
      outScale: this.outScale,
    };
  }

  /** hz_to_output_array port with optional ire0_adjust measurements. */
  hzToOutput(input) {
    const { ire0, hzIre } = this.computeIreLevels(input);
    const out = new Uint16Array(input.length);
    const scale = this.outScale / hzIre;
    const offset = this.sys.outputZero - this.sys.vsyncIre * this.outScale - ire0 * scale;
    for (let i = 0; i < input.length; i++) {
      let v = input[i] * scale + offset + 0.5;
      if (v < 0) v = 0; else if (v > 65535) v = 65535;
      out[i] = v;
    }
    return out;
  }
}

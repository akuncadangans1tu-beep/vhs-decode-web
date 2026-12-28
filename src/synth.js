// Synthetic VHS RF generator for testing/demo (no tape capture needed).
// Builds a standards-conformant field waveform (sync/EQ/VSYNC pulse groups,
// burst, color bars) in the demodulated domain, converts chroma to
// color-under with the same heterodyne math the decoder uses, FM-modulates
// it (genwave-style phase integration), and resamples to 40 MHz.
// This exercises the full decoder chain exactly like a real capture.

import { resample } from './resample.js';

const BARS = [
  [1, 1, 1], [1, 1, 0], [0, 1, 1], [0, 1, 0],
  [1, 0, 1], [1, 0, 0], [0, 0, 1],
];

export function generateSyntheticRF(fmt, opts = {}) {
  const sys = fmt.sys, rf = fmt.rf;
  const isPAL = fmt.system === 'PAL';
  const nFields = opts.fields ?? 2;
  const noise = opts.noise ?? 0.015;
  // opts.rate40: build the waveform directly at 40 MHz (skips the final
  // resample; used by the browser demo where generation speed matters).
  // Default path is unchanged (build at 4*fsc, resample to 40 MHz).
  const outFs = opts.rate40 ? 40e6 : sys.outfreqMhz * 1e6;
  const fsc = sys.fscMhz * 1e6;
  const H = sys.linePeriodUs;
  const numPulses = sys.numPulses;
  const syncIre = sys.vsyncIre;

  // timeline at output rate; build events (µs) then rasterize
  const events = []; // {t0, t1, kind: 'sync'|'eq'|'vsync'|'video', frameLine}
  const activeLines = []; // {tStart, frameLine, isFirst}

  let t = 0;
  let frameLineBase = 0; // lines counted from frame start (field1 line1 = 1)
  const fieldLines = sys.fieldLines;

  function emitNormalLine(frameLine) {
    events.push({ t0: t, t1: t + sys.hsyncPulseUS, kind: 'sync' });
    activeLines.push({ tStart: t, frameLine, retainedIdx: null });
    t += H;
  }

  // mid-field start (like a real capture): 30 normal lines before the
  // first vblank so upstream-style blank-range detection has context.
  for (let i = 0; i < 30; i++) { emitNormalLine(frameLineBase + 1); frameLineBase++; }
  frameLineBase = 0;
  // two normal lines of context, then per-field vblank + lines
  let totalLinesPlanned = 2;
  const fieldStartUs = [];
  const fieldStartLineIdx = [];
  for (let f = 0; f < nFields; f++) {
    fieldStartUs.push(t);
    fieldStartLineIdx.push(activeLines.length);
    const isFirst = f === 0 || (f % 2 === 0);
    const fl = fieldLines[isFirst ? 0 : 1];
    emitNormalLine(frameLineBase + 1); frameLineBase++;
    emitNormalLine(frameLineBase + 1); frameLineBase++;
    // vblank pulse groups
    const eqgap = sys.firstFieldH[isFirst ? 1 : 0];
    let pt = t + eqgap * H - 0 * H; // first EQ pulse start (relative: eqStart measured from last hsync start + eqgap*H)
    // NOTE: t currently = end of last normal line = lastHsyncStart + H.
    // First EQ should start eqgap*H after last hsync start:
    pt = (t - H) + eqgap * H;
    const groups = [
      { n: numPulses, w: sys.eqPulseUS, kind: 'eq' },
      { n: numPulses, w: sys.vsyncPulseUS, kind: 'vsync' },
      { n: numPulses, w: sys.eqPulseUS, kind: 'eq' },
    ];
    for (const g of groups) {
      for (let k = 0; k < g.n; k++) {
        events.push({ t0: pt, t1: pt + g.w, kind: g.kind });
        pt += 0.5 * H;
      }
    }
    t = pt + 0.5 * H; // resume normal lines on the half-line grid boundary
    frameLineBase += Math.round((t - (events.length ? 0 : 0)) * 0) ; // lines counted below via time
    // lines remaining in this field after vblank:
    const linesBeforeVblank = 2 + Math.round(eqgap + (3 * numPulses) * 0.5 + 0.5);
    const remaining = fl - linesBeforeVblank;
    for (let i = 0; i < remaining; i++) {
      // frame line number: count from field start
      const localIdx = linesBeforeVblank + i; // 0-based within field
      const frameLine = frameLineBase + localIdx - 2 + 1;
      emitNormalLine(frameLine);
    }
    frameLineBase += fl - 2;
    totalLinesPlanned += fl;
    // stamp retained indices for lines emitted by THIS field (after the 2
    // context lines of this field): last (fl-2) entries of activeLines are
    // this field's retained lines (retainedIdx counts from line0 area).
    {
      const startIdx = activeLines.length - (fl - 2);
      for (let ri = 0; ri < fl - 2; ri++) {
        if (activeLines[startIdx + ri]) { activeLines[startIdx + ri].retainedIdx = ri; activeLines[startIdx + ri].fieldIndex = f; }
      }
    }
    // pad to next field boundary handled by next loop iteration's 2 lines
  }
  emitNormalLine(frameLineBase + 1);
  emitNormalLine(frameLineBase + 1);

  const durationUs = t + 2 * H;
  const nOut = Math.ceil(durationUs * outFs / 1e6);
  const yIre = new Float64Array(nOut); // blanking = 0 default
  const chromaUp = new Float64Array(nOut); // upconverted-domain chroma (IRE units)
  const activeByStart = new Map();
  for (const a of activeLines) activeByStart.set(Math.round(a.tStart * outFs / 1e6), a.frameLine);

  const [act0, act1] = sys.activeVideoUS;
  const burst0 = sys.colorBurstUS[0], burst1 = sys.colorBurstUS[1];
  const activeLo = isPAL ? 24 : 21, activeHi = isPAL ? 310 : 242;
  // Per-sample trig replaced by a complex-oscillator recurrence per line
  // (theta advances by a constant step dTheta): ~3x faster rasterization.
  const tusPerUs = 1e6 / outFs;
  const dTheta = 2 * Math.PI * fsc / outFs;
  const cosDTheta = Math.cos(dTheta), sinDTheta = Math.sin(dTheta);
  const act0Samp = act0 * outFs / 1e6;
  const actSampInv = tusPerUs / (act1 - act0); // xFrac per sample: (s - act0Samp) * actSampInv
  const ntscSin33 = Math.sin(33 * Math.PI / 180), ntscCos33 = Math.cos(33 * Math.PI / 180);
  const ntscSin123 = Math.sin(123 * Math.PI / 180), ntscCos123 = Math.cos(123 * Math.PI / 180);
  const hsyncUS = sys.hsyncPulseUS;

  // rasterize line by line using activeLines starts
  for (const a of activeLines) {
    const startSample = Math.round(a.tStart * outFs / 1e6);
    const lineSamples = Math.round(H * outFs / 1e6);
    const frameLine = a.frameLine;
    // frameLine counts continuously across fields; convert to line-in-field
    const framePos = ((frameLine - 1) % sys.frameLines + sys.frameLines) % sys.frameLines;
    const inFirst = framePos < sys.fieldLines[0];
    const localLine = inFirst ? framePos + 1 : framePos - sys.fieldLines[0] + 1;
    const isActive = localLine >= activeLo && localLine <= activeHi;
    // vertical position within active area for pattern
    const vFrac = isActive ? (localLine - activeLo) / Math.max(1, activeHi - activeLo) : 0;
    // PAL V switch parity follows the retained-line grid (the field's own
    // line numbering after lineoffset removal): even retained lines +.
    // Lines with unknown retainedIdx (warm-up context) keep frame parity.
    const sSign = (a.retainedIdx === null || a.retainedIdx === undefined)
      ? ((frameLine % 2 === 1) ? 1 : -1)
      : (((a.retainedIdx + (a.fieldIndex || 0)) % 2 === 0) ? 1 : -1);
    let oscC = Math.cos(2 * Math.PI * fsc * (startSample / outFs));
    let oscS = Math.sin(2 * Math.PI * fsc * (startSample / outFs));
    for (let s = 0; s < lineSamples; s++) {
      const idx = startSample + s;
      if (idx >= nOut) break;
      const cNow = oscC, sNow = oscS;
      const nc = oscC * cosDTheta - oscS * sinDTheta;
      oscS = oscS * cosDTheta + oscC * sinDTheta;
      oscC = nc;
      const tus = (s * 1e6) / outFs; // exact original form: boundary comparisons stay bit-identical
      if (tus < hsyncUS) { yIre[idx] = syncIre; continue; }
      // burst (all normal lines)
      let chroma = 0;
      if (tus >= burst0 && tus <= burst1) {
        // NTSC VHS records burst at 2x amplitude relative to active chroma
        // (upstream burst_deemphasis doubles active chroma to compensate).
        chroma += isPAL ? sSign * 43 * cNow : -80 * sNow;
      }
      if (isActive && tus >= act0 && tus <= act1) {
        const xFrac = (s - act0Samp) * actSampInv;
        let R, G, B;
        if (opts.pictureFn) {
          // Custom picture (e.g. audio-converted-to-tape): (fieldIndex,
          // localLine, xFrac) -> [R,G,B] in 0..1. Replaces the color bars.
          [R, G, B] = opts.pictureFn(a.fieldIndex || 0, localLine, xFrac);
        } else if (vFrac > 0.82) {
          const g = Math.min(1, Math.max(0, xFrac));
          R = G = B = g;
        } else {
          const bi = Math.min(6, Math.floor(xFrac * 7));
          [R, G, B] = BARS[bi];
        }
        const Y = opts.flatY ? 0.5 : 0.299 * R + 0.587 * G + 0.114 * B;
        yIre[idx] = Y * 100;
        if (isPAL) {
          const U = 0.492 * (B - Y) * 100;
          const V = 0.877 * (R - Y) * 100;
          chroma += U * sNow + sSign * V * cNow;
        } else {
          const I = (0.596 * R - 0.274 * G - 0.322 * B) * 100;
          const Q = (0.211 * R - 0.523 * G + 0.312 * B) * 100;
          chroma += I * (sNow * ntscCos33 + cNow * ntscSin33) + Q * (sNow * ntscCos123 + cNow * ntscSin123);
        }
      }
      chromaUp[idx] = chroma;
    }
  }
  // sync/EQ/VSYNC pulses override Y
  for (const ev of events) {
    if (ev.kind === 'video') continue;
    const s0 = Math.max(0, Math.round(ev.t0 * outFs / 1e6));
    const s1 = Math.min(nOut, Math.round(ev.t1 * outFs / 1e6));
    for (let i = s0; i < s1; i++) { yIre[i] = syncIre; chromaUp[i] = 0; }
  }

  // --- heterodyne down to color-under at output rate ---
  const hetScale = (sys.fscMhz * 1e6 + rf.colorUnderCarrier) / outFs; // cycles/sample at outFs
  const under = new Float64Array(nOut);
  // Per-line heterodyne phase rotation, mirroring a real VCR track: each
  // field is recorded with track rotation[f % 2] (the offset steps by that
  // amount every line). The decoder's rotation track must match this for
  // the PAL/NTSC comb filters to pass chroma (comb assumes neighboring
  // lines' upconverted phases are equal/opposite).
  const rotation = rf.chromaRotation || [0, 0];
  // Rotation offset steps at actual normal-line boundaries (activeLines
  // starts), not on a fixed H grid: after vblank the line grid sits at a
  // half-line offset, and stepping on the fixed grid would flip bars in
  // the second half of every post-vblank line.
  const lineStartSamp = activeLines.map((a) => Math.round(a.tStart * outFs / 1e6));
  let rotPtr = 0;
  const rotForSample = (idx) => {
    while (rotPtr + 1 < lineStartSamp.length && lineStartSamp[rotPtr + 1] <= idx) rotPtr++;
    let f = 0;
    while (f + 1 < fieldStartLineIdx.length && fieldStartLineIdx[f + 1] <= rotPtr) f++;
    const track = rotation[f % 2];
    const liRel = rotPtr - fieldStartLineIdx[f];
    return (((track * liRel) % 4) + 4) % 4;
  };
  // Rotation is constant between line starts, so process segment by
  // segment with an oscillator recurrence instead of Math.cos per sample.
  const bounds = [0];
  for (const st of lineStartSamp) if (st > 0 && st < nOut) bounds.push(st);
  bounds.push(nOut);
  const hetStep = 2 * Math.PI * hetScale;
  const hetCosStep = Math.cos(hetStep), hetSinStep = Math.sin(hetStep);
  for (let b = 0; b + 1 < bounds.length; b++) {
    const segStart = bounds[b], segEnd = bounds[b + 1];
    if (segEnd <= segStart) continue;
    const rot = rotForSample(segStart);
    const ph0 = hetStep * segStart + rot * Math.PI / 2;
    let c = Math.cos(ph0), s = Math.sin(ph0);
    for (let i = segStart; i < segEnd; i++) {
      under[i] = -chromaUp[i] * c;
      const nc = c * hetCosStep - s * hetSinStep;
      s = s * hetCosStep + c * hetSinStep;
      c = nc;
    }
  }
  // lowpass the sum product out (FIR, cutoff 1.3 MHz at outFs)
  const lp = lowpassFIR(under, outFs, Math.min(1.3e6, rf.colorUnderCarrier * 1.8), 65);

  // --- to demod Hz domain and resample to 40 MHz ---
  // Reuse the `under` buffer (dead after the FIR) to save a large allocation.
  const demodHz = under;
  // x2 compensates the heterodyne mixing half so the on-tape deviation
  // matches a real VCR (burst ≈ 43 IRE-equivalent deviation).
  for (let i = 0; i < nOut; i++) demodHz[i] = (sys.ire0 + sys.hzIre * yIre[i]) + lp[i] * sys.hzIre * 2;

  const rf40 = resample(demodHz, outFs, 40e6);

  // --- FM modulate ---
  const out = new Float32Array(rf40.length);
  let phase = 0;
  let rngState = 12345;
  const noiseAmp = noise * 2;
  // sin table with linear interpolation (phase is kept in [-π, π] below)
  const SIN_N = 8192;
  const sinTab = new Float64Array(SIN_N);
  for (let i = 0; i < SIN_N; i++) sinTab[i] = Math.sin(-Math.PI + (2 * Math.PI * i) / SIN_N); // index 0 == phase -π (else lookup returns -sin(phase))
  const phaseToPos = SIN_N / (2 * Math.PI);
  for (let i = 0; i < rf40.length; i++) {
    const pos = (phase + Math.PI) * phaseToPos;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const sv0 = sinTab[i0 & (SIN_N - 1)];
    const sv = sv0 + (sinTab[(i0 + 1) & (SIN_N - 1)] - sv0) * frac;
    rngState = (rngState * 1103515245 + 12345) & 0x7fffffff;
    out[i] = sv + noiseAmp * (rngState / 0x7fffffff - 0.5);
    phase += 2 * Math.PI * rf40[i] / 40e6;
    if (phase > Math.PI) phase -= 2 * Math.PI;
    else if (phase < -Math.PI) phase += 2 * Math.PI;
  }
  return { samples: out, sampleRate: 40e6, durationUs, demodHzOut: opts.debugDemodHz ? demodHz : null, lpOut: opts.debugDemodHz ? lp : null, rf40Out: opts.debugDemodHz ? rf40 : null, lineStartsOut: opts.debugDemodHz ? activeLines.map((a) => ({ s: Math.round(a.tStart * outFs / 1e6), frameLine: a.frameLine, retainedIdx: a.retainedIdx })) : null, outFs };
}

export function lowpassFIR(data, fs, cutoffHz, taps) {
  const fc = cutoffHz / fs;
  const h = new Float64Array(taps);
  const mid = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const out = new Float64Array(data.length);
  // Tap-major direct convolution: out[n] = sum_t data[n + t - mid] * h[t]
  // (identical to the sample-major form; same zero boundaries). Benchmarks
  // on this codebase: ~30% faster than both sample-major and FFT overlap-add
  // for the 65-tap kernels used here.
  const len = data.length;
  for (let t = 0; t < taps; t++) {
    const hk = h[t];
    if (hk === 0) continue;
    const shift = t - mid;
    const n0 = shift < 0 ? -shift : 0;
    const n1 = shift > 0 ? len - 1 - shift : len - 1;
    for (let n = n0; n <= n1; n++) out[n] += data[n + shift] * hk;
  }
  return out;
}

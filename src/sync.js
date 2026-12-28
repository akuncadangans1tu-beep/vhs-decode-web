// Sync pulse detection & line location — ported from
//   lddecode/utils.py findpulses / calczc
//   lddecode/core.py  Field.get_timings / run_vblank_state_machine /
//                     refinepulses / getBlankRange / processVBlank /
//                     computeLineLen / compute_deriv_error
//   vhsdecode/field.py FieldShared.refinepulses (VHS variant)
//   vhsdecode/sync.pyx valid_pulses_to_linelocs / refine_linelocs_hsync
// Deviations (documented): the hsync-refine porch sanity checks and the
// PAL pilot / NTSC burst lineloc refinement passes are simplified to the
// falling zero-crossing core; pulse level detection uses the percentile
// estimator from vhsdecode/field.py get_pulses.

export const HSYNC = 0, EQPL1 = 1, VSYNC = 2, EQPL2 = 3;
export const inrange = (a, mi, ma) => a >= mi && a <= ma;
export const nbRound = (x) => Math.floor(x + 0.5);

/** findpulses_numba_raw port: areas <= high with length in [0, 5000]. */
export function findpulses(syncRef, high, minLen = 0, maxLen = 5000) {
  const pulses = [];
  let inPulse = syncRef.length > 0 && syncRef[0] <= high;
  let curStart = 0;
  for (let pos = 0; pos < syncRef.length; pos++) {
    const v = syncRef[pos];
    if (inPulse) {
      if (v > high) {
        const len = pos - curStart;
        if (inrange(len, minLen, maxLen) && curStart !== 0) pulses.push({ start: curStart, len });
        inPulse = false;
      }
    } else if (v <= high) {
      curStart = pos;
      inPulse = true;
    }
  }
  return pulses;
}

/** calczc_do port. Returns fractional crossing position or null. */
export function calczc(data, startOffset, target, edge = 0, count = 16) {
  let e = edge;
  const start = Math.floor(startOffset);
  if (start < 0 || start >= data.length) return null;
  if (e === 0) e = data[start] < target ? 1 : -1;
  const rising = e === 1;
  const end = Math.min(data.length, start + Math.floor(count) + 1);
  let loc = -1;
  for (let i = Math.max(1, start); i < end; i++) {
    if (rising ? (data[i - 1] < target && data[i] >= target) : (data[i - 1] > target && data[i] <= target)) { loc = i; break; }
  }
  if (loc < 0) return null;
  const a = data[loc - 1] - target, b = data[loc] - target;
  const y = (b - a) !== 0 ? -a / (-a + b) : 0;
  return loc - 1 + y;
}

/** Field.get_timings port. freqMHz = samples per microsecond. */
export function getTimings(sys, freqMHz, rawpulses) {
  const us2px = (x) => x * freqMHz;
  const hsyncTypical = us2px(sys.hsyncPulseUS);
  const cmin = us2px(sys.hsyncPulseUS - 1.75), cmax = us2px(sys.hsyncPulseUS + 2);
  const hlens = [];
  for (const p of rawpulses) if (inrange(p.len, cmin, cmax)) hlens.push(p.len);
  hlens.sort((a, b) => a - b);
  const median = hlens.length ? hlens[Math.floor(hlens.length / 2)] : sys.hsyncPulseUS;
  const LT = {};
  LT.hsyncMedian = median;
  // Upstream get_timings uses ±0.5 µs; the 0.5 MHz sync channel's slow edge
  // makes slicer-level pulse widths vary by more than that on real decodes,
  // dropping otherwise-valid hsyncs (upstream's newer _get_pulses width
  // discriminator uses 0.6x-1.4x). Widen to ±0.9 µs, still clear of EQ/VSYNC.
  // (Widening further to ±1.1 µs admitted ringing spurs as HSYNCs on PAL and
  // shifted lineloc assignments; the refinepulses anchor search handles the
  // remaining width outliers instead.)
  LT.hsync = [median + us2px(-0.9), median + us2px(0.9)];
  LT.hsyncOffset = median - hsyncTypical;
  LT.eq = [us2px(sys.eqPulseUS - 0.5) + LT.hsyncOffset, us2px(sys.eqPulseUS + 0.5) + LT.hsyncOffset];
  LT.vsync = [us2px(sys.vsyncPulseUS * 0.5) + LT.hsyncOffset, us2px(sys.vsyncPulseUS + 1) + LT.hsyncOffset];
  return LT;
}

/** sync.pulse_qualitycheck port (typed pulses). */
export function pulseQualitycheck(prev, pulse, inlinelen) {
  if (!prev) return false;
  let lo, hi;
  if (prev.type > 0 && pulse.type > 0) { lo = 0.4; hi = 0.6; }
  else if (prev.type === 0 && pulse.type === 0) { lo = 0.9; hi = 1.1; }
  else { lo = 0.4; hi = 1.1; }
  const linelen = (pulse.pulse.start - prev.pulse.start) / inlinelen;
  return inrange(linelen, lo, hi);
}

/** run_vblank_state_machine port (lddecode/core.py). */
export function runVblankStateMachine(pulses, LT, numPulses, inlinelen) {
  let done = false;
  const validpulses = [];
  let vsyncStart = -1;
  let stateEnd = 0, stateLength = null;
  for (const p of pulses) {
    let spulse = null;
    const state = validpulses.length ? validpulses[validpulses.length - 1].type : -1;
    if (state === -1) {
      if (inrange(p.len, ...LT.hsync)) spulse = { type: HSYNC, pulse: p };
    } else if (state === HSYNC) {
      if (inrange(p.len, ...LT.hsync)) spulse = { type: HSYNC, pulse: p };
      else if (inrange(p.len, ...LT.eq)) { spulse = { type: EQPL1, pulse: p }; stateLength = numPulses / 2; }
      else if (inrange(p.len, ...LT.vsync)) { vsyncStart = validpulses.length - 1; spulse = { type: VSYNC, pulse: p }; }
    } else if (state === EQPL1) {
      if (inrange(p.len, ...LT.eq)) spulse = { type: EQPL1, pulse: p };
      else if (inrange(p.len, ...LT.vsync)) { vsyncStart = validpulses.length - 1; spulse = { type: VSYNC, pulse: p }; stateLength = numPulses / 2; }
      else if (inrange(p.len, ...LT.hsync)) spulse = { type: HSYNC, pulse: p };
    } else if (state === VSYNC) {
      if (inrange(p.len, ...LT.eq)) { spulse = { type: EQPL2, pulse: p }; stateLength = numPulses / 2; }
      else if (inrange(p.len, ...LT.vsync)) spulse = { type: VSYNC, pulse: p };
      else if (p.start > stateEnd && inrange(p.len, ...LT.hsync)) spulse = { type: HSYNC, pulse: p };
    } else if (state === EQPL2) {
      if (inrange(p.len, ...LT.eq)) spulse = { type: EQPL2, pulse: p };
      else if (inrange(p.len, ...LT.hsync)) { spulse = { type: HSYNC, pulse: p }; done = true; }
    }
    if (spulse && spulse.type !== state) {
      if (spulse.pulse.start < stateEnd) spulse = null;
      else if (stateLength !== null) {
        stateEnd = spulse.pulse.start + (stateLength - 0.1) * inlinelen;
        stateLength = null;
      }
    }
    if (spulse) {
      const good = pulseQualitycheck(validpulses[validpulses.length - 1], spulse, inlinelen);
      spulse.good = good;
      validpulses.push(spulse);
    }
    if (done) return { done, pulses: validpulses };
  }
  return { done, pulses: validpulses };
}

/** FieldShared.refinepulses port (vhsdecode/field.py). */
export function refinepulses(rawpulses, LT, numPulses, inlinelen) {
  const valid = [];
  let i = 0;
  while (i < rawpulses.length) {
    const cur = rawpulses[i];
    if (inrange(cur.len, ...LT.hsync)) {
      const good = valid.length ? pulseQualitycheck(valid[valid.length - 1], { type: HSYNC, pulse: cur }, inlinelen) : false;
      valid.push({ type: HSYNC, pulse: cur, good });
      i += 1;
    } else if (i > 2 && inrange(cur.len, ...LT.eq) && valid.length && valid[valid.length - 1].type === HSYNC) {
      // Upstream slices [i-2, i+24) so the machine anchors on the two HSYNCs
      // preceding the EQ run. If neither is in the hsync width window (a
      // width outlier or a spurious ringing pulse), the machine can never
      // anchor and the whole vblank group is lost; search back a few pulses
      // for an in-window HSYNC anchor instead.
      let anchor = i - 2;
      if (!inrange(rawpulses[anchor].len, ...LT.hsync) && !(rawpulses[anchor + 1] && inrange(rawpulses[anchor + 1].len, ...LT.hsync))) {
        for (let b = i - 1; b >= Math.max(0, i - 8); b--) {
          if (inrange(rawpulses[b].len, ...LT.hsync)) { anchor = b; break; }
        }
      }
      const { done, pulses } = runVblankStateMachine(rawpulses.slice(anchor, i + 24), LT, numPulses, inlinelen);
      if (done) {
        const lastValidStart = valid[valid.length - 1].pulse.start;
        let consumedUpTo = anchor;
        for (const p of pulses) {
          const idx = rawpulses.indexOf(p.pulse);
          if (idx > consumedUpTo) consumedUpTo = idx;
          if (p.pulse.start > lastValidStart) valid.push(p);
        }
        i = consumedUpTo + 1;
      } else i += 1;
    } else i += 1;
  }
  return valid;
}

/** getBlankRange port. */
export function getBlankRange(validpulses, start = 0) {
  let firstvsync = -1;
  for (let i = start; i < validpulses.length; i++) if (validpulses[i].type === VSYNC) { firstvsync = i; break; }
  if (firstvsync < 10) return [null, null];
  for (let newstart = firstvsync - 10; newstart < firstvsync - 4; newstart++) {
    let firstblank = -1;
    for (let i = newstart; i < validpulses.length; i++) if (validpulses[i].type > 0) { firstblank = i; break; }
    if (firstblank < 0) continue;
    let lastblank = -1;
    for (let i = firstblank; i < validpulses.length; i++) if (validpulses[i].type === HSYNC) { lastblank = i - 1; break; }
    if (lastblank > firstblank && lastblank - firstblank > 12) return [firstblank, lastblank];
  }
  return [null, null];
}

/** processVBlank port (lddecode/core.py) — returns {line0, isFirstField} or null. */
export function processVBlank(validpulses, sys, system, freqMHz, inlinelen) {
  const [firstblank, lastblank] = getBlankRange(validpulses, 0);
  if (firstblank === null || firstblank < 1) return null;
  const locPresync = validpulses[firstblank - 1].pulse.start;
  const numPulses = sys.numPulses;
  for (const t of [VSYNC, EQPL1, EQPL2]) {
    let grouploc = -1;
    for (let j = 0; j < lastblank - firstblank; j++) {
      let ok = true;
      for (let k = 0; k < numPulses; k++) if (validpulses[firstblank + j + k]?.type !== t) { ok = false; break; }
      if (!ok) continue;
      let cnt = 0;
      for (let k = 0; k < numPulses + 4; k++) if (validpulses[firstblank + j + k]?.type === t) cnt++;
      if (cnt !== numPulses) break;
      let maxGap = 0, maxLen = 0;
      for (let k = 1; k < numPulses; k++) {
        const s0 = validpulses[firstblank + j + k].pulse.start, s1 = validpulses[firstblank + j + k - 1].pulse.start;
        const l0 = validpulses[firstblank + j + k].pulse.len, l1 = validpulses[firstblank + j + k - 1].pulse.len;
        if (k >= 2) maxGap = Math.max(maxGap, Math.abs((s0 - s1) - (validpulses[firstblank + j + k - 1].pulse.start - validpulses[firstblank + j + k - 2].pulse.start)));
        maxLen = Math.max(maxLen, Math.abs(l0 - l1));
      }
      if (maxGap < freqMHz * 0.2 && maxLen < freqMHz * 0.2) { grouploc = j; break; }
    }
    if (grouploc < 0) continue;
    const firstloc = validpulses[firstblank + grouploc].pulse.start;
    const distfroml1 = ((t - 1) * numPulses) * 0.5;
    const dist = (firstloc - locPresync) / inlinelen;
    const hdist = nbRound(dist * 2);
    let isFirstField = (hdist % 2) === (sys.firstFieldH[1] !== 1 ? 1 : 0);
    if ((distfroml1 * 2) % 2) isFirstField = !isFirstField;
    const eqgap = sys.firstFieldH[isFirstField ? 1 : 0];
    const line0 = firstloc - ((eqgap + distfroml1) * inlinelen);
    return { line0: Math.round(line0), isFirstField, firstblank, lastblank };
  }
  return null;
}

/** computeLineLen port. */
export function computeLineLen(validpulses, inlinelen) {
  let longrun = [-1, -1], currun = null;
  for (let i = 0; i < validpulses.length; i++) {
    if (validpulses[i].type !== 0) {
      if (currun && currun[1] > longrun[1]) longrun = currun;
      currun = null;
    } else if (!currun) currun = [i, 0];
    else currun[1] += 1;
  }
  if (currun && currun[1] > longrun[1]) longrun = currun;
  const lens = [];
  for (let i = longrun[0] + 1; i < longrun[0] + longrun[1]; i++) {
    const d = validpulses[i].pulse.start - validpulses[i - 1].pulse.start;
    if (inrange(d / inlinelen, 0.95, 1.05)) lens.push(d);
  }
  if (lens.length) return lens.reduce((a, b) => a + b, 0) / lens.length;
  return inlinelen;
}

/**
 * valid_pulses_to_linelocs port (sync.pyx core): walk the expected grid from
 * the reference pulse/line, snapping each line to the nearest unassigned
 * valid pulse within meanlinelen/1.5.
 */
export function validPulsesToLinelocs(validpulses, referencePulse, referenceLine, meanlinelen, proclines) {
  const pulses = validpulses.map((p) => p.pulse.start).sort((a, b) => a - b);
  const locs = new Float64Array(proclines);
  const errs = new Uint8Array(proclines);
  const maxDist = meanlinelen / 1.5;
  let pIdx = 0;
  // advance pointer to just before the first expected line position
  const firstExpected = referencePulse - meanlinelen * referenceLine;
  while (pIdx < pulses.length && pulses[pIdx] < firstExpected - maxDist) pIdx++;
  for (let line = 0; line < proclines; line++) {
    const expected = referencePulse + meanlinelen * (line - referenceLine);
    locs[line] = expected;
    if (pIdx >= pulses.length) { errs[line] = 1; continue; }
    // Upstream search (sync.pyx): scan forward from the pointer while the
    // distance to the expected position keeps decreasing; the nearest pulse
    // within maxDist wins and is consumed exactly once.
    let best = -1, bestDist = maxDist;
    let prevDist = Infinity;
    for (let j = pIdx; j < pulses.length; j++) {
      const d = Math.abs(pulses[j] - expected);
      if (d <= bestDist) { bestDist = d; best = j; }
      if (d > prevDist) break;
      prevDist = d;
      if (pulses[j] > expected + maxDist) break;
    }
    if (best >= 0) {
      locs[line] = pulses[best];
      pIdx = best + 1;
    } else errs[line] = 1;
  }
  return { locs, errs };
}

/**
 * refine_linelocs_hsync core (sync.pyx): falling zero-crossing at the
 * half-sync threshold within ±1 µs of the expected hsync start.
 */
export function refineLinelocsHsync(demod05, linelocs, linebad, sys, system, freqMHz, threshold) {
  const refined = Float64Array.from(linelocs);
  const oneUsec = freqMHz;
  for (let i = 0; i < linelocs.length; i++) {
    if (inrange(i, 3, 6) || (system === 'PAL' && inrange(i, 1, 2))) { linebad[i] = 1; continue; }
    if (linebad[i]) continue;
    const ll1 = Math.round(linelocs[i]) - oneUsec;
    if (ll1 < 0) continue;
    const zc = calczc(demod05, ll1, threshold, 0, oneUsec * 2);
    if (zc !== null) refined[i] = zc;
  }
  return refined;
}

/** compute_deriv_error port (|second diff| > 4 samples). */
export function computeDerivError(linelocs, baserr) {
  const out = Uint8Array.from(baserr);
  for (let i = 1; i < linelocs.length - 1; i++) {
    if (Math.abs(linelocs[i + 1] - 2 * linelocs[i] + linelocs[i - 1]) > 4) out[i] = 1;
  }
  for (let i = 2; i < linelocs.length; i++) {
    if (Math.abs(linelocs[i] - 2 * linelocs[i - 1] + linelocs[i - 2]) > 4) out[i] = 1;
  }
  return out;
}

/** fix_badlines port (FieldShared version in vhsdecode/field.py). */
export function fixBadlines(linelocsIn, linebadIn, system, lineoffset) {
  const linelocs = Float64Array.from(linelocsIn);
  const linebad = computeDerivError(linelocs, linebadIn);
  const lastFromBottom = linelocs.length - 16;
  for (let l = 0; l < linelocs.length; l++) {
    if (!linebad[l]) continue;
    let prevgood = l - 1, nextgood = l + 1;
    while (prevgood >= 0 && linebad[prevgood]) prevgood--;
    while (nextgood < linelocs.length && linebad[nextgood]) nextgood++;
    const firstcheck = system === 'PAL' ? 0 : 1;
    if (prevgood >= firstcheck && nextgood < linelocs.length + lineoffset) {
      if (nextgood > lastFromBottom) {
        if (prevgood > lastFromBottom + 4) {
          const guessLen = linelocs[prevgood] - linelocs[prevgood - 1];
          linelocs[l] = linelocs[l - 1] + guessLen;
        }
      } else {
        const gap = (linelocs[nextgood] - linelocs[prevgood]) / (nextgood - prevgood);
        linelocs[l] = gap * (l - prevgood) + linelocs[prevgood];
      }
    }
  }
  return { linelocs, linebad };
}

/** Boxcar smoothing (get_pulses front-end), 'same' convolution. */
export function boxcarSmooth(data, windowSize) {
  if (windowSize <= 1) return Float32Array.from(data);
  const n = data.length;
  const out = new Float32Array(n);
  const half = Math.floor(windowSize / 2);
  const at = (i) => (i < 0 ? data[0] : i >= n ? data[n - 1] : data[i]);
  let sum = 0;
  for (let i = -half; i <= half; i++) sum += at(i);
  for (let i = 0; i < n; i++) {
    out[i] = sum / windowSize;
    sum += at(i + half + 1) - at(i - half);
  }
  return out;
}

/** k-th smallest (0-based) via iterative quickselect with median-of-3
 *  pivot and 3-way partition. Rearranges `a`. O(n) instead of O(n log n). */
function kthSmallest(a, k) {
  let lo = 0, hi = a.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const x = a[lo], y = a[mid], z = a[hi];
    const piv = x < y ? (y < z ? y : (x < z ? z : x)) : (x < z ? x : (y < z ? z : y));
    let lt = lo, i = lo, gt = hi;
    while (i <= gt) {
      const v = a[i];
      if (v < piv) { a[i] = a[lt]; a[lt] = v; lt++; i++; }
      else if (v > piv) { a[i] = a[gt]; a[gt] = v; gt--; }
      else i++;
    }
    if (k < lt) hi = lt - 1;
    else if (k > gt) lo = gt + 1;
    else return piv;
  }
  return a[lo];
}

/**
 * Percentiles of a Float32Array with quickselect (same index convention as
 * before: element floor(q * length) of the sorted order; exact same values,
 * O(n) per percentile on one shared copy instead of a full sort each).
 */
export function percentiles(data, qs) {
  const copy = Float32Array.from(data);
  const n = copy.length;
  return qs.map((q) => {
    const idx = Math.min(n - 1, Math.max(0, Math.floor(q * n)));
    return kthSmallest(copy, idx);
  });
}

export function percentile(data, q) {
  return percentiles(data, [q])[0];
}

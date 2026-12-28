import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { findpulses, getTimings, refinepulses, processVBlank, computeLineLen, validPulsesToLinelocs, refineLinelocsHsync, computeDerivError, fixBadlines, boxcarSmooth, percentile, HSYNC } from '../src/sync.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, 1300000));
const d05 = demod.demod05;
const freqMHz = 40;
let ws = Math.max(3, Math.round(0.22 * freqMHz)); if (ws % 2 === 0) ws++;
const filt = boxcarSmooth(d05, ws);
const tip = percentile(filt, 0.05), blank = percentile(filt, 0.25);
console.log('tip blank slicer', tip, blank, (tip + blank) / 2);
const raw = findpulses(filt, (tip + blank) / 2);
const LT = getTimings(fmt.sys, freqMHz, raw);
console.log('LT hsync', LT.hsync.map(v => Math.round(v)), 'eq', LT.eq.map(v => Math.round(v)), 'vsync', LT.vsync.map(v => Math.round(v)));
const inlinelen = Math.round(fmt.sys.linePeriodUs * freqMHz);
const valid = refinepulses(raw, LT, fmt.sys.numPulses, inlinelen);
console.log('valid', valid.length, 'types', valid.slice(0, 20).map(v => v.type).join(','));
const mll = computeLineLen(valid, inlinelen);
console.log('meanlinelen', mll);
const vb = processVBlank(valid, fmt.sys, 'PAL', freqMHz, inlinelen);
console.log('vb', vb);
let firstHsyncLoc = null;
for (const vp of valid) if (vp.type === HSYNC && vp.pulse.start >= vb.line0) { firstHsyncLoc = vp.pulse.start; break; }
const firstHsyncLine = Math.round((firstHsyncLoc - vb.line0) / mll);
console.log('firstHsyncLoc', firstHsyncLoc, 'line', firstHsyncLine);
const proclines = 313 + 2 + 10;
const { locs, errs } = validPulsesToLinelocs(valid, firstHsyncLoc, firstHsyncLine, mll, proclines);
const stats = (name, a) => {
  let mx = 0, sum = 0, n = 0;
  for (let i = 1; i < a.length - 1; i++) { const d = Math.abs(a[i + 1] - 2 * a[i] + a[i - 1]); mx = Math.max(mx, d); sum += d; n++; }
  console.log(name, '2nddiff mean', (sum / n).toFixed(2), 'max', mx.toFixed(1));
};
stats('raw locs', locs);
console.log('locs[0..12]', Array.from(locs.slice(0, 13)).map(v => Math.round(v)).join(','));
console.log('diffs[0..12]', Array.from(locs.slice(1, 13)).map((v, i) => Math.round(v - locs[i])).join(','));
let linebad = computeDerivError(locs, errs);
console.log('bad count after deriv', linebad.reduce((a, b) => a + b, 0));
const thr = rfd.iretohz(fmt.sys.vsyncIre / 2);
const refined = refineLinelocsHsync(d05, locs, linebad, fmt.sys, 'PAL', freqMHz, thr);
stats('refined', refined);
let bad2 = computeDerivError(refined, linebad);
const fixed = fixBadlines(refined, bad2, 'PAL', 2);
stats('fixed', fixed.linelocs);
console.log('bad final', fixed.linebad.reduce((a, b) => a + b, 0));
console.log('fixed diffs[40..60]', Array.from(fixed.linelocs.slice(41, 61)).map((v, i) => Math.round(v - fixed.linelocs[40 + i])).join(','));

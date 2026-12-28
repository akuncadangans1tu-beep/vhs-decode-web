import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { findpulses, getTimings, refinepulses, processVBlank, computeLineLen, validPulsesToLinelocs, boxcarSmooth, percentile, HSYNC } from '../src/sync.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, 1300000));
const d05 = demod.demod05;
let mn = 1e30, mx = -1e30;
for (let i = 0; i < d05.length; i++) { if (d05[i] < mn) mn = d05[i]; if (d05[i] > mx) mx = d05[i]; }
console.log('demod05 min/max', mn, mx);
console.log('p5/p25/p50', percentile(d05, 0.05), percentile(d05, 0.25), percentile(d05, 0.5));
// sample values at a known hsync: line0loc approx 79377 from before; print around 79377+2560*10
const base = 79377 + 2560 * 20;
console.log('around line20 hsync:', Array.from(d05.subarray(base - 5, base + 6)).map(v => Math.round(v)).join(','));
console.log('midline:', Array.from(d05.subarray(base + 1000, base + 1006)).map(v => Math.round(v)).join(','));

let ws = Math.max(3, Math.round(0.22 * 40)); if (ws % 2 === 0) ws++;
const filt = boxcarSmooth(d05, ws);
const tip = percentile(filt, 0.05), blank = percentile(filt, 0.25);
const raw = findpulses(filt, (tip + blank) / 2);
const LT = getTimings(fmt.sys, 40, raw);
const inlinelen = 2560;
const valid = refinepulses(raw, LT, fmt.sys.numPulses, inlinelen);
const mll = computeLineLen(valid, inlinelen);
const vb = processVBlank(valid, fmt.sys, 'PAL', 40, inlinelen);
let firstHsyncLoc = null;
for (const vp of valid) if (vp.type === HSYNC && vp.pulse.start >= vb.line0) { firstHsyncLoc = vp.pulse.start; break; }
const firstHsyncLine = Math.round((firstHsyncLoc - vb.line0) / mll);
const { locs } = validPulsesToLinelocs(valid, firstHsyncLoc, firstHsyncLine, mll, 325);
let firstBad = -1;
for (let i = 21; i < locs.length; i++) {
  const d = locs[i] - locs[i - 1];
  if (Math.abs(d - mll) > 60) { firstBad = i; break; }
}
console.log('diffs 20..80 maxdev', Math.max(...Array.from({length:60},(_,i)=>Math.abs((locs[21+i]-locs[20+i])-mll))));
console.log('first bad diff at line', firstBad);
if (firstBad > 0) {
  for (let i = Math.max(0, firstBad - 4); i < firstBad + 5; i++) console.log(i, Math.round(locs[i]), 'diff', Math.round(locs[i] - locs[i - 1]));
  // pulses near there
  const t0 = locs[firstBad - 1];
  console.log('valid pulses near', valid.filter(v => Math.abs(v.pulse.start - t0) < 6000).map(v => `${v.type}:${v.pulse.start}`).join(' '));
}

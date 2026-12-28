import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { findpulses, boxcarSmooth, percentile } from '../src/sync.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, 1300000));
const d05 = demod.demod05;
let ws = Math.max(3, Math.round(0.22 * 40)); if (ws % 2 === 0) ws++;
const filt = boxcarSmooth(d05, ws);
const tip = percentile(filt, 0.05), blank = percentile(filt, 0.25);
const slicer = (tip + blank) / 2;
const raw = findpulses(filt, slicer);
// expected grid from first hsync after line0 (101138 at synth line?) — instead take pulses near 101138
const ref = raw.find(p => p.start > 101000);
console.log('ref pulse', ref);
const refStart = ref.start;
for (let k = 0; k < 200; k++) {
  const expected = refStart + k * 2560;
  // nearest pulse
  let best = null, bd = 1e9;
  for (const p of raw) { const d = p.start - expected; if (Math.abs(d) < bd) { bd = Math.abs(d); best = p; } }
  if (k > 160 && k < 185) console.log(`k=${k} expected=${Math.round(expected)} pulse=${best ? best.start : 'none'} off=${best ? Math.round(best.start - expected) : ''} len=${best ? best.len : ''}`);
  if (bd > 200) { console.log('missing near k', k, 'expected', Math.round(expected)); break; }
}

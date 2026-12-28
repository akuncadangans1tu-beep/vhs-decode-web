import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';
import { findpulses, getTimings, refinepulses, boxcarSmooth, percentile, getBlankRange } from '../src/sync.js';

const fmt = getFormat('NTSC', 'SVHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, 900000);
const d05 = demod.demod05;
const fd = new FieldDecoder(fmt, rfd, {});
const approxTransition = fd.usectoinpx(0.22);
let ws = Math.max(3, Math.round(approxTransition)); if (ws % 2 === 0) ws++;
const filt = boxcarSmooth(d05, ws);
const tip = percentile(filt, 0.05), blank = percentile(filt, 0.25);
const slicer = (tip + blank) / 2;
const raw = findpulses(filt, slicer);
const LT = getTimings(fmt.sys, 40, raw);
const valid = refinepulses(raw, LT, fmt.sys.numPulses, fd.inlinelen);
console.log('slicer', Math.round(slicer), 'nominal', Math.round((rfd.iretohz(0) + rfd.iretohz(fmt.sys.vsyncIre)) / 2));
console.log('valid pulses with start in [60000,140000]:');
for (let i = 0; i < valid.length; i++) {
  const v = valid[i];
  if (v.pulse.start >= 60000 && v.pulse.start <= 140000) console.log(i, v.pulse.start, 'len', v.pulse.len, 'type', v.type);
}
console.log('getBlankRange from 0:', getBlankRange(valid, 0));
console.log('raw pulses in [70000,110000]:');
for (const p of raw) if (p.start >= 70000 && p.start <= 110000) console.log(p.start, 'len', p.len);
console.log('nonzero types overall:', valid.reduce((a, v) => { a[v.type] = (a[v.type] || 0) + 1; return a; }, {}));

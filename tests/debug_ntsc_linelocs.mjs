import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const fieldDec = new FieldDecoder(fmt, rfd, {});
const segLen = Math.round((fieldDec.outlinecount + 90) * fieldDec.inlinelen);
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, segLen));
const res = fieldDec.process(demod);
console.log('lock', res.valid, 'meanlinelen', fieldDec.meanlinelen, 'lineoffset', fieldDec.lineoffset);
const locs = fieldDec.linelocs;
const diffs = [];
for (let i = 1; i < locs.length; i++) diffs.push(locs[i] - locs[i - 1]);
const d2 = [];
for (let i = 1; i < diffs.length; i++) d2.push(diffs[i] - diffs[i - 1]);
const m2 = d2.reduce((a, b) => a + Math.abs(b), 0) / d2.length;
console.log('lineloc 2nd diff: meanabs', m2.toFixed(2), 'max', Math.max(...d2.map(Math.abs)).toFixed(1));
console.log('diffs[120..145]', diffs.slice(120, 146).map((v) => Math.round(v)).join(','));
console.log('locs[128..136]', Array.from(locs.slice(128, 137)).map((v) => Math.round(v)).join(','));
// nominal grid check: synth NTSC line = 2542.222 samples @40MHz
const nom = fmt.sys.linePeriodUs * 40;
console.log('nominal line samples @40MHz', nom);

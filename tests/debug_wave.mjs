import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0, flatY: true });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const fieldDec = new FieldDecoder(fmt, rfd, {});
const segLen = Math.round((fieldDec.outlinecount + 90) * fieldDec.inlinelen);
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, segLen));
const res = fieldDec.process(demod);
const sys = fmt.sys;
const H = sys.linePeriodUs;
for (const l of [130, 131]) {
  const k = l + fieldDec.lineoffset + 1;
  const loc0 = fieldDec.linelocs[k], loc1 = fieldDec.linelocs[k + 1];
  const pos = (xus) => loc0 + (xus / H) * (loc1 - loc0);
  // bar3 center xus ~35.9; print demodBurst samples every 4 from xus=30 to 42
  const vals = [];
  for (let xus = 30; xus <= 42; xus += 0.25) {
    const idx = Math.round(pos(xus));
    vals.push(Math.round(demod.demodBurst[idx] / 1000));
  }
  console.log('line', l, vals.join(','));
}

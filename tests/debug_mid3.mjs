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
console.log('lock', res.valid, 'lineoffset', fieldDec.lineoffset, 'inlinelen', fieldDec.inlinelen);
const sys = fmt.sys;
const cc = fmt.rf.colorUnderCarrier;
const fs40 = 40e6;
const W = 240;
const H = sys.linePeriodUs;
function corrPh(buf, center) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = Math.round(center) + i;
    const th = 2 * Math.PI * cc * idx / fs40;
    I += buf[idx] * Math.cos(th);
    Q += buf[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const act0 = sys.activeVideoUS[0], act1 = sys.activeVideoUS[1];
const xb = (sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2;
for (const l of [128, 129, 130, 131, 132, 133]) {
  const k = l + fieldDec.lineoffset + 1;
  const loc0 = fieldDec.linelocs[k], loc1 = fieldDec.linelocs[k + 1];
  const pos = (xus) => loc0 + (xus / H) * (loc1 - loc0);
  const phB = corrPh(demod.demodBurst, pos(xb)).ph;
  const row = [];
  for (let b = 0; b < 7; b++) {
    const xus = act0 + ((b + 0.5) / 7) * (act1 - act0);
    const { amp, ph } = corrPh(demod.demodBurst, pos(xus));
    let psi = ((phB - ph + 540) % 360) - 180;
    row.push(`${Math.round(psi)}(a${Math.round(amp / 1000)}k)`);
  }
  console.log('line', l, 'demodBurst40 psi:', row.join(' '));
}

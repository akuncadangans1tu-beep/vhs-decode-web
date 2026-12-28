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
console.log('lock', res.valid, 'lineoffset', fieldDec.lineoffset, 'isFirst', fieldDec.isFirstField, 'line0loc', fieldDec.line0loc);
const sys = fmt.sys;
const fs40 = 40e6;
const cc = fmt.rf.colorUnderCarrier;
const W = 200;
// retained line l corresponds to samples near line0loc + l*meanlinelen
const mll = fieldDec.meanlinelen;
function corrPh(l, xus) {
  const c = fieldDec.line0loc + l * mll + xus * 40; // xus in usec -> samples at 40MHz
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = Math.round(c) + i;
    const th = 2 * Math.PI * cc * idx / fs40;
    const v = demod.demodBurst[idx];
    I += v * Math.cos(th);
    Q += v * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const act0 = sys.activeVideoUS[0], act1 = sys.activeVideoUS[1];
const xb = (sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2;
for (const l of [130, 131]) {
  const phB = corrPh(l, xb).ph;
  const row = [];
  for (let b = 0; b < 7; b++) {
    const xus = act0 + ((b + 0.5) / 7) * (act1 - act0);
    const { amp, ph } = corrPh(l, xus);
    let psi = ((phB - ph + 540) % 360) - 180;
    row.push(`${Math.round(psi)}(a${Math.round(amp / 1000)}k)`);
  }
  console.log('line', l, '40MHz demodBurst psi:', row.join(' '));
}

import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0, debugDemodHz: true });
const sys = fmt.sys;
const buf = synth.rf40Out;
const fs40 = 40e6;
const cc = fmt.rf.colorUnderCarrier;
const W = 240;
const H = sys.linePeriodUs;
const lineSamp40 = H * 40;
function corrPh(l, xus) {
  const c = l * lineSamp40 + xus * 40;
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = Math.round(c) + i;
    const th = 2 * Math.PI * cc * idx / fs40;
    I += buf[idx] * Math.cos(th);
    Q += buf[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const act0 = sys.activeVideoUS[0], act1 = sys.activeVideoUS[1];
const xb = (sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2;
for (const l of [176, 177, 178, 179]) {
  const phB = corrPh(l, xb).ph;
  const row = [];
  for (let b = 0; b < 7; b++) {
    const xus = act0 + ((b + 0.5) / 7) * (act1 - act0);
    const { amp, ph } = corrPh(l, xus);
    let psi = ((phB - ph + 540) % 360) - 180;
    row.push(`${Math.round(psi)}(a${Math.round(amp/1000)}k)`);
  }
  console.log('rf40 line', l, row.join(' '));
}

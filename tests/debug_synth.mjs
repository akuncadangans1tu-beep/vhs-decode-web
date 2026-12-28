import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0, debugDemodHz: true });
const sys = fmt.sys;
const buf = synth.lpOut;
const outFs = synth.outFs;
const cc = fmt.rf.colorUnderCarrier;
const W = 48;
const lineSamp = Math.round(sys.linePeriodUs * sys.outfreqMhz);
function corrPh(l, x) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = l * lineSamp + x + i;
    const th = 2 * Math.PI * cc * idx / outFs;
    I += buf[idx] * Math.cos(th);
    Q += buf[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const xb = Math.floor((sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2 * sys.outfreqMhz);
for (const l of [176,177,178,179,180,181,182,183]) {
  const phB = corrPh(l, xb).ph;
  const row = [];
  for (let b = 0; b < 7; b++) {
    const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
    const { amp, ph } = corrPh(l, x);
    let psi = ((phB - ph + 540) % 360) - 180;
    row.push(`${Math.round(psi)}(a${Math.round(amp/1000)}k)`);
  }
  console.log('synth line', l, row.join(' '));
}

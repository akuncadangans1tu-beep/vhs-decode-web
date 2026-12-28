import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const sys = fmt.sys;
const W = 24;
function corr(l, x) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = l * f.width + x + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const l = 130;
const xb = Math.floor((sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2 * sys.outfreqMhz);
const phB = corr(l, xb).ph;
for (let x = 150; x < 890; x += 24) {
  const { amp, ph } = corr(l, x);
  let psi = ((phB - ph + 540) % 360) - 180;
  console.log(x, 'amp', Math.round(amp), 'psi', Math.round(psi));
}

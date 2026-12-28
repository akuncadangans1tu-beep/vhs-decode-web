import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1, disableComb: true });
const f = fields[0];
const sys = fmt.sys;
const ba = [Math.ceil(sys.colorBurstUS[0] * sys.outfreqMhz), Math.floor(sys.colorBurstUS[1] * sys.outfreqMhz)];
const Nb = ba[1] - ba[0];
function corrExt(l, M) {
  let I = 0, Q = 0;
  for (let i = ba[0] - M; i < ba[1] + M; i++) {
    const idx = l * f.width + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  return 2 * Math.hypot(I, Q) / Nb;
}
for (const M of [0, 8, 16, 24, 40, 64]) {
  let s = 0;
  for (let l = 100; l < 160; l++) s += corrExt(l, M);
  console.log('M', M, 'burstAmp', Math.round(s / 60));
}
console.log('target (bar1/1.040): ~7714');

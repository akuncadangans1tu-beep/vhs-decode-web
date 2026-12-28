import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const W = 32;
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
for (const l of [130, 131, 132]) {
  console.log('line', l);
  let prev = null;
  for (let x = act0px + 40; x < act1px - 40; x += 48) {
    const { amp, ph } = corr(l, x);
    const phn = ((ph % 360) + 360) % 360;
    console.log(' x', x, 'amp', Math.round(amp), 'ph', Math.round(phn), prev !== null ? 'dph' + Math.round(phn - prev) : '');
    prev = phn;
  }
}

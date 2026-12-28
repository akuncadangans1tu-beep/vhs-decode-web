import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const sys = fmt.sys;
const ba = [Math.ceil(sys.colorBurstUS[0] * sys.outfreqMhz), Math.floor(sys.colorBurstUS[1] * sys.outfreqMhz)];
function corr(f, l, x0, len) {
  let I = 0, Q = 0;
  for (let i = 0; i < len; i++) {
    const idx = l * f.width + x0 + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  return 2 * Math.hypot(I, Q) / len;
}
for (const disableComb of [false, true]) {
  const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1, disableComb });
  const f = fields[0];
  const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
  const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
  const x1 = Math.floor(act0px + (1.5 / 7) * (act1px - act0px));
  let bSum = 0, barSum = 0, n = 0;
  for (let l = 100; l < 160; l++) { bSum += corr(f, l, ba[0], ba[1] - ba[0]); barSum += corr(f, l, x1 - 24, 48); n++; }
  console.log('disableComb', disableComb, 'burst', Math.round(bSum / n), 'bar1', Math.round(barSum / n), 'ratio', (barSum / bSum).toFixed(3), 'expect 1.040');
}

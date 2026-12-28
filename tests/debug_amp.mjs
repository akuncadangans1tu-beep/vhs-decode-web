import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const sys = fmt.sys;
function corr(l, x0, len) {
  let I = 0, Q = 0;
  for (let i = 0; i < len; i++) {
    const idx = l * f.width + x0 + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  return 2 * Math.hypot(I, Q) / len;
}
const ba = [Math.floor(sys.colorBurstUS[0] * sys.outfreqMhz), Math.ceil(sys.colorBurstUS[1] * sys.outfreqMhz)];
console.log('burstarea', ba, 'sys outfreq', sys.outfreqMhz, 'colorBurstUS', sys.colorBurstUS);
for (let l = 128; l < 136; l++) {
  console.log(l, 'burstAmp40', Math.round(corr(l, ba[0], ba[1] - ba[0])),
    'burstAmp52', Math.round(corr(l, ba[0] - 4, (ba[1] - ba[0]) + 12)),
    'bar1Amp', Math.round(corr(l, 400, 48)));
}

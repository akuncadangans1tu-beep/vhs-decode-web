import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const sys = fmt.sys;
const ba = [Math.ceil(sys.colorBurstUS[0] * sys.outfreqMhz), Math.floor(sys.colorBurstUS[1] * sys.outfreqMhz)];
const amps = [];
for (let l = 0; l < f.height; l++) {
  let I = 0, Q = 0;
  const len = ba[1] - ba[0];
  for (let i = 0; i < len; i++) {
    const idx = l * f.width + ba[0] + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  amps.push(2 * Math.hypot(I, Q) / len);
}
const sorted = [...amps].sort((a, b) => a - b);
console.log('ba', ba, 'median', Math.round(sorted[amps.length >> 1]), 'p90', Math.round(sorted[Math.floor(amps.length * 0.9)]));
console.log('amps[120..140]', amps.slice(120, 141).map((a) => Math.round(a)).join(','));
console.log('amps[30..50]', amps.slice(30, 51).map((a) => Math.round(a)).join(','));
const act = amps.slice(40, 280).sort((a, b) => a - b);
console.log('active median', Math.round(act[act.length >> 1]));

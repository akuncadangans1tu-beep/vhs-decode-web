import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const system = process.argv[2] || 'PAL';
const fmt = getFormat(system, 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 2, debugUV: true });
const f = fields[0];
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const line = Math.floor(f.height * 0.45);
console.log('delta', f.debugUV.delta, 'scale', f.debugUV.scale, 'palR', f.debugUV.palR, 'initPhi0', f.debugUV.initPhi0);
console.log('phiB[120..150]', Array.from(f.debugUV.phiB.slice(120, 151)).map(v => Math.round(v)).join(','));
console.log('phiU[120..150]', Array.from(f.debugUV.phiU.slice(120, 151)).map(v => Math.round(((v % 360) + 360) % 360)).join(','));
console.log('switch[120..150]', Array.from(f.debugUV.switch.slice(120, 151)).join(','));
const BARS = [
  [1, 1, 1], [1, 1, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1], [1, 0, 0], [0, 0, 1],
];
for (let b = 0; b < 7; b++) {
  const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
  const i = line * f.width + x;
  const [R, G, B] = BARS[b];
  const Y = (0.299 * R + 0.587 * G + 0.114 * B) * 100;
  let expU, expV;
  if (system === 'PAL') {
    expU = 0.492 * (B * 100 - Y); expV = 0.877 * (R * 100 - Y);
  } else {
    expU = (0.596 * R - 0.274 * G - 0.322 * B) * 100;
    expV = (0.211 * R - 0.523 * G + 0.312 * B) * 100;
  }
  console.log(`bar${b} Y=${Y.toFixed(1)} U got ${f.debugUV.U[i].toFixed(1)} exp ${expU.toFixed(1)} | V got ${f.debugUV.V[i].toFixed(1)} exp ${expV.toFixed(1)}`);
}
// averaged over a few lines around test line to reduce noise
for (let b = 0; b < 7; b++) {
  const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
  let su = 0, sv = 0, n = 0;
  for (let l = line - 6; l <= line + 6; l++) { const i = l * f.width + x; su += f.debugUV.U[i]; sv += f.debugUV.V[i]; n++; }
  console.log(`avg bar${b} U ${(su / n).toFixed(1)} V ${(sv / n).toFixed(1)}`);
}

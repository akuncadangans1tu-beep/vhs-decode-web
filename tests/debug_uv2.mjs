import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 2, debugUV: true });
const f = fields[0];
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const x = Math.floor(act0px + (1.5 / 7) * (act1px - act0px)); // bar1 (yellow) exp U=-43.6 V=+10
console.log('exp U -43.6 V +10.0; debug delta', f.debugUV.delta, 'initPhi0', f.debugUV.initPhi0, 'palR', f.debugUV.palR, 'scale', f.debugUV.scale);
console.log('line: U V (bar1 yellow)');
for (let l = 130; l < 151; l++) {
  const i = l * f.width + x;
  console.log(l, 'U', f.debugUV.U[i].toFixed(1), 'V', f.debugUV.V[i].toFixed(1), 'phiB', Math.round(f.debugUV.phiB[l]), 'phiU', Math.round(((f.debugUV.phiU[l] % 360) + 360) % 360), 'sw', f.debugUV.switch[l]);
}

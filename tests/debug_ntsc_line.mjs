import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.01 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1, debugUV: true });
const f = fields[0];
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const x3 = Math.floor(act0px + (3.5 / 7) * (act1px - act0px)); // green exp I=-27.4 Q=-52.3
const x4 = Math.floor(act0px + (4.5 / 7) * (act1px - act0px)); // magenta exp 27.4/52.3
for (let l = 110; l < 131; l++) {
  const i3 = l * f.width + x3, i4 = l * f.width + x4;
  console.log(l, 'green I', f.debugUV.U[i3].toFixed(1), 'Q', f.debugUV.V[i3].toFixed(1),
    '| magenta I', f.debugUV.U[i4].toFixed(1), 'Q', f.debugUV.V[i4].toFixed(1),
    '| phiB', Math.round(((f.debugUV.phiB[l] % 360) + 360) % 360));
}

import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1, debugUV: true });
const f = fields[0];
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const x = Math.floor(act0px + (1.5 / 7) * (act1px - act0px));
console.log('field lineoffset', f.field?.lineoffset, 'keys', Object.keys(f));
console.log('phaseSeq[124..140]:', f.phaseSequence.slice(124, 141).map(b => `${b.lineNumber}:${Math.round(b.phaseDeg)}`).join(' '));
const W = 48;
for (let l = 126; l < 146; l++) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = l * f.width + x + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  const amp = 2 * Math.hypot(I, Q) / W;
  const ph = Math.atan2(Q, I) * 180 / Math.PI;
  console.log(l, 'amp', Math.round(amp), 'phase', Math.round(((ph % 360) + 360) % 360), 'phiB(seq)', Math.round(((f.debugUV.phiB[l] % 360) + 360) % 360));
}

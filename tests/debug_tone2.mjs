import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const sys = fmt.sys;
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
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
console.log('act', act0px, act1px, 'fscMhz', sys.fscMhz, 'outfreq', sys.outfreqMhz, 'cc', fmt.rf.colorUnderCarrier);
const l = 130;
let prev = null;
for (let x = act0px + 30; x < act1px - 30; x += 40) {
  const { amp, ph } = corr(l, x);
  const phn = ((ph % 360) + 360) % 360;
  console.log('x', x, 'amp', Math.round(amp), 'ph', Math.round(phn), prev !== null ? 'dph' + Math.round(phn - prev) : '');
  prev = phn;
}
console.log('phiB seq line130-ish:', f.phaseSequence.filter(b => b.lineNumber >= 130 && b.lineNumber <= 134).map(b => `${b.lineNumber}:${Math.round(b.phaseDeg)}r${b.phaseRotation}`).join(' '));

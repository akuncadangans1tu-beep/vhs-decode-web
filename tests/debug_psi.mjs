import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const sys = fmt.sys;
const W = 32;
function corrPh(l, x) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = l * f.width + x + i;
    const th = (Math.PI / 2) * idx;
    I += f.chroma[idx] * Math.cos(th);
    Q += f.chroma[idx] * Math.sin(th);
  }
  return Math.atan2(Q, I) * 180 / Math.PI;
}
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const xb = Math.floor((sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2 * sys.outfreqMhz);
// expected psi (tone phase rel burst, sine-reference): from synth I/Q axes
const BARS = [[1,1,1],[1,1,0],[0,1,1],[0,1,0],[1,0,1],[1,0,0],[0,0,1]];
const expPsi = BARS.map(([R,G,B]) => {
  const I = (0.596*R - 0.274*G - 0.322*B) * 100;
  const Q = (0.211*R - 0.523*G + 0.312*B) * 100;
  const sinC = I*Math.cos(33*Math.PI/180) + Q*Math.cos(123*Math.PI/180);
  const cosC = I*Math.sin(33*Math.PI/180) + Q*Math.sin(123*Math.PI/180);
  const phi = Math.atan2(cosC, sinC) * 180/Math.PI;
  return ((phi - 180 + 540) % 360) - 180;
});
console.log('expected psi:', expPsi.map(v => Math.round(v)).join(','));
for (const l of [130, 131, 132, 133]) {
  const phB = corrPh(l, xb);
  const row = [];
  for (let b = 0; b < 7; b++) {
    const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
    const ph = corrPh(l, x);
    let psi = phB - ph; // phi_bar - phi_burst in sine-ref (corr ph = 90-phi)
    psi = ((psi + 540) % 360) - 180;
    row.push(Math.round(psi));
  }
  console.log('line', l, 'meas psi:', row.join(','));
}

import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';
const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 4, noise: 0.01 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 2, debugUV: true });
const sys = fmt.sys;
for (const fi of [0, 1]) {
  const f = fields[fi];
  console.log('field', fi, 'meta', f.meta);
  console.log(' seq phases 125..135:', f.phaseSequence.slice(125, 136).map(b => `${Math.round(b.phaseDeg)}r${b.phaseRotation}`).join(' '));
  console.log(' phiB[125..135]:', Array.from(f.debugUV.phiB.slice(125, 136)).map(v => Math.round(v)).join(','));
  const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
  const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
  const line = 130;
  const BARS = [[1,1,1],[1,1,0],[0,1,1],[0,1,0],[1,0,1],[1,0,0],[0,0,1]];
  for (let b = 0; b < 7; b++) {
    const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
    let su=0, sv=0, n=0;
    for (let l = line-3; l <= line+3; l++) { const i = l*f.width+x; su += f.debugUV.U[i]; sv += f.debugUV.V[i]; n++; }
    const [R,G,B] = BARS[b];
    const Y = (0.299*R+0.587*G+0.114*B)*100;
    console.log(`  bar${b} U ${(su/n).toFixed(1)} (exp ${(0.492*(B*100-Y)).toFixed(1)}) V ${(sv/n).toFixed(1)} (exp ${(0.877*(R*100-Y)).toFixed(1)})`);
  }
}

import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';
const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 4, noise: 0.01 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 4 });
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const BARS = [[255,255,255],[255,255,0],[0,255,255],[0,255,0],[255,0,255],[255,0,0],[0,0,255]];
for (const [fi, f] of fields.entries()) {
  const line = Math.floor(f.height * 0.45);
  const errs = [];
  for (let b = 0; b < 7; b++) {
    // median over 5x5 patch
    const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
    const samp = [0,1,2].map(c => {
      const vals = [];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) vals.push(f.rgb[((line+dy)*f.width+x+dx)*4+c]);
      return vals.sort((a,b)=>a-b)[12];
    });
    errs.push(Math.max(...samp.map((v,i)=>Math.abs(v-BARS[b][i]))));
  }
  console.log('field', fi, 'first', f.meta.isFirstField, 'bar maxerrs', errs.join(','));
}

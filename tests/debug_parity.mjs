import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0, debugDemodHz: true });
const H = fmt.sys.linePeriodUs;
const ls = synth.lineStartsOut;
// find first retainedIdx==0 entries (one per field)
const firsts = ls.filter(a => a.retainedIdx === 0);
console.log('retained0 lines (sample, frameLine):', firsts.map(a => `${a.s}@${a.frameLine}`).join(' '));
console.log('H samples at outFs:', H * synth.outFs / 1e6);
console.log('delta between retained0s in lines:', (firsts[1].s - firsts[0].s) / (H * synth.outFs / 1e6));
// warmup ends at sample 30*H*outFs/1e6:
const w = 30 * H * synth.outFs / 1e6;
console.log('field0 retained0 offset from warmup end (lines):', (firsts[0].s - w) / (H * synth.outFs / 1e6));
console.log('field1 retained0 offset from field0 retained0 + 312 lines (lines):', (firsts[1].s - firsts[0].s) / (H * synth.outFs / 1e6) - 312);

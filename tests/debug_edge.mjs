import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, 1300000));
const d05 = demod.demod05;
// print demod05 (in IRE) across hsync edges at two pulses: clean 523544, jittered 520985
const toIre = (hz) => (hz - fmt.sys.ire0) / fmt.sys.hzIre;
for (const base of [520985, 523544, 528660]) {
  console.log('pulse near', base);
  const vals = [];
  for (let i = base - 160; i < base + 200; i += 8) vals.push(Math.round(toIre(d05[i])));
  console.log(vals.join(','));
}
// check demod05 around block boundary grid: bs = -2048 + n*30720
for (let n = 16; n < 19; n++) {
  const bs = -2048 + n * 30720;
  console.log('block', n, 'start', bs, 'valid end', bs + 1024 + 30720);
}

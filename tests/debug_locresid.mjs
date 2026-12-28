import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';

for (const flatY of [false, true]) {
  const fmt = getFormat('NTSC', 'VHS');
  const synth = generateSyntheticRF(fmt, { fields: 2, noise: flatY ? 0 : 0.005, flatY });
  const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
  const fieldDec = new FieldDecoder(fmt, rfd, {});
  const segLen = Math.round((fieldDec.outlinecount + 90) * fieldDec.inlinelen);
  const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, segLen));
  const res = fieldDec.process(demod);
  const locs = fieldDec.linelocs;
  const nom = fmt.sys.linePeriodUs * 40;
  // fit grid offset over lines 40..200 (excluding vblank region handled by locs anyway)
  let sum = 0, n = 0;
  for (let l = 40; l < 200; l++) { sum += locs[l] - l * nom; n++; }
  const off = sum / n;
  const resid = [];
  for (let l = 120; l < 140; l++) resid.push(Math.round((locs[l] - l * nom - off) * 10) / 10);
  console.log('flatY', flatY, 'resid[120..139]:', resid.join(','));
}

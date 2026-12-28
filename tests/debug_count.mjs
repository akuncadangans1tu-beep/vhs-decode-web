import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';
for (const nf of [2, 3, 4]) {
  const fmt = getFormat('PAL', 'VHS');
  const synth = generateSyntheticRF(fmt, { fields: nf, noise: 0.005 });
  const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 60 });
  console.log('generated', nf, 'decoded', fields.length, fields.map(f => `#${f.meta.index} first=${f.meta.isFirstField} off=${Math.round(f.meta.sampleOffset/1e6)}M conf=${f.meta.syncConfidence?.toFixed(0)}`).join(' | '));
}

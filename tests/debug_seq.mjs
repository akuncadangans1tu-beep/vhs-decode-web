import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
const f = fields[0];
const seq = f.phaseSequence;
console.log('seq len', seq.length, 'first lineNumbers', seq.slice(0, 3).map(b => b.lineNumber));
const amps = seq.map(b => b.amplitude);
console.log('amp min/max/median', Math.min(...amps), Math.max(...amps), amps.slice().sort((a, b) => a - b)[amps.length >> 1]);
for (let i = 120; i < 148 && i < seq.length; i++) {
  const b = seq[i];
  console.log(i, 'ln', b.lineNumber, 'amp', Math.round(b.amplitude), 'phase', Math.round(b.phaseDeg), 'rot', b.phaseRotation);
}

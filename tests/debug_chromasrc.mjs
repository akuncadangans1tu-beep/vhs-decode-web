import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { sosfiltfilt } from '../src/filters.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.002 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const N = 600000;
const raw = synth.samples.subarray(0, N);
// path A: raw RF bandpass (upstream color_under path)
const pathA = sosfiltfilt(rfd.Filters.FVideoBurst, Float64Array.from(raw));
// path B: demodulated then bandpass
const demod = rfd.demodRange(synth.samples, 0, N);
const pathB = sosfiltfilt(rfd.Filters.FVideoBurst, Float64Array.from(demod.demod));

function toneAmp(x, freqHz, fs, start, len) {
  let I = 0, Q = 0;
  for (let i = 0; i < len; i++) {
    const a = 2 * Math.PI * freqHz * (start + i) / fs;
    I += x[start + i] * Math.cos(a);
    Q += x[start + i] * Math.sin(a);
  }
  return { amp: 2 * Math.hypot(I, Q) / len, phase: Math.atan2(Q, I) };
}
const cc = fmt.rf.colorUnderCarrier;
console.log('cc', cc);
// burst windows: lines are 2560 samples; burst starts ~5.6us*40=224 samples into line, len ~2.25us*40=90
for (const [name, x] of [['raw', pathA], ['demod', pathB]]) {
  const amps = [];
  for (let l = 5; l < 25; l++) {
    const s = l * 2560 + 224;
    const t = toneAmp(x, cc, 40e6, s, 90);
    amps.push(t);
  }
  console.log(name, 'burst amps', amps.map(a => Math.round(a.amp)).join(','));
  console.log(name, 'phases deg', amps.map(a => Math.round(a.phase * 180 / Math.PI)).join(','));
}

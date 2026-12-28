import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';
import { ChromaDecoder, getBurstArea, filterChromaFft, combCPal, chromaAutomaticGain, burstDeemphasis } from '../src/chroma.js';

const system = process.argv[2] || 'PAL';
const fmt = getFormat(system, 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, 1150000));
const fd = new FieldDecoder(fmt, rfd, {});
const res = fd.process(demod);
console.log('lock', res, 'lineoffset', fd.lineoffset, 'isFirst', fd.isFirstField);
const rms = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / a.length); };
console.log('demod rms', rms(demod.demod), 'demodBurst rms', rms(demod.demodBurst));
const chromaDown = fd.downscaleChannel(demod.demodBurst, 0);
console.log('chromaDown rms', rms(chromaDown), 'max', Math.max(...chromaDown.subarray(0, 100000)));
const burstarea = getBurstArea(fmt.sys, (x) => fd.usectooutpx(x));
console.log('burstarea', burstarea, 'outlinelen', fd.outlinelen);
const cd = new ChromaDecoder(fmt, rfd, fd, {});
cd.trackPhase = 0;
const lo = fd.lineoffset + 1;
// sample a few burst measurements manually
for (let l = 40; l < 46; l++) {
  const b = cd._measureBurst(chromaDown, lo + l, lo, fd.outlinelen, burstarea, 0);
  console.log('line', l, b && { amp: b.amplitude, phase: b.phaseDeg, rot: b.phaseRotation });
}
const { phaseSequence, burstDetectedLine } = cd.decodePhaseRotation(chromaDown, lo, fd.outlinecount, fd.outlinelen, burstarea);
console.log('seq len', phaseSequence.length, 'killer', burstDetectedLine);
console.log('first bursts', phaseSequence.slice(20, 26).map(b => ({ ln: b.lineNumber, amp: Math.round(b.amplitude), ph: Math.round(b.phaseDeg), rot: b.phaseRotation })));
let chroma = chromaDown;
if (system === 'NTSC') chroma = burstDeemphasis(chroma, lo, fd.outlinecount, fd.outlinelen, burstarea);
const uphet = new Float32Array(fd.outlinecount * fd.outlinelen);
for (const b of phaseSequence) {
  if (b.lineNumber < lo) continue;
  const ls = (b.lineNumber - lo) * fd.outlinelen, le = ls + fd.outlinelen;
  const het = rfd.chromaHeterodyne[b.phaseRotation];
  for (let i = ls; i < le; i++) uphet[i] = chroma[i] * het[i];
}
console.log('uphet rms', rms(uphet));
const filt = filterChromaFft(uphet, fmt.sys.fscMhz * 1e6, fmt.rf.colorUnderCarrier, 1.3e6, 80, 2);
console.log('filtered rms', rms(filt));
const comb = system === 'NTSC' ? filt : combCPal(filt, fd.outlinelen);
console.log('comb rms', rms(comb));
const syncTipLen = Math.floor(fd.usectooutpx(fmt.sys.hsyncPulseUS));
const { chroma: gained, meanRms } = chromaAutomaticGain(comb, fmt.sys.burstAbsRef, phaseSequence, burstDetectedLine, syncTipLen, lo, fd.outlinelen);
console.log('gained rms', rms(gained), 'meanRms(burst amp)', meanRms, 'burstAbsRef', fmt.sys.burstAbsRef);

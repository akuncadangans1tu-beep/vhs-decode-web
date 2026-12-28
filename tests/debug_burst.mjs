import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';
import { ChromaDecoder, getBurstArea } from '../src/chroma.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, 1300000));
const fd = new FieldDecoder(fmt, rfd, {});
const res = fd.process(demod);
console.log('lock', res, 'lineoffset', fd.lineoffset, 'first', fd.isFirstField, 'line0loc', fd.line0loc);
// linelocs jitter
const ll = fd.linelocs;
let jmax = 0, jsum = 0;
for (let i = 1; i < ll.length - 1; i++) {
  const d = Math.abs(ll[i + 1] - 2 * ll[i] + ll[i - 1]);
  jmax = Math.max(jmax, d); jsum += d;
}
console.log('lineloc 2nddiff max/mean', jmax, jsum / ll.length);
const chromaDown = fd.downscaleChannel(demod.demodBurst, 0);
const ba = getBurstArea(fmt.sys, (x) => fd.usectooutpx(x));
const sb = fd.downscaleChannel(demod.demod, 0);
console.log('burstarea', ba);
// under-domain burst correlation at cc
const cc = fmt.rf.colorUnderCarrier, outFs = fmt.sys.outfreqMhz * 1e6;
for (let l = 100; l < 116; l++) {
  const base = l * fd.outlinelen + ba[0];
  let I = 0, Q = 0;
  for (let i = 0; i < ba[1] - ba[0]; i++) {
    const idx = base + i;
    const a = 2 * Math.PI * cc * idx / outFs;
    I += chromaDown[idx] * Math.cos(a);
    Q += chromaDown[idx] * Math.sin(a);
  }
  const amp = 2 * Math.hypot(I, Q) / (ba[1] - ba[0]);
  const ph = Math.atan2(Q, I) * 180 / Math.PI;
  console.log(`line ${l} underBurst amp ${Math.round(amp)} phase ${Math.round(ph)}`);
}
const cd = new ChromaDecoder(fmt, rfd, fd, {});
const lo = fd.lineoffset + 1;
const out = cd.decodePhaseRotation(chromaDown, lo, fd.outlinecount, fd.outlinelen, ba);
console.log('trackPhase after', cd.trackPhase, 'killer', out.burstDetectedLine);
for (const b of out.phaseSequence.slice(100, 116)) {
  console.log(`seq ln ${b.lineNumber} rot ${b.phaseRotation} amp ${Math.round(b.amplitude)} phase ${Math.round(b.phaseDeg)}`);
}

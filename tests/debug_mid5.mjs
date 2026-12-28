import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0, flatY: true });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const fieldDec = new FieldDecoder(fmt, rfd, {});
const segLen = Math.round((fieldDec.outlinecount + 90) * fieldDec.inlinelen);
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, segLen));
const res = fieldDec.process(demod);
const sys = fmt.sys;
const cc = fmt.rf.colorUnderCarrier;
const fs40 = 40e6;
const W = 160;
const H = sys.linePeriodUs;
function corrPh(buf, center) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = Math.round(center) + i;
    const th = 2 * Math.PI * cc * idx / fs40;
    I += buf[idx] * Math.cos(th);
    Q += buf[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const xb = (sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2;
for (const l of [130, 131]) {
  const k = l + fieldDec.lineoffset + 1;
  const loc0 = fieldDec.linelocs[k], loc1 = fieldDec.linelocs[k + 1];
  const pos = (xus) => loc0 + (xus / H) * (loc1 - loc0);
  const phB = corrPh(demod.demodBurst, pos(xb)).ph;
  console.log('line', l, 'loc0', Math.round(loc0));
  let prev = null;
  for (let xus = 12; xus < 60; xus += 3) {
    const { amp, ph } = corrPh(demod.demodBurst, pos(xus));
    const psi = Math.round(((phB - ph + 540) % 360) - 180);
    console.log(' xus', xus, 'psi', psi, 'amp', Math.round(amp / 1000) + 'k', prev !== null && Math.abs(psi - prev) > 40 ? ' <-- jump' : '');
    prev = psi;
  }
}

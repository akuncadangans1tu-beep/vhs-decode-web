import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { VHSRFDecode } from '../src/demod.js';
import { FieldDecoder } from '../src/field.js';

const fmt = getFormat('NTSC', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0, flatY: true });
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const fieldDec = new FieldDecoder(fmt, rfd, {});
const inlinelen = fieldDec.inlinelen;
const segLines = fieldDec.outlinecount + 90;
const segLen = Math.round(segLines * inlinelen);
const demod = rfd.demodRange(synth.samples, 0, Math.min(synth.samples.length, segLen));
const res = fieldDec.process(demod);
console.log('lock', res.valid, 'lineoffset', fieldDec.lineoffset, 'isFirst', fieldDec.isFirstField);
const chromaDown = fieldDec.downscaleChannel(demod.demodBurst, 0);
const sys = fmt.sys;
const outFs = sys.outfreqMhz * 1e6;
const cc = fmt.rf.colorUnderCarrier;
const W = 64;
function corrPh(buf, width, l, x, freq) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = l * width + x + i;
    const th = 2 * Math.PI * freq * idx / outFs;
    I += buf[idx] * Math.cos(th);
    Q += buf[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const xb = Math.floor((sys.colorBurstUS[0] + sys.colorBurstUS[1]) / 2 * sys.outfreqMhz);
const expPsi = [78, 169, 52, 95, -85, -128, -11];
console.log('expected psi (fsc domain):', expPsi.join(','));
for (const l of [128,129,130,131,132,133,134,135]) {
  const phB = corrPh(chromaDown, fieldDec.outlinelen, l, xb, cc).ph;
  const row = [];
  for (let b = 0; b < 7; b++) {
    const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
    const { amp, ph } = corrPh(chromaDown, fieldDec.outlinelen, l, x, cc);
    let psi = ((phB - ph + 540) % 360) - 180;
    row.push(`${Math.round(psi)}(a${Math.round(amp)})`);
  }
  console.log('line', l, 'color-under psi:', row.join(' '));
}

import { getFormat } from '../src/formats.js';
import { VHSRFDecode } from '../src/demod.js';

const fmt = getFormat('NTSC', 'VHS');
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const cc = fmt.rf.colorUnderCarrier;
const fs = 40e6;
const N = 600000;
const rf = new Float32Array(N);
let phase = 0;
for (let i = 0; i < N; i++) {
  const f = 3.5e6 + 300e3 * Math.sin(2 * Math.PI * cc * i / fs);
  rf[i] = Math.sin(phase);
  phase += 2 * Math.PI * f / fs;
  if (phase > Math.PI) phase -= 2 * Math.PI;
  else if (phase < -Math.PI) phase += 2 * Math.PI;
}
const t0 = Date.now();
const demod = rfd.demodRange(rf, 0, N);
console.log('demodRange ms', Date.now() - t0);
const W = 160;
function corrPh(buf, center) {
  let I = 0, Q = 0;
  for (let i = -W / 2; i < W / 2; i++) {
    const idx = Math.round(center) + i;
    const th = 2 * Math.PI * cc * idx / fs;
    I += buf[idx] * Math.cos(th);
    Q += buf[idx] * Math.sin(th);
  }
  return { amp: 2 * Math.hypot(I, Q) / W, ph: Math.atan2(Q, I) * 180 / Math.PI };
}
for (let c = 50000; c < 550000; c += 2542) {
  const { amp, ph } = corrPh(demod.demodBurst, c);
  console.log(c, 'amp', Math.round(amp), 'ph', Math.round(((ph % 360) + 360) % 360));
}

import { fft, rfft, irfft } from '../src/fft.js';
import { butterSOS, filtfftSOS, fmDeemphasisB, filtfft } from '../src/filters.js';
import { VHSRFDecode } from '../src/demod.js';
import { getFormat } from '../src/formats.js';

// FFT roundtrip
{
  const n = 1024, re = new Float64Array(n), im = new Float64Array(n), orig = new Float64Array(n);
  for (let i = 0; i < n; i++) orig[i] = Math.sin(i * 0.3) + 0.5 * Math.cos(i * 1.7);
  re.set(orig);
  fft(re, im, false); fft(re, im, true);
  let err = 0; for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(re[i] - orig[i]));
  console.log('fft roundtrip err', err);
  const h = rfft(orig, n); const back = irfft(h.re, h.im, n);
  err = 0; for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(back[i] - orig[i]));
  console.log('rfft roundtrip err', err);
}
// butter checks
function magAt(sos, fNorm) {
  const r = filtfftSOS(sos, 32768, true);
  const k = Math.floor(fNorm * 16384);
  return Math.hypot(r.re[k], r.im[k]);
}
const fs = 40e6, nyq = 20e6;
{
  const lp = butterSOS(6, 3.4e6 / nyq, 'lowpass', fs);
  console.log('LP6 sections', lp.length, 'DC', magAt(lp, 0), '3.4M', magAt(lp, 3.4e6 / nyq), '10M', magAt(lp, 0.5));
  const hp = butterSOS(12, 1.32e6 / nyq, 'highpass', fs);
  console.log('HP12 sections', hp.length, 'DC', magAt(hp, 0), '1.32M', magAt(hp, 1.32e6 / nyq), '5M', magAt(hp, 0.25));
  const bp = butterSOS(1, [4.2e6 / nyq, 5.6e6 / nyq], 'bandpass', fs);
  console.log('BP1', bp, 'center', magAt(bp, Math.sqrt(4.2 * 5.6) / 20), 'DC', magAt(bp, 0));
  const lp20 = butterSOS(20, 5.91e6 / nyq, 'lowpass', fs);
  console.log('LP20 DC', magAt(lp20, 0), '5M', magAt(lp20, 0.25), '12M', magAt(lp20, 0.6));
}
{
  const fmt = getFormat('PAL', 'VHS');
  const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
  const F = rfd.Filters;
  const mx = (a) => { let m = 0; for (const v of a) m = Math.max(m, Math.abs(v)); return m; };
  console.log('RFVideo max', mx(F.RFVideo), 'DC', F.RFVideo[0], '4MHz bin', F.RFVideo[Math.floor(32768 * 4 / 40)]);
  console.log('FVideo mag max', Math.hypot(mx(F.FVideo.re), mx(F.FVideo.im)));
  let m = 0; for (let k = 0; k < F.FVideo.re.length; k++) m = Math.max(m, Math.hypot(F.FVideo.re[k], F.FVideo.im[k]));
  console.log('FVideo |H| max', m, 'DC', Math.hypot(F.FVideo.re[0], F.FVideo.im[0]));
  m = 0; for (let k = 0; k < F.FVideo05.re.length; k++) m = Math.max(m, Math.hypot(F.FVideo05.re[k], F.FVideo05.im[k]));
  console.log('FVideo05 |H| max', m, 'DC', Math.hypot(F.FVideo05.re[0], F.FVideo05.im[0]));
  console.log('FVideoBurstF max', mx(F.FVideoBurstF));
}

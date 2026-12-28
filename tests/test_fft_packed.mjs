// Equivalence test: packed real FFT (fftReal/irfft) vs the plain full-FFT
// reference formulas, across sizes incl. zero-padding. Errors must stay at
// machine precision. Run: node tests/test_fft_packed.mjs
import { fft, fftReal, rfft, irfft } from '../src/fft.js';
function refFftReal(data, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(data.subarray(0, Math.min(n, data.length)));
  fft(re, im, false);
  return { re, im };
}
function refIrfft(halfRe, halfIm, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  const h = n / 2 + 1;
  re.set(halfRe.subarray(0, h)); im.set(halfIm.subarray(0, h));
  for (let k = 1; k < n / 2; k++) { re[n-k] = halfRe[k]; im[n-k] = -halfIm[k]; }
  fft(re, im, true);
  return re;
}
let fails = 0;
for (const n of [2,4,8,16,64,256,1024,4096,32768]) {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sin(i*0.37) * Math.cos(i*0.011) + ((i*2654435761)%997)/997 - 0.5;
  const a = fftReal(x), b = refFftReal(x, n);
  let mx = 0, scale = 0;
  for (let i = 0; i < n; i++) { mx = Math.max(mx, Math.abs(a.re[i]-b.re[i]), Math.abs(a.im[i]-b.im[i])); scale = Math.max(scale, Math.abs(b.re[i])); }
  const h = rfft(x);
  const c = irfft(h.re, h.im, n), d = refIrfft(h.re, h.im, n);
  let mx2 = 0; for (let i = 0; i < n; i++) mx2 = Math.max(mx2, Math.abs(c[i]-d[i]), Math.abs(c[i]-x[i]));
  const ok = mx < 1e-9*scale + 1e-12 && mx2 < 1e-9;
  console.log(`n=${n} fftErr=${mx.toExponential(2)} rel=${(mx/scale).toExponential(2)} irfftErr=${mx2.toExponential(2)} ${ok?'OK':'FAIL'}`);
  if (!ok) fails++;
}
// zero-padded: data shorter than n
{
  const x = new Float64Array([1,2,3]);
  const a = fftReal(x, 16), b = refFftReal(x, 16);
  let mx = 0; for (let i=0;i<16;i++) mx = Math.max(mx, Math.abs(a.re[i]-b.re[i]), Math.abs(a.im[i]-b.im[i]));
  console.log('zero-pad err', mx.toExponential(2), mx<1e-12?'OK':'FAIL'); if (mx>=1e-12) fails++;
}
console.log(fails? `FAIL ${fails}` : 'PASS packed fft');
process.exit(fails?1:0);

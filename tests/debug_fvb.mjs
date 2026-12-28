import { getFormat } from '../src/formats.js';
import { VHSRFDecode } from '../src/demod.js';
import { butterSOS, sosFreqz } from '../src/filters.js';
const fmt = getFormat('PAL', 'VHS');
const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
const F = rfd.Filters;
const binHz = 40e6 / 32768;
for (const f of [100e3, 300e3, 627e3, 1e6, 1.3e6, 2e6, 4e6]) {
  const k = Math.round(f / binHz);
  console.log(f, 'FVB', F.FVideoBurstF[k], 'RFVideo', F.RFVideo[k]);
}
console.log('ccBand2 sections', JSON.stringify(F.FVideoBurst));
const sos = F.FVideoBurst;
const r = sosFreqz(sos, 32768, true);
for (const f of [100e3, 627e3, 1e6]) {
  const k = Math.round(f / binHz);
  console.log('sosfreqz', f, Math.hypot(r.re[k], r.im[k]));
}

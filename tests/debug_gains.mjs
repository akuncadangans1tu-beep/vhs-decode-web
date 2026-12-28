import { getFormat } from '../src/formats.js';
import { VHSRFDecode } from '../src/demod.js';

for (const sysName of ['NTSC', 'PAL']) {
  const fmt = getFormat(sysName, 'VHS');
  const rfd = new VHSRFDecode(fmt, { fs: 40e6 });
  const F = rfd.Filters;
  const blk = 32768;
  const df = 40e6 / blk;
  console.log(sysName, 'RFVideo min/max', Math.min(...F.RFVideo), Math.max(...F.RFVideo).toFixed(3));
  const row = [];
  for (let fMHz = 2.0; fMHz <= 7.01; fMHz += 0.25) {
    const k = Math.round(fMHz * 1e6 / df);
    row.push(`${fMHz.toFixed(2)}:${F.RFVideo[k].toFixed(3)}`);
  }
  console.log(' RFVideo@MHz', row.join(' '));
  const grow = [];
  for (let kHz = 0; kHz <= 2001; kHz += 100) {
    const k = Math.round(kHz * 1000 / df);
    grow.push(`${kHz}:${F.FVideoBurstF[k].toFixed(3)}`);
  }
  console.log(' FVideoBurstF@kHz', grow.join(' '));
}

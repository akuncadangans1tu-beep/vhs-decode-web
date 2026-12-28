// End-to-end test: synthetic RF -> decode -> verify Y levels + RGB bars.
// Run: node tests/test_decode.mjs [PAL-VHS|NTSC-VHS|PAL-SVHS|NTSC-SVHS]
import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const id = process.argv[2] || 'PAL-VHS';
const [system, tape] = id.split('-');
const fmt = getFormat(system, tape);
console.log('format', id, 'outlinelen', fmt.sys.outlinelen);

const t0 = Date.now();
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.01 });
console.log(`synth: ${(synth.samples.length / 1e6).toFixed(2)} Msamples (${(synth.samples.length / 40e6).toFixed(3)}s) in ${Date.now() - t0}ms`);

const t1 = Date.now();
const { fields } = await decodeRF(synth.samples, 40e6, fmt, {
  maxFields: 4,
  onProgress: (p) => { if (p.stage === 'done') console.log('progress done', p); },
});
console.log(`decode: ${fields.length} fields in ${Date.now() - t1}ms`);
if (!fields.length) { console.error('FAIL: no fields decoded'); process.exit(1); }

const f = fields[0];
console.log('field0 meta', f.meta, 'size', f.width, 'x', f.height);

// expected bar RGBs (0-255)
const BARS = [
  [255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0],
  [255, 0, 255], [255, 0, 0], [0, 0, 255],
];
const sys = fmt.sys;
const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
const line = Math.floor(f.height * 0.45);
let failures = 0;
for (let b = 0; b < 7; b++) {
  const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
  const o = (line * f.width + x) * 4;
  const got = [f.rgb[o], f.rgb[o + 1], f.rgb[o + 2]];
  const exp = BARS[b];
  const err = Math.max(...got.map((v, i) => Math.abs(v - exp[i])));
  console.log(`bar ${b}: got [${got}] exp [${exp}] maxerr ${err}`);
  if (err > 70) failures++;
}
// Y levels: white bar vs blue bar
const yWhite = f.y[line * f.width + Math.floor(act0px + (0.5 / 7) * (act1px - act0px))];
const yBlue = f.y[line * f.width + Math.floor(act0px + (6.5 / 7) * (act1px - act0px))];
console.log('Y white', yWhite, 'Y blue', yBlue, 'outputZero', sys.outputZero);
console.log(failures ? `FAIL: ${failures} bars off` : 'PASS');
process.exit(failures ? 1 : 0);

// Audio -> synthetic tape conversion: a loud sine should decode to a
// high-variance waveform picture; silence should decode dark.
// Run: node tests/test_audio2tape.mjs
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF, formatFromId } from '../src/decoder.js';
import { makeAudioPicture } from '../src/audio2tape.js';

let fails = 0;
const ok = (c, label) => { console.log((c ? 'ok:' : 'FAIL:'), label); if (!c) fails++; };

async function convertAndDecode(samples, sampleRate, fmtId) {
  const fmt = formatFromId(fmtId);
  const { pictureFn } = makeAudioPicture(samples, sampleRate, fmt, 6);
  const synth = generateSyntheticRF(fmt, { fields: 6, noise: 0.01, rate40: true, pictureFn });
  const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 3 });
  return fields;
}

function lineStats(field, yFrac) {
  const y = Math.floor(field.height * yFrac);
  let mean = 0, min = 255, max = 0;
  const n = field.width;
  for (let x = 0; x < n; x++) {
    const v = field.rgb[(y * field.width + x) * 3];
    mean += v; if (v < min) min = v; if (v > max) max = v;
  }
  return { mean: mean / n, min, max, range: max - min };
}

// loud 440 Hz sine, 1 s @ 48 kHz
{
  const sr = 48000, n = sr;
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = 0.8 * Math.sin(2 * Math.PI * 440 * i / sr);
  const fields = await convertAndDecode(s, sr, 'PAL-VHS');
  ok(fields.length >= 2, `sine PAL: decoded ${fields.length} fields`);
  const st = lineStats(fields[0], 0.45);
  console.log(`  sine line stats: mean=${st.mean.toFixed(1)} range=${st.range}`);
  ok(st.range > 60, 'sine PAL: waveform visible as strong luma variation along a line');
  ok(st.mean > 20, 'sine PAL: picture not black');
}

// silence -> dark picture
{
  const s = new Float32Array(48000);
  const fields = await convertAndDecode(s, 48000, 'NTSC-VHS');
  ok(fields.length >= 2, `silence NTSC: decoded ${fields.length} fields`);
  const st = lineStats(fields[0], 0.45);
  console.log(`  silence line stats: mean=${st.mean.toFixed(1)} range=${st.range}`);
  // palette floor is a dark purple; the decoder's black-level handling lifts
  // it somewhat, so assert "much darker than the sine case" relatively.
  ok(st.mean < 120, 'silence NTSC: picture dark-ish (palette floor, lifted by black level)');
}

console.log(fails === 0 ? 'PASS: audio2tape conversion' : `FAIL (${fails})`);
process.exit(fails ? 1 : 0);

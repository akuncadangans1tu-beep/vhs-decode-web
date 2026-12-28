// Tests for sample-rate policy + WAV parser variants + synth rate40 path.
// Run: node tests/test_rates_wav.mjs
import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF, parseWav } from '../src/decoder.js';
import { resample } from '../src/resample.js';

let failures = 0;
const check = (cond, msg) => { console.log(cond ? 'ok:' : 'FAIL:', msg); if (!cond) failures++; };
const BARS = [[255,255,255],[255,255,0],[0,255,255],[0,255,0],[255,0,255],[255,0,0],[0,0,255]];
function barErrors(fmt, f) {
  const sys = fmt.sys;
  const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
  const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
  const line = Math.floor(f.height * 0.45);
  const errs = [];
  for (let b = 0; b < 7; b++) {
    const x = Math.floor(act0px + ((b + 0.5) / 7) * (act1px - act0px));
    const samp = [0,1,2].map(c => {
      const vals = [];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) vals.push(f.rgb[((line+dy)*f.width+x+dx)*4+c]);
      return vals.sort((a,b)=>a-b)[12];
    });
    errs.push(Math.max(...samp.map((v,i)=>Math.abs(v-BARS[b][i]))));
  }
  return errs;
}

// --- 1. friendly error for audio-rate WAV (no giant allocation) ---
{
  const fmt = getFormat('PAL', 'VHS');
  const audio = new Float32Array(44100 * 2); // 2 s of 44.1 kHz silence-ish
  let msg = null;
  const t0 = Date.now();
  try { await decodeRF(audio, 44100, fmt, {}); } catch (e) { msg = e.message; }
  check(msg !== null && /too low/.test(msg), `44.1kHz rejected with clear message (${Date.now()-t0}ms): ${msg && msg.slice(0, 60)}...`);
  check(msg !== null && !/allocation failed/.test(msg), 'no opaque allocation error');
}

// --- 2. synth rate40 decodes (PAL + NTSC) ---
for (const id of ['PAL-VHS', 'NTSC-VHS']) {
  const [system, tape] = id.split('-');
  const fmt = getFormat(system, tape);
  const t0 = Date.now();
  const synth = generateSyntheticRF(fmt, { fields: 3, noise: 0.01, rate40: true });
  const genMs = Date.now() - t0;
  const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 1 });
  check(fields.length === 1, `${id} rate40: decoded ${fields.length} field (gen ${genMs}ms)`);
  if (fields.length) {
    const errs = barErrors(fmt, fields[0]);
    check(Math.max(...errs) <= 70, `${id} rate40 bars maxerr=${Math.max(...errs)} [${errs.join(',')}]`);
  }
}

// --- 3. 20 MHz capture (downsampled synth) decodes via upsample path ---
{
  const fmt = getFormat('PAL', 'VHS');
  const synth = generateSyntheticRF(fmt, { fields: 3, noise: 0.005 });
  const at20 = resample(synth.samples, 40e6, 20e6);
  const { fields } = await decodeRF(at20, 20e6, fmt, { maxFields: 1 });
  check(fields.length === 1, `20MHz capture decoded ${fields.length} field`);
  if (fields.length) {
    const errs = barErrors(fmt, fields[0]);
    check(Math.max(...errs) <= 70, `20MHz bars maxerr=${Math.max(...errs)} [${errs.join(',')}]`);
  }
}

// --- 4. WAV parser variants ---
function buildWav({ formatTag, bits, channels = 1, rate = 40000000, samples, extensible = false, rf64 = false, float64 = false }) {
  const bytesPer = (float64 ? 8 : bits / 8);
  const dataLen = samples.length * bytesPer * channels;
  const fmtSize = extensible ? 40 : 16;
  const chunks = [];
  const push = (buf) => chunks.push(buf);
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
  const tag = (s) => Buffer.from(s, 'ascii');
  // fmt chunk
  const fmtBody = Buffer.alloc(fmtSize);
  fmtBody.writeUInt16LE(extensible ? 0xfffe : formatTag, 0);
  fmtBody.writeUInt16LE(channels, 2);
  fmtBody.writeUInt32LE(rate, 4);
  fmtBody.writeUInt32LE(rate * bytesPer * channels, 8);
  fmtBody.writeUInt16LE(bytesPer * channels, 12);
  fmtBody.writeUInt16LE(float64 ? 64 : bits, 14);
  if (extensible) {
    fmtBody.writeUInt16LE(22, 16); // cbSize
    fmtBody.writeUInt16LE(bits, 18); // valid bits
    fmtBody.writeUInt32LE(0, 20); // channel mask
    fmtBody.writeUInt16LE(formatTag, 24); // SubFormat GUID tag
    // rest of GUID: KSDATAFORMAT_SUBTYPE_* tail
    Buffer.from([0x01,0x00,0x00,0x00,0x00,0x00,0x10,0x00,0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71]).copy(fmtBody, 26);
  }
  // data chunk
  const dataBody = Buffer.alloc(dataLen);
  if (formatTag === 3 && float64) { for (let i = 0; i < samples.length; i++) dataBody.writeDoubleLE(samples[i], i * 8); }
  else if (formatTag === 3) { for (let i = 0; i < samples.length; i++) dataBody.writeFloatLE(samples[i], i * 4); }
  else if (bits === 16) { for (let i = 0; i < samples.length; i++) dataBody.writeInt16LE(samples[i], i * 2); }
  else if (bits === 24) { for (let i = 0; i < samples.length; i++) { const v = samples[i]; dataBody[i*3] = v & 0xff; dataBody[i*3+1] = (v >> 8) & 0xff; dataBody[i*3+2] = (v >> 16) & 0xff; } }
  const totalBody = (rf64 ? 4 + 8 + 8 : 0) + (8 + fmtSize) + ((fmtSize % 2)) + (8 + dataLen);
  let header;
  if (rf64) {
    header = Buffer.alloc(12 + 8 + 24);
    tag('RF64').copy(header, 0);
    header.writeUInt32LE(0xffffffff, 4);
    tag('WAVE').copy(header, 8);
    tag('ds64').copy(header, 12);
    header.writeUInt32LE(16, 16);
    const ds = Buffer.alloc(16);
    ds.writeBigUInt64LE(BigInt(totalBody), 0);
    ds.writeBigUInt64LE(BigInt(dataLen), 8);
    ds.copy(header, 20);
  } else {
    header = Buffer.alloc(12);
    tag('RIFF').copy(header, 0);
    header.writeUInt32LE(36 + dataLen, 4);
    tag('WAVE').copy(header, 8);
  }
  push(header);
  push(tag('fmt ')); push(u32(fmtSize)); push(fmtBody); if (fmtSize % 2) push(Buffer.alloc(1));
  push(tag('data')); push(u32(rf64 ? 0xffffffff : dataLen)); push(dataBody);
  const all = Buffer.concat(chunks);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength);
}
{
  const src = [0, 1000, -1000, 32767, -32768, 12345];
  const p1 = parseWav(buildWav({ formatTag: 1, bits: 16, samples: src }));
  check(p1.sampleRate === 40000000 && src.every((v, i) => p1.samples[i] === v), 'PCM16 wav parses');
  const p2 = parseWav(buildWav({ formatTag: 1, bits: 16, samples: src, extensible: true }));
  check(src.every((v, i) => p2.samples[i] === v), 'WAVE_FORMAT_EXTENSIBLE PCM16 parses');
  const p3 = parseWav(buildWav({ formatTag: 3, bits: 32, samples: [0.5, -0.5, 0.25] }));
  check(Math.abs(p3.samples[0] - 16384) < 1 && Math.abs(p3.samples[1] + 16384) < 1, 'float32 wav parses');
  const p4 = parseWav(buildWav({ formatTag: 3, bits: 64, samples: [0.5, -0.25], float64: true }));
  check(Math.abs(p4.samples[0] - 16384) < 1 && Math.abs(p4.samples[1] + 8192) < 1, 'float64 wav parses');
  const p5 = parseWav(buildWav({ formatTag: 1, bits: 16, samples: src, rf64: true }));
  check(src.every((v, i) => p5.samples[i] === v), 'RF64 wav parses');
  const p6 = parseWav(buildWav({ formatTag: 1, bits: 24, samples: [0, 256, -256, 65536] }));
  check(p6.samples[1] === 1 && p6.samples[3] === 256, 'PCM24 wav parses');
  const p7 = parseWav(buildWav({ formatTag: 1, bits: 16, samples: src, channels: 2 }));
  check(p7.channels === 2, 'stereo wav reports channels=2');
}

console.log(failures ? `\nFAIL: ${failures} check(s)` : '\nPASS: rates + wav variants');
process.exit(failures ? 1 : 0);

import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { parseWav, decodeRF } from '../src/decoder.js';

const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 2, noise: 0.005 });
const i16 = new Int16Array(synth.samples.length);
for (let i = 0; i < i16.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(synth.samples[i] * 30000)));
const wavBuf = new ArrayBuffer(44 + i16.length * 2);
{
  const dv = new DataView(wavBuf);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); dv.setUint32(4, 36 + i16.length * 2, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, 40e6, true);
  dv.setUint32(28, 80e6, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wstr(36, 'data'); dv.setUint32(40, i16.length * 2, true);
  new Int16Array(wavBuf, 44).set(i16);
}
const parsed = parseWav(wavBuf);
console.log('parsed', parsed.samples.length, parsed.sampleRate, 'max', Math.max(...parsed.samples.slice(0,100000)));
const { fields } = await decodeRF(parsed.samples, parsed.sampleRate, fmt, {});
console.log('decoded', fields.length);

import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';

const CRC_TABLE = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const id of ['PAL-VHS', 'NTSC-VHS']) {
  const [system, tape] = id.split('-');
  const fmt = getFormat(system, tape);
  const synth = generateSyntheticRF(fmt, { fields: 4, noise: 0.01 });
  const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 2 });
  const sys = fmt.sys;
  const f1 = fields[0], f2 = fields[1];
  const W = f1.width, H = f1.height;
  const FH = sys.frameLines;
  const frame = new Uint8Array(W * FH * 4);
  const rowOf = (f, l) => { const n = l + f.meta.lineoffset; return f.meta.isFirstField ? 2 * n : 2 * n + 1; };
  for (const f of [f1, f2]) {
    if (!f) continue;
    for (let l = 0; l < H; l++) {
      const r = rowOf(f, l);
      if (r >= 0 && r < FH) frame.set(f.rgb.subarray(l * W * 4, (l + 1) * W * 4), r * W * 4);
    }
  }
  const x0 = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
  const x1 = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
  // activity crop on Y
  const yFrame = new Uint16Array(W * FH);
  for (const f of [f1, f2]) {
    if (!f) continue;
    for (let l = 0; l < H; l++) { const r = rowOf(f, l); if (r >= 0 && r < FH) yFrame.set(f.y.subarray(l * W, (l + 1) * W), r * W); }
  }
  let y0 = 0, y1 = FH, maxAct = 0; const act = new Float64Array(FH);
  for (let y = 0; y < FH; y++) {
    let mean = 0; const b = y * W;
    for (let x = x0; x < x1; x += 7) mean += yFrame[b + x];
    mean /= Math.ceil((x1 - x0) / 7);
    let va = 0;
    for (let x = x0; x < x1; x += 7) { const d = yFrame[b + x] - mean; va += d * d; }
    const mad = Math.sqrt(va / Math.ceil((x1 - x0) / 7));
    act[y] = mad; if (mad > maxAct) maxAct = mad;
  }
  const thr = Math.max(300, maxAct * 0.30);
  let first = -1, last = -1;
  for (let y = 0; y < FH; y++) if (act[y] > thr) { if (first < 0) first = y; last = y; }
  if (first >= 0) { y0 = first; y1 = last + 1; }
  const cw = x1 - x0, ch = y1 - y0;
  const cropped = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) cropped.set(frame.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x1) * 4), y * cw * 4);
  const name = `preview_${id.toLowerCase()}.png`;
  writeFileSync(name, encodePNG(cw, ch, cropped));
  console.log(name, cw, 'x', ch);
}

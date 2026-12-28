// Top-level orchestration: file loaders + field-by-field decode loop.
// Mirrors upstream LDdecode/VHSDecode structure (DemodCache segment ingest ->
// Field.process -> downscale -> chroma), adapted to the browser: RF data is
// held in memory, demodulated in field-sized segments, and fields are
// emitted as they lock.

import { VHSRFDecode, BLOCKCUT } from './demod.js';
import { FieldDecoder } from './field.js';
import { ChromaDecoder, renderFieldRGB } from './chroma.js';
import { resample } from './resample.js';
import { getFormat } from './formats.js';

export function parseWav(buf) {
  const view = new DataView(buf);
  const text = (o, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(view.getUint8(o + i)); return s; };
  if (text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE') throw new Error('Not a WAV file');
  let fmt = null, dataOff = -1, dataLen = 0;
  let off = 12;
  while (off + 8 <= view.byteLength) {
    const id = text(off, 4);
    const size = view.getUint32(off + 4, true);
    if (id === 'fmt ') {
      fmt = {
        audioFormat: view.getUint16(off + 8, true),
        channels: view.getUint16(off + 10, true),
        sampleRate: view.getUint32(off + 12, true),
        bitsPerSample: view.getUint16(off + 22, true),
      };
    } else if (id === 'data') { dataOff = off + 8; dataLen = size; break; }
    off += 8 + size + (size % 2);
  }
  if (!fmt || dataOff < 0) throw new Error('Malformed WAV');
  const bytesPer = fmt.bitsPerSample / 8;
  const frameBytes = bytesPer * fmt.channels;
  const nFrames = Math.floor(dataLen / frameBytes);
  const out = new Float32Array(nFrames);
  if (fmt.audioFormat === 1) { // PCM int
    for (let i = 0; i < nFrames; i++) {
      const o = dataOff + i * frameBytes;
      if (fmt.bitsPerSample === 16) out[i] = view.getInt16(o, true);
      else if (fmt.bitsPerSample === 32) out[i] = view.getInt32(o, true) / 65536;
      else if (fmt.bitsPerSample === 8) out[i] = (view.getUint8(o) - 128) * 256;
      else if (fmt.bitsPerSample === 24) {
        const v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
        out[i] = ((v & 0x800000) ? v - 0x1000000 : v) / 256;
      }
    }
  } else if (fmt.audioFormat === 3) { // IEEE float
    for (let i = 0; i < nFrames; i++) {
      const o = dataOff + i * frameBytes;
      out[i] = fmt.bitsPerSample === 32 ? view.getFloat32(o, true) * 32768 : view.getFloat16 ? view.getFloat16(o, true) * 32768 : 0;
    }
  } else throw new Error('Unsupported WAV format ' + fmt.audioFormat);
  return { samples: out, sampleRate: fmt.sampleRate };
}

export function parseRaw(buf, kind) {
  const n = buf.byteLength;
  const out = new Float32Array(Math.floor(n / ({ s16: 2, u16: 2, s8: 1, u8: 1, f32: 4 }[kind] || 2)));
  const dv = new DataView(buf);
  for (let i = 0; i < out.length; i++) {
    if (kind === 's16') out[i] = dv.getInt16(i * 2, true);
    else if (kind === 'u16') out[i] = dv.getUint16(i * 2, true) - 32768;
    else if (kind === 's8') out[i] = dv.getInt8(i) * 256;
    else if (kind === 'u8') out[i] = (dv.getUint8(i) - 128) * 256;
    else if (kind === 'f32') out[i] = dv.getFloat32(i * 4, true) * 32768;
  }
  return out;
}

/**
 * Decode an RF buffer. fmt: getFormat() result (or {system, tape}).
 * opts: {inputFreqMHz, maxFields, ire0Adjust, yComb, disableComb, onProgress, kernels}
 * kernels: optional accelerated kernel set (see backends/kernels.js); when it
 *   lacks a given kernel the CPU reference is used and reported.
 * Returns {fields:[{y:Uint16Array, chroma:Float32Array, rgb:Uint8Array,
 *   width, height, meta}], fmt, rfDecode}
 */
export async function decodeRF(samplesIn, sampleRateIn, fmt, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  let samples = samplesIn;
  let fs = sampleRateIn;
  const overrideMHz = opts.inputFreqMHz ? opts.inputFreqMHz * 1e6 : null;
  if (overrideMHz) fs = overrideMHz;
  if (Math.abs(fs - 40e6) > 1000) {
    onProgress({ stage: 'resample', frac: 0 });
    samples = resample(samples, fs, 40e6);
    fs = 40e6;
  }
  samples = Float32Array.from(samples);

  const rfDecode = new VHSRFDecode(fmt, {
    fs,
    fmAudioNotch: opts.fmAudioNotch ?? 0,
    highBoost: opts.highBoost ?? null,
    disableDiffDemod: opts.disableDiffDemod ?? false,
  });
  const fieldDec = new FieldDecoder(fmt, rfDecode, {
    ire0Adjust: opts.ire0Adjust ?? '',
    yComb: opts.yComb ?? 0,
  });
  const kernels = opts.kernels || null;
  const kernelLog = [];

  const inlinelen = fieldDec.inlinelen;
  const segLines = fieldDec.outlinecount + 90;
  const segLen = Math.round(segLines * inlinelen);
  const marginLines = 40;

  const fields = [];
  const maxFields = opts.maxFields ?? 60;
  let segStart = 0;
  let guard = 0;

  while (segStart < samples.length - inlinelen * 20 && fields.length < maxFields) {
    if (++guard > maxFields * 40 + 100) break;
    const segEnd = Math.min(samples.length, segStart + segLen);
    onProgress({ stage: 'demod', frac: Math.min(1, segStart / samples.length), fields: fields.length });
    // yield to keep UI alive on long files
    await new Promise((r) => setTimeout(r, 0));
    const demod = rfDecode.demodRange(samples, segStart, segEnd);
    onProgress({ stage: 'sync', frac: Math.min(1, segStart / samples.length), fields: fields.length });
    await new Promise((r) => setTimeout(r, 0));
    const res = fieldDec.process(demod);
    if (!res.valid) {
      if (res.needMore) {
        if (segEnd >= samples.length) break;
        segStart = Math.max(segStart + inlinelen * 10, segEnd - marginLines * inlinelen);
      } else {
        segStart += Math.max(inlinelen * 10, res.nextOffset || inlinelen * 100);
      }
      continue;
    }

    const sampleOffset = segStart + fieldDec.line0loc;
    onProgress({ stage: 'tbc', frac: Math.min(1, segStart / samples.length), fields: fields.length });
    await new Promise((r) => setTimeout(r, 0));
    let yFloat = fieldDec.downscaleChannel(demod.demod, 0);
    if (fieldDec.opts.yComb) {
      const { yComb } = await import('./field.js');
      yFloat = yComb(yFloat, fieldDec.outlinelen, fieldDec.opts.yComb * rfDecode.sys.hzIre);
    }
    let y;
    if (kernels && kernels.hzToOutput) {
      const lv = fieldDec.computeIreLevels ? fieldDec.computeIreLevels(yFloat) : null;
      if (lv) {
        y = kernels.hzToOutput(yFloat, lv);
        if (!kernelLog.includes('hzToOutput:' + kernels.name)) kernelLog.push('hzToOutput:' + kernels.name);
      } else y = fieldDec.hzToOutput(yFloat);
    } else {
      y = fieldDec.hzToOutput(yFloat);
    }

    const chromaDown = fieldDec.downscaleChannel(demod.demodBurst, 0);
    const chromaDec = new ChromaDecoder(fmt, rfDecode, fieldDec, {
      disableComb: opts.disableComb ?? false,
      kernels,
    });
    // carry track phase across fields (upstream rf.track_phase)
    chromaDec.trackPhase = decodeRF._trackPhase || 0;
    const chroma = chromaDec.process(chromaDown);
    decodeRF._trackPhase = chromaDec.trackPhase;

    onProgress({ stage: 'render', frac: Math.min(1, segStart / samples.length), fields: fields.length + 1 });
    await new Promise((r) => setTimeout(r, 0));
    const debugUV = opts.debugUV
      ? { U: new Float32Array(y.length), V: new Float32Array(y.length), phiB: new Float64Array(fieldDec.outlinecount), phiU: new Float64Array(fieldDec.outlinecount), switch: new Float64Array(fieldDec.outlinecount) }
      : null;
    const rgb = renderFieldRGB(y, chroma, fmt, fieldDec, chromaDec.phaseSequence, fieldDec.outScale, debugUV);

    fields.push({
      y, chroma, rgb, debugUV,
      phaseSequence: chromaDec.phaseSequence,
      width: fieldDec.outlinelen,
      height: fieldDec.outlinecount,
      meta: {
        index: fields.length,
        isFirstField: fieldDec.isFirstField,
        lineoffset: fieldDec.lineoffset,
        syncConfidence: fieldDec.syncConfidence,
        sampleOffset,
        ire0: fieldDec.usedIre0,
        hzIre: fieldDec.usedHzIre,
        meanlinelen: fieldDec.meanlinelen,
      },
    });

    const advance = Math.max(inlinelen * 10, fieldDec.nextFieldOffset || inlinelen * fieldDec.outlinecount);
    segStart += advance;
    onProgress({ stage: 'demod', frac: Math.min(1, segStart / samples.length), fields: fields.length });
  }

  onProgress({ stage: 'done', frac: 1, fields: fields.length });
  return { fields, fmt, rfDecode, kernelLog };
}

export function fieldToTBCBytes(field) {
  return new Uint8Array(field.y.buffer, field.y.byteOffset, field.y.byteLength);
}

export function fieldToChromaBytes(field) {
  const f = field.chroma;
  const i16 = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    let v = Math.round(f[i]);
    if (v > 32767) v = 32767; else if (v < -32768) v = -32768;
    i16[i] = v;
  }
  return new Uint8Array(i16.buffer);
}

export function formatFromId(id) {
  const [system, tape] = id.split('-');
  return getFormat(system, tape);
}

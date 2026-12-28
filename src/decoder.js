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
  const magic = text(0, 4);
  const isRF64 = magic === 'RF64';
  if ((magic !== 'RIFF' && !isRF64) || text(8, 4) !== 'WAVE') throw new Error('Not a WAV file');
  let fmt = null, dataOff = -1, dataLen = 0, ds64DataLen = null;
  let off = 12;
  while (off + 8 <= view.byteLength) {
    const id = text(off, 4);
    const size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ') {
      let audioFormat = view.getUint16(body + 0, true);
      // WAVE_FORMAT_EXTENSIBLE (0xFFFE): real format is the SubFormat GUID tag
      if (audioFormat === 0xfffe && body + 26 <= view.byteLength) {
        audioFormat = view.getUint16(body + 24, true);
      }
      fmt = {
        audioFormat,
        channels: Math.max(1, view.getUint16(body + 2, true)),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === 'ds64' && body + 16 <= view.byteLength) {
      // RF64: 64-bit riff size, then 64-bit data size
      ds64DataLen = Number(view.getBigUint64(body + 8, true));
    } else if (id === 'data') {
      dataOff = body;
      dataLen = ds64DataLen !== null && ds64DataLen > 0 ? ds64DataLen : size;
      break;
    }
    if (size === 0xffffffff) break; // RF64 placeholder size; next chunk unknown
    off += 8 + size + (size % 2);
  }
  if (!fmt || dataOff < 0) throw new Error('Malformed WAV');
  if (!fmt.sampleRate) throw new Error('WAV has no sample rate');
  // clamp to bytes actually present (declared sizes can lie on RF64/truncated files)
  dataLen = Math.min(dataLen, view.byteLength - dataOff);
  const bytesPer = fmt.bitsPerSample / 8;
  const frameBytes = bytesPer * fmt.channels;
  if (!frameBytes) throw new Error('Unsupported WAV layout (bad bits/channels)');
  const nFrames = Math.floor(dataLen / frameBytes);
  const out = new Float32Array(nFrames);
  if (fmt.audioFormat === 1) { // PCM int
    const bits = fmt.bitsPerSample;
    for (let i = 0; i < nFrames; i++) {
      const o = dataOff + i * frameBytes;
      if (bits === 16) out[i] = view.getInt16(o, true);
      else if (bits === 32) out[i] = view.getInt32(o, true) / 65536;
      else if (bits === 8) out[i] = (view.getUint8(o) - 128) * 256;
      else if (bits === 24) {
        const v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
        out[i] = ((v & 0x800000) ? v - 0x1000000 : v) / 256;
      } else throw new Error(`Unsupported PCM bit depth ${bits}`);
    }
  } else if (fmt.audioFormat === 3) { // IEEE float
    const bits = fmt.bitsPerSample;
    for (let i = 0; i < nFrames; i++) {
      const o = dataOff + i * frameBytes;
      if (bits === 32) out[i] = view.getFloat32(o, true) * 32768;
      else if (bits === 64) out[i] = view.getFloat64(o, true) * 32768;
      else if (bits === 16 && view.getFloat16) out[i] = view.getFloat16(o, true) * 32768;
      else throw new Error(`Unsupported float bit depth ${bits}`);
    }
  } else throw new Error('Unsupported WAV format ' + fmt.audioFormat);
  return { samples: out, sampleRate: fmt.sampleRate, channels: fmt.channels };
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
  // Sample-rate policy: VHS RF needs real bandwidth (>= ~10 MHz sampling;
  // 40 MHz is the operating point). Feeding a plain audio WAV (44.1/48 kHz)
  // must fail with a clear message instead of attempting a ~900x upsample
  // (which dies with an opaque "Array buffer allocation failed").
  const MIN_FS = 10e6;
  const MAX_SAMPLES = 250_000_000;
  if (!Number.isFinite(fs) || fs <= 0) {
    throw new Error('Unknown input sample rate — set "Input rate override (MHz)" for raw captures.');
  }
  if (fs < MIN_FS) {
    throw new Error(
      `Sample rate ${(fs / 1e6).toFixed(3)} MHz is too low for a VHS RF capture ` +
      `(minimum ~10 MHz, 40 MHz recommended). This file looks like a regular audio WAV — ` +
      `an RF capture records the ~4 MHz FM carrier directly and must be sampled at 10 MHz or above.`);
  }
  if (samples.length > MAX_SAMPLES) {
    throw new Error(
      `Capture is very large (${(samples.length / 1e6).toFixed(0)}M samples). ` +
      `Please trim the file to the section you want to decode (e.g. a few seconds is plenty).`);
  }
  if (Math.abs(fs - 40e6) > 1000) {
    const outLenEst = Math.floor(samples.length * 40e6 / fs);
    if (outLenEst > MAX_SAMPLES) {
      throw new Error(
        `Resampling ${(fs / 1e6).toFixed(2)} MHz → 40 MHz would need ${(outLenEst / 1e6).toFixed(0)}M samples. ` +
        `Please trim the capture first.`);
    }
    onProgress({ stage: 'resample', frac: 0 });
    samples = resample(samples, fs, 40e6);
    fs = 40e6;
  }
  if (!(samples instanceof Float32Array)) samples = Float32Array.from(samples);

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

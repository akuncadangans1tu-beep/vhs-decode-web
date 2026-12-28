// Web Worker: runs WAV parsing, RF decode and synthetic-tape generation off
// the main thread so the UI never freezes ("page unresponsive") on long
// captures. Protocol (all messages are plain objects):
//   in : {type:'parse',  buffer, isWav, kind?, sampleRate?}
//        {type:'decode', samples(Buffer), sampleRate, fmtId, opts}
//        {type:'detect', samples(Buffer), sampleRate}
//        {type:'synth',  fmtId, fields, noise, opts}
//   out: {type:'progress', stage, frac, fields?}
//        {type:'parsed',  samples(Buffer, transferred), sampleRate, channels}
//        {type:'decoded', fields:[{y,chroma,rgb,width,height,meta}...transferred],
//                          synthSamples?(Buffer, transferred)}
//        {type:'detected', results:[{id,conf,ml,nominal}]}
//        {type:'error',   message}
// Input buffers are structured-cloned (not transferred) so the main thread
// keeps its copies; outputs produced here are transferred back zero-copy.

import { parseWav, parseRaw, decodeRF, formatFromId } from './src/decoder.js';
import { makeAudioPicture } from './src/audio2tape.js';
// synth.js is imported lazily in the 'synth' branch below: it is only needed
// for demo generation, and skipping it speeds worker startup (relevant on
// slow laptops / when the ready-ping times out).

function detachable(arr) {
  // Returns a transferable ArrayBuffer holding exactly arr's bytes.
  if (arr.byteOffset === 0 && arr.buffer.byteLength === arr.byteLength) return arr.buffer;
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength);
}

async function runDecodeJob(samples, sampleRate, fmtId, opts, includeSynthSamples, jobId) {
  const fmt = formatFromId(fmtId);
  const onProgress = (p) => self.postMessage({ type: 'progress', stage: p.stage, frac: p.frac, fields: p.fields });
  const { fields } = await decodeRF(samples, sampleRate, fmt, { ...opts, onProgress });
  const transfer = [];
  const ser = fields.map((f) => {
    const y = detachable(f.y), chroma = detachable(f.chroma), rgb = detachable(f.rgb);
    transfer.push(y, chroma, rgb);
    return { y, chroma, rgb, width: f.width, height: f.height, meta: f.meta };
  });
  const msg = { type: 'decoded', fields: ser, jobId };
  if (includeSynthSamples) {
    msg.synthSamples = detachable(samples);
    transfer.push(msg.synthSamples);
  }
  self.postMessage(msg, transfer);
}

self.onmessage = async (e) => {
  const msg = e.data;
  // Handshake: only reply when asked. (Posting 'ready' spontaneously broke
  // older app.js versions that resolve a job on the first non-progress
  // message — during a cache-skew window they received {type:'ready'} as
  // the job result. Ping/pong keeps every app/worker version combination
  // safe: new app + old worker just times out and falls back.)
  if (msg.type === 'ping') { self.postMessage({ type: 'ready' }); return; }
  try {
    if (msg.type === 'parse') {
      let samples, sampleRate, channels = 1;
      if (msg.isWav) {
        const p = parseWav(msg.buffer);
        samples = p.samples; sampleRate = p.sampleRate; channels = p.channels || 1;
      } else {
        samples = parseRaw(msg.buffer, msg.kind || 's16');
        sampleRate = msg.sampleRate;
      }
      const buf = detachable(samples);
      self.postMessage({ type: 'parsed', samples: buf, sampleRate, channels, jobId: msg.jobId }, [buf]);
    } else if (msg.type === 'decode') {
      const samples = new Float32Array(msg.samples);
      await runDecodeJob(samples, msg.sampleRate, msg.fmtId, msg.opts || {}, false, msg.jobId);
    } else if (msg.type === 'synth') {
      self.postMessage({ type: 'progress', stage: 'generating synthetic RF…', frac: 0 });
      const { generateSyntheticRF } = await import('./src/synth.js');
      const fmtS = formatFromId(msg.fmtId);
      const synth = generateSyntheticRF(fmtS, {
        fields: msg.fields, noise: msg.noise ?? 0.01, rate40: true,
      });
      await runDecodeJob(synth.samples, 40e6, msg.fmtId, msg.opts || {}, true, msg.jobId);
    } else if (msg.type === 'audiotape') {
      self.postMessage({ type: 'progress', stage: 'converting audio to synthetic tape…', frac: 0 });
      const { generateSyntheticRF } = await import('./src/synth.js');
      const fmtT = formatFromId(msg.fmtId);
      const audio = new Float32Array(msg.samples);
      const { pictureFn } = makeAudioPicture(audio, msg.sampleRate, fmtT, msg.fields);
      const synth = generateSyntheticRF(fmtT, {
        fields: msg.fields, noise: 0.01, rate40: true, pictureFn,
      });
      await runDecodeJob(synth.samples, 40e6, msg.fmtId, msg.opts || {}, true, msg.jobId);
    } else if (msg.type === 'detect') {
      const samples = new Float32Array(msg.samples);
      const results = [];
      for (const id of ['PAL-VHS', 'NTSC-VHS']) {
        const fmt = formatFromId(id);
        let conf = -1, ml = NaN;
        try {
          const { fields } = await decodeRF(samples, msg.sampleRate, fmt, { maxFields: 1 });
          if (fields.length) { conf = fields[0].meta.syncConfidence; ml = fields[0].meta.meanlinelen; }
        } catch (e) {
          // Sample-rate/size guard errors must reach the user verbatim.
          if (/too low|trim|too large|unknown input sample rate/i.test(e.message||'')) throw e;
          /* other failures treated as no lock */
        }
        results.push({ id, conf, ml, nominal: fmt.sys.linePeriodUs * 40 });
      }
      self.postMessage({ type: 'detected', results, jobId: msg.jobId });
    } else {
      self.postMessage({ type: 'error', message: `unknown worker message: ${msg.type}` });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err), jobId: msg.jobId });
  }
};

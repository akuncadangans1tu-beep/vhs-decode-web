// Browser UI for the JS VHS decoder (src/).
import {
  parseWav, parseRaw, decodeRF, formatFromId, fieldToTBCBytes, fieldToChromaBytes,
} from './src/decoder.js';
import { FORMAT_LIST } from './src/formats.js';
// synth.js is loaded lazily (dynamic import) only when the demo is generated
// on the main thread — keeps initial page load light on slow laptops.

const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $('dropzone'), fileInput: $('fileInput'), fileName: $('fileName'), audioPreview: $('audioPreview'),
  fmtSelect: $('fmtSelect'), detectBtn: $('detectBtn'),
  fsOverride: $('fsOverride'), maxFields: $('maxFields'),
  yCombChk: $('yCombChk'), disCombChk: $('disCombChk'),
  decodeBtn: $('decodeBtn'), cancelBtn: $('cancelBtn'), convertBtn: $('convertBtn'), demoBtn: $('demoBtn'), demoFmt: $('demoFmt'), demoFields: $('demoFields'),
  progressBar: $('progressBar'), stageText: $('stageText'),
  view: $('view'), playBtn: $('playBtn'), stepBackBtn: $('stepBackBtn'), stepFwdBtn: $('stepFwdBtn'),
  scrub: $('scrub'), posLabel: $('posLabel'), modeFrame: $('modeFrame'), modeField: $('modeField'),
  fullHeightChk: $('fullHeightChk'), log: $('log'),
  mStatus: $('mStatus'), mFields: $('mFields'), mIndex: $('mIndex'), mFirst: $('mFirst'),
  mLineOff: $('mLineOff'), mConf: $('mConf'), mLineLen: $('mLineLen'), mIre0: $('mIre0'),
  mHzIre: $('mHzIre'), mOffset: $('mOffset'), mSize: $('mSize'),
  expTbcBtn: $('expTbcBtn'), expChromaBtn: $('expChromaBtn'), expPngBtn: $('expPngBtn'),
};

const viewCtx = els.view.getContext('2d');
const offCanvas = document.createElement('canvas');
const offCtx = offCanvas.getContext('2d');

const state = {
  samples: null, sampleRate: 0, fileName: '',
  fields: [], fmt: null,
  mode: 'frame',          // 'frame' | 'field'
  pos: 0,                 // frame index in frame mode, field index in field mode
  playing: false, raf: 0, lastTs: 0,
  crop: null,             // {x0,y0,x1,y1} in field pixels
  busy: false,
};

function logLine(msg, cls = '') {
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.textContent = msg;
  els.log.appendChild(div);
  els.log.scrollTop = els.log.scrollHeight;
}

function setStatus(s) { els.mStatus.textContent = s; }
function setProgress(frac, text) {
  els.progressBar.style.width = `${Math.round((frac || 0) * 100)}%`;
  if (text) els.stageText.textContent = text;
}
function setBusy(b) {
  state.busy = b;
  els.decodeBtn.disabled = b || !state.samples;
  els.demoBtn.disabled = b;
  els.detectBtn.disabled = b || !state.samples;
  if (els.cancelBtn) els.cancelBtn.hidden = !(b && worker);
}
// (cancel visibility also refreshed by applyBusyCancelVisibility() calls)

// The "Convert audio to synthetic tape" button is offered whenever the
// loaded capture is ordinary audio-rate samples (not an RF capture).
function updateConvertVisibility() {
  if (!els.convertBtn) return;
  const r = state.sampleRate;
  els.convertBtn.hidden = !(state.samples && state.samples.length > 0 &&
    Number.isFinite(r) && r >= 1000 && r < 10e6);
}

// ---------------------------------------------------------------- worker plumbing
// Parsing, decoding and synthetic generation run in worker.js so the page
// stays responsive on long captures (direct main-thread fallback when the
// Worker API is unavailable).
let worker = null;
let workerJob = null;
let workerBroken = false;   // set once the worker fails to start / crashes
let workerGen = 0;          // bumped on terminate/cancel to invalidate waiters
let workerJobSeq = 0;       // job ids echoed by the worker; stray results are ignored
let workerReadyPromise = null;
let workerReadyResolve = null;

function workerFailureError(msg) {
  const e = new Error(msg);
  e.workerFailure = true;   // distinct from decode errors reported by the worker
  return e;
}

function applyBusyCancelVisibility() {
  if (els.cancelBtn) els.cancelBtn.hidden = !(state.busy && worker);
}

function killWorker(reason) {
  workerBroken = true;
  workerGen++;
  if (worker) { try { worker.terminate(); } catch (_) { /* already gone */ } worker = null; }
  workerReadyPromise = null; workerReadyResolve = null;
  if (workerJob) {
    const job = workerJob; workerJob = null;
    job.reject(workerFailureError(reason));
  }
  applyBusyCancelVisibility();
}

function ensureWorker() {
  if (worker) return worker;
  if (workerBroken || typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('./worker.js?v=2', import.meta.url), { type: 'module' });
  } catch (_) {
    workerBroken = true;
    return null;
  }
  workerReadyPromise = new Promise((res) => { workerReadyResolve = res; });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') {
      if (workerReadyResolve) { const r = workerReadyResolve; workerReadyResolve = null; r(); }
      return;
    }
    if (m.type === 'progress') {
      setProgress(m.frac || 0, `${m.stage}${m.fields != null ? `… ${m.fields} field(s)` : '…'}`);
      return;
    }
    if (!workerJob) return;
    if (m.type === 'error') {
      if (m.jobId !== workerJob.id) return; // error for some other (stale) job
      const job = workerJob; workerJob = null;
      job.reject(new Error(m.message));
      return;
    }
    if (m.type !== workerJob.expect || m.jobId !== workerJob.id) return; // stray/foreign message
    const job = workerJob; workerJob = null;
    job.resolve(m);
  };
  worker.onerror = (ev) => {
    killWorker((ev && ev.message) || 'worker crashed (possibly out of memory or failed to load)');
  };
  if (typeof worker.addEventListener === 'function') {
    worker.addEventListener('messageerror', () => killWorker('worker message error'));
  }
  // Handshake: ask the worker to confirm its imports loaded. Queued until
  // the script runs, so it is safe to send immediately after construction.
  try { worker.postMessage({ type: 'ping' }); } catch (_) { /* waitWorkerReady will time out */ }
  return worker;
}

function workerAvailable() { return !workerBroken && !!ensureWorker(); }

async function waitWorkerReady() {
  const w = ensureWorker();
  if (!w || workerBroken) throw workerFailureError('Web Worker unavailable');
  const gen = workerGen;
  let timer = null;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(workerFailureError(
      'Web Worker did not start within 5s (this browser may not support module workers)')), 5000);
  });
  try {
    await Promise.race([workerReadyPromise, timeout]);
  } catch (e) {
    clearTimeout(timer);
    if (gen !== workerGen) throw new Error('cancelled');
    killWorker(e.message);
    throw e;
  }
  clearTimeout(timer);
  if (gen !== workerGen) throw new Error('cancelled');
}

function workerCall(msg) {
  return (async () => {
    await waitWorkerReady();
    const w = ensureWorker();
    if (!w) throw workerFailureError('Web Worker unavailable');
    const expect = msg.type === 'parse' ? 'parsed'
      : (msg.type === 'decode' || msg.type === 'synth' || msg.type === 'audiotape') ? 'decoded' : 'detected';
    const id = ++workerJobSeq;
    msg.jobId = id;
    return await new Promise((resolve, reject) => {
      workerJob = { resolve, reject, expect, id };
      applyBusyCancelVisibility();
      try { w.postMessage(msg); }
      catch (e) { workerJob = null; reject(workerFailureError(e.message)); }
    });
  })();
}

if (els.cancelBtn) {
  els.cancelBtn.addEventListener('click', () => {
    workerGen++;
    if (worker) { try { worker.terminate(); } catch (_) { /* already gone */ } worker = null; }
    workerReadyPromise = null;
    if (workerReadyResolve) { const r = workerReadyResolve; workerReadyResolve = null; r(); }
    if (workerJob) { const job = workerJob; workerJob = null; job.reject(new Error('cancelled')); }
  });
}

// ---------------------------------------------------------------- file intake
els.dropzone.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files[0]) return loadFile(els.fileInput.files[0]);
});
for (const ev of ['dragenter', 'dragover']) {
  window.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.add('over'); });
}
for (const ev of ['dragleave', 'drop']) {
  window.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.remove('over'); });
}
window.addEventListener('drop', (e) => {
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) return loadFile(f);
});

async function parseCapture(buf, isWav, rawRate) {
  if (workerAvailable()) {
    try {
      const m = await workerCall({ type: 'parse', buffer: buf, isWav, kind: 's16', sampleRate: rawRate });
      if (!m.samples || !Number.isFinite(m.sampleRate) || m.sampleRate <= 0) {
        throw new Error('worker returned an invalid parse result (app/worker version mismatch?) — please hard-refresh the page (Ctrl+Shift+R)');
      }
      return { samples: new Float32Array(m.samples), sampleRate: m.sampleRate, channels: m.channels || 1 };
    } catch (e) {
      if (!e || !e.workerFailure) throw e;
      logLine(`worker unavailable (${e.message}) — parsing on the main thread instead`, 'err');
    }
  }
  if (isWav) {
    const p = parseWav(buf);
    return { samples: p.samples, sampleRate: p.sampleRate, channels: p.channels || 1 };
  }
  return { samples: parseRaw(buf, 's16'), sampleRate: rawRate, channels: 1 };
}

let audioPreviewUrl = null;
function setAudioPreview(file) {
  // Show the browser's own audio player for the dropped file. Purely a
  // convenience preview — never touches decoder state.
  try {
    const el = els.audioPreview;
    if (!el || typeof URL.createObjectURL !== 'function') return;
    if (audioPreviewUrl) { try { URL.revokeObjectURL(audioPreviewUrl); } catch (_) { /* ignore */ } }
    audioPreviewUrl = URL.createObjectURL(file);
    el.src = audioPreviewUrl;
    el.hidden = false;
  } catch (_) { /* preview is best-effort only */ }
}

async function loadFile(file) {
  if (state.busy) { logLine('busy — wait for the current job to finish first', 'err'); return; }
  const ext = ((file.name || '').split('.').pop() || '').toLowerCase();
  const isWav = ext === 'wav';
  const compressedAudio = ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'webm', 'wma'].includes(ext);
  const mimeAudio = (file.type || '').startsWith('audio/');
  const rawLike = ['', 'raw', 'bin', 's16', 'u16', 'int16'].includes(ext);
  try {
    if (compressedAudio || (mimeAudio && !isWav)) {
      // Any compressed/other audio can be dropped safely: preview it, leave
      // decoder state untouched. (Decoding needs a WAV/raw RF capture.)
      setAudioPreview(file);
      logLine(`loaded ${file.name}: audio preview only below — decoding needs a WAV/raw VHS RF capture ` +
        `(≥10 MHz); compressed audio cannot carry the FM carrier data this decoder reads. ` +
        `Nothing was overwritten: use "Generate synthetic RF & decode" to see the decoder in action.`);
      return;
    }
    if (!isWav && !rawLike) {
      logLine(`error loading ${file.name}: unsupported file type ".${ext}" — drop a .wav/.raw RF capture, ` +
        `or any audio file to preview it`, 'err');
      return;
    }
    const buf = await file.arrayBuffer();
    const rawRate = Number(els.fsOverride.value || 0) * 1e6 || 40e6;
    const parsed = await parseCapture(buf, isWav, rawRate);
    if (!parsed.samples || !Number.isFinite(parsed.sampleRate) || parsed.sampleRate <= 0) {
      throw new Error('could not determine the capture sample rate — for raw files set "Input rate override (MHz)"');
    }
    state.samples = parsed.samples;
    state.sampleRate = parsed.sampleRate;
    state.fileName = file.name;
    els.fileName.textContent =
      `${file.name} — ${parsed.samples.length.toLocaleString()} samples @ ${(parsed.sampleRate / 1e6).toFixed(3)} MHz`;
    els.decodeBtn.disabled = state.busy;
    if (parsed.sampleRate <= 192000) setAudioPreview(file); // ordinary audio: let the user listen to it
    updateConvertVisibility();
    logLine(`loaded ${file.name}: ${parsed.samples.length.toLocaleString()} samples @ ${parsed.sampleRate} Hz` +
      (parsed.channels > 1 ? ` (${parsed.channels} channels — using channel 1)` : ''));
    if (parsed.sampleRate < 10e6) {
      logLine(`warning: ${(parsed.sampleRate / 1e6).toFixed(3)} MHz is below the ~10 MHz minimum for VHS RF captures — ` +
        `this looks like a regular audio file, which cannot contain the ~4 MHz FM carrier a VHS RF capture records. ` +
        `Decode will refuse it. Use a real RF capture (.wav/.raw at 10-40 MHz from a capture device), ` +
        `or press "Generate synthetic RF & decode" below to see the decoder work.`, 'err');
    }
  } catch (err) {
    logLine(`error loading ${file.name}: ${err.message}`, 'err');
  }
}

// ---------------------------------------------------------------- decode
function decodeOpts() {
  const maxFields = parseInt(els.maxFields.value, 10) || 0;
  const opts = {
    yComb: els.yCombChk.checked ? 1 : 0,
    disableComb: els.disCombChk.checked,
    onProgress: (p) => setProgress(p.frac, `${p.stage}… ${p.fields ?? 0} field(s)`),
  };
  if (maxFields > 0) opts.maxFields = maxFields;
  const fsOv = parseFloat(els.fsOverride.value);
  if (fsOv > 0) opts.inputFreqMHz = fsOv;
  return opts;
}

function reviveFields(ser) {
  if (!Array.isArray(ser)) {
    throw new Error('worker returned no fields (app/worker version mismatch?) — please hard-refresh the page (Ctrl+Shift+R)');
  }
  return ser.map((f) => ({
    y: new Uint16Array(f.y), chroma: new Float32Array(f.chroma), rgb: new Uint8Array(f.rgb),
    width: f.width, height: f.height, meta: f.meta,
  }));
}

function acceptFields(fields, fmt, fmtId, t0) {
  const dt = ((performance.now() - t0) / 1000).toFixed(1);
  if (!fields.length) throw new Error('no fields locked — check format / input sample rate');
  state.fields = fields;
  state.fmt = fmt;
  state.pos = 0;
  fieldCropCache.clear();
  computeFrameCrop();
  setProgress(1, `done: ${fields.length} field(s) in ${dt}s`);
  setStatus('ready');
  logLine(`decoded ${fields.length} field(s) [${fmtId}] in ${dt}s`, 'ok');
  enableTransport();
  showCurrent();
  updateConvertVisibility();
}

async function runDecode(samples, sampleRate, fmtId, label, extraOpts = {}) {
  setBusy(true);
  stopPlayback();
  setStatus('decoding');
  setProgress(0, `decoding ${label}…`);
  const t0 = performance.now();
  try {
    const fmt = formatFromId(fmtId);
    let fields;
    let usedWorker = false;
    if (workerAvailable()) {
      try {
        const opts = { ...decodeOpts(), ...extraOpts };
        delete opts.onProgress;
        const m = await workerCall({ type: 'decode', samples: samples.buffer, sampleRate, fmtId, opts });
        fields = reviveFields(m.fields);
        usedWorker = true;
      } catch (e) {
        if (!e || !e.workerFailure) throw e;
        logLine(`worker unavailable (${e.message}) — decoding on the main thread now; the page may freeze on long captures`, 'err');
      }
    }
    if (!usedWorker) {
      ({ fields } = await decodeRF(samples, sampleRate, fmt, { ...decodeOpts(), ...extraOpts }));
    }
    acceptFields(fields, fmt, fmtId, t0);
  } catch (err) {
    setStatus('idle');
    setProgress(0, '');
    if (err && err.message === 'cancelled') logLine('decode cancelled');
    else logLine(`decode failed: ${err.message}`, 'err');
  } finally {
    setBusy(false);
  }
}

els.decodeBtn.addEventListener('click', () => {
  if (state.samples) return runDecode(state.samples, state.sampleRate, els.fmtSelect.value, state.fileName || 'capture');
});

els.detectBtn.addEventListener('click', async () => {
  if (!state.samples || state.busy) return;
  setBusy(true);
  setStatus('detecting format');
  logLine('auto-detect: trying PAL VHS and NTSC VHS lock…');
  try {
    let results = null;
    if (workerAvailable()) {
      try {
        const m = await workerCall({ type: 'detect', samples: state.samples.buffer, sampleRate: state.sampleRate });
        results = m.results;
      } catch (e) {
        if (!e || !e.workerFailure) throw e;
        logLine(`worker unavailable (${e.message}) — auto-detecting on the main thread instead`, 'err');
      }
    }
    if (!results) {
      results = [];
      for (const id of ['PAL-VHS', 'NTSC-VHS']) {
        const fmt = formatFromId(id);
        let conf = -1, ml = NaN;
        try {
          const { fields } = await decodeRF(state.samples, state.sampleRate, fmt, { maxFields: 1 });
          if (fields.length) { conf = fields[0].meta.syncConfidence; ml = fields[0].meta.meanlinelen; }
        } catch (e) {
          if (e && /too low|trim|too large|unknown input sample rate/i.test(e.message)) throw e;
          /* treated as no lock */
        }
        results.push({ id, conf, ml, nominal: fmt.sys.linePeriodUs * 40 });
      }
    }
    pickDetected(results);
  } catch (err) {
    if (err && err.message === 'cancelled') logLine('auto-detect cancelled');
    else logLine(`auto-detect failed: ${err.message}`, 'err');
    setStatus('idle');
  } finally {
    setBusy(false);
  }
});

function pickDetected(results) {
  for (const r of results) {
    const relErr = Number.isFinite(r.ml) ? Math.abs(r.ml - r.nominal) / r.nominal : 1;
    r.score = r.conf - relErr * 20000;
    logLine(`  ${r.id}: ${r.conf >= 0 ? `locked, confidence ${r.conf.toFixed(1)}, meanlinelen ${r.ml.toFixed(1)} (nominal ${r.nominal.toFixed(1)})` : 'no lock'}`);
  }
  results.sort((a, b) => b.score - a.score);
  if (results[0] && results[0].score > 0) {
    els.fmtSelect.value = results[0].id;
    logLine(`detected format: ${results[0].id}`, 'ok');
    setStatus('format detected');
  } else {
    logLine('auto-detect failed: neither PAL nor NTSC locked', 'err');
    setStatus('idle');
  }
}

els.demoBtn.addEventListener('click', async () => {
  const fmtId = els.demoFmt.value;
  const nFields = Math.max(2, parseInt(els.demoFields.value, 10) || 12);
  stopPlayback();
  setBusy(true);
  setStatus('generating demo tape');
  setProgress(0, 'generating synthetic RF…');
  logLine(`generating synthetic ${fmtId} RF (${nFields} fields)…`);
  const t0 = performance.now();
  try {
    els.fmtSelect.value = fmtId;
    const fmt = formatFromId(fmtId);
    let fields, synthSamples;
    let usedWorker = false;
    if (workerAvailable()) {
      try {
        const opts = { ...decodeOpts(), maxFields: nFields };
        delete opts.onProgress;
        const m = await workerCall({ type: 'synth', fmtId, fields: nFields + 2, noise: 0.01, opts });
        fields = reviveFields(m.fields);
        synthSamples = new Float32Array(m.synthSamples);
        usedWorker = true;
      } catch (e) {
        if (!e || !e.workerFailure) throw e;
        logLine(`worker unavailable (${e.message}) — generating the demo on the main thread instead`, 'err');
      }
    }
    if (!usedWorker) {
      // fallback (no Worker): generation is synchronous — yield once so the
      // status text paints first, and use the fast rate40 synth path
      await new Promise((r) => setTimeout(r, 30));
      const { generateSyntheticRF } = await import('./src/synth.js');
      const synth = generateSyntheticRF(fmt, { fields: nFields + 2, noise: 0.01, rate40: true });
      synthSamples = synth.samples;
      ({ fields } = await decodeRF(synthSamples, 40e6, fmt, { ...decodeOpts(), maxFields: nFields }));
    }
    state.samples = synthSamples;
    state.sampleRate = 40e6;
    state.fileName = `synthetic-${fmtId.toLowerCase()}.raw`;
    els.fileName.textContent =
      `${state.fileName} — ${synthSamples.length.toLocaleString()} samples @ 40.000 MHz (synthetic)`;
    logLine(`synthetic RF ready: ${synthSamples.length.toLocaleString()} samples`);
    acceptFields(fields, fmt, fmtId, t0);
  } catch (err) {
    setStatus('idle');
    setProgress(0, '');
    if (err && err.message === 'cancelled') logLine('generation/decode cancelled');
    else logLine(`demo failed: ${err.message}`, 'err');
  } finally {
    setBusy(false);
  }
});

// ---------------------------------------------------------------- audio -> tape conversion
if (els.convertBtn) {
  els.convertBtn.addEventListener('click', async () => {
    if (!state.samples || state.busy) return;
    const fmtId = els.fmtSelect.value;
    const nFields = Math.max(2, parseInt(els.demoFields.value, 10) || 12);
    const srcSamples = state.samples;
    const srcRate = state.sampleRate;
    const durSec = srcSamples.length / srcRate;
    stopPlayback();
    setBusy(true);
    setStatus('converting audio');
    setProgress(0, 'converting audio to synthetic tape…');
    logLine(`converting audio (${durSec.toFixed(1)}s @ ${srcRate} Hz, ${srcSamples.length.toLocaleString()} samples) ` +
      `to a synthetic ${fmtId} tape (${nFields} fields; the waveform is time-scaled to fit)…`);
    const t0 = performance.now();
    try {
      const fmt = formatFromId(fmtId);
      let fields, synthSamples;
      let usedWorker = false;
      if (workerAvailable()) {
        try {
          const opts = { ...decodeOpts(), maxFields: nFields };
          delete opts.onProgress;
          const m = await workerCall({
            type: 'audiotape', samples: srcSamples.buffer, sampleRate: srcRate,
            fmtId, fields: nFields + 2, opts,
          });
          fields = reviveFields(m.fields);
          synthSamples = new Float32Array(m.synthSamples);
          usedWorker = true;
        } catch (e) {
          if (!e || !e.workerFailure) throw e;
          logLine(`worker unavailable (${e.message}) — converting on the main thread instead`, 'err');
        }
      }
      if (!usedWorker) {
        await new Promise((r) => setTimeout(r, 30));
        const [{ generateSyntheticRF }, { makeAudioPicture }] = await Promise.all([
          import('./src/synth.js'), import('./src/audio2tape.js'),
        ]);
        const { pictureFn } = makeAudioPicture(srcSamples, srcRate, fmt, nFields + 2);
        const synth = generateSyntheticRF(fmt, { fields: nFields + 2, noise: 0.01, rate40: true, pictureFn });
        synthSamples = synth.samples;
        ({ fields } = await decodeRF(synthSamples, 40e6, fmt, { ...decodeOpts(), maxFields: nFields }));
      }
      state.samples = synthSamples;
      state.sampleRate = 40e6;
      state.fileName = 'converted-audio-tape.raw';
      els.fileName.textContent =
        `${state.fileName} — ${synthSamples.length.toLocaleString()} samples @ 40.000 MHz (converted from audio)`;
      logLine(`conversion done: synthetic RF ready (${synthSamples.length.toLocaleString()} samples) — ` +
        `the picture is your audio waveform; export works like any capture`, 'ok');
      acceptFields(fields, fmt, fmtId, t0);
    } catch (err) {
      setStatus('idle');
      setProgress(0, '');
      if (err && err.message === 'cancelled') logLine('conversion cancelled');
      else logLine(`convert failed: ${err.message}`, 'err');
    } finally {
      setBusy(false);
    }
  });
}

// ---------------------------------------------------------------- cropping
// Frame-mode crop is in absolute frame-line coordinates; field-mode crop is
// in retained-line coordinates. Both use picture-activity detection unless
// "Full height" is checked.
function frameRowOf(field, l) {
  // spatial frame row (0-indexed): fields interleave — first-field lines on
  // even rows, second-field lines on odd rows
  const n = l + field.meta.lineoffset; // 0-indexed line within the field
  return field.meta.isFirstField ? 2 * n : 2 * n + 1;
}

function activityCropY(yAt, width, height, x0, x1) {
  const act = new Float64Array(height);
  let maxAct = 0;
  const step = 7;
  const n = Math.max(1, Math.ceil((x1 - x0) / step));
  for (let y = 0; y < height; y++) {
    let mean = 0;
    for (let x = x0; x < x1; x += step) mean += yAt(y, x);
    mean /= n;
    let va = 0;
    for (let x = x0; x < x1; x += step) { const d = yAt(y, x) - mean; va += d * d; }
    const sd = Math.sqrt(va / n);
    act[y] = sd;
    if (sd > maxAct) maxAct = sd;
  }
  const thr = Math.max(300, maxAct * 0.30);
  let first = -1, last = -1;
  for (let y = 0; y < height; y++) {
    if (act[y] > thr) { if (first < 0) first = y; last = y; }
  }
  if (first < 0) return [0, height];
  return [Math.max(0, first - 1), Math.min(height, last + 2)];
}

function activeXRange(field) {
  const sys = state.fmt.sys;
  return [
    Math.max(0, Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz)),
    Math.min(field.width, Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz)),
  ];
}

function computeFrameCrop() {
  const sys = state.fmt.sys;
  const f0 = state.fields[0];
  const [x0, x1] = activeXRange(f0);
  const FH = sys.frameLines;
  const yFrame = new Uint16Array(f0.width * FH);
  const place = (field) => {
    for (let l = 0; l < field.height; l++) {
      const r = frameRowOf(field, l);
      if (r >= 0 && r < FH) yFrame.set(field.y.subarray(l * field.width, (l + 1) * field.width), r * field.width);
    }
  };
  place(f0);
  if (state.fields[1]) place(state.fields[1]);
  const [y0, y1] = activityCropY((y, x) => yFrame[y * f0.width + x], f0.width, FH, x0, x1);
  state.frameCrop = { x0, y0, x1, y1 };
}

const fieldCropCache = new Map();
function fieldCropFor(field) {
  const key = field.meta.index;
  if (fieldCropCache.has(key)) return fieldCropCache.get(key);
  const [x0, x1] = activeXRange(field);
  const [y0, y1] = activityCropY((y, x) => field.y[y * field.width + x], field.width, field.height, x0, x1);
  const crop = { x0, y0, x1, y1 };
  fieldCropCache.set(key, crop);
  return crop;
}

function getCurrentCrop(field) {
  if (els.fullHeightChk.checked) {
    if (state.mode === 'field') return { x0: 0, y0: 0, x1: field.width, y1: field.height };
    const [x0, x1] = activeXRange(field);
    return { x0, y0: 0, x1, y1: state.fmt.sys.frameLines };
  }
  return state.mode === 'field' ? fieldCropFor(field) : state.frameCrop;
}

// ---------------------------------------------------------------- playback
function numFrames() { return Math.ceil(state.fields.length / 2); }
function maxPos() { return state.mode === 'field' ? state.fields.length - 1 : numFrames() - 1; }
function fps() { return state.fmt && state.fmt.system === 'PAL' ? 25 : 30000 / 1001; }

function enableTransport() {
  const has = state.fields.length > 0;
  els.playBtn.disabled = !has;
  els.stepBackBtn.disabled = !has;
  els.stepFwdBtn.disabled = !has;
  els.scrub.disabled = !has;
  els.scrub.max = Math.max(0, maxPos());
  els.expTbcBtn.disabled = !has;
  els.expChromaBtn.disabled = !has;
  els.expPngBtn.disabled = !has;
  els.mFields.textContent = String(state.fields.length);
}

function clampPos() {
  state.pos = Math.max(0, Math.min(maxPos(), state.pos));
  els.scrub.value = state.pos;
}

function drawFieldFull(field) {
  const w = field.width, h = field.height;
  if (offCanvas.width !== w || offCanvas.height !== h) {
    offCanvas.width = w; offCanvas.height = h;
  }
  const img = offCtx.createImageData(w, h);
  img.data.set(field.rgb.subarray(0, w * h * 4));
  offCtx.putImageData(img, 0, 0);
}

function drawFrame(f1, f2) {
  const sys = state.fmt.sys;
  const W = f1.width, FH = sys.frameLines;
  if (offCanvas.width !== W || offCanvas.height !== FH) {
    offCanvas.width = W; offCanvas.height = FH;
  }
  const img = offCtx.createImageData(W, FH);
  const place = (field) => {
    if (!field) return;
    for (let l = 0; l < field.height; l++) {
      const r = frameRowOf(field, l);
      if (r >= 0 && r < FH) img.data.set(field.rgb.subarray(l * W * 4, (l + 1) * W * 4), r * W * 4);
    }
  };
  place(f1);
  place(f2);
  offCtx.putImageData(img, 0, 0);
}

function showCurrent() {
  if (!state.fields.length) return;
  clampPos();
  let metaField;
  if (state.mode === 'field') {
    const f = state.fields[state.pos];
    drawFieldFull(f);
    metaField = f;
    els.posLabel.textContent = `field ${state.pos + 1} / ${state.fields.length}`;
  } else {
    const f1 = state.fields[state.pos * 2];
    const f2 = state.fields[state.pos * 2 + 1];
    drawFrame(f1, f2);
    metaField = f1;
    els.posLabel.textContent = `frame ${state.pos + 1} / ${numFrames()}` +
      (f2 ? '' : ' (single field)');
  }
  const crop = getCurrentCrop(metaField);
  els.view.width = crop.x1 - crop.x0;
  els.view.height = crop.y1 - crop.y0;
  viewCtx.drawImage(offCanvas, crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0,
    0, 0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  updateMeta(metaField);
}

function updateMeta(f) {
  if (!f) return;
  const m = f.meta;
  els.mIndex.textContent = String(m.index);
  els.mFirst.textContent = m.isFirstField ? 'yes' : 'no';
  els.mLineOff.textContent = String(m.lineoffset);
  els.mConf.textContent = m.syncConfidence != null ? Number(m.syncConfidence).toFixed(1) : '—';
  els.mLineLen.textContent = m.meanlinelen != null ? Number(m.meanlinelen).toFixed(2) : '—';
  els.mIre0.textContent = m.ire0 != null ? Math.round(m.ire0).toLocaleString() : '—';
  els.mHzIre.textContent = m.hzIre != null ? Math.round(m.hzIre).toLocaleString() : '—';
  els.mOffset.textContent = m.sampleOffset != null ? Math.round(m.sampleOffset).toLocaleString() : '—';
  els.mSize.textContent = `${f.width} × ${f.height}`;
}

function stopPlayback() {
  state.playing = false;
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = 0;
  els.playBtn.textContent = '▶';
}
function playLoop(ts) {
  if (!state.playing) return;
  if (!state.lastTs) state.lastTs = ts;
  const dt = (ts - state.lastTs) / 1000;
  const stepDur = 1 / fps();
  if (dt >= stepDur) {
    state.lastTs = ts - (dt % stepDur);
    state.pos++;
    if (state.pos > maxPos()) { stopPlayback(); return; }
    showCurrent();
  }
  state.raf = requestAnimationFrame(playLoop);
}
els.playBtn.addEventListener('click', () => {
  if (state.playing) { stopPlayback(); return; }
  if (state.pos >= maxPos()) state.pos = 0;
  state.playing = true;
  state.lastTs = 0;
  els.playBtn.textContent = '⏸';
  state.raf = requestAnimationFrame(playLoop);
});
els.stepBackBtn.addEventListener('click', () => { stopPlayback(); state.pos--; showCurrent(); });
els.stepFwdBtn.addEventListener('click', () => { stopPlayback(); state.pos++; showCurrent(); });
els.scrub.addEventListener('input', () => { stopPlayback(); state.pos = Number(els.scrub.value); showCurrent(); });

function setMode(mode) {
  state.mode = mode;
  els.modeFrame.classList.toggle('on', mode === 'frame');
  els.modeField.classList.toggle('on', mode === 'field');
  stopPlayback();
  if (state.fields.length) {
    state.pos = mode === 'field' ? Math.min(state.pos * 2, state.fields.length - 1) : Math.floor(state.pos / 2);
    els.scrub.max = Math.max(0, maxPos());
    showCurrent();
  }
}
els.modeFrame.addEventListener('click', () => setMode('frame'));
els.modeField.addEventListener('click', () => setMode('field'));
els.fullHeightChk.addEventListener('change', () => {
  if (state.fields.length) showCurrent();
});

// ---------------------------------------------------------------- export
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function wavBlobFromInt16(int16, sampleRate) {
  const bytesPer = 2;
  const dataLen = int16.length * bytesPer;
  const buf = new ArrayBuffer(44 + dataLen);
  const dv = new DataView(buf);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * bytesPer, true); dv.setUint16(32, bytesPer, true);
  dv.setUint16(34, 16, true); wstr(36, 'data'); dv.setUint32(40, dataLen, true);
  new Int16Array(buf, 44).set(int16);
  return new Blob([buf], { type: 'audio/wav' });
}

els.expTbcBtn.addEventListener('click', () => {
  if (!state.fields.length) return;
  const total = state.fields.reduce((a, f) => a + f.y.length, 0);
  const all = new Uint16Array(total);
  let o = 0;
  for (const f of state.fields) { all.set(f.y, o); o += f.y.length; }
  const i16 = new Int16Array(all.buffer, all.byteOffset, all.length); // uint16->int16 wrap convention
  const rate = Math.round(state.fmt.sys.outfreqMhz * 1e6);
  download(wavBlobFromInt16(i16, rate), 'decoded_tbc.wav');
  logLine(`exported TBC wav: ${total.toLocaleString()} samples @ ${rate} Hz`);
});

els.expChromaBtn.addEventListener('click', () => {
  if (!state.fields.length) return;
  const parts = state.fields.map((f) => fieldToChromaBytes(f));
  const total = parts.reduce((a, p) => a + p.length, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  download(new Blob([all], { type: 'application/octet-stream' }), 'decoded_chroma.bin');
  logLine(`exported chroma bin: ${total.toLocaleString()} bytes`);
});

els.expPngBtn.addEventListener('click', () => {
  els.view.toBlob((blob) => {
    if (blob) download(blob, `field_${state.pos + 1}.png`);
  }, 'image/png');
});

// populate format select from FORMAT_LIST (already in HTML; keep in sync)
(function init() {
  const have = new Set([...els.fmtSelect.options].map((o) => o.value));
  for (const f of FORMAT_LIST) {
    if (!have.has(f.id)) {
      const opt = document.createElement('option');
      opt.value = f.id; opt.textContent = f.label;
      els.fmtSelect.appendChild(opt);
    }
  }
  logLine('ready. Drop an RF capture (.wav/.raw), or generate the synthetic demo tape.');
})();

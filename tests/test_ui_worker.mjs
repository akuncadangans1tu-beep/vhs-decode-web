// Headless integration test for app.js WITH a real Worker path.
// A fake DOM Worker is backed by node:worker_threads running the actual
// worker.js, so the app's worker protocol (parse/decode/detect/synth,
// transferred buffers, progress) is exercised end-to-end.
// Run: node tests/test_ui_worker.mjs
import { Worker as NodeWorker } from 'node:worker_threads';
import { generateSyntheticRF } from '../src/synth.js';
import { getFormat } from '../src/formats.js';

// ---------- tiny DOM shim (same as test_ui.mjs, plus window handlers) ----------
const handlers = new Map();
function makeCtx() {
  return {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData: () => {},
    drawImage: () => {},
  };
}
function makeEl(tag = 'div') {
  const el = {
    tag, children: [], style: {}, dataset: {},
    textContent: '', className: '', value: '', checked: false, disabled: false,
    width: 0, height: 0, scrollTop: 0, scrollHeight: 0, max: 0, files: [], hidden: false,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f === undefined ? !this._s.has(c) : f) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    addEventListener(type, fn) {
      if (!handlers.has(el)) handlers.set(el, new Map());
      handlers.get(el).set(type, fn);
    },
    appendChild(c) { this.children.push(c); return c; },
    click() { const h = handlers.get(el)?.get('click'); if (h) h(); },
    getContext() { return makeCtx(); },
    toBlob(cb) { cb(new Blob(['png'], { type: 'image/png' })); },
  };
  return el;
}
const byId = new Map();
function elById(id) {
  if (id === 'cancelBtn' && process.env.MISSING_CANCEL) return null; // stale index.html simulation
  if (!byId.has(id)) {
    const el = makeEl();
    el.id = id;
    if (id === 'fmtSelect') { el.options = [{ value: 'PAL-VHS' }]; el.value = 'PAL-VHS'; }
    if (id === 'demoFmt') el.value = 'PAL-VHS';
    if (id === 'demoFields') el.value = '4';
    if (id === 'maxFields') el.value = '0';
    if (id === 'scrub') el.value = '0';
    byId.set(id, el);
  }
  return byId.get(id);
}
const windowHandlers = new Map(); // type -> [fn,...]
globalThis.window = globalThis;
globalThis.addEventListener = (type, fn) => {
  if (!windowHandlers.has(type)) windowHandlers.set(type, []);
  windowHandlers.get(type).push(fn);
};
globalThis.removeEventListener = () => {};
globalThis.document = {
  getElementById: elById,
  createElement: (tag) => makeEl(tag),
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
URL.createObjectURL = () => 'blob:fake';
URL.revokeObjectURL = () => {};

// ---------- fake DOM Worker backed by worker_threads + real worker.js ----------
const workerBootCode = (href) => `
const { parentPort } = await import('node:worker_threads');
let handler = null;
globalThis.self = {
  set onmessage(fn) { handler = fn; parentPort.on('message', async (data) => { await fn({ data }); }); },
  get onmessage() { return handler; },
  postMessage(msg, transfer) { parentPort.postMessage(msg, transfer); },
};
await import(${JSON.stringify(href)});
// STRAY_MESSAGES=1 simulates a version-skewed worker that blurts foreign
// messages (ready/decoded-with-undefined/bogus) before any job exists.
// The app must ignore them and complete the demo normally.
if (process.env.STRAY_MESSAGES) {
  parentPort.postMessage({ type: 'ready' });
  parentPort.postMessage({ type: 'decoded', fields: undefined });
  parentPort.postMessage({ type: 'bogus' });
}
`;
class FakeWorker {
  constructor(url, opts) {
    const href = String(url);
    this._w = new NodeWorker(workerBootCode(href), { eval: true, type: 'module' });
    this._onmessage = null; this._onerror = null;
    this._w.on('message', (data) => { if (this._onmessage) this._onmessage({ data }); });
    this._w.on('error', (err) => { if (this._onerror) this._onerror({ message: String(err && err.message || err) }); });
  }
  set onmessage(fn) { this._onmessage = fn; }
  get onmessage() { return this._onmessage; }
  set onerror(fn) { this._onerror = fn; }
  get onerror() { return this._onerror; }
  postMessage(msg, transfer) { this._w.postMessage(msg, transfer); }
  terminate() { return this._w.terminate(); }
}
// BROKEN_WORKER=1 simulates a browser where the worker never starts
// (e.g. module workers unsupported): the app must time out, mark the worker
// broken, and fall back to the main thread instead of hanging forever.
class SilentWorker {
  constructor() { this.onmessage = null; this.onerror = null; }
  postMessage() {}
  terminate() {}
}
globalThis.Worker = process.env.BROKEN_WORKER ? SilentWorker : FakeWorker;

const fail = (msg) => { console.error('FAIL:', msg); process.exit(1); };
const ok = (cond, msg) => { console.log(cond ? 'ok:' : 'FAIL:', msg); if (!cond) fail(msg); };
const withTimeout = (p, ms, label) => Promise.race([
  Promise.resolve(p),
  new Promise((_, rej) => setTimeout(() => rej(new Error(`TIMEOUT waiting for ${label}`)), ms)),
]);
const logText = () => elById('log').children.map((c) => c.textContent).join('\n');

// ---------- import the app ----------
await import('../app.js');

// ---------- 1) synthetic demo through the worker ----------
try {
  await withTimeout(handlers.get(elById('demoBtn')).get('click')(), 120000, 'demo synth+decode');
} catch (e) { fail(`demo handler: ${e.message}\n--- log ---\n${logText()}`); }
ok(elById('mFields').textContent === '4', `worker demo: 4 fields decoded (got "${elById('mFields').textContent}")`);
ok(elById('mStatus').textContent === 'ready', 'worker demo: status ready');
ok(elById('demoBtn').disabled === false, 'worker demo: busy cleared (demo button re-enabled)');
ok(Number(elById('mConf').textContent) > 10, `worker demo: sync confidence ${elById('mConf').textContent}`);

// ---------- 2) WAV drop through worker parse -> detect -> decode ----------
const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 3, noise: 0.005 });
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
const fakeFile = { name: 'capture.wav', arrayBuffer: async () => wavBuf };
const dropHandlers = windowHandlers.get('drop') || [];
ok(dropHandlers.length > 0, 'window drop handler registered');
const dropEv = { preventDefault: () => {}, dataTransfer: { files: [fakeFile] } };
try {
  const results = dropHandlers.map((fn) => fn(dropEv)).filter(Boolean);
  await withTimeout(Promise.all(results), 60000, 'wav drop parse');
} catch (e) { fail(`wav drop: ${e.message}\n--- log ---\n${logText()}`); }
ok(elById('fileName').textContent.includes('capture.wav'), `worker parse: filename shown ("${elById('fileName').textContent}")`);

// detect via worker
try {
  await withTimeout(handlers.get(elById('detectBtn')).get('click')(), 120000, 'detect');
} catch (e) { fail(`detect: ${e.message}\n--- log ---\n${logText()}`); }
ok(elById('fmtSelect').value === 'PAL-VHS', `worker detect picked PAL-VHS (got ${elById('fmtSelect').value})`);

// decode via worker
elById('maxFields').value = '2';
try {
  await withTimeout(handlers.get(elById('decodeBtn')).get('click')(), 120000, 'decode');
} catch (e) { fail(`decode: ${e.message}\n--- log ---\n${logText()}`); }
ok(elById('mFields').textContent === '2', `worker decode: 2 fields (got "${elById('mFields').textContent}")`);

// ---------- 2b) compressed audio drop: preview only, state untouched ----------
{
  const mp3File = { name: 'Gary Come Home.mp3', type: 'audio/mpeg', arrayBuffer: async () => new ArrayBuffer(16) };
  const ev = { preventDefault: () => {}, dataTransfer: { files: [mp3File] } };
  const rs = dropHandlers.map((fn) => fn(ev)).filter(Boolean);
  await withTimeout(Promise.all(rs), 30000, 'mp3 drop');
  ok(/preview only/i.test(logText()), 'mp3 drop: preview-only logged, no breakage');
  ok(elById('audioPreview').src === 'blob:fake', 'mp3 drop: audio preview element set');
  ok(elById('mFields').textContent === '2', 'mp3 drop: previously decoded fields untouched');
  const txtFile = { name: 'notes.txt', type: 'text/plain', arrayBuffer: async () => new ArrayBuffer(4) };
  const ev2 = { preventDefault: () => {}, dataTransfer: { files: [txtFile] } };
  await withTimeout(Promise.all(dropHandlers.map((fn) => fn(ev2)).filter(Boolean)), 30000, 'txt drop');
  ok(/unsupported file type/i.test(logText()), 'txt drop: friendly unsupported-type message');
}

// ---------- 3) low-rate WAV: friendly error, busy cleared, app still usable ----------
{
  // 0.5 s of 440 Hz sine at 44.1 kHz as int16 PCM
  const nSamp = 22050;
  const pcm = new Int16Array(nSamp);
  for (let i = 0; i < nSamp; i++) pcm[i] = Math.round(20000 * Math.sin(2 * Math.PI * 440 * i / 44100));
  const dv = new DataView(new ArrayBuffer(44 + nSamp * 2));
  const b = dv.buffer;
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); dv.setUint32(4, 36 + nSamp * 2, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, 44100, true);
  dv.setUint32(28, 88200, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wstr(36, 'data'); dv.setUint32(40, nSamp * 2, true);
  new Int16Array(b, 44).set(pcm);
  const lowFile = { name: 'song.wav', arrayBuffer: async () => b };
  const ev = { preventDefault: () => {}, dataTransfer: { files: [lowFile] } };
  const rs = dropHandlers.map((fn) => fn(ev)).filter(Boolean);
  await withTimeout(Promise.all(rs), 60000, 'low-rate drop');
  try {
    await withTimeout(handlers.get(elById('decodeBtn')).get('click')(), 60000, 'low-rate decode');
  } catch (e) { fail(`low-rate decode threw: ${e.message}`); }
  ok(/too low/i.test(logText()), 'low-rate: friendly "too low" error logged');
  ok(elById('demoBtn').disabled === false, 'low-rate: busy cleared after error');
  ok(elById('audioPreview').src === 'blob:fake', 'low-rate wav: audio preview offered');
  ok(elById('convertBtn').hidden === false, 'low-rate wav: convert button offered');

  // convert the audio to a synthetic tape through the worker and decode it
  elById('fmtSelect').value = 'PAL-VHS';
  try {
    await withTimeout(handlers.get(elById('convertBtn')).get('click')(), 120000, 'audio convert');
  } catch (e) { fail(`audio convert: ${e.message}\n--- log ---\n${logText()}`); }
  ok(/conversion done/i.test(logText()), 'convert: completion logged');
  ok(elById('mFields').textContent === '4', `convert: 4 fields decoded (got "${elById('mFields').textContent}")`);
  ok(elById('mStatus').textContent === 'ready', 'convert: status ready');
  ok(elById('convertBtn').hidden === true, 'convert: button hidden again (state now 40 MHz RF)');
}

console.log('PASS: UI + worker integration');
process.exit(0);

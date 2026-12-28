// Headless integration test for app.js using a minimal DOM shim.
// Verifies: synthetic demo decode path, transport state, canvas sizing,
// field metadata panel, and WAV/bin export blob construction.
// Run: node tests/test_ui.mjs
import { generateSyntheticRF } from '../src/synth.js';
import { getFormat } from '../src/formats.js';

// ---------- tiny DOM shim ----------
const handlers = new Map(); // element -> Map(type -> fn)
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
    width: 0, height: 0, scrollTop: 0, scrollHeight: 0, max: 0, files: [],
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
  if (!byId.has(id)) {
    const el = makeEl();
    el.id = id;
    if (id === 'fmtSelect') { el.options = [{ value: 'PAL-VHS' }, { value: 'PAL-SVHS' }, { value: 'NTSC-VHS' }, { value: 'NTSC-SVHS' }]; el.value = 'PAL-VHS'; }
    if (id === 'demoFmt') el.value = 'PAL-VHS';
    if (id === 'demoFields') el.value = '4';
    if (id === 'maxFields') el.value = '0';
    if (id === 'scrub') el.value = '0';
    byId.set(id, el);
  }
  return byId.get(id);
}
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.document = {
  getElementById: elById,
  createElement: (tag) => makeEl(tag),
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
URL.createObjectURL = () => 'blob:fake';
URL.revokeObjectURL = () => {};

// ---------- import the app ----------
await import('../app.js');

const fail = (msg) => { console.error('FAIL:', msg); process.exit(1); };
const ok = (cond, msg) => { console.log(cond ? 'ok:' : 'FAIL:', msg); if (!cond) process.exit(1); };

// ---------- click "Generate synthetic RF & decode" ----------
const demoBtn = elById('demoBtn');
const handler = handlers.get(demoBtn)?.get('click');
ok(typeof handler === 'function', 'demo button handler registered');
await handler();

ok(elById('mFields').textContent === '4', `4 fields decoded (got "${elById('mFields').textContent}")`);
ok(elById('mStatus').textContent === 'ready', 'status ready');
ok(elById('posLabel').textContent.startsWith('frame 1'), `pos label "${elById('posLabel').textContent}"`);
ok(elById('view').width > 900 && elById('view').height > 200, `canvas cropped ${elById('view').width}x${elById('view').height}`);
ok(elById('expTbcBtn').disabled === false, 'export buttons enabled');
ok(elById('mFirst').textContent === 'yes', 'first field = yes');
ok(Number(elById('mConf').textContent) > 10, `sync confidence ${elById('mConf').textContent}`);

// play/pause + scrub + step + field mode
const playHandler = handlers.get(elById('playBtn')).get('click');
playHandler(); // start (rAF stubbed to 0, loop no-ops)
ok(elById('playBtn').textContent === '⏸', 'play toggles to pause glyph');
playHandler(); // stop
ok(elById('playBtn').textContent === '▶', 'pause toggles back');

handlers.get(elById('modeField')).get('click')();
ok(elById('posLabel').textContent.startsWith('field 1'), `field mode label "${elById('posLabel').textContent}"`);
handlers.get(elById('stepFwdBtn')).get('click')();
ok(elById('posLabel').textContent.startsWith('field 2'), `step forward "${elById('posLabel').textContent}"`);
handlers.get(elById('modeFrame')).get('click')();
ok(elById('posLabel').textContent.startsWith('frame'), 'back to frame mode');

// ---------- exports ----------
let downloads = [];
const origClick = makeEl('a').click;
// capture via document.createElement override already returns makeEl; patch click on prototype-less els:
const realCreate = document.createElement.bind(document);
document.createElement = (tag) => {
  const el = realCreate(tag);
  if (tag === 'a') {
    el.click = function () { downloads.push({ href: this.href, download: this.download }); };
  }
  return el;
};
handlers.get(elById('expTbcBtn')).get('click')();
ok(downloads.length === 1 && downloads[0].download === 'decoded_tbc.wav', 'TBC wav export triggers download');
handlers.get(elById('expChromaBtn')).get('click')();
ok(downloads.length === 2 && downloads[1].download === 'decoded_chroma.bin', 'chroma bin export triggers download');

// ---------- WAV load + decode path ----------
const fmt = getFormat('PAL', 'VHS');
const synth = generateSyntheticRF(fmt, { fields: 3, noise: 0.005 });
// build a 16-bit PCM wav in memory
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
const fileInput = elById('fileInput');
fileInput.files = [fakeFile];
await handlers.get(fileInput).get('change')();
ok(elById('fileName').textContent.includes('capture.wav'), 'wav filename shown');
ok(elById('decodeBtn').disabled === false, 'decode enabled after wav load');
await handlers.get(elById('detectBtn')).get('click')();
ok(elById('fmtSelect').value === 'PAL-VHS', `auto-detect picked ${elById('fmtSelect').value}`);
await handlers.get(elById('decodeBtn')).get('click')();
ok(elById('mFields').textContent === '2', `wav decode fields=${elById('mFields').textContent}`);

console.log('PASS: UI headless integration');
process.exit(0);

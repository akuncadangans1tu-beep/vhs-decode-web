import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

const workerCode = `
const { parentPort } = await import('node:worker_threads');
let handler = null;
globalThis.self = {
  set onmessage(fn) { handler = fn; parentPort.on('message', async (data) => { await fn({ data }); }); },
  get onmessage() { return handler; },
  postMessage(msg, transfer) { parentPort.postMessage(msg, transfer); },
};
await import(${JSON.stringify(new URL('../worker.js', import.meta.url).href)});
`;

const w = new Worker(workerCode, { eval: true, type: 'module' });
let pending = null;
w.on('message', (m) => {
  if (m.type === 'progress' || m.type === 'ready') return;
  if (pending) { const p = pending; pending = null; p(m); }
});
const call = (msg, transfer) => new Promise((res) => { pending = res; w.postMessage(msg, transfer); });

let fails = 0;
const ok = (c, label) => { console.log((c ? 'ok: ' : 'FAIL: ') + label); if (!c) fails++; };

// 1) synth + decode PAL-VHS through the worker
const m1 = await call({ type: 'synth', fmtId: 'PAL-VHS', fields: 7, noise: 0.01, opts: { maxFields: 4 } });
ok(m1.type === 'decoded', 'synth returns decoded');
ok(m1.fields.length >= 2, `synth fields=${m1.fields.length}`);
const rgb0 = new Uint8Array(m1.fields[0].rgb);
let chromaVar = 0; for (let i = 0; i < rgb0.length; i += 997) chromaVar += Math.abs(rgb0[i] - rgb0[i+1]);
ok(chromaVar > 0, 'synth field has color (R!=G somewhere)');

// 2) detect on the synthetic samples via worker
const synthBuf = m1.synthSamples instanceof ArrayBuffer ? m1.synthSamples : m1.synthSamples.buffer;
const m2 = await call({ type: 'detect', samples: synthBuf, sampleRate: 40e6 });
ok(m2.type === 'detected', 'detect returns');
const pal = m2.results.find(r => r.id === 'PAL-VHS'), ntsc = m2.results.find(r => r.id === 'NTSC-VHS');
ok(pal.conf > 0, `detect PAL conf=${pal.conf.toFixed(1)}`);
console.log(`  NTSC conf=${ntsc.conf.toFixed(1)} ml=${ntsc.ml?.toFixed(1)} PAL ml=${pal.ml?.toFixed(1)} nominal PAL=${pal.nominal}`);

// 3) decode low-rate samples -> friendly error, no hang/crash
const low = new Float32Array(44100);
const m3 = await call({ type: 'decode', samples: low.buffer, sampleRate: 44100, fmtId: 'PAL-VHS', opts: {} });
ok(m3.type === 'error' && /too low/i.test(m3.message), `low-rate decode error: ${m3.message?.slice(0,80)}`);

// 4) detect low-rate -> error propagated (not silent no-lock)
const m4 = await call({ type: 'detect', samples: new Float32Array(44100).buffer, sampleRate: 44100 });
ok(m4.type === 'error' && /too low/i.test(m4.message), `low-rate detect error: ${m4.message?.slice(0,80)}`);

await w.terminate();
console.log(fails === 0 ? 'PASS: worker protocol' : `FAIL (${fails})`);
process.exit(fails ? 1 : 0);

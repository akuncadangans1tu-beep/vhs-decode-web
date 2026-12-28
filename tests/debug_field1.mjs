import { getFormat } from '../src/formats.js';
import { generateSyntheticRF } from '../src/synth.js';
import { decodeRF } from '../src/decoder.js';
for (const id of ['PAL-VHS','NTSC-VHS']) {
  const [system, tape] = id.split('-');
  const fmt = getFormat(system, tape);
  const synth = generateSyntheticRF(fmt, { fields: 3, noise: 0.01 });
  const { fields } = await decodeRF(synth.samples, 40e6, fmt, { maxFields: 3 });
  const sys = fmt.sys;
  const act0px = Math.floor(sys.activeVideoUS[0] * sys.outfreqMhz);
  const act1px = Math.ceil(sys.activeVideoUS[1] * sys.outfreqMhz);
  const x = Math.floor(act0px + (0.5/7)*(act1px-act0px));
  for (const f of fields) {
    const line = Math.floor(f.height*0.45);
    console.log(id, 'field', f.meta.index, 'isFirst', f.meta.isFirstField, 'Ywhite', f.y[line*f.width+x], 'RGB', [...f.rgb.subarray((line*f.width+x)*4,(line*f.width+x)*4+3)]);
  }
}

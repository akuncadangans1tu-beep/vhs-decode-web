// System + decoder parameters ported from upstream:
//   lddecode/core.py            SysParams_NTSC / SysParams_PAL / FilterParams_*
//   vhsdecode/format_defs/vhs.py  VHS & SVHS overrides (incl. IEC 774-1 constants)
// Values are copied exactly; derived fields (line_period, outlinelen, ...) are
// computed with the same formulas upstream uses (calclinelen etc.).

export const PAL_ROTATION = [0, -1];
export const NTSC_ROTATION = [-1, 1];

const nbRound = (x) => Math.floor(x + 0.5);

function calclinelen(sp, mult, mhzKey) {
  const mhz = typeof mhzKey === 'string' ? sp[mhzKey] : mhzKey;
  return Math.round(sp.linePeriodUs * mhz * mult);
}

export function sysParamsNTSC() {
  const sp = {
    fscMhz: 315 / 88,
    frameLines: 525,
    fieldLines: [263, 262],
    ire0: 8100000,
    hzIre: 1700000 / 140,
    vsyncIre: -40,
    colorBurstUS: [5.3, 7.8],
    firstFieldH: [0.5, 1],
    numPulses: 6,
    hsyncPulseUS: 4.7,
    eqPulseUS: 2.3,
    vsyncPulseUS: 27.1,
    outputZero: 1024,
    fieldPhases: 4,
    system: 'NTSC',
    burstAbsRef: undefined,
  };
  sp.linePeriodUs = 1 / (sp.fscMhz / 227.5); // µs (upstream stores seconds*1e6 implicitly via usec usage)
  sp.activeVideoUS = [9.45, sp.linePeriodUs - 1.0];
  sp.FPS = 1000000 / (525 * sp.linePeriodUs);
  sp.outlinelen = calclinelen(sp, 4, 'fscMhz');
  sp.outfreqMhz = 4 * sp.fscMhz;
  return sp;
}

export function sysParamsPAL() {
  const sp = {
    FPS: 25,
    fscMhz: 1 / 64 * 283.75 + 25 / 1000000,
    pilotMhz: 3.75,
    frameLines: 625,
    fieldLines: [312, 313],
    linePeriodUs: 64,
    ire0: 7100000,
    hzIre: 800000 / 100,
    colorBurstUS: [5.6, 7.85],
    activeVideoUS: [10.5, 64 - 1.5],
    firstFieldH: [1, 0.5],
    numPulses: 5,
    hsyncPulseUS: 4.7,
    eqPulseUS: 2.35,
    vsyncPulseUS: 27.3,
    outputZero: 256,
    fieldPhases: 8,
    system: 'PAL',
    burstAbsRef: undefined,
  };
  sp.vsyncIre = -0.3 * (100 / 0.7);
  sp.outlinelen = calclinelen(sp, 4, 'fscMhz');
  sp.outfreqMhz = 4 * sp.fscMhz;
  return sp;
}

// ---- shared VHS constants (fill_rfparams_vhs_shared; IEC 774-1 p.67 shelf) ----
function fillVHSShared(rf) {
  rf.deemphMid = 273755.82;
  rf.deemphGain = 13.9794;
  rf.deemphQ = 0.462088186;
  rf.nonlinearHighpassFreq = 820000;
  rf.nonlinearHighpassLimitH = 5000;
  rf.nonlinearHighpassLimitL = -20000;
  rf.videoRfPeakFreq = null;
  rf.videoRfPeakGain = null;
  rf.videoRfPeakBandwidth = null;
  return rf;
}

function fillSVHSShared(rf) {
  rf.videoBpfLow = 2000000;
  rf.videoBpfHigh = 8980000;
  rf.videoBpfOrder = null;
  rf.videoBpfSupergauss = false;
  rf.videoLpfExtra = 9100000;
  rf.videoLpfExtraOrder = 25;
  rf.videoHpfExtra = 1300000;
  rf.videoHpfExtraOrder = 20;
  rf.videoLpfFreq = 7500000;
  rf.videoLpfOrder = 6;
  rf.videoLpfSupergauss = true;
  rf.videoCustomLumaFilters = [
    { type: 'analog', zerosTau: [1.305e-6, 63.83e-9], polesTau: [882.5e-9, 88.76e-9, 17.18e-9] },
    { type: 'highshelf', gain: 4.0, midfreq: 2000000, q: 0.4967045 },
  ];
  rf.boostBpfLow = 6700000;
  rf.boostBpfHigh = 8000000;
  rf.boostBpfMult = null;
  rf.boostRfLinear0 = 1;
  rf.boostRfLinear20 = 4;
  rf.boostRfLinearDouble = false;
  rf.startRfLinear = rf.colorUnderCarrier;
  rf.videoRfPeakFreq = 6200000;
  rf.videoRfPeakGain = 4;
  rf.videoRfPeakBandwidth = 1.6e7;
  rf.nonlinearHighpassFreq = 320000;
  rf.nonlinearAmpLpfFreq = 590000;
  rf.useSubDeemphasis = true;
  return rf;
}

export function getFormat(system /* 'PAL'|'NTSC' */, tape /* 'VHS'|'SVHS' */) {
  if (system === 'PAL') {
    const sp = sysParamsPAL();
    const rf = {};
    fillVHSShared(rf);
    if (tape === 'VHS') {
      rf.videoBpfLow = 1300000;
      rf.videoBpfHigh = 5780000;
      rf.videoBpfOrder = null;
      rf.videoLpfExtra = 5910000;
      rf.videoLpfExtraOrder = 20;
      rf.videoBpfSupergauss = false;
      rf.videoHpfExtra = 1320000;
      rf.videoHpfExtraOrder = 12;
      rf.videoLpfFreq = 3400000;
      rf.videoLpfOrder = 6;
      rf.colorUnderCarrier = ((625 * 25) * 40) + 1953; // 626953.125 Hz
      rf.chromaBpfUpper = 1300000;
      rf.boostBpfLow = 4200000;
      rf.boostBpfHigh = 5600000;
      rf.boostBpfMult = null;
      rf.boostRfLinear0 = 0;
      rf.boostRfLinear20 = 1;
      rf.boostRfLinearDouble = false;
      rf.startRfLinear = rf.colorUnderCarrier;
      rf.videoRfPeakFreq = 4300000;
      rf.videoRfPeakGain = 4;
      rf.videoRfPeakBandwidth = 1.0e7;
      rf.chromaRotation = [...PAL_ROTATION];
      rf.fmAudioChannel0Freq = 1400000;
      rf.fmAudioChannel1Freq = 1800000;
      // sysparams override (get_sysparams_pal_vhs)
      sp.hzIre = 1e6 / (100 + (-sp.vsyncIre));
      sp.ire0 = 4.8e6 - (sp.hzIre * 100);
      sp.burstAbsRef = 5000;
    } else { // SVHS
      Object.assign(rf, getFormat('PAL', 'VHS').rf);
      fillSVHSShared(rf);
      rf.nonlinearHighpassLimitH = 5000;
      rf.nonlinearHighpassLimitL = -250000;
      sp.hzIre = 1.6e6 / (100 + (-sp.vsyncIre));
      sp.ire0 = 7e6 - (sp.hzIre * 100);
      sp.burstAbsRef = 5000;
    }
    return { sys: sp, rf: fillDefaults(rf, sp), system, tape };
  }
  // NTSC
  const sp = sysParamsNTSC();
  const rf = {};
  fillVHSShared(rf);
  if (tape === 'VHS') {
    rf.videoBpfLow = 500000;
    rf.videoBpfHigh = 6500000;
    rf.videoBpfOrder = 8;
    rf.videoBpfSupergauss = false;
    rf.videoLpfExtra = 6000000;
    rf.videoLpfExtraOrder = 25;
    rf.videoHpfExtra = 1200000;
    rf.videoHpfExtraOrder = 20;
    rf.videoLpfSupergauss = true;
    rf.videoLpfFreq = 6600000;
    rf.videoLpfOrder = 9;
    rf.colorUnderCarrier = (525 * (30 / 1.001)) * 40;
    rf.chromaRotation = [...NTSC_ROTATION];
    rf.chromaBpfUpper = 1200000;
    rf.boostBpfLow = 4500000;
    rf.boostBpfHigh = 5400000;
    rf.boostBpfMult = null;
    rf.boostRfLinear0 = 0;
    rf.boostRfLinear20 = 1;
    rf.boostRfLinearDouble = false;
    rf.startRfLinear = rf.colorUnderCarrier;
    rf.videoRfPeakFreq = 3900000;
    rf.videoRfPeakGain = 4;
    rf.videoRfPeakBandwidth = 1.0e7;
    sp.hzIre = 1e6 / 140;
    sp.ire0 = 4.4e6 - (sp.hzIre * 100);
    sp.burstAbsRef = 5730;
  } else { // SVHS
    Object.assign(rf, getFormat('NTSC', 'VHS').rf);
    fillSVHSShared(rf);
    sp.hzIre = 1.6e6 / 140;
    sp.ire0 = 7e6 - (sp.hzIre * 100);
  }
  return { sys: sp, rf: fillDefaults(rf, sp), system, tape };
}

function fillDefaults(rf, sp) {
  if (rf.videoBpfSupergauss === undefined) rf.videoBpfSupergauss = false;
  if (rf.nonlinearAmpLpfFreq === undefined) rf.nonlinearAmpLpfFreq = 700000;
  if (rf.chromaOffset === undefined) rf.chromaOffset = 5; // samples at 40 MHz (DecoderParams default upstream)
  if (rf.chromaBpfLower === undefined) rf.chromaBpfLower = 60000; // ChromaAFC default
  if (sp.burstAbsRef === undefined) sp.burstAbsRef = 5000;
  return rf;
}

/** Format metadata for the UI. */
export const FORMAT_LIST = [
  { id: 'PAL-VHS', system: 'PAL', tape: 'VHS', label: 'PAL VHS' },
  { id: 'PAL-SVHS', system: 'PAL', tape: 'SVHS', label: 'PAL SVHS' },
  { id: 'NTSC-VHS', system: 'NTSC', tape: 'VHS', label: 'NTSC VHS' },
  { id: 'NTSC-SVHS', system: 'NTSC', tape: 'SVHS', label: 'NTSC SVHS' },
];

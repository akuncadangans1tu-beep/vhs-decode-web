// RF demodulator — browser port of vhsdecode/process.py VHSRFDecode
// (_computevideofilters_b + demodblock) and lddecode/core.py block handling.
// Every filter is built with the same formulas upstream uses (Butterworth
// SOS responses evaluated on the FFT grid, FMDeEmphasisB shelf, supergauss
// masks, |H|^2 chroma block gain, build_hilbert analytic-signal multiplier,
// conjugate-product unwrap_hilbert from vhsd_rust / lddecode.utils).

import { fft, rfft, irfft } from './fft.js';
import {
  butterSOS, filtfft, filtfftSOS, fmDeemphasisB, genShelf, supergauss,
  firwinLP, iirnotch, peakingBiquad, buildHilbert, sosfiltfilt, sosFreqz,
} from './filters.js';

export const BLOCKLEN = 32 * 1024;   // lddecode BLOCKSIZE
export const BLOCKCUT = 1024;        // kept samples discarded at block start
export const BLOCKCUT_END = 1024;    // VHSRFDecode sets blockcut_end = 1024

function magSpectrum({ re, im }) {
  const n = re.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.hypot(re[i], im[i]);
  return out;
}

function genAnalogFilter(zerosTau, polesTau, freqHz, blocklen) {
  const n = blocklen / 2 + 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const w = 2 * Math.PI * ((freqHz / 2) * k) / (blocklen / 2);
    let r = 1, i = 0;
    for (const t of zerosTau) { const nr = r * 1 - i * (w * t); const ni = r * (w * t) + i * 1; r = nr; i = ni; }
    for (const t of polesTau) {
      const dr = 1, di = w * t;
      const d = dr * dr + di * di;
      const nr = (r * dr + i * di) / d, ni = (i * dr - r * di) / d;
      r = nr; i = ni;
    }
    re[k] = r; im[k] = i;
  }
  return { re, im };
}

function genRampFilter(startHz, boostStart, boostMax, nyquistHz, blocklen) {
  const maxFreq = 20e6;
  const half = blocklen / 2;
  const zeroRatio = Math.floor((startHz / nyquistHz) * half);
  const ramp = new Float64Array(blocklen);
  const rampLen = half - zeroRatio;
  for (let i = 0; i < rampLen; i++) {
    const v = boostStart + ((boostMax * (nyquistHz / maxFreq)) - boostStart) * (rampLen > 1 ? i / (rampLen - 1) : 0);
    ramp[zeroRatio + i] = v;
  }
  // output = concat(ramp, flip(ramp)) where ramp here is the half spectrum
  const out = new Float64Array(blocklen);
  out.set(ramp.subarray(0, half));
  for (let i = 0; i < half; i++) out[blocklen - 1 - i] = ramp[i];
  return out;
}

/**
 * Conjugate-product FM discriminator — exact port of lddecode.utils
 * .unwrap_hilbert (numba) / vhsd_rust.unwrap_hilbert:
 *   d = atan2(imag(z[n] conj(z[n-1])), real(...)); wrap to [0, 2pi); * fs/2pi.
 */
export function unwrapHilbert(re, im, freqHz) {
  const n = re.length;
  const out = new Float64Array(n);
  const scale = freqHz / (2 * Math.PI);
  out[0] = 0;
  for (let i = 1; i < n; i++) {
    const pr = re[i] * re[i - 1] + im[i] * im[i - 1];
    const pi = im[i] * re[i - 1] - re[i] * im[i - 1];
    let d = Math.atan2(pi, pr);
    if (d < 0) d += 2 * Math.PI;
    out[i] = d * scale;
  }
  return out;
}

/** replace_spikes port (vhsdecode/demod.py). */
export function replaceSpikes(demod, demodDiffed, maxValue, replaceStart = 8, replaceEnd = 30) {
  const n = demod.length;
  const out = Float64Array.from(demod);
  for (let i = 0; i < n; i++) {
    if (out[i] <= maxValue) continue;
    const start = Math.max(i - replaceStart, 0);
    const end = Math.min(i + replaceEnd, n - 1);
    let m1 = -Infinity, m2 = -Infinity;
    for (let k = start; k < end; k++) { if (out[k] > m1) m1 = out[k]; if (demodDiffed[k] > m2) m2 = demodDiffed[k]; }
    if (m2 < m1) for (let k = start; k < end; k++) out[k] = demodDiffed[k];
  }
  return out;
}

/** shift_chroma_and_remove_dc port (vhsdecode/chroma.py). */
export function shiftChromaAndRemoveDc(data, move) {
  const n = data.length;
  move = ((move % n) + n) % n;
  const out = new Float64Array(n);
  if (move === 0) {
    let mean = 0;
    for (let i = 0; i < n; i++) mean += data[i];
    mean /= n;
    for (let i = 0; i < n; i++) out[i] = data[i] - mean;
    return out;
  }
  let mean = 0;
  for (let i = 0; i < n; i++) {
    out[(i + move) % n] = data[i];
    mean += data[i];
  }
  mean /= n;
  for (let i = 0; i < n; i++) out[i] -= mean;
  return out;
}

export class VHSRFDecode {
  constructor(fmt, opts = {}) {
    this.fmt = fmt;
    this.sys = fmt.sys;
    this.rf = fmt.rf;
    this.fs = opts.fs ?? 40e6;            // upstream operates at 40 MHz
    this.freqHalf = this.fs / 2;          // Hz half-bandwidth (20 MHz)
    this.blocklen = BLOCKLEN;
    this.opts = {
      fmAudioNotch: opts.fmAudioNotch ?? 0,
      highBoost: opts.highBoost ?? this.rf.boostBpfMult ?? null,
      disableDiffDemod: opts.disableDiffDemod ?? false,
      colorUnder: opts.colorUnder ?? true,
      chromaSource: opts.chromaSource ?? 'demod',
    };
    this._buildFilters();
  }

  iretohz(ire) { return this.sys.ire0 + this.sys.hzIre * ire; }
  hztoire(hz) { return (hz - this.sys.ire0) / this.sys.hzIre; }

  _buildFilters() {
    const DP = this.rf, blk = this.blocklen, nyq = this.freqHalf, fs = this.fs;
    const F = (this.Filters = {});

    F.hilbert = buildHilbert(blk);

    // --- RFVideo (whole-spectrum magnitude), port of _computevideofilters_b ---
    let rfVideo;
    if (DP.videoBpfSupergauss) {
      const half = [];
      for (let k = 0; k < blk / 2; k++) {
        const f = (nyq * k) / (blk / 2);
        half.push(supergauss(f, DP.videoBpfHigh - DP.videoBpfLow, DP.videoBpfOrder ?? 1, (DP.videoBpfHigh + DP.videoBpfLow) / 2));
      }
      rfVideo = new Float64Array(blk);
      rfVideo.set(half);
      for (let i = 0; i < half.length; i++) rfVideo[blk - 1 - i] = half[i];
      // upstream: gen_bpf_supergauss(...)[:-1] then concat(flip) — equivalent
    } else {
      let yFm = null;
      if (DP.videoBpfOrder) {
        const sos = butterSOS(DP.videoBpfOrder, [DP.videoBpfLow / nyq, DP.videoBpfHigh / nyq], 'bandpass', fs);
        yFm = magSpectrum(filtfftSOS(sos, blk, true));
      }
      const lpSOS = butterSOS(DP.videoLpfExtraOrder, DP.videoLpfExtra / nyq, 'lowpass', fs);
      const hpSOS = butterSOS(DP.videoHpfExtraOrder, DP.videoHpfExtra / nyq, 'highpass', fs);
      const yLp = magSpectrum(filtfftSOS(lpSOS, blk, true));
      const yHp = magSpectrum(filtfftSOS(hpSOS, blk, true));
      rfVideo = new Float64Array(blk);
      for (let i = 0; i < blk; i++) rfVideo[i] = (yFm ? yFm[i] : 1) * yLp[i] * yHp[i];
    }
    if (DP.videoRfPeakFreq) {
      const pk = peakingBiquad(DP.videoRfPeakFreq / nyq, DP.videoRfPeakGain ?? 3, (DP.videoRfPeakBandwidth ?? 2.5e6) / nyq);
      const resp = magSpectrum(filtfft(pk.b, pk.a, blk, true));
      for (let i = 0; i < blk; i++) rfVideo[i] *= resp[i];
    }
    if (this.opts.fmAudioNotch > 0 && DP.fmAudioChannel0Freq) {
      for (const fc of [DP.fmAudioChannel0Freq, DP.fmAudioChannel1Freq]) {
        const nf = iirnotch(fc / nyq, this.opts.fmAudioNotch);
        const resp = magSpectrum(filtfft(nf.b, nf.a, blk, true));
        for (let i = 0; i < blk; i++) rfVideo[i] *= resp[i];
      }
    }
    if (DP.boostRfLinear0 !== null && DP.boostRfLinear0 !== undefined) {
      const ramp = genRampFilter(DP.startRfLinear ?? DP.colorUnderCarrier, DP.boostRfLinear0, DP.boostRfLinear20 ?? 1, nyq, blk);
      for (let i = 0; i < blk; i++) rfVideo[i] *= ramp[i];
      if (DP.boostRfLinearDouble) for (let i = 0; i < blk; i++) rfVideo[i] *= ramp[i];
    }
    F.RFVideo = rfVideo;

    F.RFTop = butterSOS(1, [DP.boostBpfLow / nyq, DP.boostBpfHigh / nyq], 'bandpass', fs);

    // --- main video de-emphasis (FMDeEmphasisB via filtfft, rfft-half) ---
    const deemp = fmDeemphasisB(fs, DP.deemphGain, DP.deemphMid, DP.deemphQ);
    const deempHalf = filtfft(deemp.b, deemp.a, blk, false);

    // --- video LPF ---
    let lpfHalfMag;
    if (DP.videoLpfSupergauss) {
      const n = blk / 2 + 1;
      lpfHalfMag = new Float64Array(n);
      for (let k = 0; k < n; k++) lpfHalfMag[k] = supergauss((nyq * k) / (blk / 2), DP.videoLpfFreq, DP.videoLpfOrder);
    } else {
      const sos = butterSOS(DP.videoLpfOrder, DP.videoLpfFreq / nyq, 'lowpass', fs);
      lpfHalfMag = magSpectrum(filtfftSOS(sos, blk, false));
    }

    // --- custom luma filters (SVHS analog + shelf) ---
    let customRe = new Float64Array(blk / 2 + 1).fill(1), customIm = new Float64Array(blk / 2 + 1);
    if (DP.videoCustomLumaFilters) {
      customRe.fill(1); customIm.fill(0);
      for (const f of DP.videoCustomLumaFilters) {
        let resp;
        if (f.type === 'analog') resp = genAnalogFilter(f.zerosTau, f.polesTau, fs, blk);
        else {
          const sh = genShelf(f.midfreq, f.gain, f.type === 'highshelf' ? 'high' : 'low', fs, f.q);
          resp = filtfft(sh.b, sh.a, blk, false);
        }
        for (let k = 0; k < customRe.length; k++) {
          const nr = customRe[k] * resp.re[k] - customIm[k] * resp.im[k];
          const ni = customRe[k] * resp.im[k] + customIm[k] * resp.re[k];
          customRe[k] = nr; customIm[k] = ni;
        }
      }
    }

    const nHalf = blk / 2 + 1;
    const fVideoRe = new Float64Array(nHalf), fVideoIm = new Float64Array(nHalf);
    for (let k = 0; k < nHalf; k++) {
      const r = deempHalf.re[k] * lpfHalfMag[k], i = deempHalf.im[k] * lpfHalfMag[k];
      fVideoRe[k] = r * customRe[k] - i * customIm[k];
      fVideoIm[k] = r * customIm[k] + i * customRe[k];
    }
    F.FVideo = { re: fVideoRe, im: fVideoIm };

    // 0.5 MHz FIR for sync detection (firwin 65 taps, offset 32)
    const fir05 = firwinLP(65, 0.5e6 / nyq);
    F.F05_offset = 32;
    const f05 = filtfft(Array.from(fir05), [1], blk, false);
    const fv05Re = new Float64Array(nHalf), fv05Im = new Float64Array(nHalf);
    for (let k = 0; k < nHalf; k++) {
      const r = lpfHalfMag[k] * deempHalf.re[k], i = lpfHalfMag[k] * deempHalf.im[k];
      fv05Re[k] = r * f05.re[k] - i * f05.im[k];
      fv05Im[k] = r * f05.im[k] + i * f05.re[k];
    }
    F.FVideo05 = { re: fv05Re, im: fv05Im };

    F.FEnvPost = butterSOS(1, 700000 / nyq, 'lowpass', fs);

    // --- chroma block filter gain |H|^2 (FVideoBurstF) ---
    const ccBand = butterSOS(DP.chromaBpfOrder ?? 4,
      [DP.chromaBpfLower / nyq, (DP.chromaBpfUpper ?? 1.3e6) / nyq], 'bandpass', fs);
    // get_chroma_bandpass uses cc_freq*bpf_under_ratio as upper edge:
    const upperHz = DP.colorUnderCarrier * ((DP.chromaBpfUpper ?? 1.3e6) / DP.colorUnderCarrier);
    const ccBand2 = butterSOS(DP.chromaBpfOrder ?? 4, [DP.chromaBpfLower / nyq, upperHz / nyq], 'bandpass', fs);
    F.FVideoBurst = ccBand2; // identical edges; kept for clarity vs upstream
    const burstResp = sosFreqz(ccBand2, blk, true);
    const gain = new Float64Array(nHalf);
    for (let k = 0; k < nHalf; k++) gain[k] = burstResp.re[k] ** 2 + burstResp.im[k] ** 2;
    F.FVideoBurstF = gain;

    // --- final chroma bandpass around fsc (FChromaFinal, SOS at 4fsc rate) ---
    const outHalfMhz = 2 * this.sys.fscMhz;
    const bandLow = this.sys.fscMhz - (DP.colorUnderCarrier / 1e6) * 0.9;
    const bandHigh = this.sys.fscMhz + (DP.colorUnderCarrier / 1e6) * 0.75;
    F.FChromaFinal = butterSOS(4, [bandLow / outHalfMhz, bandHigh / outHalfMhz], 'bandpass', 2 * outHalfMhz * 1e6);

    // --- chroma heterodyne table + fsc waves (ChromaAFC.genHetC_direct) ---
    const fieldlen = this.sys.outlinelen * Math.max(...this.sys.fieldLines);
    this.fieldlen = fieldlen;
    const hetScale = (this.sys.fscMhz + DP.colorUnderCarrier / 1e6) / (4 * this.sys.fscMhz);
    this.chromaHeterodyne = [];
    for (let p = 0; p < 4; p++) {
      const t = new Float32Array(fieldlen);
      for (let n = 0; n < fieldlen; n++) t[n] = -Math.cos(2 * Math.PI * hetScale * n + p * Math.PI / 2);
      this.chromaHeterodyne.push(t);
    }
    this.fscWave = new Float32Array(fieldlen);
    this.fscCosWave = new Float32Array(fieldlen);
    for (let n = 0; n < fieldlen; n++) {
      const a = 2 * Math.PI * (this.sys.fscMhz / (4 * this.sys.fscMhz)) * n;
      this.fscWave[n] = Math.sin(a);
      this.fscCosWave[n] = Math.cos(a);
    }
  }

  /**
   * One 32768-sample block. `data` is Float64Array(blocklen) (real RF).
   * Returns {demod, demod05, demodBurst} Float64Arrays(blocklen).
   * Envelope computation follows upstream (including its |real| quirk);
   * high-boost is applied only when boost_bpf_mult is set (off for VHS).
   */
  demodBlock(data) {
    const blk = this.blocklen, F = this.Filters;
    const re = new Float64Array(blk), im = new Float64Array(blk);
    re.set(data.subarray(0, blk));
    fft(re, im, false);

    for (let i = 0; i < blk; i++) { re[i] *= F.RFVideo[i]; im[i] *= F.RFVideo[i]; }

    // analytic signal (hilbert multiplier)
    const hre = new Float64Array(blk), him = new Float64Array(blk);
    for (let i = 0; i < blk; i++) { hre[i] = re[i] * F.hilbert[i]; him[i] = im[i] * F.hilbert[i]; }
    fft(hre, him, true); // analytic (complex)

    // envelope: |real part| rolled by 4, sosfiltfilt FEnvPost (upstream quirk preserved)
    const envIn = new Float64Array(blk);
    for (let i = 0; i < blk; i++) envIn[i] = Math.abs(hre[(i - 4 + blk) % blk]);
    const envelope = sosfiltfilt(F.FEnvPost, envIn);

    if (this.opts.highBoost) {
      let envMean = 0;
      for (let i = 0; i < blk; i++) envMean += envelope[i];
      envMean /= blk;
      if (!envelope.some((v) => v === 0)) {
        // filtered real RF via RFTop, scaled by env, added back in FFT domain
        const fre = new Float64Array(blk), fim = new Float64Array(blk);
        for (let i = 0; i < blk; i++) { fre[i] = re[i]; fim[i] = im[i]; }
        fft(fre, fim, true);
        const hp = sosfiltfilt(F.RFTop, fre);
        const scaled = new Float64Array(blk);
        for (let i = 0; i < blk; i++) scaled[i] = hp[i] * ((envMean * 0.9) / envelope[i]);
        const sre = Float64Array.from(scaled), sim = new Float64Array(blk);
        fft(sre, sim, false);
        const boost = this.opts.highBoost;
        for (let i = 0; i < blk; i++) { re[i] += sre[i] * boost; im[i] += sim[i] * boost; }
        // recompute analytic signal with boost included
        for (let i = 0; i < blk; i++) { hre[i] = re[i] * F.hilbert[i]; him[i] = im[i] * F.hilbert[i]; }
        fft(hre, him, true);
      }
    }

    // FM demodulation
    let demod = unwrapHilbert(hre, him, this.fs);

    if (!this.opts.disableDiffDemod) {
      const checkValue = this.iretohz(100) * 2;
      let mx = -Infinity;
      for (let i = 20; i < blk - 20; i++) if (demod[i] > mx) mx = demod[i];
      if (mx > checkValue) {
        // diffed analytic signal: ediff1d(hilbert, to_begin=0)
        const dre = new Float64Array(blk), dim = new Float64Array(blk);
        for (let i = 1; i < blk; i++) { dre[i] = hre[i] - hre[i - 1]; dim[i] = him[i] - him[i - 1]; }
        const demodB = unwrapHilbert(dre, dim, this.fs);
        demod = replaceSpikes(demod, demodB, checkValue);
      }
    }

    // video de-emphasis + LPF in FFT domain
    const demodHalf = rfft(demod, blk);
    const outRe = new Float64Array(nHalfOf(blk)), outIm = new Float64Array(nHalfOf(blk));
    for (let k = 0; k < outRe.length; k++) {
      outRe[k] = demodHalf.re[k] * F.FVideo.re[k] - demodHalf.im[k] * F.FVideo.im[k];
      outIm[k] = demodHalf.re[k] * F.FVideo.im[k] + demodHalf.im[k] * F.FVideo.re[k];
    }
    const outVideo = irfft(outRe, outIm, blk);

    // 0.5 MHz sync channel, rolled by -F05_offset
    const o05Re = new Float64Array(nHalfOf(blk)), o05Im = new Float64Array(nHalfOf(blk));
    for (let k = 0; k < o05Re.length; k++) {
      o05Re[k] = demodHalf.re[k] * F.FVideo05.re[k] - demodHalf.im[k] * F.FVideo05.im[k];
      o05Re[k] = demodHalf.re[k] * F.FVideo05.re[k] - demodHalf.im[k] * F.FVideo05.im[k];
      o05Im[k] = demodHalf.re[k] * F.FVideo05.im[k] + demodHalf.im[k] * F.FVideo05.re[k];
    }
    const out05raw = irfft(o05Re, o05Im, blk);
    const out05 = new Float64Array(blk);
    for (let i = 0; i < blk; i++) out05[i] = out05raw[(i + F.F05_offset) % blk];

    // chroma (color-under) block filter with |H|^2 gain + shift/DC removal.
    // Upstream filters the raw RF block here (color_under branch); that path
    // relies on tape waveform distortion products and yields ~no signal for
    // ideal FM (verified empirically). The VCR-standard path — bandpassing
    // the discriminator output (upstream's own non-color-under branch uses
    // out_video the same way) — is therefore the default; selectable via
    // opts.chromaSource = 'raw' for exact upstream behaviour.
    const chromaSource = this.opts.chromaSource === 'raw'
      ? data
      : (this.opts.colorUnder ? demod : outVideo);
    const cHalf = rfft(chromaSource, blk);
    for (let k = 0; k < cHalf.re.length; k++) { cHalf.re[k] *= F.FVideoBurstF[k]; cHalf.im[k] *= F.FVideoBurstF[k]; }
    const chromaRaw = irfft(cHalf.re, cHalf.im, blk);
    const move = Math.round(this.rf.chromaOffset * (this.fs / 40e6));
    const outChroma = shiftChromaAndRemoveDc(chromaRaw, move);

    return { demod: outVideo, demod05: out05, demodBurst: outChroma, envelope };
  }

  /**
   * Demodulate rf[start..end) (Float32Array/64Array at this.fs).
   * Overlap-save: blocks are processed on a grid starting 2048 samples before
   * `start`; the first/last 1024 samples of each block are discarded exactly
   * as upstream (blockcut / blockcut_end). Callers should request >=2048
   * samples of context beyond the region they actually consume.
   */
  demodRange(rf, start, end, onProgress) {
    const len = end - start;
    const demod = new Float32Array(len), demod05 = new Float32Array(len), demodBurst = new Float32Array(len);
    const stride = this.blocklen - BLOCKCUT - BLOCKCUT_END;
    const ctx = 2048;
    let bs = start - ctx;
    const totalBlocks = Math.ceil((len + ctx) / stride);
    let done = 0;
    const block = new Float64Array(this.blocklen);
    while (bs < end) {
      block.fill(0);
      const s0 = Math.max(0, bs), s1 = Math.min(rf.length, bs + this.blocklen);
      if (s1 > s0) block.set(rf.subarray(s0, s1), s0 - bs);
      const { demod: d, demod05: d05, demodBurst: db } = this.demodBlock(block);
      const validStart = bs + BLOCKCUT;
      const validEnd = Math.min(end, validStart + stride);
      const copyFrom = Math.max(start, validStart);
      if (validEnd > copyFrom) {
        const srcOff = copyFrom - validStart + BLOCKCUT;
        const dstOff = copyFrom - start;
        demod.set(d.subarray(srcOff, srcOff + (validEnd - copyFrom)), dstOff);
        demod05.set(d05.subarray(srcOff, srcOff + (validEnd - copyFrom)), dstOff);
        demodBurst.set(db.subarray(srcOff, srcOff + (validEnd - copyFrom)), dstOff);
      }
      bs += stride;
      if (++done % 8 === 0 && onProgress) onProgress(done / totalBlocks);
    }
    if (onProgress) onProgress(1);
    return { demod, demod05, demodBurst };
  }
}

function nHalfOf(blk) { return blk / 2 + 1; }

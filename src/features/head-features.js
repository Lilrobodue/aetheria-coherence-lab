// features/head-features.js
// HEAD regime features from Doc 2 §4.
// EEG band powers, Individual Alpha Frequency (IAF), frontal alpha asymmetry,
// and fNIRS hemodynamic features.
//
// Only sensors that are touching the head are used, and only their still, clean seconds,
// averaged over the last 24 seconds.

import { EEG_BANDS } from './eeg-contact.js';
import { mean } from '../math/stats.js';

const BN = Object.keys(EEG_BANDS);
const WINDOW_LOOKS = 24; // one look a second
const MIN_LOOKS = 6;
const JOLT_DB = 9;       // a second this much louder than usual is movement, not brain

// Middle of each band on a log scale, for the slope that every brain signal has.
const MID = { delta: 2, theta: 5.66, alpha: 10.2, beta: 19.7, gamma: 36.7 };
/** Level a band would have if it simply lay on the slope between two others. */
function onSlope(level, a, b, x) {
  const u = Math.log(MID[x] / MID[a]) / Math.log(MID[b] / MID[a]);
  return level[a] * (1 - u) + level[b] * u;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

function cleanLooks(list, n) {
  const good = list.filter((l) => l.why === 'good');
  if (!good.length) return [];
  const usual = median(good.map((l) => l.total));
  return list.slice(-n).filter((l) => l.why === 'good' && l.total < usual + JOLT_DB);
}

/**
 * @param {EegContact} contact
 * @param {object|null} fnirs - { hbO, hbR } latest values, or null
 * @param {number|null} iaf - Individual Alpha Frequency once known
 * @returns {object|null} null when the headband is not on a head
 */
export function computeHeadFeatures(contact, fnirs, iaf) {
  if (!contact || !contact.onHead) return null;

  const per = {};
  for (const c of contact.good) {
    const use = cleanLooks(contact.looks[c], WINDOW_LOOKS);
    if (use.length < MIN_LOOKS) continue;
    const power = {}, level = {};
    for (const b of BN) { power[b] = mean(use.map((l) => l.power[b])); level[b] = mean(use.map((l) => l.level[b])); }
    per[c] = { power, level, use };
  }
  const chans = Object.keys(per);
  if (chans.length < 2) return null;

  const power = {}, level = {};
  for (const b of BN) {
    power[b] = mean(chans.map((c) => per[c].power[b]));
    level[b] = mean(chans.map((c) => per[c].level[b]));
  }
  const totalPower = BN.reduce((s, b) => s + power[b], 0);

  // How far each rhythm stands above the plain slope, in dB. Noise of any colour gives about 0.
  const alphaAbove = level.alpha - onSlope(level, 'theta', 'beta', 'alpha');
  const thetaAbove = level.theta - onSlope(level, 'delta', 'gamma', 'theta');
  const betaAbove  = level.beta  - onSlope(level, 'delta', 'gamma', 'beta');

  // Alpha share over the last few seconds, for comparing its ups and downs with the heartbeat.
  const recent = chans.flatMap((c) => cleanLooks(contact.looks[c], 3));
  const alphaNow = recent.length
    ? mean(recent.map((l) => l.power.alpha / BN.reduce((s, b) => s + l.power[b], 0))) : null;

  // Individual Alpha Frequency: the peak between 8 and 13 Hz of the averaged spectrum.
  let peak = iaf || null;
  if (!peak) {
    const bins = per[chans[0]].use[0].alphaBins.map((_, k) => mean(chans.flatMap((c) => per[c].use.map((l) => l.alphaBins[k]))));
    let at = -1;
    for (let k = 2; k <= 12; k++) if (bins[k] >= bins[k - 1] && bins[k] >= bins[k + 1] && (at < 0 || bins[k] > bins[at])) at = k;
    if (at >= 0 && alphaAbove > 1) peak = 7 + at * 0.5;
  }

  const hb = fnirs && isFinite(fnirs.hbO) && isFinite(fnirs.hbR) ? fnirs : null;
  return {
    ...power,
    totalPower,
    alphaPowerNorm: totalPower > 0 ? power.alpha / totalPower : 0,
    thetaAlphaRatio: power.alpha > 0 ? power.theta / power.alpha : 0,
    betaPower: totalPower > 0 ? power.beta / totalPower : 0,
    alphaAbove, thetaAbove, betaAbove, alphaNow,
    alphaLag: 2.8, // the middle of those looks was this long ago
    // Right minus left, only when both forehead sensors touch.
    frontalAlphaAsymmetry: per.AF7 && per.AF8 ? Math.log(per.AF8.power.alpha) - Math.log(per.AF7.power.alpha) : null,
    iaf: peak,
    hbO: hb ? hb.hbO : null, hbR: hb ? hb.hbR : null,
    hbT: hb ? hb.hbO + hb.hbR : null, hbDiff: hb ? hb.hbO - hb.hbR : null,
    settled: Math.min(...chans.map((c) => per[c].use.length)) >= 16,
  };
}

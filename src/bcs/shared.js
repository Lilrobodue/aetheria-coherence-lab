// bcs/shared.js
// How far three lines move as one, with luck taken off. 0 = what slid-apart copies of the same
// lines give, 1 = fully shared. Each of the three BCS parts is measured the same way.

import { kuramotoFromEnvelopes } from './kuramoto.js';
import { multivariateEMD, sharedFromIMFs } from './memd.js';
import { mutualInformation } from './mutual-information.js';
import { shiftLine, chanceShifts } from '../coherence/lines.js';

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const aboveLuck = (seen, luck) => Math.max(0, Math.min(1, (seen - luck) / (1 - luck)));

/**
 * @param {Float64Array[]} lines - three prepared lines of the same length
 * @returns {{kuramoto:number, sharedEnergy:number|null, sharedEnergyQuality:string, mutualInfo:number}}
 */
export function sharedAboveChance(lines) {
  const [a, b, c] = lines;
  const slid = chanceShifts(a.length);
  const versus = (measure) => aboveLuck(measure(a, b, c), mean(slid.map(([i, j]) => measure(a, shiftLine(b, i), shiftLine(c, j)))));

  const kuramoto = versus(kuramotoFromEnvelopes);

  // Mutual information, in nats, turned into the share of one line's movement the other explains.
  const info = (x, y, z) => (mutualInformation(x, y) + mutualInformation(y, z) + mutualInformation(x, z)) / 3;
  const extra = Math.max(0, info(a, b, c) - mean(slid.map(([i, j]) => info(a, shiftLine(b, i), shiftLine(c, j)))));
  const mutualInfo = 1 - Math.exp(-2 * extra);

  let sharedEnergy = null, sharedEnergyQuality = 'ok';
  const imfs = multivariateEMD(lines);
  const seen = sharedFromIMFs(imfs, 0, 0);
  if (seen.value === null) sharedEnergyQuality = seen.quality;
  else sharedEnergy = aboveLuck(seen.value, mean(slid.map(([i, j]) => sharedFromIMFs(imfs, i, j).value)));

  return { kuramoto, sharedEnergy, sharedEnergyQuality, mutualInfo };
}

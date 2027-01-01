// vest/pitch.js
// Which pitch the vest plays for a tone. The vest is rated 1 to 250 Hz, so a tone comes down
// whole octaves until it lies between 45 and 90 Hz (Flow rises to 99): felt deep in the chest, above the
// band the heart strap listens in, and below the 104 to 151 Hz that a strap can mistake for beats.

/** The pitch when there has been no tone yet: the one for 528 Hz. */
export const NO_TONE_PITCH = 66;

/** 528 -> 66, 963 -> 60.2, 174 -> 87. Always in [45, 90). */
export function bodyPitch(hz) {
  if (!(hz > 0 && isFinite(hz))) return NO_TONE_PITCH;
  let p = hz;
  while (p >= 90) p /= 2;
  while (p < 45) p *= 2;
  return p;
}

/** The two pitches Flow moves between, a fifth apart: the fifth below where there is room, otherwise the fifth above. */
export function flowPitches(hz) {
  const p = bodyPitch(hz);
  return p / 1.5 >= 45 ? { low: p / 1.5, high: p } : { low: p, high: p * 1.5 };
}

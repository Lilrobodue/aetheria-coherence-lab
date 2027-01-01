# Aetheria Coherence Lab

Browser-based adaptive biofield entrainment system.

> TODO: Full project description, setup instructions, and usage guide.

## The vest

The Lab can play on a Woojer Vest 4 (or a Strap 3) with the control **Vest: Off, Tone, Flow, Hug**.

- **Tone**: a steady hum on the chest. When a tone plays, it is that tone some octaves lower.
- **Flow**: a swell to breathe with. It starts near the pace of your heart's wave and slows to 6 breaths a minute. If you go slower by yourself and that wave shows it clearly, the vest follows you, down to 3, and comes back up when you do. Without the heart strap it stays at a gentle 10.
- **Hug**: a slow beat, set slower than your heart, at most 65 a minute. It is the vest's beat, not yours.

Cable from the phone or PC into the vest's 3.5 mm input, headphones into the vest, the heart strap on the skin underneath. Charge the vest only with its own charger, in the rear port. Do not use it with a pacemaker, a defibrillator or any other implanted or attached medical device.

`src/vest-check.html` looks into one question: does my strap hear my vest? More in `docs/01_hardware_dataflow.md`, sections 1.4 to 1.6.

Tests run with Node, one file at a time: `node tests/vest-screens.test.mjs`.

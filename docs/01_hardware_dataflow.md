# Aetheria Adaptive System — Hardware & Data Flow Architecture

**Document 1 of 5** · Spec for Axel · v0.1

---

## Purpose

Define the physical sensor stack, data ingestion pipeline, and synchronization layer for the closed-loop Aetheria adaptive prescription system. This document is the foundation; the Coherence Scoring spec and State Machine spec build on top of it.

---

## 1. Sensor Stack

### 1.1 Polar H10 (Chest)
- **Role:** HEART regime (direct) + GUT regime (vagal inference)
- **Signals:**
  - Raw ECG @ 130 Hz (single lead)
  - R-R intervals @ event rate (~1 Hz average)
- **Transport:** Bluetooth Low Energy (BLE), Polar H10 GATT service
- **Why this device:** Cleanest consumer ECG available, well-validated for HRV research, supports both raw ECG stream and R-R intervals natively.

### 1.2 Muse S Athena (Head)
- **Role:** HEAD regime
- **Signals:**
  - EEG @ 256 Hz, 4 channels: TP9, AF7, AF8, TP10
  - fNIRS (HbO/HbR) over PFC, ~10 Hz
  - PPG @ 64 Hz (forehead, secondary cardiac signal)
  - IMU (accelerometer/gyro) @ 52 Hz (motion artifact rejection)
- **Transport:** BLE, Muse GATT service
- **Why this device:** Already in the Aetheria ecosystem, fNIRS adds a slow hemodynamic confirmation channel that complements fast EEG.

### 1.3 Binaural Audio Output (Aetheria player, upgraded)
- **Role:** Auditory stimulus delivery — plays the 27-frequency library binaurally
- **Delivery mode:** **Binaural beats**, not mono carrier. For each target frequency `f`, the player generates two carrier tones — one in each ear — whose difference equals `f`. Carriers are placed in the user's most sensitive hearing range (typically 200–400 Hz base), chosen per-frequency to keep both carriers comfortable.
- **Why binaural:** The brain reconstructs the difference frequency internally as a phantom tone, which engages bilateral auditory cortex and drives entrainment more effectively than a mono tone at the same frequency — especially for the lower GUT-regime frequencies that would otherwise be hard to render audibly.
- **Required hooks:** Must emit a real-time event stream containing:
  - `track_id`
  - `regime` (GUT / HEART / HEAD)
  - `frequency_hz` (the target — i.e. the binaural difference)
  - `carrier_left_hz`
  - `carrier_right_hz`
  - `digital_root` (3, 6, or 9)
  - `playback_position_ms`
  - `volume`
- **Headphone requirement:** Binaural delivery requires stereo headphones. The system must verify stereo audio routing at startup and refuse to enter BASELINE if mono is detected.

### 1.4 Haptic Output Channel: Woojer Vest 4
- **Role:** the part of the session that is felt. The vest plays a voice of its own, lower than the tones in the ears.
- **Hardware:** Woojer Vest 4. Six transducers: left and right on the chest, the back and the hips. Rated **1 to 250 Hz**, not the 800 Hz of the older Strap 3. Volume (for the headphones) and Sensation (for the vibration) have their own buttons. *(maker's manual)*
- **A Strap 3 still works.** It plugs in with a splitter as before, and the vest control plays on it too. It has one transducer, so there is no left and right.
- **Worn:** the Polar H10 goes on the skin, under the vest, with its pads wet.

**What it plays** (the Vest control: Off, Tone, Flow, Hug)

| | What is felt | What sets it |
|---|---|---|
| Off | What the headphones get, as before the vest control existed | The tones |
| Tone | The tone, octaves lower, as a steady hum that breathes very slightly | The tone that plays, or the last one |
| Flow | A swell that rises, crests and sinks. Someone who chose so in the Vest check also feels a gentle sway from side to side around the crest | A breathing pace that starts near the pace of the heart's wave and slows to 6 a minute. If that wave is clear and slower than the vest, the vest follows it, down to 3. Without the strap it stays at a gentle 10 |
| Hug | A slow lub-dub over a faint hum | The heart rate measured while the vest is silent: about a fifth slower, at most 65 a minute |

**Body pitch.** A tone reaches the body whole octaves lower, between 45 and 90 Hz (528 → 66, 963 → 60.2, 174 → 87). Flow moves through a fifth and rises to 99 Hz at most. Reasons:
- it is felt deep in the chest;
- it lies above the strap's own listening band, which ends at 40 Hz;
- it keeps away from 104 to 151 Hz, where a strap that samples 130 times a second can take a hum for heartbeats;
- it is never exactly 64 Hz, because the headband's light sensor samples 64 times a second.

**Strength.** All that the vest voice plays peaks at 0.08, and the tones (0.17) play 2 dB softer while the vest is on, so the limiter never bends the sound. The closing heartbeat is then as strong as the vest, not as the tone. The app never turns it up to be felt more. That is what Sensation is for: set Volume for the ears first, then Sensation for the feeling, and start low.

**What it cannot do.** With two channels the vest can swell, brighten, sink and sway. It cannot move a feeling up or down the body. The ring on the screen is Aetheria's picture of the heart's field, not a measurement.

**Who should not use it.** The vest holds strong magnets: not with a pacemaker, a defibrillator or any other implanted or attached medical device. The card before the first use lists who should ask a doctor first.

**Required event stream** (`Aetheria_Haptic`): the metadata of the audio stream, plus `haptic_frequency_hz` (the body pitch) and `transducer_id` ("woojer_vest_4" while the vest control is on, "woojer_strap_3" while it is Off). Once a second, `Aetheria_Vest` says what the vest does, why, and when each thump was played.

### 1.5 Audio Routing Topology

The sensors stream over Bluetooth Low Energy. The sound goes by cable: from the phone or PC into the vest's **3.5 mm input**, and the headphones plug **into the vest**. No splitter.

```
              ┌──────────────────────┐
              │     Phone or PC      │
              └──┬────────────────┬──┘
       Bluetooth │                │ 3.5 mm out (stereo)
       (BLE data)│                │
          ┌──────┴─────┐          ▼
          ▼            ▼     ┌──────────────────┐
       ┌─────┐   ┌────────┐  │  Woojer Vest 4   │
       │ H10 │   │  Muse  │  │  3.5 mm in       │
       └─────┘   │ Athena │  │  headphones out ─┼──▶ Headphones (stereo)
                 └────────┘  └──────────────────┘
```

- **Wired, not Bluetooth.** Bluetooth sound comes late, by a different amount on every device, and its codecs are not made for very low pitches. The app writes down when each thump was played, and needs to be right about it. The cable also leaves Bluetooth to the two sensors.
- **Charging:** only with the vest's own charger, in the **rear** port. The front USB-C port is for sound and must not be used to charge. *(maker's manual)*
- **Left and right** reach the headphones and the vest alike. Each ear gets one steady carrier, and the distance between them is the tone. The vest voice is the same on both sides, apart from Flow's sway around the crest, for someone who chose it.
- **While the vest control is on**, the two carriers sit at 300 Hz instead of 200, above what the vest plays. So the body feels the vest voice and not a lopsided 200 Hz hum. The distance between the ears is unchanged.
- **More than two channels?** The Vest check page shows how many channels the sound output reports. If it is ever more than 2, front and back could be played apart.

### 1.6 Does the strap hear the vest?

The vest shakes the chest the strap listens on. A thump counted as a heartbeat would change the heart rate, HEART and GUT. So:
- the heart rate that sets Hug's beat is only read while the vest is silent;
- while Hug beats, two echo checks run all the time (do beats keep coming at the same moment after a thump, and do odd beats follow thumps);
- after an alarm, HEART and GUT are not read while Hug beats, until a check finds nothing. After a second alarm Hug no longer follows the heart;
- **Vest check** (`vest-check.html`, linked in the vest's panel) tests it for one person, one strap and one strength: two minutes quiet, Hug, quiet, Flow, then an answer with its numbers and a file.

---

## 2. Sync Layer — Lab Streaming Layer (LSL)

All sensor and event streams flow through **LSL** (Lab Streaming Layer). This is non-negotiable: LSL provides sub-millisecond synchronization across heterogeneous devices and is the de facto standard in biosignal research.

### 2.1 LSL Inlets (incoming streams)

| Stream Name        | Source         | Type   | Channels | Rate     |
|--------------------|----------------|--------|----------|----------|
| `Aetheria_ECG`     | Polar H10      | float  | 1        | 130 Hz   |
| `Aetheria_RR`      | Polar H10      | float  | 1        | irregular|
| `Aetheria_EEG`     | Muse S Athena  | float  | 4        | 256 Hz   |
| `Aetheria_fNIRS`   | Muse S Athena  | float  | 4–8      | 10 Hz    |
| `Aetheria_PPG`     | Muse S Athena  | float  | 1        | 64 Hz    |
| `Aetheria_IMU`     | Muse S Athena  | float  | 6        | 52 Hz    |
| `Aetheria_Audio`   | Player         | string | 1        | event    |
| `Aetheria_Haptic`  | Haptic engine  | string | 1        | event    |

### 2.2 LSL Outlets (outgoing streams from the system)

| Stream Name             | Type   | Channels | Rate    |
|-------------------------|--------|----------|---------|
| `Aetheria_Features`     | float  | ~20      | 1 Hz    |
| `Aetheria_Coherence`    | float  | 4        | 1 Hz    |
| `Aetheria_State`        | string | 1        | event   |
| `Aetheria_Prescription` | string | 1        | event   |

### 2.3 Bridge implementations
- **Polar H10 → LSL:** use existing open-source bridges (e.g. `polar-h10-lsl`, or write a thin Python wrapper around `bleak` + `pylsl`)
- **Muse S Athena → LSL:** use `muse-lsl` (Alexandre Barachant's library) or the official Muse SDK with an LSL outlet wrapper
- **Audio → LSL:** modify the Aetheria player to publish a `pylsl` string outlet on track change and every 1 s of playback

---

## 3. Pipeline Stages

```
┌─────────────┐    ┌──────────┐    ┌──────────────┐    ┌───────────┐    ┌────────┐    ┌───────┐
│  Sensors    │───▶│   LSL    │───▶│   Buffer     │───▶│  Feature  │───▶│Coher-  │───▶│Policy │
│ H10 + Muse  │    │  Inlets  │    │ (ring, 60s)  │    │Extraction │    │ence    │    │Engine │
└─────────────┘    └──────────┘    └──────────────┘    └───────────┘    │Scoring │    └───┬───┘
                                                                        └────────┘        │
                                                                                          ▼
                                                                                   ┌────────────┐
                                                                                   │   Audio    │
                                                                                   │  Control   │
                                                                                   └────────────┘
```

### 3.1 Buffer (ring buffers per stream)
- 60-second rolling window for each inlet
- Lock-free single-producer/single-consumer where possible
- Aligned to LSL timestamps, NOT wall-clock time

### 3.2 Feature Extraction (runs at 1 Hz)
Reads the latest window from each buffer, computes the feature set defined in **Doc 2: Coherence Scoring Math**, publishes to `Aetheria_Features`.

### 3.3 Coherence Scoring (runs at 1 Hz)
Consumes features, computes the Triune Coherence Score (TCS) and per-regime coherence values, publishes to `Aetheria_Coherence`.

### 3.4 Policy Engine (runs at 1 Hz, decisions at slower cadence)
The state machine defined in **Doc 3**. Reads coherence stream, emits prescription events to `Aetheria_Prescription`, controls audio player.

### 3.5 Audio Control
Subscribes to `Aetheria_Prescription` events, transitions tracks, crossfades between frequencies, reports back via `Aetheria_Audio`.

---

## 4. Storage — Session Recordings

Every session writes a single **HDF5** file (or XDF, the LSL-native format — XDF is preferable for round-tripping back into LSL tools).

### 4.1 Required contents
- All raw LSL streams (ECG, EEG, fNIRS, PPG, IMU, RR)
- All derived streams (features, coherence, state, prescription, audio events)
- Session metadata: user ID, session ID, start/end timestamps, software version, sensor firmware versions, electrode quality scores at start
- User-reported felt-sense data (pre/post questionnaire as JSON sidecar)

### 4.2 File naming
```
sessions/{user_id}/{YYYY-MM-DD}_{session_id}.xdf
sessions/{user_id}/{YYYY-MM-DD}_{session_id}.meta.json
```

### 4.3 Why XDF
XDF preserves LSL's nanosecond timestamps and stream metadata losslessly. It can be replayed through LSL exactly as if the session were live, which means the policy engine can be re-run on historical data after rule changes — critical for refining the prescription engine without needing fresh sessions.

---

## 5. Hardware Quality Gates

Before any session begins, the system must verify:

1. **H10 contact quality** — RR variability sane (no flatlines, no impossible jumps), signal RMS within expected range
2. **Muse contact quality** — Muse SDK reports contact ≥ "good" on all 4 EEG channels
3. **fNIRS baseline** — HbO/HbR signal variance within sensor noise floor
4. **LSL sync verification** — measure clock offset across streams, must be < 10 ms
5. **Audio routing** — confirm playback device, volume calibration tone

If any gate fails: refuse to enter BASELINE state, surface specific failure to user with remediation hint.

---

## 6. Software Stack (recommended)

| Layer              | Library                          | Notes |
|--------------------|----------------------------------|-------|
| BLE                | `bleak` (Python)                 | Cross-platform |
| LSL                | `pylsl`                          | Bindings to liblsl |
| Signal processing  | `neurokit2`, `scipy`, `mne`      | NK2 for HRV, MNE for EEG |
| Numerical          | `numpy`, `numba` for hot loops   | |
| Storage            | `pyxdf` (read), `pylsl` (write)  | |
| State machine      | `transitions` (Python)           | Lightweight FSM |
| Audio              | existing Aetheria player + `pylsl` outlet hook | |
| Visualization      | `pyqtgraph` for live, `plotly` for review | |

Everything in Python keeps Axel's surface area small and matches the rest of the Aetheria codebase.

---

## 7. Deployment Target

- **Primary:** Olares One personal AI server (runs the pipeline + storage + Axel)
- **Edge:** ASUS ROG Phone 9 Pro can run a stripped-down version for portable sessions, syncing recordings back to Olares on reconnect
- **Sensors connect to:** whichever device is running the pipeline, via BLE

---

## 8. Open Questions for Joseph

1. Do you want **multi-user** session support (Joseph + Alisha synchronized session) in v1, or is that v2?

---

## Next Documents
- **Doc 2:** Coherence Scoring Math — feature definitions, regime scoring, Triune Coherence Score
- **Doc 3:** Adaptive Prescription State Machine — baseline → assess → entrain → evaluate → transition logic

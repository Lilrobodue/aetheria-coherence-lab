// recording/session-store.js
// Saves a session in this browser while it runs, so a reload, a crash or a flat battery cannot
// lose it. Every few seconds the new rows are added; nothing already saved is written again.
// Nothing leaves the device.

const DB = 'aetheria_lab_sessions';
const EVERY_MS = 5000;
const LOCK = 'aetheria-session-';

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export class SessionStore {
  constructor() { this._db = null; this._timer = null; this._recorder = null; this._letGo = null; this.ok = false; }

  async open() {
    try {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('sessions', { keyPath: 'id' });
        request.result.createObjectStore('rows', { autoIncrement: true }).createIndex('id', 'id');
      };
      this._db = await done(request);
      this.ok = true;
    } catch (e) {
      console.warn('Session saving is not available in this browser:', e);
    }
    return this;
  }

  /** Start saving what this recorder collects. */
  follow(recorder) {
    if (!this.ok) return;
    this._recorder = recorder;
    this._saved = {};
    this._claim(recorder.toJSON().metadata.sessionId);
    this.save();
    this._timer = setInterval(() => this.save(), EVERY_MS);
  }

  /**
   * Mark a session as running, so that another window of the app leaves it alone. The browser
   * itself drops the mark when this page closes or crashes.
   */
  _claim(id) {
    navigator.locks?.request(LOCK + id, () => new Promise((letGo) => { this._letGo = letGo; })).catch(() => {});
  }

  /** Save everything new. Resolves to true when it is written. */
  async save() {
    const r = this._recorder;
    if (!r) return false;
    const { metadata, streams } = r.toJSON();
    const rows = {};
    for (const [name, all] of Object.entries(streams)) {
      const from = this._saved[name] || 0;
      if (all.length > from) { rows[name] = all.slice(from); this._saved[name] = all.length; }
    }
    const tx = this._db.transaction(['sessions', 'rows'], 'readwrite');
    tx.objectStore('sessions').put({ id: metadata.sessionId, savedAt: Date.now(), metadata: structuredClone(metadata) });
    if (Object.keys(rows).length) tx.objectStore('rows').add({ id: metadata.sessionId, rows });
    return new Promise((resolve) => {
      tx.oncomplete = () => { this.ok = true; resolve(true); };
      tx.onabort = () => {
        // Full disk or similar: these rows are still in memory, so offer them again next time.
        for (const name of Object.keys(rows)) this._saved[name] -= rows[name].length;
        this.ok = false;
        console.warn('Could not save the session:', tx.error);
        resolve(false);
      };
    });
  }

  /** The recording is over: save the last rows and stop following. */
  async finish() {
    clearInterval(this._timer);
    const ok = await this.save();
    this._recorder = null;
    return ok;
  }

  /** The newest saved session that has not been dealt with and is not running in another window, whole, or null. */
  async latest() {
    if (!this._db) return null;
    const list = await done(this._db.transaction('sessions').objectStore('sessions').getAll());
    const running = new Set(((await navigator.locks?.query())?.held ?? []).map((l) => l.name));
    const newest = list.filter((s) => !running.has(LOCK + s.id)).sort((a, b) => b.savedAt - a.savedAt)[0];
    if (!newest) return null;
    const chunks = await done(this._db.transaction('rows').objectStore('rows').index('id').getAll(newest.id));
    return { ...assemble(newest.metadata, chunks), savedAt: newest.savedAt };
  }

  async remove(id) {
    this._letGo?.(); // dealt with: other windows need not mind it any more
    this._letGo = null;
    if (!this._db) return;
    const tx = this._db.transaction(['sessions', 'rows'], 'readwrite');
    tx.objectStore('sessions').delete(id);
    const keys = await done(tx.objectStore('rows').index('id').getAllKeys(id));
    for (const k of keys) tx.objectStore('rows').delete(k);
  }
}

/** Put saved pieces back together into one session. A session cut short gets its real end time. */
export function assemble(metadata, chunks) {
  const streams = {};
  for (const name of ['rr', 'eeg', 'ppg', 'fnirs', 'imu', 'features', 'coherence', 'state', 'prescription', 'bcs', 'audio', 'haptic']) streams[name] = [];
  for (const { rows } of chunks) for (const [name, list] of Object.entries(rows)) (streams[name] ||= []).push(...list);
  const meta = { ...metadata };
  if (!meta.endTime && meta.startTime) {
    const last = Math.max(0, ...Object.values(streams).map((s) => s[s.length - 1]?.t ?? 0));
    meta.endTime = new Date(new Date(meta.startTime).getTime() + last * 1000).toISOString();
    meta.endReason = meta.endReason || 'The page closed during the session';
  }
  return { metadata: meta, streams };
}

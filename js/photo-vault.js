/**
 * PhotoVault: IndexedDB photo persistence + synchronous iOS Share Sheet export.
 * Critical iOS Safari rule:
 *   File[] MUST be pre-built in memory before tap; shareFilesInGesture() MUST call
 *   navigator.share({ files }) synchronously with ZERO preceding awaits.
 */

const DB_NAME = 'ying-leng-tai-vault-db';
const DB_VERSION = 1;
const STORE_NAME = 'shots';

function formatTimestampPart(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    '_' +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

function buildShotFilename(shot, idx) {
  const tsPart = formatTimestampPart(shot.timestampMs || Date.now());
  const scene = String(shot.sceneMode || 'shot').replace(/[^a-zA-Z0-9_-]/g, '');
  const focal = String(shot.focalMode || '1x').replace(/[^a-zA-Z0-9_-]/g, '');
  const bestTag = shot.isBest ? '_BEST' : '';
  return `YLT_${tsPart}_${scene}_${focal}_${idx + 1}${bestTag}.jpg`;
}

export class PhotoVault {
  constructor() {
    this.db = null;
    this._fileCache = new Map();
    this._initPromise = null;
  }

  async init() {
    if (this.db) return this.db;
    if (this._initPromise) return this._initPromise;

    this._initPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable in this environment'));
        return;
      }

      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {
            keyPath: 'id',
            autoIncrement: true
          });
          store.createIndex('burstId', 'burstId', { unique: false });
          store.createIndex('timestampMs', 'timestampMs', { unique: false });
        }
      };

      req.onsuccess = async (event) => {
        this.db = event.target.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
        };
        try {
          await this._hydrateFileCache();
        } catch (_) {
          // Non-fatal; files will still be built on listAll/saveBurst
        }
        resolve(this.db);
      };

      req.onerror = () => {
        this._initPromise = null;
        reject(req.error || new Error('Failed to open PhotoVault IndexedDB'));
      };
    });

    return this._initPromise;
  }

  _ensureFileForRecord(record) {
    if (record.id != null && this._fileCache.has(record.id)) {
      return this._fileCache.get(record.id);
    }
    const blob = record.blob;
    const filename = record.filename || buildShotFilename(record, record.shotIndex || 0);
    const file = new File([blob], filename, {
      type: (blob && blob.type) || 'image/jpeg',
      lastModified: record.timestampMs || Date.now()
    });
    if (record.id != null) {
      this._fileCache.set(record.id, file);
    }
    return file;
  }

  async _hydrateFileCache() {
    if (!this.db) return;
    const records = await this._readAllRaw();
    for (const rec of records) {
      if (rec && rec.blob) {
        this._ensureFileForRecord(rec);
      }
    }
  }

  _readAllRaw() {
    return new Promise((resolve, reject) => {
      if (!this.db) {
        resolve([]);
        return;
      }
      const tx = this.db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error('Failed to read shots'));
    });
  }

  /**
   * Persist an array of burst/single shots into IndexedDB and synchronously pre-build
   * in-memory File objects for zero-await iOS Safari Share Sheet invocation.
   *
   * @param {Array<{blob: Blob, width: number, height: number, ear: number|null, qualityScore: number, sceneMode: string, focalMode: string, isBest: boolean, timestampMs: number}>} shotsArray
   */
  async saveBurst(shotsArray) {
    if (!Array.isArray(shotsArray) || shotsArray.length === 0) {
      return [];
    }
    await this.init();

    const baseTs = shotsArray[0]?.timestampMs || Date.now();
    const burstId = `burst_${baseTs}_${Math.random().toString(36).slice(2, 7)}`;

    // Pre-build File objects immediately so they are ready even right after save completes
    const prepared = shotsArray.map((shot, idx) => {
      const ts = Number.isFinite(shot.timestampMs) ? shot.timestampMs : baseTs + idx;
      const filename = buildShotFilename({ ...shot, timestampMs: ts }, idx);
      const blob = shot.blob;
      const file = new File([blob], filename, {
        type: (blob && blob.type) || 'image/jpeg',
        lastModified: ts
      });
      return {
        record: {
          burstId,
          shotIndex: idx,
          blob,
          width: shot.width || 0,
          height: shot.height || 0,
          ear: shot.ear ?? null,
          qualityScore: Number.isFinite(shot.qualityScore) ? shot.qualityScore : 0,
          sceneMode: shot.sceneMode || 'fullbody',
          focalMode: shot.focalMode || '1x',
          isBest: Boolean(shot.isBest),
          timestampMs: ts,
          filename
        },
        file
      };
    });

    const savedRecords = await new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const results = new Array(prepared.length);

      prepared.forEach((entry, idx) => {
        const req = store.add(entry.record);
        req.onsuccess = (ev) => {
          const id = ev.target.result;
          this._fileCache.set(id, entry.file);
          results[idx] = {
            ...entry.record,
            id,
            file: entry.file
          };
        };
      });

      tx.oncomplete = () => resolve(results);
      tx.onerror = () => reject(tx.error || new Error('Failed to save burst to IndexedDB'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });

    return savedRecords;
  }

  async listAll() {
    await this.init();
    const raw = await this._readAllRaw();
    const enriched = raw.map((rec) => ({
      ...rec,
      file: this._ensureFileForRecord(rec)
    }));
    // Sort newest first; within same burst keep shotIndex ascending
    enriched.sort((a, b) => {
      if (a.burstId === b.burstId) {
        return (a.shotIndex ?? 0) - (b.shotIndex ?? 0);
      }
      return (b.timestampMs || 0) - (a.timestampMs || 0);
    });
    return enriched;
  }

  async getCount() {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => reject(req.error || new Error('Failed to count shots'));
    });
  }

  async deleteById(id) {
    await this.init();
    this._fileCache.delete(id);
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error || new Error('Failed to delete shot'));
    });
  }

  async clearAll() {
    await this.init();
    this._fileCache.clear();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error || new Error('Failed to clear vault'));
    });
  }

  /**
   * Synchronously trigger iOS Share Sheet (or desktop download fallback) inside a user tap gesture.
   * IMPORTANT: This method is intentionally NOT async and performs ZERO awaits before navigator.share({ files }).
   *
   * @param {Array<File|{file?: File, blob?: Blob, filename?: string, timestampMs?: number}>} fileObjects
   * @param {string} fallbackFilenamePrefix
   * @returns {Promise<{status: 'shared'|'downloaded'|'cancelled'|'empty'|'error', count: number, error?: Error}>}
   */
  shareFilesInGesture(fileObjects, fallbackFilenamePrefix = 'ying-leng-tai') {
    const input = Array.isArray(fileObjects) ? fileObjects : [fileObjects];
    const files = [];

    for (let i = 0; i < input.length; i += 1) {
      const item = input[i];
      if (!item) continue;
      if (typeof File !== 'undefined' && item instanceof File) {
        files.push(item);
      } else if (item.file && typeof File !== 'undefined' && item.file instanceof File) {
        files.push(item.file);
      } else if (item.blob instanceof Blob) {
        const name = item.filename || `${fallbackFilenamePrefix}_${i + 1}.jpg`;
        files.push(
          new File([item.blob], name, {
            type: item.blob.type || 'image/jpeg',
            lastModified: item.timestampMs || Date.now()
          })
        );
      }
    }

    if (files.length === 0) {
      return Promise.resolve({ status: 'empty', count: 0 });
    }

    const supportsShare =
      typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    let canShareFiles = false;
    if (supportsShare) {
      if (typeof navigator.canShare === 'function') {
        try {
          canShareFiles = navigator.canShare({ files });
        } catch (_) {
          canShareFiles = false;
        }
      } else {
        canShareFiles = true;
      }
    }

    if (canShareFiles) {
      try {
        // Call navigator.share synchronously in the exact gesture call stack
        const sharePromise = navigator.share({ files });
        return sharePromise
          .then(() => ({ status: 'shared', count: files.length }))
          .catch((err) => {
            if (err && err.name === 'AbortError') {
              return { status: 'cancelled', count: 0 };
            }
            // Fallback to download if Share API rejected (e.g. desktop limitation)
            this._downloadFilesFallback(files, fallbackFilenamePrefix);
            return { status: 'downloaded', count: files.length, error: err };
          });
      } catch (err) {
        this._downloadFilesFallback(files, fallbackFilenamePrefix);
        return Promise.resolve({ status: 'downloaded', count: files.length, error: err });
      }
    }

    this._downloadFilesFallback(files, fallbackFilenamePrefix);
    return Promise.resolve({ status: 'downloaded', count: files.length });
  }

  _downloadFilesFallback(files, fallbackFilenamePrefix) {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    files.forEach((file, index) => {
      const triggerDownload = () => {
        const url = URL.createObjectURL(file);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = file.name || `${fallbackFilenamePrefix}_${index + 1}.jpg`;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 15000);
      };

      if (index === 0) {
        triggerDownload();
      } else {
        setTimeout(triggerDownload, index * 220);
      }
    });
  }
}

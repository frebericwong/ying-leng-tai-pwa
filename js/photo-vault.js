/**
 * PhotoVault: IndexedDB photo persistence + synchronous iOS Share Sheet / direct download export.
 * Critical iOS Safari rule:
 *   File[] MUST be pre-built in memory before tap; shareFilesInGesture() MUST call
 *   navigator.share({ files }) synchronously with ZERO preceding awaits.
 */

const DB_NAME = 'ying-leng-tai-vault-db';
const DB_VERSION = 2;
const STORE_NAME = 'shots';

export const MAX_SHARE_BATCH_FILES = 20;
const MAX_SHARE_BATCH_BYTES = 65 * 1024 * 1024;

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
        this._initPromise = null;
        reject(new Error('IndexedDB unavailable in this environment'));
        return;
      }

      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        const tx = event.target.transaction;
        let store;

        if (!db.objectStoreNames.contains(STORE_NAME)) {
          store = db.createObjectStore(STORE_NAME, {
            keyPath: 'id',
            autoIncrement: true
          });
        } else {
          store = tx.objectStore(STORE_NAME);
        }

        if (!store.indexNames.contains('burstId')) {
          store.createIndex('burstId', 'burstId', { unique: false });
        }
        if (!store.indexNames.contains('timestampMs')) {
          store.createIndex('timestampMs', 'timestampMs', { unique: false });
        }
        if (!store.indexNames.contains('exportedToAlbum')) {
          store.createIndex('exportedToAlbum', 'exportedToAlbum', { unique: false });
        }
      };

      req.onsuccess = (event) => {
        this.db = event.target.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
          this._initPromise = null;
        };
        this.db.onclose = () => {
          this.db = null;
          this._initPromise = null;
        };

        try {
          const persistPromise =
            typeof navigator !== 'undefined' ? navigator.storage?.persist?.() : null;
          if (persistPromise && typeof persistPromise.catch === 'function') {
            persistPromise.catch(() => {});
          }
        } catch (_) {
          // Non-fatal: storage.persist may be unavailable or denied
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

  releaseFileCache() {
    this._fileCache.clear();
  }

  _ensureFileForRecord(record) {
    if (!record || !record.blob) return null;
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

  _selectBatchSlice(metaList) {
    const selected = [];
    let totalBytes = 0;

    for (const item of metaList) {
      if (selected.length >= MAX_SHARE_BATCH_FILES) break;
      const itemBytes = Number.isFinite(item.byteSize) ? item.byteSize : 0;
      if (selected.length > 0 && totalBytes + itemBytes > MAX_SHARE_BATCH_BYTES) {
        break;
      }
      selected.push(item);
      totalBytes += itemBytes;
      if (totalBytes > MAX_SHARE_BATCH_BYTES) {
        // Allow a single >65MB file to form its own 1-file batch without stalling
        break;
      }
    }

    return selected;
  }

  /**
   * Persist an array of burst/single shots into IndexedDB and return records with File objects
   * ready for immediate synchronous handoff without retaining old bursts in _fileCache.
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
          filename,
          exportedToAlbum: false,
          exportedAt: null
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

  /**
   * Scan newest-to-oldest via cursor, keeping ONLY the single latest blob for the viewfinder badge
   * thumbnail so historical shots never accumulate in RAM during shooting.
   */
  async getVaultSummary() {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);

      let totalCount = 0;
      let unexportedCount = 0;
      let unexportedBestCount = 0;
      let exportedCount = 0;
      let latestBlob = null;
      let latestTimestampMs = null;

      const req = store.openCursor(null, 'prev');
      req.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;

        const rec = cursor.value;
        if (rec) {
          totalCount += 1;
          if (rec.exportedToAlbum === true) {
            exportedCount += 1;
          } else {
            unexportedCount += 1;
            if (rec.isBest === true) {
              unexportedBestCount += 1;
            }
          }

          const ts = Number.isFinite(rec.timestampMs) ? rec.timestampMs : null;
          if (latestTimestampMs === null && ts !== null) {
            latestTimestampMs = ts;
          }
          if (rec.blob) {
            if (
              !latestBlob ||
              (ts !== null && (latestTimestampMs === null || ts > latestTimestampMs))
            ) {
              latestBlob = rec.blob;
              if (ts !== null) {
                latestTimestampMs = ts;
              }
            }
          }
        }

        cursor.continue();
      };

      tx.oncomplete = () =>
        resolve({
          totalCount,
          unexportedCount,
          unexportedBestCount,
          exportedCount,
          latestBlob,
          latestTimestampMs
        });
      req.onerror = () => reject(req.error || new Error('Failed to summarize PhotoVault'));
      tx.onerror = () => reject(tx.error || new Error('Failed to summarize PhotoVault'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  /**
   * Pre-build zero-await File[] batches for unexported best shots and all unexported shots,
   * ordered chronologically and strictly capped per batch at MAX_SHARE_BATCH_FILES (20) and 65 MB.
   */
  async prepareExportBatches() {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);

      let totalCount = 0;
      let unexportedCount = 0;
      let unexportedBestCount = 0;
      let exportedCount = 0;
      const unexportedMeta = [];

      let bestSlice = [];
      let bestTotalPending = 0;
      let allSlice = [];
      let allTotalPending = 0;
      const fetchedRecords = new Map();

      const cursorReq = store.openCursor();
      cursorReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          const rec = cursor.value;
          if (rec) {
            totalCount += 1;
            if (rec.exportedToAlbum === true) {
              exportedCount += 1;
            } else {
              unexportedCount += 1;
              const isBest = rec.isBest === true;
              if (isBest) {
                unexportedBestCount += 1;
              }
              if (rec.blob) {
                unexportedMeta.push({
                  id: rec.id,
                  timestampMs: Number.isFinite(rec.timestampMs) ? rec.timestampMs : 0,
                  shotIndex: Number.isFinite(rec.shotIndex) ? rec.shotIndex : 0,
                  isBest,
                  byteSize: Number.isFinite(rec.blob.size) ? rec.blob.size : 0
                });
              }
            }
          }
          cursor.continue();
          return;
        }

        unexportedMeta.sort((a, b) => {
          const dt = a.timestampMs - b.timestampMs;
          if (dt !== 0) return dt;
          const ds = a.shotIndex - b.shotIndex;
          if (ds !== 0) return ds;
          return a.id - b.id;
        });

        const bestMetaList = unexportedMeta.filter((m) => m.isBest);
        bestTotalPending = bestMetaList.length;
        allTotalPending = unexportedMeta.length;

        bestSlice = this._selectBatchSlice(bestMetaList);
        allSlice = this._selectBatchSlice(unexportedMeta);

        const neededIds = new Set([
          ...bestSlice.map((m) => m.id),
          ...allSlice.map((m) => m.id)
        ]);

        for (const id of neededIds) {
          const getReq = store.get(id);
          getReq.onsuccess = () => {
            if (getReq.result) {
              fetchedRecords.set(id, getReq.result);
            }
          };
        }
      };

      tx.oncomplete = () => {
        const buildBatch = (slice, totalPending) => {
          const files = [];
          const ids = [];
          for (const meta of slice) {
            const rec = fetchedRecords.get(meta.id);
            if (!rec) continue;
            const file = this._ensureFileForRecord(rec);
            if (!file) continue;
            files.push(file);
            ids.push(meta.id);
          }
          return {
            files,
            ids,
            batchCount: files.length,
            totalPending
          };
        };

        resolve({
          totalCount,
          unexportedCount,
          unexportedBestCount,
          exportedCount,
          bestBatch: buildBatch(bestSlice, bestTotalPending),
          allUnexportedBatch: buildBatch(allSlice, allTotalPending)
        });
      };

      cursorReq.onerror = () => reject(cursorReq.error || new Error('Failed to prepare export batches'));
      tx.onerror = () => reject(tx.error || new Error('Failed to prepare export batches'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async markAsExported(idsArray) {
    if (!Array.isArray(idsArray) || idsArray.length === 0) {
      return { updatedCount: 0 };
    }
    const uniqueIds = Array.from(
      new Set(idsArray.filter((id) => id !== null && id !== undefined))
    );
    if (uniqueIds.length === 0) {
      return { updatedCount: 0 };
    }

    await this.init();
    const exportedAt = Date.now();

    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      let updatedCount = 0;

      for (const id of uniqueIds) {
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const rec = getReq.result;
          if (!rec) return;
          rec.exportedToAlbum = true;
          rec.exportedAt = exportedAt;
          const putReq = store.put(rec);
          putReq.onsuccess = () => {
            updatedCount += 1;
          };
        };
      }

      tx.oncomplete = () => resolve({ updatedCount });
      tx.onerror = () => reject(tx.error || new Error('Failed to mark shots as exported'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async clearExportedOnly() {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      let deletedCount = 0;
      let remainingCount = 0;
      const deletedIds = [];

      const cursorReq = store.openCursor();
      cursorReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;
        const rec = cursor.value;
        if (rec && rec.exportedToAlbum === true) {
          deletedIds.push(cursor.primaryKey);
          const delReq = cursor.delete();
          delReq.onsuccess = () => {
            deletedCount += 1;
          };
        } else {
          remainingCount += 1;
        }
        cursor.continue();
      };

      tx.oncomplete = () => {
        for (const id of deletedIds) {
          this._fileCache.delete(id);
        }
        resolve({ deletedCount, remainingCount });
      };
      cursorReq.onerror = () => reject(cursorReq.error || new Error('Failed to clear exported shots'));
      tx.onerror = () => reject(tx.error || new Error('Failed to clear exported shots'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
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
   * Synchronously trigger iOS Share Sheet (or direct download fallback) inside a user tap gesture.
   * IMPORTANT: This method is intentionally NOT async and performs ZERO awaits before navigator.share({ files }).
   *
   * @param {Array<File|{file?: File, blob?: Blob, filename?: string, timestampMs?: number}>} fileObjects
   * @param {string} fallbackFilenamePrefix
   * @param {{preferDirectDownload?: boolean}} options
   * @returns {Promise<{status: 'shared'|'downloaded'|'cancelled'|'empty'|'error', count: number, error?: Error}>}
   */
  shareFilesInGesture(fileObjects, fallbackFilenamePrefix = 'ying-leng-tai', options = {}) {
    const input = Array.isArray(fileObjects) ? fileObjects : [fileObjects];
    const files = [];

    for (let i = 0; i < input.length; i += 1) {
      const item = input[i];
      if (!item) continue;
      if (typeof File !== 'undefined' && item instanceof File) {
        files.push(item);
      } else if (item.file && typeof File !== 'undefined' && item.file instanceof File) {
        files.push(item.file);
      } else if (typeof Blob !== 'undefined' && item.blob instanceof Blob) {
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

    if (options && options.preferDirectDownload === true) {
      this._downloadFilesFallback(files, fallbackFilenamePrefix);
      return Promise.resolve({ status: 'downloaded', count: files.length });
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
        if (err && err.name === 'AbortError') {
          return Promise.resolve({ status: 'cancelled', count: 0 });
        }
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

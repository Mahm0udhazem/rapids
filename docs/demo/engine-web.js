'use strict';
/* Browser build of Riptide's download scheduler.
 *
 * Same algorithm and constants as electron/engine/engine.js: the file is cut into
 * pieces of 512 KB - 8 MB, connections pull pieces from a shared pool (largest
 * remaining first), progress is kept per piece so a pause resumes at the exact byte.
 * What differs is only the transport (fetch + Range instead of Node sockets) and the
 * sink (memory instead of a file on disk, because a web page cannot write one).
 */

const MIN_PIECE = 512 * 1024;
const MAX_PIECE = 8 * 1024 * 1024;
const MAX_CONNECTIONS = 32;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAUSED = Symbol('paused');

export class WebDownload {
  constructor(url, { connections = 8, onUpdate = () => {} } = {}) {
    this.url = url;
    this.connections = Math.max(1, Math.min(connections, MAX_CONNECTIONS));
    this.onUpdate = onUpdate;
    this.segments = [];
    this.downloaded = 0;
    this.totalBytes = 0;
    this.resumable = false;
    this.status = 'idle';
    this.error = null;
    this.speed = 0;
    this.eta = null;
    this.paused = false;
    this.controllers = new Set();
    this.samples = [];
    this.startedAt = 0;
    this.finishedAt = 0;
  }

  emit() {
    const remaining = this.totalBytes ? Math.max(0, this.totalBytes - this.downloaded) : 0;
    this.eta = this.speed > 2048 && remaining ? Math.round(remaining / this.speed) : null;
    this.onUpdate(this);
  }

  async probe() {
    this.status = 'connecting';
    this.emit();
    let head = null;
    try {
      const res = await fetch(this.url, { method: 'HEAD', cache: 'no-store' });
      if (res.ok) {
        head = {
          total: Number(res.headers.get('content-length') || 0),
          ranges: /bytes/i.test(res.headers.get('accept-ranges') || ''),
          type: res.headers.get('content-type') || 'application/octet-stream',
        };
      }
    } catch (e) {
      /* fall through to a ranged GET */
    }
    if (!head || !head.total) {
      const res = await fetch(this.url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const cr = /bytes\s+\d+-\d+\/(\d+)/.exec(res.headers.get('content-range') || '');
      head = {
        total: cr ? Number(cr[1]) : Number(res.headers.get('content-length') || 0),
        ranges: res.status === 206,
        type: res.headers.get('content-type') || 'application/octet-stream',
      };
      if (res.body) res.body.cancel();
    }
    this.totalBytes = head.total;
    this.resumable = Boolean(head.ranges) && head.total > 0;
    this.contentType = head.type;
    return head;
  }

  plan() {
    const per = Math.max(MIN_PIECE, Math.min(MAX_PIECE, Math.ceil(this.totalBytes / (this.connections * 6))));
    this.segments = [];
    for (let off = 0; off < this.totalBytes; off += per) {
      this.segments.push({
        start: off,
        end: Math.min(this.totalBytes - 1, off + per - 1),
        done: 0,
        chunks: [],
      });
    }
  }

  remaining(seg) {
    return seg.end - seg.start + 1 - seg.done;
  }

  nextSegment() {
    let best = null;
    let bestRemain = 0;
    for (const seg of this.segments) {
      if (seg.owner) continue;
      const remain = this.remaining(seg);
      if (remain <= 0) continue;
      if (remain > bestRemain) {
        best = seg;
        bestRemain = remain;
      }
    }
    return best;
  }

  allDone() {
    return this.segments.every((s) => this.remaining(s) <= 0);
  }

  async start() {
    if (this.status === 'downloading') return;
    if (!this.segments.length) {
      await this.probe();
      if (!this.resumable) throw new Error('This server does not support Range requests, so the demo cannot split the file.');
      this.plan();
    }
    this.paused = false;
    this.status = 'downloading';
    this.startedAt = this.startedAt || Date.now();
    this.emit();
    const workers = [];
    for (let i = 0; i < this.connections; i += 1) workers.push(this.worker());
    try {
      await Promise.all(workers);
      if (this.allDone()) {
        this.status = 'done';
        this.finishedAt = Date.now();
        this.speed = 0;
        this.emit();
      }
    } catch (e) {
      if (e !== PAUSED) {
        this.status = 'error';
        this.error = e.message || String(e);
        this.emit();
      }
    }
  }

  async worker() {
    for (;;) {
      if (this.paused) throw PAUSED;
      const seg = this.nextSegment();
      if (!seg) {
        if (this.allDone()) return;
        await sleep(90);
        continue;
      }
      seg.owner = true;
      try {
        await this.fetchPiece(seg);
      } finally {
        seg.owner = false;
      }
    }
  }

  async fetchPiece(seg) {
    const target = seg.end - seg.start + 1;
    let attempt = 0;
    while (seg.done < target) {
      if (this.paused) throw PAUSED;
      const from = seg.start + seg.done;
      const ctl = new AbortController();
      this.controllers.add(ctl);
      try {
        const res = await fetch(this.url, {
          headers: { Range: `bytes=${from}-${seg.end}` },
          signal: ctl.signal,
          cache: 'no-store',
        });
        if (res.status !== 206) throw new Error(`Range not honoured (HTTP ${res.status})`);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (this.paused) {
            await reader.cancel().catch(() => {});
            throw PAUSED;
          }
          seg.chunks.push(value);
          seg.done += value.length;
          this.downloaded += value.length;
          this.tickSpeed(value.length);
        }
      } catch (e) {
        if (this.paused || e === PAUSED || e.name === 'AbortError') throw PAUSED;
        attempt += 1;
        if (attempt > 4) throw new Error(`Piece failed: ${e.message}`);
        await sleep(300 * attempt);
      } finally {
        this.controllers.delete(ctl);
      }
      if (seg.done < target && !this.paused) {
        attempt += 1;
        if (attempt > 4) throw new Error('Connection closed before the piece finished');
        await sleep(250 * attempt);
      }
    }
  }

  tickSpeed(bytes) {
    const now = performance.now();
    this.samples.push({ t: now, b: bytes });
    while (this.samples.length > 2 && now - this.samples[0].t > 4000) this.samples.shift();
    const span = (now - this.samples[0].t) / 1000;
    const total = this.samples.reduce((a, s) => a + s.b, 0);
    this.speed = span > 0.25 ? total / span : 0;
    if (!this._lastEmit || now - this._lastEmit > 180) {
      this._lastEmit = now;
      this.emit();
    }
  }

  pause() {
    if (this.status !== 'downloading') return;
    this.paused = true;
    this.status = 'paused';
    this.speed = 0;
    for (const ctl of this.controllers) {
      try {
        ctl.abort();
      } catch (e) {
        /* ignore */
      }
    }
    this.emit();
  }

  resume() {
    if (this.status !== 'paused') return;
    this.samples = [];
    this.start();
  }

  toBlob() {
    return new Blob(this.segments.map((s) => new Blob(s.chunks)), { type: this.contentType || 'application/octet-stream' });
  }
}

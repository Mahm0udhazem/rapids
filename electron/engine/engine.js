'use strict';
/**
 * Riptide download engine.
 *
 * Plain Node: no Electron imports, so it can be tested headlessly.
 *
 * What it does:
 *  - probes a URL (HEAD, then a ranged GET if HEAD is unhelpful) for size and range support
 *  - downloads over N parallel connections using HTTP Range requests, each segment to its own
 *    part file so a pause/resume (even across an app restart) picks up at the exact byte
 *  - falls back honestly to a single connection when the server does not support ranges
 *  - keeps a FIFO queue, a global speed limit and an IDM-style time window scheduler
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter, once } = require('events');
const { Transform, pipeline } = require('stream');
const { URL } = require('url');

const DEFAULT_UA = 'Riptide/1.0 (+https://github.com/Mahm0udhazem/riptide)';
const MAX_SEGMENTS = 32;
const MIN_SEGMENT_BYTES = 256 * 1024;
// Work is handed out in pieces. Small enough that one slow connection holds a piece
// and not a slice of the whole file, large enough that a request is not all overhead.
const MIN_PIECE = 512 * 1024;
const MAX_PIECE = 8 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pauseErr = () => Object.assign(new Error('paused'), { paused: true });
const rangeErr = () => Object.assign(new Error('server ignored Range header'), { rangeIgnored: true });

/* ------------------------------------------------------------------ helpers */

function baseHeaders(opts = {}) {
  const h = {
    'User-Agent': opts.userAgent || DEFAULT_UA,
    Accept: '*/*',
    // Byte-exact ranges: never let the server gzip the body.
    'Accept-Encoding': 'identity',
  };
  if (opts.referrer) h.Referer = opts.referrer;
  if (opts.cookie) h.Cookie = opts.cookie;
  return h;
}

function openRequest(target, { method = 'GET', headers = {}, timeout = 30000, redirects = 5, onReq, agent } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(target);
    } catch (e) {
      return reject(new Error(`Invalid URL: ${target}`));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return reject(new Error('Only http:// and https:// URLs are supported'));
    }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        headers,
        agent: agent === undefined ? false : agent,
      },
      (res) => {
        res.riptideUrl = target;
        if (onReq) onReq(req);
        const code = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirects > 0) {
          res.resume();
          let next;
          try {
            next = new URL(res.headers.location, target).toString();
          } catch (e) {
            return reject(new Error('Bad redirect target'));
          }
          const nextMethod = code === 303 ? 'GET' : method;
          return openRequest(next, { method: nextMethod, headers, timeout, redirects: redirects - 1, onReq, agent }).then(resolve, reject);
        }
        resolve({ req, res });
      }
    );
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error('Request timed out')));
    req.end();
  });
}

function parseContentDisposition(cd) {
  if (!cd) return null;
  let m = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cd);
  if (m) {
    try {
      return decodeURIComponent(m[1].trim().replace(/^"|"$/g, ''));
    } catch (e) {
      /* fall through */
    }
  }
  m = /filename\s*=\s*"([^"]+)"/i.exec(cd) || /filename\s*=\s*([^;]+)/i.exec(cd);
  return m ? m[1].trim() : null;
}

function filenameFromUrl(raw) {
  try {
    const u = new URL(raw);
    let name = decodeURIComponent(path.basename(u.pathname));
    if (!name || name === '/' || !name.trim()) name = `download-${Date.now()}`;
    return name;
  } catch (e) {
    return `download-${Date.now()}`;
  }
}

function sanitizeFilename(name) {
  let n = String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim();
  n = n.replace(/^\.+/, '');
  if (n.length > 180) {
    const ext = path.extname(n);
    n = n.slice(0, 180 - ext.length) + ext;
  }
  return n || `download-${Date.now()}`;
}

function uniquePath(dir, filename) {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  let candidate = path.join(dir, filename);
  let i = 1;
  while (fs.existsSync(candidate) || fs.existsSync(`${candidate}.rtpart`)) {
    candidate = path.join(dir, `${stem} (${i})${ext}`);
    i += 1;
  }
  return candidate;
}

function readHead(res) {
  const h = res.headers || {};
  const cr = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(h['content-range'] || '');
  let total = 0;
  if (cr && cr[3] !== '*') total = Number(cr[3]);
  else if (h['content-length']) total = Number(h['content-length']);
  return {
    status: res.statusCode || 0,
    total: Number.isFinite(total) ? total : 0,
    acceptsRanges: /bytes/i.test(h['accept-ranges'] || '') || Boolean(cr) || res.statusCode === 206,
    filename: parseContentDisposition(h['content-disposition']) || filenameFromUrl(res.riptideUrl || ''),
    contentType: h['content-type'] || '',
    finalUrl: res.riptideUrl || '',
  };
}

/**
 * Ask the server what we are dealing with. Returns
 * { ok, total, resumable, filename, contentType, finalUrl, status, error }
 */
async function probe(url, opts = {}) {
  const headers = baseHeaders(opts);
  const timeout = opts.timeout || 20000;
  let head = null;
  let get = null;
  let headError = null;

  try {
    const { req, res } = await openRequest(url, { method: 'HEAD', headers, timeout });
    head = readHead(res);
    res.resume();
    req.destroy();
  } catch (e) {
    headError = e;
  }

  const headUsable = head && head.status >= 200 && head.status < 300 && head.total > 0;

  if (!headUsable) {
    try {
      const { req, res } = await openRequest(url, {
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-0' },
        timeout,
      });
      get = readHead(res);
      req.destroy();
      res.destroy();
    } catch (e) {
      if (!head) return { ok: false, error: e.message || 'Could not connect' };
    }
  }

  const source = get || head;
  if (!source) return { ok: false, error: headError ? headError.message : 'Could not connect' };

  if (source.status >= 400) {
    return { ok: false, status: source.status, error: `HTTP ${source.status}` };
  }

  const total = (get && get.total) || (head && head.total) || 0;
  let resumable = false;
  if (get) {
    // A ranged GET that comes back 206 with a total size is the only real proof.
    resumable = get.status === 206 && total > 0;
  } else if (headUsable) {
    resumable = Boolean(head.acceptsRanges) && total > 0;
  }

  const finalUrl = source.finalUrl || (head && head.finalUrl) || url;
  const filename = (get && get.filename) || (head && head.filename) || filenameFromUrl(finalUrl);
  const contentType = (source && source.contentType) || (head && head.contentType) || '';

  return { ok: true, total, resumable, filename, contentType, finalUrl, status: source.status };
}

/* --------------------------------------------------------------------- job */

class Job {
  constructor(rec, manager) {
    this.rec = rec;
    this.mgr = manager;
    this.paused = false;
    this.cancelled = false;
    this.activeReqs = new Set();
  }

  get headers() {
    return baseHeaders(this.rec);
  }

  async run() {
    const rec = this.rec;
    rec.status = 'connecting';
    rec.error = null;
    rec.speed = 0;
    this.mgr.changed();

    try {
      if (!rec.probed || !rec.finalUrl) {
        const info = await probe(rec.url, rec);
        if (this.paused || this.cancelled) return this.settle();
        if (!info.ok) throw new Error(info.error || 'Could not reach the server');
        rec.probed = true;
        rec.finalUrl = info.finalUrl || rec.url;
        rec.contentType = info.contentType || rec.contentType || '';
        if (!rec.totalBytes) rec.totalBytes = info.total || 0;
        rec.resumable = Boolean(info.resumable);
        if (!rec.filenameChosen) {
          const name = sanitizeFilename(rec.filename || info.filename);
          rec.filename = name;
          rec.filenameChosen = true;
          if (!rec.lockedPath) {
            rec.savePath = uniquePath(rec.dir, name);
            rec.lockedPath = true;
          }
        }
        if (!rec.resumable) {
          rec.note = 'This server does not support resuming (no Range support). Downloading with a single connection; a pause restarts this file.';
        } else if (rec.totalBytes && rec.connections > 1) {
          rec.note = '';
        }
      }

      if (this.paused || this.cancelled) return this.settle();

      if (rec.resumable && rec.totalBytes > 0) {
        await this.runSegmented();
      } else {
        await this.runSingle();
      }

      if (this.paused || this.cancelled) return this.settle();
      await this.finalize();
    } catch (e) {
      if (e && e.paused) return this.settle();
      if (e && e.rangeIgnored) {
        // A server that advertised ranges then stopped honouring them: be honest and start over
        // on a single connection rather than writing corrupt bytes.
        this.mgr.log(`${rec.filename}: server stopped honouring Range requests, restarting on one connection`);
        rec.resumable = false;
        rec.downloaded = 0;
        rec.note = 'The server stopped honouring Range requests partway through. Restarted from the beginning on a single connection.';
        this.clearParts();
        try {
          await this.runSingle();
          if (!this.paused && !this.cancelled) await this.finalize();
          return;
        } catch (e2) {
          if (e2 && e2.paused) return this.settle();
          return this.fail(e2);
        }
      }
      this.fail(e);
    }
  }

  settle() {
    const rec = this.rec;
    if (this.cancelled) return;
    if (this.paused) {
      rec.status = 'paused';
      rec.speed = 0;
    }
    this.mgr.changed();
    this.mgr.pump();
  }

  fail(e) {
    const rec = this.rec;
    rec.status = 'error';
    rec.error = (e && e.message) || 'Download failed';
    rec.speed = 0;
    this.mgr.log(`${rec.filename}: ${rec.error}`);
    this.mgr.changed();
    this.mgr.pump();
  }

  /** Split the file into pieces that connections pull from a shared pool. */
  planSegments() {
    const rec = this.rec;
    const size = rec.totalBytes;
    const conns = Math.max(1, Math.min(Number(rec.connections) || 8, MAX_SEGMENTS));
    if (!rec.resumable || !size || size < MIN_SEGMENT_BYTES * 2) {
      rec.segments = [];
      return;
    }
    const per = Math.max(MIN_PIECE, Math.min(MAX_PIECE, Math.ceil(size / (conns * 6))));
    const segs = [];
    for (let off = 0; off < size; off += per) {
      segs.push({ start: off, end: Math.min(size - 1, off + per - 1), done: 0, path: `${rec.savePath}.rtpart${segs.length}` });
    }
    rec.segments = segs;
  }

  clearParts() {
    for (const seg of this.rec.segments || []) {
      try {
        fs.unlinkSync(seg.path);
      } catch (e) {
        /* not there */
      }
    }
    try {
      fs.unlinkSync(`${this.rec.savePath}.rtpart`);
    } catch (e) {
      /* not there */
    }
    this.rec.segments = [];
  }

  /** A server can advertise one size and serve another: trust the body's own range header. */
  shrinkTo(total) {
    const rec = this.rec;
    if (!total || !rec.totalBytes || total >= rec.totalBytes) return;
    rec.totalBytes = total;
    this.mgr.log(`${rec.filename}: server reports ${total} bytes, clamping the last pieces`);
  }

  /** Last byte of a piece, clamped to the real size of the file. */
  segEnd(seg) {
    const total = this.rec.totalBytes;
    return total ? Math.min(seg.end, total - 1) : seg.end;
  }

  segRemaining(seg) {
    return this.segEnd(seg) - seg.start + 1 - seg.done;
  }

  allSegmentsDone() {
    return (this.rec.segments || []).every((s) => this.segRemaining(s) <= 0);
  }

  /** The free piece with the most left, so no connection ends up owning the tail. */
  nextSegment() {
    let best = null;
    let bestRemain = 0;
    for (const seg of this.rec.segments) {
      if (seg.owner) continue;
      const remain = this.segRemaining(seg);
      if (remain <= 0) continue;
      if (remain > bestRemain) {
        best = seg;
        bestRemain = remain;
      }
    }
    return best;
  }

  makeAgent(connections) {
    const url = this.rec.finalUrl || this.rec.url;
    const opts = { keepAlive: true, maxSockets: connections + 2, maxFreeSockets: connections + 2, timeout: 60000 };
    return url.startsWith('https:') ? new https.Agent(opts) : new http.Agent(opts);
  }

  async runSegmented() {
    const rec = this.rec;
    if (!rec.segments || !rec.segments.length) this.planSegments();
    if (!rec.segments.length) return this.runSingle();

    // Reconcile part files with recorded progress so an interrupted write cannot corrupt the file.
    for (const seg of rec.segments) {
      let size = 0;
      try {
        size = fs.statSync(seg.path).size;
      } catch (e) {
        size = 0;
      }
      if (size < seg.done) seg.done = size;
      else if (size > seg.done) fs.truncateSync(seg.path, seg.done);
    }
    rec.downloaded = rec.segments.reduce((a, s) => a + s.done, 0);
    rec.status = 'downloading';
    this.mgr.changed();

    const conns = Math.max(1, Math.min(Number(rec.connections) || 8, MAX_SEGMENTS));
    this.agent = this.makeAgent(conns);
    const workers = [];
    for (let i = 0; i < conns; i += 1) workers.push(this.worker());
    try {
      const results = await Promise.allSettled(workers);
      for (const r of results) if (r.status === 'rejected') throw r.reason;
    } finally {
      if (this.agent) {
        this.agent.destroy();
        this.agent = null;
      }
    }
    const left = rec.segments.filter((s) => this.segRemaining(s) > 0);
    if (left.length) throw new Error(`${left.length} piece(s) never finished`);
  }

  /** One connection: pull pieces until the file is done. */
  async worker() {
    for (;;) {
      if (this.paused || this.cancelled) throw pauseErr();
      const seg = this.nextSegment();
      if (!seg) {
        if (this.allSegmentsDone()) return;
        await sleep(120);
        continue;
      }
      seg.owner = true;
      try {
        await this.fetchSegment(seg);
      } finally {
        seg.owner = false;
      }
    }
  }

  async fetchSegment(seg) {
    const rec = this.rec;
    let attempt = 0;

    for (;;) {
      const target = this.segEnd(seg) - seg.start + 1;
      if (seg.done >= target) break;
      if (this.paused || this.cancelled) throw pauseErr();
      // Never ask past the last byte we know about.
      const lastByte = (rec.totalBytes || Infinity) - 1;
      if (seg.start + seg.done > lastByte) break;
      const from = seg.start + seg.done;
      const to = Math.min(seg.end, lastByte);
      const headers = { ...this.headers, Range: `bytes=${from}-${to}` };

      let req;
      let res;
      try {
        const opened = await openRequest(rec.finalUrl || rec.url, {
          headers,
          timeout: 30000,
          agent: this.agent || undefined,
          onReq: (r) => {
            req = r;
            this.activeReqs.add(r);
          },
        });
        req = opened.req;
        res = opened.res;
      } catch (e) {
        if (this.paused || this.cancelled) throw pauseErr();
        attempt += 1;
        if (attempt > 4) throw new Error(`Connection failed: ${e.message}`);
        await sleep(400 * attempt);
        continue;
      }

      if (res.statusCode === 200) {
        res.destroy();
        this.activeReqs.delete(req);
        throw rangeErr();
      }
      if (res.statusCode === 416) {
        const cr = /\*\/(\d+)/.exec(res.headers['content-range'] || '');
        res.destroy();
        this.activeReqs.delete(req);
        if (cr) this.shrinkTo(Number(cr[1]));
        if (seg.done >= this.segEnd(seg) - seg.start + 1) break;
        throw new Error('Server rejected the byte range (416)');
      }
      if (res.statusCode !== 206) {
        res.destroy();
        this.activeReqs.delete(req);
        attempt += 1;
        if (attempt > 4) throw new Error(`HTTP ${res.statusCode}`);
        await sleep(600 * attempt);
        continue;
      }

      const cr = /bytes\s+(\d+)-(\d+)\/(\d+)/i.exec(res.headers['content-range'] || '');
      if (cr && cr[3]) this.shrinkTo(Number(cr[3]));
      if (cr && Number(cr[1]) !== from) {
        res.destroy();
        this.activeReqs.delete(req);
        throw rangeErr();
      }

      attempt = 0;
      const ws = fs.createWriteStream(seg.path, { flags: 'a', highWaterMark: 1024 * 1024 });
      const counter = new Transform({
        transform: (chunk, _enc, done) => {
          this.mgr.throttle(chunk.length).then(() => {
            seg.done += chunk.length;
            rec.downloaded += chunk.length;
            done(null, chunk);
          }, done);
        },
      });
      try {
        await new Promise((resolve, reject) => {
          pipeline(res, counter, ws, (err) => (err ? reject(err) : resolve()));
        });
      } catch (e) {
        try {
          res.destroy();
        } catch (err) {
          /* ignore */
        }
        if (this.paused || this.cancelled) throw pauseErr();
        if (seg.done < target) {
          attempt += 1;
          if (attempt > 4) throw new Error(`Piece failed: ${e.message}`);
        }
      } finally {
        this.activeReqs.delete(req);
        if (seg.done === 0) {
          try {
            fs.truncateSync(seg.path, 0);
          } catch (e) {
            /* ignore */
          }
        }
      }

      if (seg.done < target && !this.paused && !this.cancelled) {
        attempt += 1;
        if (attempt > 4) throw new Error('Connection closed before the piece finished');
        await sleep(300 * attempt);
      }
    }
  }

  async runSingle() {
    const rec = this.rec;
    rec.segments = [];
    rec.downloaded = 0;
    rec.status = 'downloading';
    this.mgr.changed();

    let attempt = 0;
    for (;;) {
      if (this.paused || this.cancelled) throw pauseErr();
      let req;
      let res;
      try {
        const opened = await openRequest(rec.finalUrl || rec.url, {
          headers: this.headers,
          timeout: 30000,
          onReq: (r) => {
            req = r;
            this.activeReqs.add(r);
          },
        });
        req = opened.req;
        res = opened.res;
      } catch (e) {
        if (this.paused || this.cancelled) throw pauseErr();
        attempt += 1;
        if (attempt > 4) throw new Error(`Connection failed: ${e.message}`);
        await sleep(700 * attempt);
        continue;
      }

      if (res.statusCode >= 400) {
        res.destroy();
        this.activeReqs.delete(req);
        throw new Error(`HTTP ${res.statusCode}`);
      }
      if (!rec.totalBytes) {
        const len = Number(res.headers['content-length'] || 0);
        if (len) rec.totalBytes = len;
      }

      const ws = fs.createWriteStream(rec.savePath, { flags: 'w' });
      try {
        for await (const chunk of res) {
          if (this.paused || this.cancelled) {
            res.destroy();
            throw pauseErr();
          }
          await this.mgr.throttle(chunk.length);
          if (!ws.write(chunk)) await once(ws, 'drain');
          rec.downloaded += chunk.length;
        }
      } catch (e) {
        if (this.paused || this.cancelled || (e && e.paused)) throw pauseErr();
        attempt += 1;
        if (attempt > 4) throw new Error(`Download failed: ${e.message}`);
      } finally {
        await new Promise((resolve) => ws.end(resolve));
        this.activeReqs.delete(req);
      }

      if (rec.downloaded > 0 && (!rec.totalBytes || rec.downloaded >= rec.totalBytes)) return;
      attempt += 1;
      if (attempt > 4) throw new Error('Download ended before the file was complete');
      await sleep(600 * attempt);
    }
  }

  async finalize() {
    const rec = this.rec;
    rec.status = 'verifying';
    this.mgr.changed();

    if (rec.segments && rec.segments.length) {
      for (const seg of rec.segments) {
        if (rec.totalBytes && seg.start >= rec.totalBytes) continue;
        const want = this.segEnd(seg) - seg.start + 1;
        let have = 0;
        try {
          have = fs.statSync(seg.path).size;
        } catch (e) {
          have = 0;
        }
        if (have !== want) throw new Error(`Part file is ${have} bytes, expected ${want}`);
      }
      const out = fs.createWriteStream(rec.savePath, { flags: 'w' });
      for (const seg of rec.segments) {
        if (rec.totalBytes && seg.start >= rec.totalBytes) continue;
        await new Promise((resolve, reject) => {
          const rs = fs.createReadStream(seg.path);
          rs.on('error', reject);
          rs.on('end', resolve);
          rs.pipe(out, { end: false });
        });
      }
      await new Promise((resolve) => out.end(resolve));
      for (const seg of rec.segments) {
        try {
          fs.unlinkSync(seg.path);
        } catch (e) {
          /* ignore */
        }
      }
      rec.segments = [];
    }

    let size = 0;
    try {
      size = fs.statSync(rec.savePath).size;
    } catch (e) {
      throw new Error('The finished file is missing');
    }
    if (rec.totalBytes && size !== rec.totalBytes) {
      throw new Error(`Size check failed: got ${size} bytes, expected ${rec.totalBytes}`);
    }
    rec.size = size;
    rec.downloaded = size;
    rec.status = 'done';
    rec.completedAt = new Date().toISOString();
    rec.speed = 0;
    this.mgr.log(`Finished ${rec.filename} (${size} bytes)`);
    this.mgr.changed();
    this.mgr.pump();
  }
}

/* ----------------------------------------------------------------- manager */

class Manager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.statePath = options.statePath || null;
    this.settings = options.settings || {};
    this.records = [];
    this.jobs = new Map();
    this.logs = [];
    this._tokens = 0;
    this._lastTick = Date.now();
    this._speeds = new Map();
    this._timer = null;
    this._saveTimer = null;
    this._dirty = false;
  }

  /* --- settings bridge (main owns the file, we read through) --- */
  get cfg() {
    const s = this.settings;
    return {
      maxConcurrent: Number(s.maxConcurrent) || 3,
      connections: Number(s.connections) || 8,
      limitBps: Number(s.limitBps) || 0,
      scheduler: s.scheduler || { enabled: false, start: '01:00', end: '07:00' },
    };
  }

  log(msg) {
    this.logs.unshift({ t: new Date().toISOString(), msg });
    if (this.logs.length > 200) this.logs.pop();
    this.emit('log', msg);
  }

  changed() {
    this._dirty = true;
    this.emit('change');
    if (!this._saveTimer && this.statePath) {
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.save();
      }, 1200);
    }
  }

  load() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      const list = Array.isArray(raw) ? raw : raw.downloads || [];
      this.records = list.map((r) => {
        const rec = { ...r };
        if (rec.status === 'downloading' || rec.status === 'connecting' || rec.status === 'verifying') {
          rec.status = 'paused';
          rec.interrupted = true;
        }
        rec.speed = 0;
        rec.segments = rec.segments || [];
        return rec;
      });
    } catch (e) {
      this.log(`Could not read the download list: ${e.message}`);
    }
  }

  save() {
    if (!this.statePath) return;
    this._dirty = false;
    const list = this.records.map((r) => {
      const copy = { ...r };
      delete copy.speed;
      delete copy.eta;
      return copy;
    });
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, downloads: list }, null, 2));
      fs.renameSync(tmp, this.statePath);
    } catch (e) {
      this.log(`Could not save the download list: ${e.message}`);
    }
  }

  get(id) {
    return this.records.find((r) => r.id === id) || null;
  }

  add(input = {}) {
    const cfg = this.cfg;
    const url = String(input.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('Enter a full http:// or https:// link');
    const dir = input.dir || this.settings.defaultDir || process.cwd();
    fs.mkdirSync(dir, { recursive: true });
    const filename = sanitizeFilename(input.filename || filenameFromUrl(url));
    const savePath = uniquePath(dir, filename);
    const rec = {
      id: crypto.randomUUID(),
      url,
      finalUrl: '',
      filename,
      filenameChosen: Boolean(input.filename),
      dir,
      savePath,
      lockedPath: true,
      totalBytes: 0,
      downloaded: 0,
      size: 0,
      status: 'queued',
      error: null,
      note: '',
      connections: Math.max(1, Math.min(Number(input.connections) || cfg.connections, MAX_SEGMENTS)),
      segments: [],
      resumable: null,
      probed: false,
      referrer: input.referrer || '',
      cookie: input.cookie || '',
      userAgent: input.userAgent || '',
      category: input.category || '',
      createdAt: new Date().toISOString(),
      completedAt: null,
      startAt: input.startAt || null,
      speed: 0,
    };
    this.records.unshift(rec);
    this.changed();
    if (input.startNow !== false) this.pump();
    return rec;
  }

  start(id) {
    const rec = this.get(id);
    if (!rec || rec.status === 'done') return false;
    rec.status = 'queued';
    rec.error = null;
    this.changed();
    this.pump();
    return true;
  }

  async pause(id) {
    const rec = this.get(id);
    if (!rec) return false;
    const job = this.jobs.get(id);
    if (job) {
      job.paused = true;
      for (const req of job.activeReqs) {
        try {
          req.destroy();
        } catch (e) {
          /* ignore */
        }
      }
      // Wait for the job to actually stop: its sockets and part files must be closed
      // before anything else (a resume, a delete) touches them.
      if (job.finished) {
        await Promise.race([job.finished.catch(() => {}), sleep(5000)]);
      }
      this.jobs.delete(id);
    }
    if (rec.status !== 'done') {
      rec.status = 'paused';
      rec.speed = 0;
    }
    this.changed();
    return true;
  }

  async remove(id, deleteFile = false) {
    const rec = this.get(id);
    if (!rec) return false;
    await this.pause(id);
    if (deleteFile) {
      for (const p of [rec.savePath, `${rec.savePath}.rtpart`, ...(rec.segments || []).map((s) => s.path)]) {
        try {
          if (p) fs.unlinkSync(p);
        } catch (e) {
          /* ignore */
        }
      }
    }
    this.records = this.records.filter((r) => r.id !== id);
    this.changed();
    this.save();
    return true;
  }

  clearCompleted() {
    this.records = this.records.filter((r) => r.status !== 'done');
    this.changed();
    this.save();
  }

  isRunning(rec) {
    return rec.status === 'downloading' || rec.status === 'connecting' || rec.status === 'verifying';
  }

  inSchedulerWindow() {
    const sched = this.cfg.scheduler;
    if (!sched || !sched.enabled) return true;
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    const toMin = (v) => {
      const [h, m] = String(v || '0:0').split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const start = toMin(sched.start);
    const end = toMin(sched.end);
    if (start === end) return true;
    return start < end ? mins >= start && mins < end : mins >= start || mins < end;
  }

  pump() {
    const cfg = this.cfg;
    if (!this.inSchedulerWindow()) return;
    let running = this.records.filter((r) => this.isRunning(r)).length;
    for (const rec of [...this.records].reverse()) {
      if (running >= cfg.maxConcurrent) break;
      if (rec.status !== 'queued') continue;
      if (rec.startAt && new Date(rec.startAt).getTime() > Date.now()) continue;
      running += 1;
      this.launch(rec);
    }
  }

  launch(rec) {
    const job = new Job(rec, this);
    this.jobs.set(rec.id, job);
    job.finished = job
      .run()
      .catch((e) => {
        rec.status = 'error';
        rec.error = e.message;
        this.changed();
      })
      .finally(() => {
        if (this.jobs.get(rec.id) === job) this.jobs.delete(rec.id);
        this.changed();
        this.pump();
      });
  }

  async throttle(bytes) {
    const limit = this.cfg.limitBps;
    if (!limit) return;
    while (this._tokens < bytes) {
      await sleep(50);
    }
    this._tokens -= bytes;
  }

  tick() {
    const now = Date.now();
    const dt = Math.max(0.2, (now - this._lastTick) / 1000);
    this._lastTick = now;
    const cfg = this.cfg;

    // Token bucket for the global speed limit.
    if (cfg.limitBps) this._tokens = Math.min(this._tokens + cfg.limitBps * dt, cfg.limitBps * 2);
    else this._tokens = 0;

    // Scheduler: pause everything outside the window, resume when it opens.
    if (!this.inSchedulerWindow()) {
      for (const rec of this.records) {
        if (this.isRunning(rec) || rec.status === 'queued') {
          rec.autoPaused = true;
          this.pause(rec.id);
        }
      }
    } else {
      for (const rec of this.records) {
        if (rec.autoPaused && rec.status === 'paused') {
          rec.autoPaused = false;
          rec.status = 'queued';
        }
      }
    }

    // Speeds from a 4s sliding window.
    for (const rec of this.records) {
      let samples = this._speeds.get(rec.id);
      if (!samples) {
        samples = [];
        this._speeds.set(rec.id, samples);
      }
      samples.push({ t: now, b: rec.downloaded });
      while (samples.length > 2 && now - samples[0].t > 4000) samples.shift();
      if (this.isRunning(rec) && samples.length > 1) {
        const first = samples[0];
        const span = (now - first.t) / 1000;
        rec.speed = span > 0.2 ? Math.max(0, (rec.downloaded - first.b) / span) : 0;
      } else {
        rec.speed = 0;
      }
    }

    this.pump();
    this.emit('change');
    if (this._dirty && !this._saveTimer) {
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.save();
      }, 1200);
    }
  }

  startTicking() {
    if (this._timer) return;
    this._lastTick = Date.now();
    this._timer = setInterval(() => this.tick(), 1000);
    if (this._timer.unref) this._timer.unref();
  }

  stopTicking() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  snapshot() {
    return {
      downloads: this.records.map((r) => {
        const remaining = r.totalBytes ? Math.max(0, r.totalBytes - r.downloaded) : 0;
        const eta = r.speed > 1024 && remaining ? Math.round(remaining / r.speed) : null;
        return {
          id: r.id,
          url: r.url,
          filename: r.filename,
          dir: r.dir,
          savePath: r.savePath,
          totalBytes: r.totalBytes,
          downloaded: r.downloaded,
          size: r.size,
          status: r.status,
          error: r.error,
          note: r.note,
          connections: r.connections,
          segments: (r.segments || []).length,
          segmentProgress: (r.segments || []).map((s) => ({ done: s.done, total: s.end - s.start + 1 })),
          resumable: r.resumable,
          speed: Math.round(r.speed || 0),
          eta,
          createdAt: r.createdAt,
          completedAt: r.completedAt,
          interrupted: Boolean(r.interrupted),
          autoPaused: Boolean(r.autoPaused),
        };
      }),
      logs: this.logs.slice(0, 60),
    };
  }

  async shutdown() {
    for (const rec of this.records) {
      if (this.isRunning(rec) || rec.status === 'queued') {
        await this.pause(rec.id);
        rec.interrupted = true;
      }
    }
    this.save();
    this.stopTicking();
  }
}

module.exports = { Manager, Job, probe, openRequest, sanitizeFilename, uniquePath, filenameFromUrl, DEFAULT_UA };

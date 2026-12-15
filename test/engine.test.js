'use strict';
/* Headless tests for the Riptide engine. Run: node test/engine.test.js */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { Manager, probe } = require('../electron/engine/engine');

const MB = 1024 * 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'riptide-test-'));
let passed = 0;
let failed = 0;

function ok(name) {
  passed += 1;
  console.log(`  PASS  ${name}`);
}
function bad(name, err) {
  failed += 1;
  console.log(`  FAIL  ${name}\n        ${err && err.message}`);
}
async function test(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (e) {
    bad(name, e);
  }
}

function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function makeBody(size, seed = 7) {
  const buf = Buffer.alloc(size);
  let x = seed;
  for (let i = 0; i < size; i += 1) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    buf[i] = x & 0xff;
  }
  return buf;
}

const FILES = {
  '/file.bin': { body: makeBody(20 * MB), ranges: true, name: 'file.bin' },
  '/norange.bin': { body: makeBody(5 * MB, 3), ranges: false, name: 'norange.bin' },
  '/liar.bin': { body: makeBody(10 * MB, 11), ranges: 'once', name: 'liar.bin' },
  '/small.txt': { body: Buffer.from('hello riptide'), ranges: true, name: 'small.txt' },
  // HEAD over-reports the size, exactly like GitHub Pages did for the demo file
  '/liar-size.bin': { body: makeBody(6 * MB, 5), ranges: true, name: 'liar-size.bin', headLie: 1938 },
};

let liarHits = 0;
let activeRanges = 0;
let maxConcurrentRanges = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const file = FILES[url.pathname];
  const trueSize = file ? file.body.length : 0;
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }
  let gone = false;
  req.on('close', () => {
    gone = true;
  });
  const range = req.headers.range;
  let useRange = file.ranges === true;
  if (file.ranges === 'once') {
    liarHits += 1;
    useRange = liarHits <= 2; // first probes honour ranges, then stop
  }
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Accept-Ranges': useRange ? 'bytes' : 'none',
    'Content-Disposition': `attachment; filename="${file.name}"`,
  };
  if (useRange && range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const start = Number(m[1]);
    if (start >= trueSize) {
      res.writeHead(416, { 'Content-Range': `bytes */${trueSize}` });
      return res.end();
    }
    const end = Math.min(m[2] ? Number(m[2]) : trueSize - 1, trueSize - 1);
    const slice = file.body.subarray(start, end + 1);
    headers['Content-Range'] = `bytes ${start}-${end}/${file.body.length}`;
    headers['Content-Length'] = slice.length;
    activeRanges += 1;
    maxConcurrentRanges = Math.max(maxConcurrentRanges, activeRanges);
    res.writeHead(206, headers);
    // Trickle the body so concurrent segments overlap.
    let off = 0;
    const step = 64 * 1024;
    const pump = () => {
      if (gone) return;
      if (off >= slice.length) {
        activeRanges -= 1;
        return res.end();
      }
      res.write(slice.subarray(off, off + step));
      off += step;
      setTimeout(pump, 4);
    };
    return pump();
  }
  headers['Content-Length'] = file.body.length + (req.method === 'HEAD' ? file.headLie || 0 : 0);
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  return res.end(file.body);
});

function settingsFor(dir, extra = {}) {
  return { defaultDir: dir, maxConcurrent: 3, connections: 6, limitBps: 0, ...extra };
}

async function waitFor(pred, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('timed out waiting for condition');
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(`test server on ${base}\n`);

  await test('probe reports size and range support', async () => {
    const info = await probe(`${base}/file.bin`);
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.total, 20 * MB);
    assert.strictEqual(info.resumable, true);
    assert.strictEqual(info.filename, 'file.bin');
  });

  await test('probe reports no range support honestly', async () => {
    const info = await probe(`${base}/norange.bin`);
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.resumable, false);
    assert.strictEqual(info.total, 5 * MB);
  });

  await test('probe surfaces HTTP errors', async () => {
    const info = await probe(`${base}/missing.bin`);
    assert.strictEqual(info.ok, false);
    assert.match(info.error, /404/);
  });

  await test('segmented download uses parallel connections and matches sha256', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'seg-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/file.bin` });
    await waitFor(() => rec.status === 'done', 60000);
    const buf = fs.readFileSync(rec.savePath);
    assert.strictEqual(sha(buf), sha(FILES['/file.bin'].body));
    assert.ok(maxConcurrentRanges >= 2, `expected parallel ranges, saw ${maxConcurrentRanges}`);
    assert.strictEqual(fs.readdirSync(dir).filter((f) => f.includes('.rtpart')).length, 0);
    await mgr.shutdown();
  });

  await test('pause then resume finishes the same file', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'pause-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/file.bin` });
    await waitFor(() => rec.downloaded > 3 * MB, 20000);
    await mgr.pause(rec.id);
    const atPause = rec.downloaded;
    assert.strictEqual(rec.status, 'paused');
    assert.ok(atPause > 0 && atPause < 20 * MB, `paused at ${atPause}`);
    await new Promise((r) => setTimeout(r, 400));
    mgr.start(rec.id);
    await waitFor(() => rec.status === 'done', 60000);
    assert.strictEqual(sha(fs.readFileSync(rec.savePath)), sha(FILES['/file.bin'].body));
    await mgr.shutdown();
  });

  await test('progress survives a manager restart (app closed mid-download)', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'restart-'));
    const statePath = path.join(dir, 'state.json');
    const mgr = new Manager({ statePath, settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/file.bin` });
    await waitFor(() => rec.downloaded > 4 * MB, 20000);
    await mgr.shutdown();
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.strictEqual(saved.downloads.length, 1);
    assert.ok(saved.downloads[0].downloaded > 0);

    const mgr2 = new Manager({ statePath, settings: settingsFor(dir) });
    mgr2.load();
    mgr2.startTicking();
    const rec2 = mgr2.get(saved.downloads[0].id);
    assert.strictEqual(rec2.status, 'paused');
    const resumedFrom = rec2.downloaded;
    assert.ok(resumedFrom > 0, 'expected saved progress');
    mgr2.start(rec2.id);
    await waitFor(() => rec2.status === 'done', 60000);
    assert.strictEqual(sha(fs.readFileSync(rec2.savePath)), sha(FILES['/file.bin'].body));
    await mgr2.shutdown();
  });

  await test('server without Range support falls back to one connection and says so', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'norange-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/norange.bin` });
    await waitFor(() => rec.status === 'done', 30000);
    assert.strictEqual(rec.resumable, false);
    assert.match(rec.note, /does not support resuming/i);
    assert.strictEqual(sha(fs.readFileSync(rec.savePath)), sha(FILES['/norange.bin'].body));
    await mgr.shutdown();
  });

  await test('server that stops honouring ranges restarts on one connection, no corruption', async () => {
    liarHits = 0;
    const dir = fs.mkdtempSync(path.join(tmp, 'liar-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/liar.bin` });
    await waitFor(() => rec.status === 'done' || rec.status === 'error', 60000);
    assert.strictEqual(rec.status, 'done', rec.error || '');
    assert.match(rec.note, /stopped honouring Range/i);
    assert.strictEqual(sha(fs.readFileSync(rec.savePath)), sha(FILES['/liar.bin'].body));
    await mgr.shutdown();
  });

  await test('a server that over-reports its size still finishes (416 past the end)', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'liarsize-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/liar-size.bin` });
    await waitFor(() => rec.status === 'done' || rec.status === 'error', 60000);
    assert.strictEqual(rec.status, 'done', rec.error || '');
    assert.strictEqual(sha(fs.readFileSync(rec.savePath)), sha(FILES['/liar-size.bin'].body));
    await mgr.shutdown();
  });

  await test('404 surfaces as an error, not a silent empty file', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'err-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/missing.bin` });
    await waitFor(() => rec.status === 'error', 15000);
    assert.match(rec.error, /404/);
    await mgr.shutdown();
  });

  await test('queue respects maxConcurrent', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'queue-'));
    const mgr = new Manager({
      statePath: path.join(dir, 'state.json'),
      settings: settingsFor(dir, { maxConcurrent: 1 }),
    });
    mgr.startTicking();
    const a = mgr.add({ url: `${base}/file.bin` });
    const b = mgr.add({ url: `${base}/file.bin` });
    await waitFor(() => mgr.isRunning(a) || mgr.isRunning(b), 10000);
    const running = [a, b].filter((r) => mgr.isRunning(r)).length;
    assert.strictEqual(running, 1, `expected 1 running, saw ${running}`);
    assert.strictEqual([a, b].filter((r) => r.status === 'queued').length, 1);
    await mgr.shutdown();
  });

  await test('global speed limit is applied', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'limit-'));
    const mgr = new Manager({
      statePath: path.join(dir, 'state.json'),
      settings: settingsFor(dir, { limitBps: 2 * MB, connections: 4 }),
    });
    mgr.startTicking();
    const t0 = Date.now();
    const rec = mgr.add({ url: `${base}/norange.bin` });
    await waitFor(() => rec.status === 'done', 60000);
    const secs = (Date.now() - t0) / 1000;
    assert.ok(secs > 1.6, `expected throttling, finished in ${secs.toFixed(2)}s`);
    await mgr.shutdown();
  });

  await test('small files still download', async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'small-'));
    const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: settingsFor(dir) });
    mgr.startTicking();
    const rec = mgr.add({ url: `${base}/small.txt` });
    await waitFor(() => rec.status === 'done', 15000);
    assert.strictEqual(fs.readFileSync(rec.savePath, 'utf8'), 'hello riptide');
    await mgr.shutdown();
  });

  server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});

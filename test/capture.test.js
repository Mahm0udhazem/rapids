'use strict';
/* Checks the local hand-off server the Chrome extension talks to. */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Manager } = require('../electron/engine/engine');
const { startCaptureServer } = require('../electron/engine/capture-server');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'riptide-cap-'));
const body = Buffer.alloc(3 * 1024 * 1024, 7);

const fileServer = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Length': body.length, 'Accept-Ranges': 'bytes', 'Content-Type': 'application/zip' });
  if (req.method === 'HEAD') return res.end();
  res.end(body);
});

const req = (port, method, p, headers = {}, payload) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });

(async () => {
  await new Promise((r) => fileServer.listen(0, '127.0.0.1', r));
  const fileUrl = `http://127.0.0.1:${fileServer.address().port}/movie.zip`;

  const dir = fs.mkdtempSync(path.join(tmp, 'dl-'));
  const mgr = new Manager({ statePath: path.join(dir, 'state.json'), settings: { defaultDir: dir, maxConcurrent: 2, connections: 4 } });
  mgr.startTicking();

  const port = 19999;
  await startCaptureServer({ port, token: 'test-token-123', version: '1.0.0', manager: mgr });

  let r = await req(port, 'GET', '/ping');
  assert.strictEqual(r.status, 200);
  assert.match(r.body, /riptide/);
  console.log('  PASS  /ping answers');

  r = await req(port, 'POST', '/add', { 'Content-Type': 'application/json', 'X-Riptide-Token': 'wrong' }, JSON.stringify({ url: fileUrl }));
  assert.strictEqual(r.status, 401);
  console.log('  PASS  wrong token is refused');

  r = await req(port, 'POST', '/add', { 'Content-Type': 'application/json', 'X-Riptide-Token': 'test-token-123' }, JSON.stringify({ url: fileUrl, cookie: 'a=b', referrer: 'https://example.com' }));
  assert.strictEqual(r.status, 200, r.body);
  const added = JSON.parse(r.body);
  assert.strictEqual(added.ok, true);
  console.log('  PASS  hand-off with a valid token adds the download');

  const rec = mgr.get(added.id);
  assert.ok(rec, 'record should exist');
  assert.strictEqual(rec.cookie, 'a=b');
  assert.strictEqual(rec.referrer, 'https://example.com');

  for (let i = 0; i < 100 && rec.status !== 'done'; i += 1) await new Promise((r2) => setTimeout(r2, 100));
  assert.strictEqual(rec.status, 'done', rec.error || 'download did not finish');
  assert.strictEqual(fs.statSync(rec.savePath).size, body.length);
  console.log('  PASS  the captured download completes and matches the source bytes');

  r = await req(port, 'POST', '/refresh', { 'Content-Type': 'application/json', 'X-Riptide-Token': 'test-token-123' }, JSON.stringify({ id: added.id, cookie: 'fresh=cookie' }));
  assert.strictEqual(r.status, 200, r.body);
  assert.strictEqual(mgr.get(added.id).cookie, 'fresh=cookie');
  console.log('  PASS  /refresh updates the cookie of a running download');

  r = await req(port, 'POST', '/refresh', { 'Content-Type': 'application/json', 'X-Riptide-Token': 'test-token-123' }, JSON.stringify({ id: 'nope', cookie: 'x' }));
  assert.strictEqual(r.status, 404);
  console.log('  PASS  /refresh refuses an unknown download');

  r = await req(port, 'GET', '/list?token=test-token-123');
  const listed = JSON.parse(r.body);
  assert.strictEqual(listed.ok, true);
  assert.ok(listed.downloads.length >= 1);
  console.log('  PASS  /list returns the download list');

  r = await req(port, 'GET', '/list?token=nope');
  assert.strictEqual(r.status, 401);
  console.log('  PASS  /list needs the token too');

  await mgr.shutdown();
  fileServer.close();
  process.exit(0);
})().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});

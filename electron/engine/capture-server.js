'use strict';
/**
 * Local hand-off server for the Riptide Chrome extension.
 * Binds to 127.0.0.1 only and requires the token shown in the app, so a random
 * web page cannot push downloads into the user's list.
 */
const http = require('http');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Riptide-Token',
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Max-Age': '600',
};

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function startCaptureServer({ port, token, version, manager, onEvent }) {
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { ...CORS, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };

    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }

    const url = new URL(req.url, 'http://127.0.0.1');
    const headerToken = req.headers['x-riptide-token'];
    const queryToken = url.searchParams.get('token');
    const given = headerToken || queryToken;

    if (url.pathname === '/ping') {
      return send(200, { app: 'riptide', version, ok: true, tokenRequired: true });
    }

    if (given !== token) {
      return send(401, { ok: false, error: 'Bad or missing token. Copy it from Riptide > Settings.' });
    }

    if (url.pathname === '/add' && req.method === 'POST') {
      try {
        const raw = await readBody(req);
        const data = JSON.parse(raw || '{}');
        if (!data.url || !/^https?:\/\//i.test(data.url)) {
          return send(400, { ok: false, error: 'No usable url in the request' });
        }
        const rec = manager.add({
          url: data.url,
          filename: data.filename || '',
          referrer: data.referrer || '',
          cookie: data.cookie || '',
          userAgent: data.userAgent || '',
          startNow: data.startNow !== false,
        });
        if (onEvent) onEvent({ type: 'captured', filename: rec.filename, url: rec.url });
        return send(200, { ok: true, id: rec.id, filename: rec.filename });
      } catch (e) {
        return send(400, { ok: false, error: e.message });
      }
    }

    if (url.pathname === '/refresh' && req.method === 'POST') {
      try {
        const data = JSON.parse((await readBody(req)) || '{}');
        const rec = data.id ? manager.get(data.id) : null;
        if (!rec) return send(404, { ok: false, error: 'Unknown download' });
        if (data.cookie) rec.cookie = data.cookie;
        if (data.referrer) rec.referrer = data.referrer;
        manager.changed();
        return send(200, { ok: true });
      } catch (e) {
        return send(400, { ok: false, error: e.message });
      }
    }

    if (url.pathname === '/list') {
      const snap = manager.snapshot();
      return send(200, {
        ok: true,
        downloads: snap.downloads.slice(0, 20).map((d) => ({
          id: d.id,
          filename: d.filename,
          status: d.status,
          totalBytes: d.totalBytes,
          downloaded: d.downloaded,
          speed: d.speed,
        })),
      });
    }

    return send(404, { ok: false, error: 'Unknown endpoint' });
  });

  server.on('error', (e) => {
    if (onEvent) onEvent({ type: 'capture-error', message: e.message });
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startCaptureServer };

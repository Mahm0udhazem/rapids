'use strict';
/* Riptide capture: every download the browser starts is offered to the desktop app.
 *
 * Rules that keep this from losing anything:
 *  - The app is asked first. Chrome's download is only cancelled after Riptide has
 *    accepted it, and only if it is still in progress.
 *  - Some downloads must stay in the browser (browser/extension updates, blob: and
 *    data: URLs that have no server-side file). Those are on a keep list and are
 *    never touched.
 *  - If anything at all goes wrong, the browser keeps the download.
 */

const DEFAULTS = { port: 19613, token: '', enabled: true };
const handing = new Set();

/* Downloads that must never leave the browser. */
const KEEP_HOSTS = [
  'update.googleapis.com',
  'clients2.google.com',
  'clients4.google.com',
  'safebrowsing.googleapis.com',
  'dl.google.com',
  'redirector.gvt1.com',
  'update.microsoft.com',
  'download.windowsupdate.com',
  'swcdn.apple.com',
  'mesu.apple.com',
];
const KEEP_SCHEMES = ['blob:', 'data:', 'chrome-extension:', 'chrome:', 'edge:', 'about:', 'filesystem:'];
const KEEP_EXTENSIONS = ['.crx', '.xpi'];

function shouldKeepInBrowser(item) {
  const url = String(item.finalUrl || item.url || '');
  if (!url) return true;
  const lower = url.toLowerCase();
  if (KEEP_SCHEMES.some((s) => lower.startsWith(s))) return true;
  if (!/^https?:/.test(lower)) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (KEEP_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  } catch (e) {
    return true;
  }
  const name = String(item.filename || '').toLowerCase();
  if (KEEP_EXTENSIONS.some((ext) => name.endsWith(ext))) return true;
  if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) return true;
  return false;
}

async function cfg() {
  const stored = await chrome.storage.local.get(['port', 'token', 'enabled']);
  return { ...DEFAULTS, ...stored };
}

const base = (port) => `http://127.0.0.1:${port}`;

async function ping(port) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 1200);
    const res = await fetch(`${base(port)}/ping`, { cache: 'no-store', signal: ctl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    return false;
  }
}

async function post(port, token, path, payload) {
  const res = await fetch(`${base(port)}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Riptide-Token': token },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).error || '';
    } catch (e) {
      detail = '';
    }
    throw new Error(detail || `Riptide said HTTP ${res.status}`);
  }
  return res.json();
}

async function cookieHeader(url) {
  try {
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch (e) {
    return '';
  }
}

function baseName(p) {
  if (!p) return '';
  const parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

function badge(text, color) {
  try {
    chrome.action.setBadgeBackgroundColor({ color: color || '#22a06b' });
    chrome.action.setBadgeText({ text });
    if (text) setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2500);
  } catch (e) {
    /* cosmetic */
  }
}

async function sendToApp(url, { referrer = '', filename = '', userAgent = '' } = {}) {
  const c = await cfg();
  if (!c.enabled || !c.token) return false;
  if (handing.has(url)) return false;
  handing.add(url);
  try {
    if (!(await ping(c.port))) {
      badge('!', '#b0731a');
      return false;
    }
    const cookie = await cookieHeader(url);
    await post(c.port, c.token, '/add', {
      url,
      referrer,
      cookie,
      userAgent: userAgent || navigator.userAgent,
      filename,
      startNow: true,
    });
    badge('\u2713');
    return true;
  } catch (e) {
    badge('!', '#b0731a');
    return false;
  } finally {
    setTimeout(() => handing.delete(url), 4000);
  }
}

/* Offer a download to the app; hand it back to Chrome on any doubt. */
async function takeOver(item) {
  if (shouldKeepInBrowser(item)) return false;
  const url = item.finalUrl || item.url;
  const took = await sendToApp(url, {
    referrer: item.referrer || '',
    filename: baseName(item.filename),
    userAgent: navigator.userAgent,
  });
  if (!took) return false;
  // Only cancel what is still running: a small file may already be finished.
  try {
    const [live] = await chrome.downloads.search({ id: item.id });
    if (!live || live.state !== 'in_progress') return true;
    await chrome.downloads.cancel(item.id);
  } catch (e) {
    /* the app already has it; a failed cancel just leaves a duplicate */
  }
  try {
    await chrome.downloads.erase({ id: item.id });
  } catch (e) {
    /* ignore */
  }
  return true;
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  try {
    suggest();
  } catch (e) {
    /* ignore */
  }
  takeOver(item).catch(() => {});
  return false;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.linkUrl || info.srcUrl || info.pageUrl;
  if (!url) return;
  sendToApp(url, { referrer: (tab && tab.url) || info.pageUrl || '' });
});

/* Cookies captured at hand-off can expire during a long download: refresh them. */
chrome.alarms.create('riptide-cookie-refresh', { periodInMinutes: 10 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'riptide-cookie-refresh') return;
  const c = await cfg();
  if (!c.enabled || !c.token) return;
  try {
    const res = await fetch(`${base(c.port)}/list?token=${encodeURIComponent(c.token)}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    for (const d of (data.downloads || []).filter((x) => x.status === 'downloading' || x.status === 'paused')) {
      if (!/^https?:/i.test(d.url || '')) continue;
      const cookie = await cookieHeader(d.url);
      if (cookie) await post(c.port, c.token, '/refresh', { id: d.id, cookie });
    }
  } catch (e) {
    /* the app may have closed; the next alarm tries again */
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'riptide-send', title: 'Download with Riptide', contexts: ['link', 'image', 'video', 'audio'] });
  chrome.storage.local.get(['enabled']).then((v) => {
    if (v.enabled === undefined) chrome.storage.local.set({ enabled: true, port: 19613 });
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === 'send-url') {
    sendToApp(msg.url, { referrer: msg.referrer || '' }).then((ok) => reply({ ok }));
    return true;
  }
  if (msg && msg.type === 'status') {
    (async () => {
      const c = await cfg();
      const alive = await ping(c.port);
      let downloads = [];
      if (alive && c.token) {
        try {
          const res = await fetch(`${base(c.port)}/list?token=${encodeURIComponent(c.token)}`, { cache: 'no-store' });
          if (res.ok) downloads = (await res.json()).downloads || [];
        } catch (e) {
          /* ignore */
        }
      }
      reply({ alive, downloads, enabled: c.enabled, port: c.port, hasToken: Boolean(c.token) });
    })();
    return true;
  }
  return false;
});

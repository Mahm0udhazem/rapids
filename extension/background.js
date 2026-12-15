'use strict';
/* Riptide capture: hands Chrome downloads to the desktop app.
 *
 * Design rule: the app is asked first. If Riptide is not running, or the token is
 * wrong, or the hand-off fails, Chrome keeps the download. Nothing is cancelled
 * until Riptide has accepted it, so a missing app never breaks downloading.
 */

const DEFAULTS = { port: 19613, token: '', enabled: true };
const handing = new Set();

async function cfg() {
  const stored = await chrome.storage.local.get(['port', 'token', 'enabled']);
  return { ...DEFAULTS, ...stored };
}

function base(port) {
  return `http://127.0.0.1:${port}`;
}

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

async function handoff(port, token, payload) {
  const res = await fetch(`${base(port)}/add`, {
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
    /* badge is cosmetic */
  }
}

/* Send a URL to Riptide. Returns true only when the app accepted it. */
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
    await handoff(c.port, c.token, {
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

/* Let Chrome name the file, then take the download over only if Riptide accepts it. */
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  try {
    suggest();
  } catch (e) {
    /* ignore */
  }
  if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) return false;
  const url = item.finalUrl || item.url;
  if (!url || !/^https?:/i.test(url)) return false;

  (async () => {
    const took = await sendToApp(url, {
      referrer: item.referrer || '',
      filename: baseName(item.filename),
      userAgent: navigator.userAgent,
    });
    if (!took) return;
    try {
      await chrome.downloads.cancel(item.id);
    } catch (e) {
      /* already finished or gone */
    }
    try {
      await chrome.downloads.erase({ id: item.id });
    } catch (e) {
      /* ignore */
    }
  })();

  return false;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.linkUrl || info.srcUrl || info.pageUrl;
  if (!url) return;
  sendToApp(url, { referrer: (tab && tab.url) || info.pageUrl || '' });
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

'use strict';
const $ = (s) => document.querySelector(s);

function bytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function renderStatus(s) {
  const el = $('#status');
  if (s.alive && s.hasToken) {
    el.textContent = 'Connected';
    el.className = 'status on';
  } else if (s.alive) {
    el.textContent = 'Paste the token below';
    el.className = 'status off';
  } else {
    el.textContent = 'Riptide is not running';
    el.className = 'status off';
  }
  $('#enabled').checked = Boolean(s.enabled);

  const box = $('#recent');
  if (!s.downloads || !s.downloads.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML =
    '<h4>Recent in Riptide</h4>' +
    s.downloads
      .slice(0, 4)
      .map((d) => {
        const pct = d.totalBytes ? Math.min(100, (d.downloaded / d.totalBytes) * 100) : 0;
        return `<div class="item">
          <div class="name">${d.filename.replace(/</g, '&lt;')}</div>
          <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
          <div class="meta">${d.status}${d.speed ? ' · ' + bytes(d.speed) + '/s' : ''} · ${bytes(d.downloaded)}</div>
        </div>`;
      })
      .join('');
}

async function refresh() {
  chrome.runtime.sendMessage({ type: 'status' }, (res) => {
    if (res) renderStatus(res);
  });
}

async function init() {
  const stored = await chrome.storage.local.get(['port', 'token', 'enabled']);
  $('#port').value = stored.port || 19613;
  $('#token').value = stored.token || '';
  $('#enabled').checked = stored.enabled !== false;

  $('#save').addEventListener('click', async () => {
    await chrome.storage.local.set({
      token: $('#token').value.trim(),
      port: Number($('#port').value) || 19613,
    });
    refresh();
  });

  $('#enabled').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ enabled: e.target.checked });
    refresh();
  });

  $('#send').addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !tab.url) return;
      chrome.runtime.sendMessage({ type: 'send-url', url: tab.url, referrer: tab.url }, () => refresh());
    });
  });

  refresh();
  setInterval(refresh, 1500);
}

init();

'use strict';

/* Riptide renderer. Talks to the main process through window.riptide (preload). */

const api = window.riptide;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let state = null;
let filter = 'all';
let search = '';
const selected = new Set();
let lastRowsSignature = '';
let lastStatus = new Map();

const STATUS_LABEL = {
  connecting: 'Connecting',
  downloading: 'Downloading',
  verifying: 'Finishing',
  queued: 'Queued',
  paused: 'Paused',
  done: 'Done',
  error: 'Failed',
};

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function bytes(n) {
  if (!n || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}

function speed(bps) {
  if (!bps || bps < 1) return '-';
  return `${bytes(bps)}/s`;
}

function eta(sec) {
  if (!sec || sec <= 0) return '-';
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m}m ${String(s).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m`;
}

function host(url) {
  try {
    return new URL(url).host;
  } catch (e) {
    return '';
  }
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .25s';
    setTimeout(() => el.remove(), 260);
  }, 4200);
}

/* ------------------------------------------------------------------ render */

function filtered() {
  if (!state) return [];
  let list = state.snapshot.downloads;
  if (filter === 'running') list = list.filter((d) => ['downloading', 'connecting', 'verifying'].includes(d.status));
  else if (filter === 'queued') list = list.filter((d) => d.status === 'queued');
  else if (filter === 'paused') list = list.filter((d) => d.status === 'paused');
  else if (filter === 'done') list = list.filter((d) => d.status === 'done');
  else if (filter === 'error') list = list.filter((d) => d.status === 'error');
  if (search) {
    const q = search.toLowerCase();
    list = list.filter((d) => d.filename.toLowerCase().includes(q) || d.url.toLowerCase().includes(q));
  }
  return list;
}

function counts() {
  const d = state ? state.snapshot.downloads : [];
  const by = (s) => d.filter((x) => x.status === s).length;
  return {
    all: d.length,
    running: by('downloading') + by('connecting') + by('verifying'),
    queued: by('queued'),
    paused: by('paused'),
    done: by('done'),
    error: by('error'),
  };
}

function rowHtml(d) {
  const pct = d.totalBytes ? Math.min(100, (d.downloaded / d.totalBytes) * 100) : 0;
  const cls = d.status === 'error' ? 'err' : d.status === 'paused' || d.status === 'queued' ? 'paused' : '';
  const ticks =
    d.segmentProgress && d.segmentProgress.length > 1
      ? `<span class="seg-ticks">${d.segmentProgress.map(() => '<i></i>').join('')}</span>`
      : '';
  const sub = [];
  sub.push(esc(host(d.url)));
  if (d.status === 'error') sub.push(`<span class="note">${esc(d.error || 'failed')}</span>`);
  else if (d.note) sub.push(`<span class="note">${esc(d.note)}</span>`);
  else if (d.status === 'done' && d.completedAt) sub.push('finished');
  else if (d.segments > 1) sub.push(`${d.segments} connections`);
  else if (d.resumable === false) sub.push('single connection');

  const canPause = ['downloading', 'connecting', 'queued'].includes(d.status);
  const canStart = ['paused', 'error'].includes(d.status);

  return `<div class="row ${d.status === 'done' ? 'done' : ''} ${selected.has(d.id) ? 'selected' : ''}" data-id="${d.id}">
    <div class="col-name">
      <div class="name" title="${esc(d.filename)}">${esc(d.filename)}</div>
      <div class="sub">${sub.join(' &middot; ')}</div>
    </div>
    <div class="col-size">${d.totalBytes ? bytes(d.totalBytes) : bytes(d.downloaded)}</div>
    <div class="prog">
      <div class="prog-track"><div class="prog-fill ${cls}" style="width:${pct.toFixed(1)}%"></div>${ticks}</div>
      <div class="prog-meta"><span>${d.totalBytes ? pct.toFixed(1) + '%' : 'size unknown'}</span><span>${bytes(d.downloaded)}${d.totalBytes ? ' / ' + bytes(d.totalBytes) : ''}</span></div>
    </div>
    <div class="col-speed">${d.status === 'downloading' ? speed(d.speed) : '-'}</div>
    <div class="col-eta">${d.status === 'downloading' ? eta(d.eta) : '-'}</div>
    <div class="col-status"><span class="pill ${d.status}">${STATUS_LABEL[d.status] || d.status}</span></div>
    <div class="col-act">
      ${canPause ? `<button class="iconbtn" data-act="pause" title="Pause"><svg viewBox="0 0 16 16"><path d="M6 3.5v9M10 3.5v9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>` : ''}
      ${canStart ? `<button class="iconbtn" data-act="start" title="Resume"><svg viewBox="0 0 16 16"><path d="M5 3.5l7 4.5-7 4.5z" fill="currentColor"/></svg></button>` : ''}
      <button class="iconbtn" data-act="folder" title="Open folder"><svg viewBox="0 0 16 16"><path d="M2 5.5h4l1.2 1.5H14v6H2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg></button>
      <button class="iconbtn" data-act="remove" title="Remove"><svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linejoin="round"/></svg></button>
    </div>
  </div>`;
}

function render() {
  if (!state) return;
  const c = counts();
  $('#c-all').textContent = c.all;
  $('#c-running').textContent = c.running;
  $('#c-queued').textContent = c.queued;
  $('#c-paused').textContent = c.paused;
  $('#c-done').textContent = c.done;
  $('#c-error').textContent = c.error;

  const max = state.settings.maxConcurrent || 3;
  $('#queue-fill').style.width = `${Math.min(100, (c.running / max) * 100)}%`;
  $('#queue-text').textContent = `${c.running} of ${max} running${c.queued ? `, ${c.queued} waiting` : ''}`;

  const totalSpeed = state.snapshot.downloads.reduce((a, d) => a + (d.status === 'downloading' ? d.speed : 0), 0);
  $('#speed-total').textContent = totalSpeed > 0 ? speed(totalSpeed) : '0 B/s';
  $('#limit-text').textContent = state.settings.limitBps
    ? `Limited to ${bytes(state.settings.limitBps)}/s`
    : 'No speed limit';

  const sched = state.settings.scheduler || {};
  $('#sched-text').textContent = sched.enabled ? `${sched.start} to ${sched.end}` : 'Off';
  $('#sched-card').classList.toggle('active', Boolean(sched.enabled));

  const list = filtered();
  const sig = JSON.stringify(list.map((d) => [d.id, d.status, d.downloaded, d.speed, d.eta, d.note, d.segments, selected.has(d.id)])) + filter + search;
  if (sig !== lastRowsSignature) {
    lastRowsSignature = sig;
    $('#rows').innerHTML = list.map(rowHtml).join('');
    $('#empty').classList.toggle('hidden', list.length > 0);
  }

  // status bar
  const parts = [];
  if (c.running) parts.push(`${c.running} downloading`);
  if (c.queued) parts.push(`${c.queued} queued`);
  if (c.paused) parts.push(`${c.paused} paused`);
  $('#status-left').textContent = parts.length ? parts.join(', ') : 'Ready';
  const cap = state.capture || {};
  const capEl = $('#status-capture');
  capEl.textContent = cap.running ? `Browser capture on :${cap.port}` : 'Browser capture off';
  capEl.className = cap.running ? 'on' : 'off';
  $('#status-conn').textContent = `${state.settings.connections} connections per file`;
  $('#status-ver').textContent = `v${state.version}`;
  $('#brand-ver').textContent = `v${state.version}`;

  // Newly failed downloads get a toast.
  for (const d of state.snapshot.downloads) {
    const prev = lastStatus.get(d.id);
    if (d.status === 'error' && prev && prev !== 'error') toast(`${d.filename}: ${d.error || 'failed'}`, 'err');
    lastStatus.set(d.id, d.status);
  }
}

/* ----------------------------------------------------------------- actions */

async function refresh() {
  state = await api.getState();
  applyTheme();
  render();
}

function applyTheme() {
  const light = state && state.settings.theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
}

async function act(id, action) {
  if (action === 'pause') await api.pause(id);
  else if (action === 'start') await api.start(id);
  else if (action === 'folder') await api.openFolder(id);
  else if (action === 'remove') {
    const d = state.snapshot.downloads.find((x) => x.id === id);
    const finished = d && d.status === 'done';
    const res = await api.remove(id, false);
    if (res && res.ok) toast(finished ? 'Removed from the list (file kept)' : 'Removed');
    selected.delete(id);
  }
  refresh();
}

function selectionIds() {
  return Array.from(selected);
}

/* --------------------------------------------------------------- add dialog */

function openAdd(prefill) {
  const dlg = $('#dlg-add');
  $('#add-url').value = prefill || '';
  $('#add-dir').value = state.settings.defaultDir;
  $('#add-name').value = '';
  $('#add-conn').value = state.settings.connections;
  $('#add-referrer').value = '';
  $('#add-cookie').value = '';
  $('#add-ua').value = '';
  $('#add-hint').textContent = '';
  dlg.showModal();
  setTimeout(() => $('#add-url').focus(), 30);
}

async function submitAdd(startNow) {
  const raw = $('#add-url').value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
  if (!raw.length) {
    $('#add-hint').textContent = 'Paste at least one link.';
    return;
  }
  const bad = raw.filter((u) => !/^https?:\/\//i.test(u));
  if (bad.length) {
    $('#add-hint').textContent = `Not a http(s) link: ${bad[0]}`;
    return;
  }
  const payloadBase = {
    dir: $('#add-dir').value.trim() || state.settings.defaultDir,
    connections: Number($('#add-conn').value) || state.settings.connections,
    referrer: $('#add-referrer').value.trim(),
    cookie: $('#add-cookie').value.trim(),
    userAgent: $('#add-ua').value.trim(),
    startNow,
  };
  let added = 0;
  for (const url of raw) {
    try {
      await api.add({
        ...payloadBase,
        url,
        filename: raw.length === 1 ? $('#add-name').value.trim() : '',
      });
      added += 1;
    } catch (e) {
      $('#add-hint').textContent = String(e.message || e);
      return;
    }
  }
  $('#dlg-add').close();
  toast(startNow ? `Added ${added} download${added > 1 ? 's' : ''}` : `Queued ${added} for later`);
  refresh();
}

/* ---------------------------------------------------------- settings dialog */

function openSettings() {
  const s = state.settings;
  $('#set-dir').value = s.defaultDir;
  $('#set-max').value = s.maxConcurrent;
  $('#set-conn').value = s.connections;
  $('#set-limit').value = Math.round((s.limitBps || 0) / 1024);
  $('#set-sched-on').checked = Boolean(s.scheduler && s.scheduler.enabled);
  $('#set-sched-start').value = (s.scheduler && s.scheduler.start) || '01:00';
  $('#set-sched-end').value = (s.scheduler && s.scheduler.end) || '07:00';
  $('#set-token').value = s.captureToken || '';
  $('#set-port').value = s.capturePort;
  $('#set-capture-state').textContent = state.capture.running
    ? `Listening on 127.0.0.1:${s.capturePort}`
    : 'Not listening. Another program may be using that port.';
  $('#set-clip').checked = Boolean(s.clipboardWatch);
  $('#set-notify').checked = Boolean(s.notifyOnFinish);
  $('#set-light').checked = s.theme === 'light';
  $('#dlg-settings').showModal();
}

async function saveSettings() {
  const payload = {
    defaultDir: $('#set-dir').value.trim() || state.settings.defaultDir,
    maxConcurrent: Number($('#set-max').value) || 3,
    connections: Number($('#set-conn').value) || 8,
    limitBps: Math.round((Number($('#set-limit').value) || 0) * 1024),
    scheduler: {
      enabled: $('#set-sched-on').checked,
      start: $('#set-sched-start').value || '01:00',
      end: $('#set-sched-end').value || '07:00',
    },
    capturePort: Number($('#set-port').value) || 19613,
    clipboardWatch: $('#set-clip').checked,
    notifyOnFinish: $('#set-notify').checked,
    theme: $('#set-light').checked ? 'light' : 'dark',
  };
  await api.saveSettings(payload);
  $('#dlg-settings').close();
  toast('Settings saved');
  await refresh();
}

/* ------------------------------------------------------------------- wiring */

function wire() {
  $('#btn-add').addEventListener('click', () => openAdd(''));
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-scheduler').addEventListener('click', () => {
    openSettings();
    setTimeout(() => $('#set-sched-on').focus(), 60);
  });

  $('#btn-start').addEventListener('click', async () => {
    for (const id of selectionIds()) await api.start(id);
    refresh();
  });
  $('#btn-pause').addEventListener('click', async () => {
    for (const id of selectionIds()) await api.pause(id);
    refresh();
  });
  $('#btn-remove').addEventListener('click', async () => {
    if (!selected.size) return;
    for (const id of selectionIds()) await api.remove(id, false);
    selected.clear();
    refresh();
  });

  $('#search').addEventListener('input', (e) => {
    search = e.target.value.trim();
    render();
  });

  $$('#filters .filter').forEach((b) =>
    b.addEventListener('click', () => {
      $$('#filters .filter').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      filter = b.dataset.filter;
      render();
    })
  );

  $('#rows').addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const id = row.dataset.id;
    const btn = e.target.closest('[data-act]');
    if (btn) {
      e.stopPropagation();
      act(id, btn.dataset.act);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
    } else {
      selected.clear();
      selected.add(id);
    }
    lastRowsSignature = '';
    render();
  });

  $('#rows').addEventListener('dblclick', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const d = state.snapshot.downloads.find((x) => x.id === row.dataset.id);
    if (d && d.status === 'done') api.openFile(d.id);
  });

  // add dialog
  $('#add-cancel').addEventListener('click', () => $('#dlg-add').close());
  $('#add-go').addEventListener('click', () => submitAdd(true));
  $('#add-later').addEventListener('click', () => submitAdd(false));
  $('#add-browse').addEventListener('click', async () => {
    const dir = await api.pickDir($('#add-dir').value);
    if (dir) $('#add-dir').value = dir;
  });
  $('#add-url').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitAdd(true);
    }
  });

  // settings dialog
  $('#set-cancel').addEventListener('click', () => $('#dlg-settings').close());
  $('#set-save').addEventListener('click', saveSettings);
  $('#set-browse').addEventListener('click', async () => {
    const dir = await api.pickDir($('#set-dir').value);
    if (dir) $('#set-dir').value = dir;
  });
  $('#set-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#set-token').value);
      toast('Token copied');
    } catch (e) {
      $('#set-token').select();
    }
  });
  $('#set-reset').addEventListener('click', async () => {
    const res = await api.resetToken();
    $('#set-token').value = res.token;
    toast('New token generated, paste it into the extension');
  });

  // window controls
  $('#win-min').addEventListener('click', () => api.winMinimize());
  $('#win-max').addEventListener('click', () => api.winMaximize());
  $('#win-close').addEventListener('click', () => api.winClose());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'n' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      openAdd('');
    }
    if (e.key === 'Escape' && selected.size) {
      selected.clear();
      lastRowsSignature = '';
      render();
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size && !document.querySelector('dialog[open]') && document.activeElement.tagName !== 'INPUT') {
      $('#btn-remove').click();
    }
  });

  api.onUpdate((snapshot) => {
    if (!state) return;
    state.snapshot = snapshot;
    render();
  });

  api.onClipboardUrl((url) => {
    if (document.querySelector('dialog[open]')) return;
    openAdd(url);
    toast('Link found on the clipboard');
  });
}

(async function init() {
  wire();
  await refresh();
  const params = new URLSearchParams(location.search);
  if (params.get('dialog') === 'add') openAdd(params.get('url') || '');
  if (params.get('dialog') === 'settings') openSettings();
})();

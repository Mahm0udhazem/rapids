import { WebDownload } from './engine-web.js';

const $ = (id) => document.getElementById(id);
const fmt = (n) => {
  if (!n || n < 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};
const eta = (s) => (!s || s <= 0 ? '-' : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`);

const url = new URL('demo/sample.bin', location.href).toString();
let dl = null;

function render(d) {
  const pct = d.totalBytes ? Math.min(100, (d.downloaded / d.totalBytes) * 100) : 0;
  $('fill').style.width = `${pct.toFixed(2)}%`;
  $('pct').textContent = `${pct.toFixed(1)}%`;
  $('got').textContent = `${fmt(d.downloaded)} / ${fmt(d.totalBytes)}`;
  $('speed').textContent = d.status === 'downloading' ? `${fmt(d.speed)}/s` : '-';
  $('eta').textContent = d.status === 'downloading' ? eta(d.eta) : '-';
  $('size').textContent = fmt(d.totalBytes);
  const segs = d.segments.length;
  if (segs && $('ticks').children.length !== segs) {
    $('ticks').innerHTML = Array.from({ length: segs }, () => '<i></i>').join('');
  }
  if (segs) {
    $('sub').textContent = `${fmt(d.totalBytes)} · ${segs} pieces over ${d.connections} connections · pulled from a pool`;
  }
  const pauseBtn = $('pause');
  const startBtn = $('start');
  pauseBtn.disabled = d.status !== 'downloading';
  pauseBtn.textContent = d.status === 'paused' ? 'Resume' : 'Pause';
  if (d.status === 'paused') {
    pauseBtn.disabled = false;
    pauseBtn.textContent = 'Resume';
  }
  startBtn.style.display = d.status === 'idle' ? '' : 'none';
  if (d.status === 'done') {
    $('log').textContent = `done in ${((d.finishedAt - d.startedAt) / 1000).toFixed(2)}s`;
    $('save').style.display = '';
  }
  if (d.status === 'error') {
    $('log').textContent = `error: ${d.error}`;
  }
}

async function ensure() {
  if (dl) return dl;
  dl = new WebDownload(url, { connections: 8, onUpdate: render });
  return dl;
}

$('start').addEventListener('click', async () => {
  const d = await ensure();
  $('log').textContent = 'connecting…';
  try {
    await d.start();
    if (d.status === 'done') {
      const blob = d.toBlob();
      const a = $('save');
      if (a.href) URL.revokeObjectURL(a.href);
      a.href = URL.createObjectURL(blob);
      a.textContent = `Save the file (${fmt(blob.size)})`;
      $('log').textContent = `done in ${((d.finishedAt - d.startedAt) / 1000).toFixed(2)}s · ${fmt(d.totalBytes)} held in memory`;
    }
  } catch (e) {
    $('log').textContent = `error: ${e.message}`;
  }
});

if (new URLSearchParams(location.search).has('auto')) {
  setTimeout(() => $('start').click(), 250);
}

$('pause').addEventListener('click', () => {
  if (!dl) return;
  if (dl.status === 'downloading') {
    dl.pause();
    $('log').textContent = 'paused';
  } else if (dl.status === 'paused') {
    $('log').textContent = 'resuming…';
    dl.resume();
  }
});

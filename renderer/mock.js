'use strict';
/* Preview harness: only active when the page is opened with ?mock=1 (used for screenshots
   and layout checks outside Electron). In the real app window.riptide is the preload bridge. */
(function () {
  const params = new URLSearchParams(location.search);
  if (params.get('mock') !== '1' || window.riptide) return;

  const MB = 1024 * 1024;
  let downloads = [
    {
      id: 'a1', url: 'https://releases.ubuntu.com/24.04.1/ubuntu-24.04.1-desktop-amd64.iso',
      filename: 'ubuntu-24.04.1-desktop-amd64.iso', dir: 'C:\\Users\\Mahmoud\\Downloads',
      savePath: '', totalBytes: 5905580032, downloaded: 2214932480, size: 0, status: 'downloading',
      error: null, note: '', connections: 8, segments: 8,
      segmentProgress: Array.from({ length: 8 }, (_, i) => ({ done: 260 * MB + i * 20 * MB, total: 738 * MB })),
      resumable: true, speed: 8_913_000, eta: 414, createdAt: new Date().toISOString(), completedAt: null,
    },
    {
      id: 'a2', url: 'https://cdn.example-mods.net/updates/RE4-Remake-v1.2-full.zip',
      filename: 'Resident.Evil.4.Remake.Update.v1.2.zip', dir: 'C:\\Users\\Mahmoud\\Downloads',
      savePath: '', totalBytes: 1503238553, downloaded: 301989888, size: 0, status: 'downloading',
      error: null, note: '', connections: 6, segments: 6,
      segmentProgress: Array.from({ length: 6 }, () => ({ done: 50 * MB, total: 250 * MB })),
      resumable: true, speed: 2_411_000, eta: 498, createdAt: new Date().toISOString(), completedAt: null,
    },
    {
      id: 'a3', url: 'https://mirror.example.com/software/photoshop-2024-x64.7z',
      filename: 'Adobe.Photoshop.2024.x64.7z', dir: 'C:\\Users\\Mahmoud\\Downloads', savePath: '',
      totalBytes: 3435973836, downloaded: 0, size: 0, status: 'queued', error: null, note: '',
      connections: 8, segments: 0, segmentProgress: [], resumable: null, speed: 0, eta: null,
      createdAt: new Date().toISOString(), completedAt: null,
    },
    {
      id: 'a4', url: 'https://files.example.org/games/gta-v-enhanced-update.rar',
      filename: 'GTA_V_Enhanced_Update.rar', dir: 'C:\\Users\\Mahmoud\\Downloads', savePath: '',
      totalBytes: 933232640, downloaded: 419430400, size: 0, status: 'paused', error: null,
      note: '', connections: 8, segments: 8,
      segmentProgress: Array.from({ length: 8 }, () => ({ done: 52 * MB, total: 111 * MB })),
      resumable: true, speed: 0, eta: null, createdAt: new Date().toISOString(), completedAt: null,
    },
    {
      id: 'a5', url: 'https://old-mirror.example.net/backups/backup-2026-12-15.tar.gz',
      filename: 'backup-2026-12-15.tar.gz', dir: 'C:\\Users\\Mahmoud\\Downloads', savePath: '',
      totalBytes: 0, downloaded: 0, size: 0, status: 'error',
      error: 'HTTP 403', note: '', connections: 8, segments: 0, segmentProgress: [],
      resumable: false, speed: 0, eta: null, createdAt: new Date().toISOString(), completedAt: null,
    },
    {
      id: 'a6', url: 'https://github.com/Mahm0udhazem/riptide/releases/download/v1.0.0/Riptide-1.0.0-portable.exe',
      filename: 'Riptide-1.0.0-portable.exe', dir: 'C:\\Users\\Mahmoud\\Downloads', savePath: '',
      totalBytes: 96_468_992, downloaded: 96_468_992, size: 96_468_992, status: 'done', error: null,
      note: '', connections: 8, segments: 0, segmentProgress: [], resumable: true, speed: 0, eta: null,
      createdAt: new Date().toISOString(), completedAt: new Date().toISOString(),
    },
  ];

  const settings = {
    defaultDir: 'C:\\Users\\Mahmoud\\Downloads', maxConcurrent: 3, connections: 8, limitBps: 0,
    scheduler: { enabled: true, start: '01:00', end: '07:00' }, capturePort: 19613,
    captureToken: 'a41f7c2b9d0e5a68c3b1f4e2', clipboardWatch: true, notifyOnFinish: true, theme: 'dark',
  };

  const snapshot = () => ({
    downloads: downloads.map((d) => ({ ...d, speed: d.status === 'downloading' ? d.speed : 0 })),
    logs: [],
  });

  const listeners = new Set();

  window.riptide = {
    getState: async () => ({
      version: '1.0.0', platform: 'win32', settings, snapshot: snapshot(),
      maximized: false, capture: { port: 19613, token: settings.captureToken, running: true },
      userData: 'C:\\Users\\Mahmoud\\AppData\\Roaming\\Riptide',
    }),
    add: async () => ({ ok: true, id: 'x', filename: 'new-file.zip' }),
    start: async () => ({ ok: true }),
    pause: async () => ({ ok: true }),
    remove: async () => ({ ok: true }),
    clearFinished: async () => ({ ok: true }),
    openFile: async () => ({ ok: true }),
    openFolder: async () => ({ ok: true }),
    pickDir: async () => 'C:\\Users\\Mahmoud\\Downloads',
    saveSettings: async (s) => {
      Object.assign(settings, s);
      return { ok: true, settings };
    },
    resetToken: async () => ({ ok: true, token: 'ffff0000ffff0000ffff0000' }),
    winMinimize: () => {}, winMaximize: () => {}, winClose: () => {},
    onUpdate: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onClipboardUrl: () => () => {},
  };

  // Animate a little so screenshots look like a live app.
  setInterval(() => {
    for (const d of downloads) {
      if (d.status === 'downloading' && d.totalBytes) {
        d.downloaded = Math.min(d.totalBytes - 1, d.downloaded + d.speed * 0.6);
        if (d.segmentProgress.length) {
          const per = (d.speed * 0.6) / d.segmentProgress.length;
          d.segmentProgress = d.segmentProgress.map((s) => ({ done: Math.min(s.total, s.done + per), total: s.total }));
        }
        d.eta = Math.round((d.totalBytes - d.downloaded) / d.speed);
      }
    }
    for (const cb of listeners) cb(snapshot());
  }, 700);
})();

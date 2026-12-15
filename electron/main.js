'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Manager } = require('./engine/engine');
const { startCaptureServer } = require('./engine/capture-server');

const isDev = !app.isPackaged;
let win = null;
let manager = null;
let captureServer = null;
let settings = null;
let settingsPath = null;
const notifiedDone = new Set();
let lastClipboard = '';
let broadcastTimer = null;

const DEFAULTS = {
  defaultDir: '',
  maxConcurrent: 3,
  connections: 16,
  limitBps: 0,
  scheduler: { enabled: false, start: '01:00', end: '07:00' },
  capturePort: 19613,
  captureToken: '',
  clipboardWatch: true,
  theme: 'dark',
  notifyOnFinish: true,
};

function loadSettings() {
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    stored = {};
  }
  const merged = { ...DEFAULTS, ...stored, scheduler: { ...DEFAULTS.scheduler, ...(stored.scheduler || {}) } };
  if (!merged.captureToken) merged.captureToken = crypto.randomBytes(12).toString('hex');
  if (!merged.defaultDir) merged.defaultDir = app.getPath('downloads');
  settings = merged;
  saveSettings();
  return settings;
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch (e) {
    console.error('Could not save settings', e);
  }
}

function broadcast() {
  if (!win || win.isDestroyed()) return;
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    if (!win || win.isDestroyed()) return;
    win.webContents.send('update', manager.snapshot());
  }, 250);
}

function notifyFinished() {
  for (const rec of manager.records) {
    if (rec.status === 'done' && !notifiedDone.has(rec.id)) {
      notifiedDone.add(rec.id);
      if (!settings.notifyOnFinish) continue;
      if (win && !win.isDestroyed() && win.isFocused()) continue;
      try {
        const n = new Notification({
          title: 'Riptide: download finished',
          body: rec.filename,
        });
        n.on('click', () => {
          if (win) {
            win.show();
            win.focus();
          }
        });
        n.show();
      } catch (e) {
        /* notifications are best effort */
      }
    }
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 940,
    minHeight: 560,
    show: false,
    frame: false,
    backgroundColor: '#0e1116',
    title: 'Riptide',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });
  win.on('maximize', () => win.webContents.send('update', manager.snapshot()));
  win.on('unmaximize', () => win.webContents.send('update', manager.snapshot()));

  if (isDev && process.env.RIPTIDE_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
}

function state() {
  return {
    version: app.getVersion(),
    platform: process.platform,
    settings,
    snapshot: manager.snapshot(),
    maximized: Boolean(win && win.isMaximized()),
    capture: {
      port: settings.capturePort,
      token: settings.captureToken,
      running: Boolean(captureServer),
    },
    userData: app.getPath('userData'),
  };
}

function registerIpc() {
  ipcMain.handle('app:state', () => state());

  ipcMain.handle('dl:add', (_e, payload) => {
    const rec = manager.add(payload || {});
    return { ok: true, id: rec.id, filename: rec.filename };
  });

  ipcMain.handle('dl:start', (_e, id) => ({ ok: manager.start(id) }));
  ipcMain.handle('dl:pause', async (_e, id) => ({ ok: await manager.pause(id) }));

  ipcMain.handle('dl:remove', async (_e, { id, deleteFile }) => {
    const rec = manager.get(id);
    if (!rec) return { ok: false };
    if (deleteFile && rec.status !== 'done') {
      const answer = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Delete the partial file', 'Keep the file'],
        defaultId: 1,
        cancelId: 1,
        message: `Remove "${rec.filename}" and delete what has been downloaded so far?`,
      });
      if (answer === 1) deleteFile = false;
    }
    await manager.remove(id, Boolean(deleteFile));
    return { ok: true };
  });

  ipcMain.handle('dl:clear-finished', () => {
    manager.clearCompleted();
    return { ok: true };
  });

  ipcMain.handle('dl:open-file', (_e, id) => {
    const rec = manager.get(id);
    if (rec) shell.openPath(rec.savePath);
    return { ok: true };
  });

  ipcMain.handle('dl:open-folder', (_e, id) => {
    const rec = manager.get(id);
    if (!rec) return { ok: false };
    if (rec.status === 'done' && fs.existsSync(rec.savePath)) shell.showItemInFolder(rec.savePath);
    else shell.openPath(rec.dir);
    return { ok: true };
  });

  ipcMain.handle('dialog:pick-dir', async (_e, current) => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose where downloads go',
      defaultPath: current || settings.defaultDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('settings:save', (_e, incoming) => {
    const next = { ...settings, ...incoming };
    next.scheduler = { ...settings.scheduler, ...(incoming && incoming.scheduler) };
    next.maxConcurrent = Math.max(1, Math.min(Number(next.maxConcurrent) || 3, 10));
    next.connections = Math.max(1, Math.min(Number(next.connections) || 16, 32));
    next.limitBps = Math.max(0, Number(next.limitBps) || 0);
    settings = next;
    saveSettings();
    manager.changed();
    return { ok: true, settings };
  });

  ipcMain.handle('capture:reset-token', () => {
    settings.captureToken = crypto.randomBytes(12).toString('hex');
    saveSettings();
    restartCapture();
    return { ok: true, token: settings.captureToken };
  });

  ipcMain.handle('win:minimize', () => {
    if (win) win.minimize();
  });
  ipcMain.handle('win:maximize', () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle('win:close', () => {
    if (win) win.close();
  });
}

async function startCapture() {
  try {
    captureServer = await startCaptureServer({
      port: settings.capturePort,
      token: settings.captureToken,
      version: app.getVersion(),
      manager,
      onEvent: (evt) => {
        if (!win || win.isDestroyed()) return;
        win.webContents.send('update', manager.snapshot());
        if (evt.type === 'captured' && !win.isFocused()) {
          try {
            new Notification({ title: 'Riptide picked up a download', body: evt.filename }).show();
          } catch (e) {
            /* ignore */
          }
        }
      },
    });
    manager.log(`Browser capture listening on 127.0.0.1:${settings.capturePort}`);
  } catch (e) {
    manager.log(`Browser capture could not start on port ${settings.capturePort}: ${e.message}`);
    captureServer = null;
  }
}

function restartCapture() {
  if (captureServer) {
    try {
      captureServer.close();
    } catch (e) {
      /* ignore */
    }
    captureServer = null;
  }
  startCapture();
}

function watchClipboard() {
  setInterval(() => {
    if (!settings.clipboardWatch) return;
    let text = '';
    try {
      text = clipboard.readText().trim();
    } catch (e) {
      return;
    }
    if (!text || text === lastClipboard) return;
    lastClipboard = text;
    if (!/^https?:\/\/\S+$/i.test(text)) return;
    const looksLikeFile = /\.(zip|rar|7z|iso|exe|msi|dmg|tar|gz|tgz|bz2|xz|pdf|mp4|mkv|avi|mp3|flac|wav|docx?|xlsx?|pptx?|apk|jar|bin|img|csv|epub|torrent)(\?|$)/i.test(text);
    if (!looksLikeFile) return;
    if (win && !win.isDestroyed()) win.webContents.send('clipboard:url', text);
  }, 1200);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('dev.mahmoud.riptide');
    loadSettings();
    manager = new Manager({
      statePath: path.join(app.getPath('userData'), 'downloads.json'),
      settings,
    });
    manager.load();
    manager.on('change', () => {
      notifyFinished();
      broadcast();
    });
    manager.startTicking();
    manager.pump();

    registerIpc();
    createWindow();
    startCapture();
    watchClipboard();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', async (e) => {
    if (manager) {
      e.preventDefault();
      await manager.shutdown();
      if (captureServer) captureServer.close();
      manager = null;
      app.exit(0);
    }
  });
}

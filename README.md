# Riptide

A download manager for Windows: it splits a file across several connections, resumes exactly where it stopped (even after a reboot), queues what is left, and takes downloads straight from Chrome.

![Riptide main window](docs/screenshot-main.png)

**[Download the latest build](https://github.com/Mahm0udhazem/riptide/releases/latest)** · **[Landing page](https://mahm0udhazem.github.io/riptide/)**

---

## What it does

**Core downloads**

- Multi-connection segmented downloads over HTTP and HTTPS, up to 16 connections per file.
- Pause and resume from the exact byte, including after closing the app: every connection keeps its own part file and offset.
- A queue with a limit on how many files download at once, and a time-window scheduler (for example, only between 01:00 and 07:00).
- Live speed, time left and a per-connection progress map.
- Global speed limit, retries with backoff, and a size check when the file is assembled.

**The parts that are better than the classic IDM**

| | |
|---|---|
| **Honest fallbacks** | If a server does not support `Range` requests, Riptide says so and downloads on one connection. If a server advertises ranges and then stops honouring them mid-download, Riptide notices, throws away the partial data and restarts cleanly on one connection instead of writing a corrupt file. |
| **Per-connection progress** | The progress bar is split into the actual connections, so you can see one slow segment instead of a mysterious stall. |
| **Real resume across restarts** | Close the app mid-download, open it again, press Start: it continues from the saved offset of each connection, not from zero. |
| **Browser capture with a token** | The Chrome extension hands over the URL, cookies, referrer and user agent, so links behind a login work. It only cancels Chrome's own download after Riptide has accepted it, so a missing app never breaks downloading. |
| **Paste a list** | Drop several links into the Add dialog at once, one per line. |
| **Modern UI, IDM layout** | Same shape you know (toolbar, download list with progress and speed, the big Add URL dialog) without the 2005 chrome. Dark and light themes. |
| **Portable build** | An installer or a single portable `.exe`, no admin rights needed. |

## Install

1. Open [Releases](https://github.com/Mahm0udhazem/riptide/releases/latest) and download **Riptide-1.0.0-x64.exe** (installer) or **Riptide-1.0.0-portable.exe** (run it from anywhere).
2. The build is not code-signed, so Windows SmartScreen will warn you: click **More info → Run anyway**.
3. First run asks nothing. Downloads go to your Windows Downloads folder until you change it in Settings.

## Chrome extension

The extension lives in [`extension/`](extension).

1. In Riptide: **Settings → Browser capture**, copy the token.
2. In Chrome: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the `extension` folder from this repo.
3. Click the Riptide icon in the toolbar, paste the token, press **Save**. The popup should say *Connected*.
4. Leave **Take over Chrome downloads** on. Every download now goes to Riptide with its cookies and referrer attached. Turn it off to let Chrome download normally again.

The extension is not on the Chrome Web Store yet, so it has to be loaded unpacked.

## What does not work yet

Being clear about the gaps, because a download manager that lies about its state is worse than a slow one:

- **No torrents, magnet links or Metalink.** HTTP(S) only.
- **No stream grabbing** from video sites (the "download this YouTube video" trick). That needs a site-specific extractor and it is not here.
- **No FTP, SFTP or proxy support.**
- **The extension is Chrome/Edge only**, and it needs to be loaded unpacked. Firefox has its own download API and there is no extension for it.
- **Not code-signed**, so SmartScreen warns on first run. Signing needs a paid certificate.
- **The scheduler is global**, not per file: one time window for the whole queue.
- **No categories or per-type folders** yet; one default folder plus a folder per download in the Add dialog.
- **Single window, no tray icon.**

## Build from source

```bash
npm install
npm start          # runs the app
npm test           # engine + hand-off server tests, no Windows needed
npm run dist       # Windows installers, needs a Windows machine or the CI workflow
```

The Windows build is produced by [`.github/workflows/build.yml`](.github/workflows/build.yml) on `windows-latest`, so pushing a tag builds and attaches the installers:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

## How it works

1. **Probe.** A `HEAD` request asks for size and `Accept-Ranges`; if the server is unhelpful, a `Range: bytes=0-0` GET settles it.
2. **Plan.** The file is split into N byte ranges, each written to `<file>.rtpartN`.
3. **Download.** Each range is a separate request. Progress is written to a state file every second, so a crash costs at most a second.
4. **Assemble.** Parts are verified against their expected length, concatenated into the final file, and the total size is checked before the download is marked done.

`electron/engine/engine.js` is plain Node with no Electron imports, which is why the whole engine is testable on any OS.

## License

MIT

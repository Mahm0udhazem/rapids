# Rapids

A download manager for Windows, macOS and Linux: it splits a file across several connections, resumes exactly where it stopped (even after a reboot), queues what is left, and takes every download straight from Chrome.

![Rapids main window](docs/screenshot-main.png)

**[Download the latest build](https://github.com/Mahm0udhazem/rapids/releases/latest)** · **[Landing page](https://mahm0udhazem.github.io/rapids/)** · **[Try it in the browser](https://mahm0udhazem.github.io/rapids/demo.html)**

---

## What it does

**Core downloads**

- Multi-connection segmented downloads over HTTP and HTTPS, up to 32 connections per file.
- Pause and resume from the exact byte, including after closing the app: every connection keeps its own part file and offset.
- A queue with a limit on how many files download at once, and a time-window scheduler (for example, only between 01:00 and 07:00).
- Live speed, time left and a per-connection progress map.
- Global speed limit, retries with backoff, and a size check when the file is assembled.

**The parts that are better than the classic IDM**

| | |
|---|---|
| **Honest fallbacks** | If a server does not support `Range` requests, Rapids says so and downloads on one connection. If a server advertises ranges and then stops honouring them mid-download, Rapids notices, throws away the partial data and restarts cleanly on one connection instead of writing a corrupt file. |
| **Piece pool instead of fixed slices** | The file is cut into small pieces that connections pull from a shared pool, so one slow connection cannot hold a slice of the whole file. Measured on a 32 MB file where one of eight connections is 20x slower: 33.7 s with fixed slices, 5.5 s with the pool. On a fast CDN there is no difference, because the link is the limit. |
| **Per-connection progress** | The progress bar is split into the actual pieces, so you can see one slow one instead of a mysterious stall. |
| **Real resume across restarts** | Close the app mid-download, open it again, press Start: it continues from the saved offset of each connection, not from zero. |
| **Browser capture with a token** | The Chrome extension hands over the URL, cookies, referrer and user agent, so links behind a login work. It only cancels Chrome's own download after Rapids has accepted it, so a missing app never breaks downloading. |
| **Paste a list** | Drop several links into the Add dialog at once, one per line. |
| **Modern UI, IDM layout** | Same shape you know (toolbar, download list with progress and speed, the big Add URL dialog) without the 2005 chrome. Dark and light themes. |
| **Portable build** | An installer or a single portable `.exe`, no admin rights needed. |

## Install

Open [Releases](https://github.com/Mahm0udhazem/rapids/releases/latest) and pick your platform:

| Platform | Files | First launch |
|---|---|---|
| Windows 10/11 x64 | `Rapids-<version>-x64.exe` (installer), `Rapids-<version>-portable.exe` | SmartScreen warns because the build is unsigned: **More info → Run anyway** |
| macOS (Intel and Apple Silicon) | `.dmg` and `.zip`, x64 and arm64 | Unsigned and not notarised: right-click the app → **Open**, or `xattr -cr /Applications/Rapids.app` |
| Linux x64 | `.AppImage`, `.deb` | AppImage: `chmod +x` then run it |

First run asks nothing. Downloads go to your Downloads folder until you change it in Settings.

What the builds are: all three are produced by GitHub Actions from the same source. Windows and Linux were launched and tested here; the macOS build is CI-built and has never been opened on a real Mac, so treat it as untested there. The parts most likely to need a fix on a Mac are the frameless window and the notification path, not the download engine.

## Chrome extension

The extension lives in [`extension/`](extension).

1. In Rapids: **Settings → Browser capture**, copy the token.
2. In Chrome: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the `extension` folder from this repo.
3. Click the Rapids icon in the toolbar, paste the token, press **Save**. The popup should say *Connected*.
4. Leave **Take over Chrome downloads** on. Every download Chrome starts, including ones a page script starts, is offered to Rapids with its cookies and referrer attached. Chrome's own copy is cancelled only after Rapids has accepted it, and only if it is still running. Turn the switch off to go back to Chrome's downloads.

Some downloads always stay in Chrome: browser and extension updates, `blob:` and `data:` URLs (there is no server-side file to fetch), and `.crx`/`.xpi` files. Cookies are refreshed every ten minutes while a download runs, so a long download does not die when a cookie expires.

The extension is not on the Chrome Web Store yet, so it has to be loaded unpacked.

## Try it without installing

[demo.html](https://mahm0udhazem.github.io/rapids/demo.html) runs the piece-pool scheduler in the browser against a real 6 MB file from this repo: real Range requests, real segments, real speed and time left, and pause/resume. A web page cannot write to disk the way the app does, so the demo holds the file in memory and offers it to you at the end. The browser build is [`docs/demo/engine-web.js`](docs/demo/engine-web.js): the same algorithm and constants, with `fetch` as the transport and memory as the sink.

## What does not work yet

Being clear about the gaps, because a download manager that lies about its state is worse than a slow one:

- **No torrents, magnet links or Metalink.** HTTP(S) only.
- **No stream grabbing** from video sites (the "download this YouTube video" trick). That needs a site-specific extractor and it is not here.
- **No FTP, SFTP or proxy support.**
- **`blob:` and `data:` downloads stay in Chrome.** They only exist inside the page, so an external app cannot fetch them.
- **The extension is Chrome/Edge only**, and it needs to be loaded unpacked. Firefox has its own download API and there is no extension for it.
- **Nothing is signed or notarised.** Windows SmartScreen warns on first run, and macOS Gatekeeper blocks an unsigned download until you right-click Open. Both need paid certificates or an Apple Developer account.
- **The macOS build has never run on a Mac.** It is built by CI and untested on real hardware.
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
git tag v1.3.0 && git push origin v1.3.0
```

## How it works

1. **Probe.** A `HEAD` request asks for size and `Accept-Ranges`; if the server is unhelpful, a `Range: bytes=0-0` GET settles it.
2. **Plan.** The file is cut into pieces of 512 KB to 8 MB, each written to `<file>.rtpartN`.
3. **Download.** Connections pull pieces from a shared pool, largest remaining first, over keep-alive sockets. Progress is written to a state file every second, so a crash costs at most a second.
4. **Assemble.** Parts are verified against their expected length, concatenated into the final file, and the total size is checked before the download is marked done.

`electron/engine/engine.js` is plain Node with no Electron imports, which is why the whole engine is testable on any OS.

## The mark

The logo is [`branding/rapids-mark.svg`](branding/rapids-mark.svg): three chevrons falling faster and faster into one point. It is the only source of the artwork; `npm run icons` renders it into every icon the builds need (`build/icon.ico`, `build/icon.icns`, `build/icon.png`, the extension icons, the site favicon and `docs/mark.svg`).

## The name

The product name lives in one place, [`brand.json`](brand.json). Renaming is one command:

```bash
npm run rename-brand -- "New Name" new-slug   # rewrites every file and renames the branded files
npm run icons                                 # redraws the icons from branding/<slug>-mark.svg
```

It is reversible the same way: run it with the old name. The current name is Rapids, picked from three options on 17 December 2026; the other two were Undertow and Sluice.

## License

MIT

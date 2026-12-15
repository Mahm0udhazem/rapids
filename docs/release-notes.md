## Riptide 1.0.0

The first release: a Windows download manager with segmented downloads and Chrome capture.

**Downloads**
- Up to 16 connections per file over HTTP/HTTPS, with a per-connection progress map.
- Pause and resume from the exact byte, including after closing the app.
- Queue with a configurable number of simultaneous downloads.
- Time-window scheduler, global speed limit, retries with backoff, size check on completion.
- Honest fallbacks: a server without Range support is reported as a single-connection download, and a server that stops honouring ranges mid-download is restarted cleanly instead of producing a corrupt file.

**Chrome extension** (`extension/`, load unpacked)
- Hands downloads to the app with cookies, referrer and user agent.
- Only cancels Chrome's download after Riptide accepts it, so nothing breaks when the app is closed.

**Install:** run `Riptide-1.0.0-x64.exe`, or `Riptide-1.0.0-portable.exe` for a portable build. The build is unsigned, so SmartScreen shows a warning: More info, then Run anyway.

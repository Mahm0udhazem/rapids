## Riptide 1.1.0

Windows, macOS and Linux in one release, browser capture on by default, and a faster scheduler.

**All three platforms**
- Windows: `Riptide-1.1.0-x64.exe` (installer) and `Riptide-1.1.0-portable.exe`.
- macOS: `.dmg` and `.zip`, Intel (x64) and Apple Silicon (arm64). Unsigned: the first launch needs right-click, Open (or `xattr -cr /Applications/Riptide.app`). Built by CI on macOS, not yet launched on a real Mac.
- Linux: `.AppImage` and `.deb`, x64. Built by CI on Ubuntu.

**Capture**
- Every download Chrome starts is offered to Riptide first, including ones started by a page script. Chrome's copy is cancelled only after Riptide accepts it, and only if it is still running.
- Files that must stay in the browser are never touched: browser and extension updates, `blob:` and `data:` URLs, `.crx`/`.xpi`.
- Cookies captured at hand-off are refreshed every ten minutes while a download runs, so long downloads survive cookie expiry.

**Speed**
- The file is now cut into small pieces pulled from a shared pool instead of one fixed slice per connection, and connections are kept alive between requests. Up to 32 connections.
- Measured: with one connection 20x slower than the rest (32 MB, 8 connections), the old fixed slices took 33.7 s and the piece pool 5.5 s, 6.1x faster. On a fast CDN (77.7 MB from GitHub, 8 connections) there is no difference: 58 MB/s before, 55 MB/s after, both limited by the link.

**Still missing:** torrents, video-site stream grabbing, FTP/proxy, a signed/notarised build, a store-published extension.

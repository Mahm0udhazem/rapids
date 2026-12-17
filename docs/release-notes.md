## Rapids 1.3.0

The download manager has a name and a mark of its own: **Rapids**. It was called Riptide until this release. Nothing about how it downloads has changed in this version; this is the rename, and the first release whose files carry the new name.

**The name can change again cheaply.** It lives in one file, `brand.json`, and one command rewrites the app, the installers, the extension, the site and the docs:

```bash
npm run rename-brand -- "New Name" new-slug
npm run icons
```

Run it with the old name to undo it. If you want a different name, say so and it costs one commit, not a rebuild of the product.

**The mark** is three chevrons falling faster into one point, rendered into the Windows `.ico`, the macOS `.icns`, the Linux icon, the extension icons and the site favicon from `branding/rapids-mark.svg`.

**Files**

- Windows 10/11 x64: `Rapids-1.3.0-x64.exe` (installer) and `Rapids-1.3.0-portable.exe`. Unsigned: SmartScreen warns once, **More info → Run anyway**.
- macOS, Intel: `Rapids-1.3.0-x64.dmg` and `Rapids-1.3.0-x64.zip`.
- macOS, Apple Silicon: `Rapids-1.3.0-arm64.dmg` and `Rapids-1.3.0-arm64.zip`. Unsigned and not notarised: right-click the app, **Open**, or `xattr -cr /Applications/Rapids.app`.
- Linux x64: `Rapids-1.3.0-amd64.deb` and `Rapids-1.3.0-x86_64.AppImage`.

All six are built by GitHub Actions from the same source on the tag.

**Upgrading from Riptide:** the new app has a new application id, so it installs alongside the old one rather than over it. Settings and the download list live under the old app's data folder and are not carried over; finish or discard any Riptide downloads before switching. Uninstall Riptide when you are done with it.

**Still honest about the gaps:** the macOS build has never been opened on a real Mac (it is built by CI and untested there), nothing is signed or notarised, there are no torrents or video-site stream grabbing, and the browser extension is Chrome/Edge only and has to be loaded unpacked.

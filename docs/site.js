/* Direct downloads with OS detection. The release is read from the GitHub API so the
   links never go stale; if the API is unreachable the pinned URLs below still work. */
(() => {
  const REPO = 'Mahm0udhazem/riptide';
  const PINNED = 'v1.2.1';

  const os = (() => {
    const ua = navigator.userAgent || '';
    const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    if (/Win/i.test(plat) || /Windows/i.test(ua)) return 'windows';
    if (/Mac/i.test(plat) || /Mac OS X/i.test(ua)) return 'mac';
    if (/Linux|X11|Ubuntu|Fedora/i.test(plat + ua)) return 'linux';
    return 'windows';
  })();
  const isArm = /aarch64|arm64/i.test(navigator.userAgent || '');

  const LABEL = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };

  function preferred(assets) {
    const byName = (frag) => assets.find((a) => a.name.toLowerCase().includes(frag));
    // The installer is the default on every platform; the portable build is offered beside it.
    if (os === 'windows') return byName('-x64.exe') || byName('.exe');
    if (os === 'mac') return (isArm && byName('arm64.dmg')) || byName('x64.dmg') || byName('.dmg') || byName('.zip');
    return byName('.deb') || byName('.appimage');
  }

  async function main() {
    let release = null;
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store' });
      if (res.ok) release = await res.json();
    } catch (e) {
      /* offline or rate limited: the pinned links still work */
    }
    const version = (release && release.tag_name) || PINNED;
    const assets = (release && release.assets) || [
      { name: `Riptide-${version.replace('v', '')}-x64.exe`, browser_download_url: `https://github.com/${REPO}/releases/download/${version}/Riptide-${version.replace('v', '')}-x64.exe`, size: 0 },
      { name: `Riptide-${version.replace('v', '')}-portable.exe`, browser_download_url: `https://github.com/${REPO}/releases/download/${version}/Riptide-${version.replace('v', '')}-portable.exe`, size: 0 },
      { name: `Riptide-${version.replace('v', '')}-arm64.dmg`, browser_download_url: `https://github.com/${REPO}/releases/download/${version}/Riptide-${version.replace('v', '')}-arm64.dmg`, size: 0 },
      { name: `Riptide-${version.replace('v', '')}-x64.dmg`, browser_download_url: `https://github.com/${REPO}/releases/download/${version}/Riptide-${version.replace('v', '')}-x64.dmg`, size: 0 },
      { name: `Riptide-${version.replace('v', '')}-x86_64.AppImage`, browser_download_url: `https://github.com/${REPO}/releases/download/${version}/Riptide-${version.replace('v', '')}-x86_64.AppImage`, size: 0 },
      { name: `Riptide-${version.replace('v', '')}-amd64.deb`, browser_download_url: `https://github.com/${REPO}/releases/download/${version}/Riptide-${version.replace('v', '')}-amd64.deb`, size: 0 },
    ];

    const best = preferred(assets);
    const primary = document.getElementById('dl-primary');
    if (primary && best) {
      primary.href = best.browser_download_url;
      primary.textContent = `Download for ${LABEL[os]} ${version}`;
      primary.setAttribute('download', '');
    }
    const note = document.getElementById('dl-note');
    if (note) {
      const mb = best && best.size ? ` · ${(best.size / 1048576).toFixed(0)} MB` : '';
      note.textContent = `Detected ${LABEL[os]}${mb}. Other builds below.`;
    }
    const rank = (n) => {
      const name = n.toLowerCase();
      if (name.endsWith('-x64.exe')) return 0;
      if (name.endsWith('.deb')) return 1;
      if (name.endsWith('.dmg')) return 2;
      if (name.endsWith('-portable.exe')) return 3;
      if (name.endsWith('.appimage')) return 4;
      if (name.endsWith('.zip')) return 5;
      return 6;
    };
    const kind = (n) => {
      const name = n.toLowerCase();
      if (name.endsWith('-portable.exe')) return 'portable';
      if (name.endsWith('.appimage')) return 'no install';
      if (name.endsWith('.zip')) return 'zip';
      if (name.endsWith('.dmg')) return 'installer';
      if (name.endsWith('.deb')) return 'installer';
      if (name.endsWith('.exe')) return 'installer';
      return '';
    };
    const list = document.getElementById('dl-all');
    if (list) {
      list.innerHTML = assets
        .slice()
        .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
        .map((a) => {
          const mb = a.size ? `${(a.size / 1048576).toFixed(0)} MB` : '';
          return `<li><a href="${a.browser_download_url}" download>${a.name}</a><span>${kind(a.name)}${mb ? ' · ' + mb : ''}</span></li>`;
        })
        .join('');
    }
    const ver = document.querySelectorAll('[data-version]');
    ver.forEach((el) => {
      el.textContent = version;
    });
  }

  document.addEventListener('DOMContentLoaded', main);
})();

/* Downloads page: every build, read from the latest release, all direct links. */
(() => {
  const REPO = 'Mahm0udhazem/riptide';
  const PINNED = 'v1.2.1';
  const groups = [
    { id: 'windows', title: 'Windows', note: 'Windows 10 and 11, 64-bit.' },
    { id: 'mac', title: 'macOS', note: 'Intel and Apple Silicon.' },
    { id: 'linux', title: 'Linux', note: 'Debian, Ubuntu and anything that runs an AppImage.' },
  ];

  function platformOf(name) {
    const n = name.toLowerCase();
    if (n.endsWith('.exe')) return 'windows';
    if (n.endsWith('.dmg') || n.endsWith('.zip')) return 'mac';
    if (n.endsWith('.deb') || n.endsWith('.appimage')) return 'linux';
    return 'other';
  }
  function purposeOf(name) {
    const n = name.toLowerCase();
    if (n.endsWith('-x64.exe')) return 'Installer · 64-bit Windows';
    if (n.endsWith('-portable.exe')) return 'No install · run it from anywhere';
    if (n.endsWith('-arm64.dmg')) return 'Installer · Apple Silicon';
    if (n.endsWith('-x64.dmg')) return 'Installer · Intel Mac';
    if (n.endsWith('-arm64.zip')) return 'App bundle · Apple Silicon';
    if (n.endsWith('-x64.zip')) return 'App bundle · Intel Mac';
    if (n.endsWith('-amd64.deb')) return 'Installer · Debian and Ubuntu';
    if (n.endsWith('-x86_64.appimage')) return 'No install · chmod +x, then run';
    return '';
  }
  const rank = (name) => {
    const p = purposeOf(name);
    return p.startsWith('Installer') ? 0 : 1;
  };

  async function main() {
    let release = null;
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store' });
      if (res.ok) release = await res.json();
    } catch (e) {
      /* the pinned list below still works offline */
    }
    const tag = (release && release.tag_name) || PINNED;
    const ver = tag.replace(/^v/, '');
    const assets = (release && release.assets) || ['x64.exe', 'portable.exe', 'arm64.dmg', 'x64.dmg', 'arm64.zip', 'x64.zip', 'amd64.deb', 'x86_64.AppImage'].map((suffix) => ({
      name: `Riptide-${ver}-${suffix}`,
      size: 0,
      browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/Riptide-${ver}-${suffix}`,
    }));

    document.querySelectorAll('[data-version]').forEach((el) => {
      el.textContent = tag;
    });
    const published = document.getElementById('dl-published');
    if (published && release && release.published_at) {
      published.textContent = `Published ${new Date(release.published_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }

    for (const g of groups) {
      const host = document.getElementById(`group-${g.id}`);
      if (!host) continue;
      const rows = assets
        .filter((a) => platformOf(a.name) === g.id)
        .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
      if (!rows.length) {
        host.innerHTML = '<p class="src">No build for this platform in the current release.</p>';
        continue;
      }
      host.innerHTML = rows
        .map((a) => {
          const mb = a.size ? `${(a.size / 1048576).toFixed(0)} MB` : '';
          return `<a class="dlrow" href="${a.browser_download_url}" download>
            <span class="dlrow__name">${a.name}</span>
            <span class="dlrow__what">${purposeOf(a.name)}</span>
            <span class="dlrow__size">${mb}</span>
            <span class="dlrow__go">Download</span>
          </a>`;
        })
        .join('');
    }
  }
  document.addEventListener('DOMContentLoaded', main);
})();

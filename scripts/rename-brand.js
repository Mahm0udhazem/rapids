#!/usr/bin/env node
'use strict';
/**
 * Rename the product everywhere, from one place.
 *
 *   node scripts/rename-brand.js "Rapids" rapids
 *
 * Reads the current name from brand.json, then rewrites every text file in the repo
 * (old name, old lower case, old upper case) and renames the files and folders that
 * carry the old slug. It is reversible: run it again with the old name.
 *
 * Icons are not text, so after a rename run `npm run icons` to redraw them from
 * branding/<slug>-mark.svg.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.dirname(__dirname);
const BRAND_FILE = path.join(ROOT, 'brand.json');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build-cache']);
const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.json', '.html', '.css', '.md', '.yml', '.yaml', '.svg',
  '.txt', '.py', '.sh', '.toml', '.ts', '.jsx', '.tsx',
]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function titleCase(s) {
  return s.replace(/(^|[\s-_])([a-z])/g, (m, p, c) => p + c.toUpperCase());
}

function main() {
  const [newName, newSlugArg] = process.argv.slice(2);
  if (!newName) {
    console.error('usage: node scripts/rename-brand.js "New Name" new-slug');
    process.exit(1);
  }
  const brand = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8'));
  const oldName = brand.name;
  const oldSlug = brand.slug;
  const newSlug = (newSlugArg || newName).toLowerCase().replace(/[^a-z0-9]+/g, '');

  if (oldName === newName && oldSlug === newSlug) {
    console.log(`Nothing to do: already ${newName}.`);
    return;
  }

  const pairs = [
    [oldName, newName],
    [oldSlug, newSlug],
    [oldName.toUpperCase(), newName.toUpperCase()],
    [titleCase(oldSlug), titleCase(newSlug)],
  ].filter(([a, b]) => a && a !== b);

  let filesChanged = 0;
  let replacements = 0;
  for (const file of walk(ROOT)) {
    const ext = path.extname(file).toLowerCase();
    if (!TEXT_EXT.has(ext)) continue;
    const before = fs.readFileSync(file, 'utf8');
    let after = before;
    for (const [from, to] of pairs) {
      const parts = after.split(from);
      if (parts.length > 1) {
        replacements += parts.length - 1;
        after = parts.join(to);
      }
    }
    if (after !== before) {
      fs.writeFileSync(file, after);
      filesChanged += 1;
      console.log(`  ${path.relative(ROOT, file)}`);
    }
  }

  // Files and folders whose own name carries the old slug.
  const renamed = [];
  for (const file of walk(ROOT).concat([])) {
    const base = path.basename(file);
    if (!base.toLowerCase().includes(oldSlug)) continue;
    const next = path.join(path.dirname(file), base.replace(new RegExp(oldSlug, 'gi'), newSlug));
    fs.renameSync(file, next);
    renamed.push(`${path.relative(ROOT, file)} -> ${path.relative(ROOT, next)}`);
  }
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.toLowerCase().includes(oldSlug)) continue;
    const next = path.join(ROOT, entry.name.replace(new RegExp(oldSlug, 'gi'), newSlug));
    fs.renameSync(path.join(ROOT, entry.name), next);
    renamed.push(`${entry.name}/ -> ${path.basename(next)}/`);
  }

  brand.name = newName;
  brand.slug = newSlug;
  brand.appId = `dev.mahmoud.${newSlug}`;
  brand.repo = newSlug;
  brand.pages = `https://mahm0udhazem.github.io/${newSlug}/`;
  fs.writeFileSync(BRAND_FILE, `${JSON.stringify(brand, null, 2)}\n`);

  console.log(`\n${oldName} -> ${newName} (${oldSlug} -> ${newSlug})`);
  console.log(`  ${replacements} replacements in ${filesChanged} files`);
  if (renamed.length) console.log(`  renamed: ${renamed.join(', ')}`);
  console.log('  now run: npm run icons');
}

main();

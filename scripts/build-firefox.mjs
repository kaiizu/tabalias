// Build an unpacked Firefox (Gecko) MV3 copy of Tabalias in dist/firefox.
// Usage: npm run build:firefox
// The Chrome/Chromium extension stays the repository root.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const FIREFOX_GECKO_ID = 'tabalias@kaiizu.is-a.dev';

/**
 * Convert the Chromium manifest into a Firefox-compatible MV3 manifest:
 * - event page with ES modules instead of a service worker
 * - `menus` permission instead of `contextMenus`
 * - no Chromium-only `favicon` permission or `minimum_chrome_version`
 * - Gecko add-on id, no data collection and minimum Firefox 142
 */
export function toFirefoxManifest(manifest) {
  const clone = structuredClone(manifest);
  delete clone.minimum_chrome_version;
  clone.permissions = (manifest.permissions || [])
    .map((permission) => (permission === 'contextMenus' ? 'menus' : permission))
    .filter((permission) => permission !== 'favicon');
  clone.background = { scripts: [manifest.background.service_worker], type: 'module' };
  clone.browser_specific_settings = {
    gecko: {
      id: FIREFOX_GECKO_ID,
      strict_min_version: '142.0',
      data_collection_permissions: { required: ['none'] },
    },
  };
  return clone;
}

export function buildFirefox({ outDir = path.join(root, 'dist', 'firefox'), quiet = false } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(toFirefoxManifest(manifest), null, 2)}\n`, 'utf8');

  for (const file of ['background.js', 'content.js']) {
    fs.copyFileSync(path.join(root, file), path.join(outDir, file));
  }
  for (const dir of ['lib', 'popup', 'options', '_locales', 'icons', 'fonts']) {
    fs.cpSync(path.join(root, dir), path.join(outDir, dir), { recursive: true });
  }
  if (!quiet) console.log(`Firefox build written to ${path.relative(root, outDir)}`);
  return outDir;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  buildFirefox();
}
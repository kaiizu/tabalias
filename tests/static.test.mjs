import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIREFOX_GECKO_ID, toFirefoxManifest } from '../scripts/build-firefox.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

const manifest = JSON.parse(read('manifest.json'));
const locales = {
  es: JSON.parse(read('_locales/es/messages.json')),
  en: JSON.parse(read('_locales/en/messages.json')),
  pt: JSON.parse(read('_locales/pt/messages.json')),
};

test('manifest describes a self-contained MV3 extension', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.default_locale, 'es');
  assert.equal(Number(manifest.minimum_chrome_version), 127);
  assert.deepEqual(manifest.permissions.slice().sort(), ['contextMenus', 'favicon', 'scripting', 'storage', 'tabs']);
  assert.deepEqual(manifest.host_permissions, ['<all_urls>']);
  assert.equal(manifest.background.type, 'module');
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup/popup.html');
  assert.equal(manifest.options_ui.page, 'options/options.html');
  assert.equal(manifest.options_ui.open_in_tab, true);
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ['<all_urls>']);
  assert.deepEqual(manifest.content_scripts[0].js, ['content.js']);
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
  assert.equal(manifest.content_scripts[0].all_frames, false);
  assert.equal(manifest.commands._execute_action.suggested_key.default, 'Alt+R');
  assert.ok(manifest.commands._execute_action.suggested_key.mac);
});

test('every file referenced by the manifest, popup and options page exists', () => {
  const refs = new Set([
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    manifest.action.default_popup,
    manifest.options_ui.page,
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((entry) => entry.js),
  ]);
  for (const ref of refs) assert.ok(exists(ref), `missing ${ref}`);
  assert.ok(exists('icons/icon128.png'));
  assert.ok(exists('_locales/es/messages.json'));
  assert.ok(exists('_locales/en/messages.json'));
  assert.ok(exists('_locales/pt/messages.json'));
  for (const extra of ['lib/api.js', 'lib/core.js', 'lib/protocol.js', 'lib/rules.js', 'scripts/build-firefox.mjs', 'assets/icon.svg', 'assets/lucide-LICENSE.txt', 'fonts/instrument-sans-latin.woff2', 'fonts/OFL.txt', 'README.md']) {
    assert.ok(exists(extra), `missing ${extra}`);
  }

  for (const page of ['popup/popup.html', 'options/options.html']) {
    const dir = path.dirname(page);
    const html = read(page);
    for (const match of html.matchAll(/(?:href|src)="([^"#][^"]*)"/g)) {
      const ref = match[1];
      if (/^(https?:|data:)/.test(ref) || ref.startsWith('#')) continue;
      assert.ok(exists(path.join(dir, ref)), `${page} reference missing: ${ref}`);
    }
  }
  for (const stylesheet of ['popup/popup.css', 'options/options.css']) {
    const dir = path.dirname(stylesheet);
    for (const match of read(stylesheet).matchAll(/url\("([^"]+)"\)/g)) {
      assert.ok(exists(path.join(dir, match[1])), `${stylesheet} reference missing: ${match[1]}`);
    }
  }
});

test('Firefox build produces a Gecko MV3 manifest', () => {
  const firefox = toFirefoxManifest(manifest);
  assert.equal(firefox.manifest_version, 3);
  assert.deepEqual(firefox.background, { scripts: ['background.js'], type: 'module' });
  assert.ok(firefox.permissions.includes('menus'));
  assert.ok(!firefox.permissions.includes('contextMenus'));
  assert.ok(!firefox.permissions.includes('favicon'));
  assert.equal('minimum_chrome_version' in firefox, false);
  assert.equal(firefox.browser_specific_settings.gecko.id, FIREFOX_GECKO_ID);
  assert.equal(firefox.browser_specific_settings.gecko.strict_min_version, '142.0');
  assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });
  assert.deepEqual(firefox.content_scripts, manifest.content_scripts);
  assert.deepEqual(firefox.action, manifest.action);
  assert.deepEqual(firefox.options_ui, manifest.options_ui);
  assert.equal(firefox.default_locale, 'es');
});

test('localized names and descriptions stay inside Chrome limits', () => {
  for (const [lang, messages] of Object.entries(locales)) {
    const name = messages.extName?.message || '';
    const shortName = messages.extShortName?.message || '';
    const description = messages.extDescription?.message || '';
    assert.ok(name.length > 0 && name.length <= 75, `${lang} name length ${name.length}`);
    assert.ok(shortName.length > 0 && shortName.length <= 12, `${lang} short_name length ${shortName.length}`);
    assert.ok(description.length > 0 && description.length <= 132, `${lang} description length ${description.length}`);
    for (const key of ['actionTitle', 'commandRename', 'contextMenuRename']) {
      assert.ok(messages[key]?.message, `${lang} is missing ${key}`);
    }
  }
});

test('locales have identical keys and every UI key used in code exists', () => {
  const esKeys = Object.keys(locales.es).sort();
  for (const lang of ['en', 'pt']) {
    assert.deepEqual(Object.keys(locales[lang]).sort(), esKeys, `${lang} keys differ from es`);
  }
  for (const [lang, messages] of Object.entries(locales)) {
    for (const [key, entry] of Object.entries(messages)) {
      assert.ok(entry && typeof entry.message === 'string' && entry.message.length > 0, `${lang}.${key} empty`);
    }
  }

  const popupHtml = read('popup/popup.html');
  const optionsHtml = read('options/options.html');
  const popup = read('popup/popup.js');
  const options = read('options/options.js');
  const background = read('background.js');
  const manifestRaw = read('manifest.json');
  const js = `${popup}\n${options}\n${background}`;

  const used = new Set([...manifestRaw.matchAll(/__MSG_([A-Za-z0-9]+)__/g)].map((m) => m[1]));
  for (const m of js.matchAll(/(?<![.\w])t\(\s*'([A-Za-z0-9]+)'/g)) used.add(m[1]);
  for (const m of js.matchAll(/getMessage\(\s*'([A-Za-z0-9]+)'/g)) used.add(m[1]);
  for (const html of [popupHtml, optionsHtml]) {
    for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([A-Za-z0-9]+)"/g)) used.add(m[1]);
  }
  // Keys referenced through lookup tables and conditional expressions.
  for (const m of js.matchAll(/'([a-z][A-Za-z0-9]+)'/g)) {
    if (m[1] in locales.es || m[1] in locales.en) used.add(m[1]);
  }
  used.delete('heroStatusText'); // element id, not a message key
  for (const key of ['heroStatusRule', 'heroStatusSuppressed', 'rowRuleBadge', 'settingsTitle', 'exportFileName']) {
    used.add(key);
  }

  assert.ok(used.size >= 150, `expected the full UI key set, saw ${used.size}`);
  for (const lang of ['es', 'en', 'pt']) {
    const missing = [...used].filter((key) => !(key in locales[lang]));
    assert.deepEqual(missing, [], `${lang} is missing UI keys`);
  }
});

test('popup and options markup are CSP-compatible (no inline scripts, handlers or styles)', () => {
  for (const page of ['popup/popup.html', 'options/options.html']) {
    const html = read(page);
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, `${page}: inline <script> found`);
    assert.equal(/\son[a-z]+\s*=\s*["']/i.test(html), false, `${page}: inline event handler found`);
    assert.equal(/\sstyle\s*=\s*["']/i.test(html), false, `${page}: inline style attribute found`);
    assert.match(html, /<script type="module" src="[^"]+\.js"><\/script>/);
  }
});
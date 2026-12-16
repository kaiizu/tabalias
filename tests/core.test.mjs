import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALIAS_MAX_LENGTH,
  canInjectIntoUrl,
  displayTitle,
  filterTabs,
  hostOf,
  nextRevision,
  normalizeAlias,
} from '../lib/core.js';

test('normalizeAlias trims, collapses whitespace and caps length', () => {
  assert.equal(normalizeAlias('  Correo   del\t trabajo \n'), 'Correo del trabajo');
  assert.equal(normalizeAlias('   '), '');
  assert.equal(normalizeAlias(''), '');
  assert.equal(normalizeAlias(null), '');
  assert.equal(normalizeAlias(undefined), '');
  assert.equal(normalizeAlias('ñandú — música'), 'ñandú — música');
  assert.equal(normalizeAlias('a'.repeat(200)).length, ALIAS_MAX_LENGTH);
  assert.equal(normalizeAlias('😀'.repeat(ALIAS_MAX_LENGTH + 5)).length, Array.from('😀'.repeat(ALIAS_MAX_LENGTH)).join('').length);
  assert.equal(Array.from(normalizeAlias('😀'.repeat(ALIAS_MAX_LENGTH + 5))).length, ALIAS_MAX_LENGTH);
  // A custom cap (used by tests and future settings) is respected.
  assert.equal(normalizeAlias('  123456789  ', 4), '1234');
});

test('canInjectIntoUrl accepts web pages and rejects browser-internal schemes', () => {
  for (const url of ['https://example.com', 'http://localhost:3000/a', 'https://mail.google.com/mail/u/0/#inbox', 'file:///C:/tmp/page.html', 'HTTP://EXAMPLE.COM']) {
    assert.equal(canInjectIntoUrl(url), true, url);
  }
  for (const url of ['chrome://version', 'brave://settings', 'moz-extension://abc/popup.html', 'chrome-extension://abc/popup.html', 'about:config', 'about:blank', 'data:text/html,hi', 'view-source:https://example.com', 'javascript:void(0)', 'ftp://example.com', '', null, undefined, 'not a url']) {
    assert.equal(canInjectIntoUrl(url), false, String(url));
  }
});

test('nextRevision is monotonic even if the clock moves backwards', () => {
  assert.equal(nextRevision(0, 1000), 1000);
  assert.equal(nextRevision(999, 1000), 1000);
  assert.equal(nextRevision(1000, 1000), 1001);
  assert.equal(nextRevision(5000, 1000), 5001);
  assert.equal(nextRevision(Number.NaN, 1000), 1000);
  let rev = 0;
  for (const now of [100, 90, 200, 150, 150]) {
    const next = nextRevision(rev, now);
    assert.ok(next > rev, `${next} should be greater than ${rev}`);
    rev = next;
  }
});

test('hostOf strips www and survives invalid URLs', () => {
  assert.equal(hostOf('https://www.example.com/path?x=1'), 'example.com');
  assert.equal(hostOf('https://docs.example.com/a'), 'docs.example.com');
  assert.equal(hostOf('not a url'), '');
  assert.equal(hostOf(''), '');
  assert.equal(hostOf(undefined), '');
});

test('displayTitle prefers alias, then native title, then fallback/host/url', () => {
  assert.equal(displayTitle({ alias: '  Correo  ', title: 'Inbox', url: 'https://mail.example.com' }), 'Correo');
  assert.equal(displayTitle({ alias: '   ', title: '  Inbox  ', url: 'https://mail.example.com' }), 'Inbox');
  assert.equal(displayTitle({ alias: null, title: '', url: 'https://www.example.com/x' }, 'Sin título'), 'Sin título');
  assert.equal(displayTitle({ alias: null, title: '', url: 'https://www.example.com/x' }), 'example.com');
  assert.equal(displayTitle({ alias: null, title: '', url: 'chrome://version/' }), 'version');
  assert.equal(displayTitle({}, ''), '');
});

const TABS = [
  { id: 1, title: 'Correo', alias: 'Correo', nativeTitle: 'Inbox (3) — Gmail', url: 'https://mail.google.com/mail/u/0/' },
  { id: 2, title: 'Quarterly Report Q4 — Docs', alias: null, nativeTitle: null, url: 'https://docs.google.com/document/d/abc' },
  { id: 3, title: 'Música para concentrarse', alias: 'Música para concentrarse', nativeTitle: '(2) Lo-fi beats to focus — Video', url: 'https://video.example.com/watch?v=1' },
  { id: 4, title: 'Browser Start', alias: null, url: 'chrome-extension://abc/newtab.html' },
];

test('filterTabs searches alias, native title, title and URL', () => {
  // Empty or whitespace query returns a shallow copy in the original order.
  const all = filterTabs(TABS, '   ');
  assert.deepEqual(all.map((t) => t.id), [1, 2, 3, 4]);
  assert.notEqual(all, TABS);

  // An aliased tab is still found by the page's original title.
  assert.deepEqual(filterTabs(TABS, 'gmail').map((t) => t.id), [1]);
  assert.deepEqual(filterTabs(TABS, 'inbox').map((t) => t.id), [1]);
  // ...and by its alias.
  assert.deepEqual(filterTabs(TABS, 'correo').map((t) => t.id), [1]);
  // Accent- and case-insensitive.
  assert.deepEqual(filterTabs(TABS, 'MUSICA').map((t) => t.id), [3]);
  assert.deepEqual(filterTabs(TABS, 'música').map((t) => t.id), [3]);
  // All words must match, in any order and across fields.
  assert.deepEqual(filterTabs(TABS, 'informe q4').map((t) => t.id), []);
  assert.deepEqual(filterTabs(TABS, 'quarterly docs').map((t) => t.id), [2]);
  assert.deepEqual(filterTabs(TABS, 'musica video').map((t) => t.id), [3]);
  // URL hostnames are searchable too.
  assert.deepEqual(filterTabs(TABS, 'video.example.com').map((t) => t.id), [3]);
  assert.deepEqual(filterTabs(TABS, 'chrome-extension').map((t) => t.id), [4]);
  // No matches.
  assert.deepEqual(filterTabs(TABS, 'zzzz'), []);
  // Tolerates malformed lists and tabs without titles.
  assert.deepEqual(filterTabs(null, 'x'), []);
  assert.deepEqual(filterTabs([{ id: 9 }], 'x'), []);
});
// Pure helpers shared by the service worker, the popup and the unit tests.

export const ALIAS_MAX_LENGTH = 80;

/** Collapse whitespace, trim and cap an alias. Returns '' when nothing is left. */
export function normalizeAlias(raw, maxLength = ALIAS_MAX_LENGTH) {
  if (raw === null || raw === undefined) return '';
  const clean = String(raw).replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, maxLength).join('');
}

/** Whether Tabalias can run its title controller on this URL. */
export function canInjectIntoUrl(url) {
  if (typeof url !== 'string' || url === '') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' || protocol === 'file:';
  } catch {
    return false;
  }
}

/** Monotonic revision for alias updates, even if the system clock moves back. */
export function nextRevision(seq, now = Date.now()) {
  const base = Number.isFinite(seq) ? seq : 0;
  return Math.max(base + 1, now);
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/** Name shown for a tab: its alias when it has one, otherwise its own title. */
export function displayTitle(tab, fallback = '') {
  const alias = typeof tab?.alias === 'string' ? tab.alias.trim() : '';
  if (alias) return alias;
  const title = typeof tab?.title === 'string' ? tab.title.trim() : '';
  if (title) return title;
  return fallback || hostOf(tab?.url) || String(tab?.url || '');
}

/** Accent- and case-insensitive word search across alias, title and URL. */
export function filterTabs(tabs, query) {
  const list = Array.isArray(tabs) ? tabs : [];
  const needle = fold(query).trim();
  if (!needle) return list.slice();
  const words = needle.split(/\s+/);
  return list.filter((tab) => {
    const haystack = fold(`${tab.alias || ''} ${tab.nativeTitle || ''} ${tab.title || ''} ${tab.url || ''}`);
    return words.every((word) => haystack.includes(word));
  });
}

function fold(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
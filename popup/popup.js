// Tabalias popup controller.
// Talks only to the service worker for alias state; reads tab metadata through
// the worker as well so there is a single source of truth.

import {
  ALIAS_MAX_LENGTH,
  canInjectIntoUrl,
  displayTitle,
  filterTabs,
  hostOf,
  normalizeAlias,
} from '../lib/core.js';
import { MSG, OPTIONS_SEED_KEY } from '../lib/protocol.js';
import { api, IS_GECKO } from '../lib/api.js';

const $ = (id) => document.getElementById(id);
const els = {};

const ui = {
  tabs: [],
  activeTabId: null,
  windowId: null,
  query: '',
  editingTabId: null,
  editingBaseline: '',
  heroBaseline: '',
  heroTabId: null,
  heroContextKey: '',
  lastApply: null,
  saveError: false,
  pulseTabId: null,
  pulseTimer: null,
  refreshToken: 0,
  refreshTimer: null,
  refreshQueued: false,
  renameTokens: new Map(),
  tabRevs: new Map(),
};

function t(key, substitutions) {
  return api.i18n.getMessage(key, substitutions) || key;
}

function sendMessage(message) {
  return api.runtime.sendMessage(message).catch((error) => ({
    ok: false,
    error: String(error?.message || error),
  }));
}

function activeTab() {
  return ui.tabs.find((tab) => tab.id === ui.activeTabId) || null;
}

// The page's own title for an aliased tab (sent by its content script), or the
// tab title itself when there is no alias. Falls back to the host while the
// page's title has not been reported yet.
function contextTitle(tab) {
  if (!tab) return '';
  const reported = typeof tab.nativeTitle === 'string' ? tab.nativeTitle.trim() : '';
  if (reported) return reported;
  const title = (tab.title || '').trim();
  if (!tab.alias) return title || hostOf(tab.url) || t('untitledTab');
  // On pages where the alias cannot be applied (browser pages, blocked files)
  // tab.title is still the page's own title.
  if (title && title !== tab.alias) return title;
  return hostOf(tab.url) || t('untitledTab');
}

function aliasCount() {
  return ui.tabs.reduce((count, tab) => count + (tab.alias ? 1 : 0), 0);
}

// ---------------------------------------------------------------------------
// Static text
// ---------------------------------------------------------------------------

function applyStaticText() {
  document.documentElement.lang = api.i18n.getUILanguage() || 'es';
  document.title = t('extShortName');

  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  for (const node of document.querySelectorAll('[data-i18n-aria-label]')) {
    node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel));
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.dataset.i18nTitle);
  }

  els.heroInput.setAttribute('aria-label', t('heroInputLabel'));
  els.heroInput.placeholder = t('heroPlaceholderFallback');
  els.searchInput.placeholder = t('searchPlaceholder');
  els.searchInput.setAttribute('aria-label', t('searchLabel'));
  els.searchClear.setAttribute('aria-label', t('searchClear'));
  els.searchClear.title = t('searchClear');
  els.tabList.setAttribute('aria-label', t('tabsHeading'));
  els.heroReset.setAttribute('aria-label', t('heroReset'));
  els.heroReset.title = t('heroReset');
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function svgIcon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `icon${className ? ` ${className}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function faviconUrlFor(tab) {
  const icon = tab?.favIconUrl || '';
  if (IS_GECKO) {
    // Firefox-based browsers do not have Chromium's _favicon endpoint; the
    // tabs API already exposes a usable favicon URL when one is known.
    if (/^(data:image\/|https?:\/\/|moz-extension:\/\/)/i.test(icon)) return icon;
    return '';
  }
  const url = tab?.url || '';
  if (/^(https?|file):/i.test(url)) {
    return api.runtime.getURL(`_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`);
  }
  if (/^(data:image\/|https?:\/\/)/i.test(icon)) return icon;
  return '';
}

function faviconLetter(tab) {
  const source = (tab?.alias || tab?.title || hostOf(tab?.url) || '?').trim();
  const match = source.match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : '?';
}

function createFavicon(tab, small = false) {
  const wrap = document.createElement('span');
  wrap.className = `favicon${small ? ' favicon-sm' : ''}`;
  wrap.setAttribute('aria-hidden', 'true');
  const fallback = () => {
    wrap.replaceChildren();
    wrap.classList.add('is-fallback');
    wrap.textContent = faviconLetter(tab);
  };
  const src = faviconUrlFor(tab);
  if (src) {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.addEventListener('error', fallback, { once: true });
    img.src = src;
    wrap.append(img);
  } else {
    fallback();
  }
  return wrap;
}

// ---------------------------------------------------------------------------
// Hero (current tab)
// ---------------------------------------------------------------------------

function heroStatusModel(tab) {
  if (!tab) return { tone: 'hint', text: t('heroStatusHint') };
  if (ui.saveError) return { tone: 'error', text: t('heroStatusError') };
  if (!tab.alias) {
    return { tone: 'hint', text: tab.suppressed ? t('heroStatusSuppressed') : t('heroStatusHint') };
  }
  if (tab.discarded) return { tone: 'pending', text: t('heroStatusDiscarded') };
  if (!canInjectIntoUrl(tab.url)) return { tone: 'warn', text: t('heroStatusRestricted') };
  if (tab.status === 'loading') return { tone: 'pending', text: t('heroStatusLoading') };

  const last = ui.lastApply;
  if (last && last.tabId === tab.id && last.title === tab.alias && last.url === tab.url && last.applied === false) {
    if (last.reason === 'discarded') return { tone: 'pending', text: t('heroStatusDiscarded') };
    if (last.reason === 'loading') return { tone: 'pending', text: t('heroStatusLoading') };
    if (last.reason === 'restricted') return { tone: 'warn', text: t('heroStatusRestricted') };
    if (last.reason === 'blocked') return { tone: 'warn', text: t('heroStatusBlocked') };
  }
  if (tab.source === 'rule') return { tone: 'ok', text: t('heroStatusRule') };
  return { tone: 'ok', text: t('heroStatusOk') };
}

function updateHeroStatus() {
  const model = heroStatusModel(activeTab());
  els.heroStatus.dataset.tone = model.tone;
  els.heroStatusText.textContent = model.text;
}

function syncHeroField() {
  const tab = activeTab();
  const hasAlias = Boolean(tab?.alias);
  els.aliasField.classList.toggle('has-alias', hasAlias);
  els.heroReset.hidden = !hasAlias;
  els.heroInput.disabled = !tab;
  els.heroInput.placeholder = (tab?.title || '').trim() || t('heroPlaceholderFallback');
  updateHeroStatus();
}

function renderHeroContext(tab, force = false) {
  const original = contextTitle(tab);
  const key = `${tab.id}|${tab.url}|${tab.title}|${tab.nativeTitle ?? ''}|${original}|${tab.favIconUrl}`;
  if (!force && key === ui.heroContextKey) return;
  ui.heroContextKey = key;

  const favicon = createFavicon(tab, true);
  favicon.id = 'heroFavicon';
  els.heroFavicon.replaceWith(favicon);
  els.heroFavicon = favicon;

  els.heroNativeTitle.textContent = original;
  els.heroContext.title = tab.url ? `${original}\n${tab.url}` : original;
}

function renderHero({ syncInput = false, forceInput = false, context = true, contextForce = false } = {}) {
  const tab = activeTab();
  if (!tab) {
    els.heroInput.value = '';
    els.heroContext.hidden = true;
    syncHeroField();
    return;
  }
  els.heroContext.hidden = false;
  const alias = tab.alias || '';
  const inputFocused = document.activeElement === els.heroInput;
  if (forceInput || (syncInput && !inputFocused)) els.heroInput.value = alias;
  syncHeroField();
  if (context) renderHeroContext(tab, contextForce);
  if (forceInput) {
    ui.heroBaseline = alias;
    ui.heroTabId = tab.id;
  }
}

function focusHero() {
  if (els.heroInput.disabled) return;
  els.heroInput.focus({ preventScroll: true });
  els.heroInput.select();
}

function focusHeroInitial() {
  const before = activeTab();
  ui.heroBaseline = before?.alias || '';
  ui.heroTabId = before?.id ?? null;
  if (els.heroInput.disabled) return;
  els.heroInput.focus({ preventScroll: true });
  els.heroInput.select();
  const tab = activeTab();
  ui.heroBaseline = tab?.alias || '';
  ui.heroTabId = tab?.id ?? null;
}

// ---------------------------------------------------------------------------
// Counts & list
// ---------------------------------------------------------------------------

function renderCounts() {
  const count = aliasCount();
  els.aliasCount.textContent = t(count === 1 ? 'aliasCountOne' : 'aliasCountMany', [String(count)]);
  els.aliasCount.dataset.empty = count === 0 ? 'true' : 'false';
}

function renderTabsCount(filteredCount) {
  const total = ui.tabs.length;
  if (ui.query.trim()) {
    els.tabsCount.textContent = t('tabsCountFiltered', [String(filteredCount), String(total)]);
  } else if (total === 1) {
    els.tabsCount.textContent = t('tabsCountOne');
  } else {
    els.tabsCount.textContent = t('tabsCountMany', [String(total)]);
  }
}

function renderSearchChrome() {
  els.searchClear.hidden = els.searchInput.value.length === 0;
}

function captureListFocus() {
  const active = document.activeElement;
  if (!active || !els.tabList.contains(active)) return null;
  const row = active.closest('.tab-row');
  if (!row) return null;
  const tabId = row.dataset.tabId;
  if (active.classList.contains('tab-main')) return { tabId, selector: '.tab-main' };
  if (active.classList.contains('edit')) return { tabId, selector: '.icon-btn.edit' };
  if (active.classList.contains('reset')) return { tabId, selector: '.icon-btn.reset' };
  return null;
}

function restoreListFocus(captured) {
  if (!captured) return;
  const row = els.tabList.querySelector(`.tab-row[data-tab-id="${captured.tabId}"]`);
  const target = row?.querySelector(captured.selector);
  if (target) target.focus({ preventScroll: true });
}

function renderList({ resetScroll = false, ensureActiveVisible = false } = {}) {
  const capturedFocus = captureListFocus();
  const scrollTop = resetScroll ? 0 : els.tabList.scrollTop;
  const filtered = filterTabs(ui.tabs, ui.query);

  const fragment = document.createDocumentFragment();
  for (const tab of filtered) fragment.append(buildTabRow(tab));
  // Keep the commit pulse alive across quick re-renders (queued tab updates)
  // for a little longer than the marker animation itself.
  if (ui.pulseTabId !== null) {
    const pulsing = ui.pulseTabId;
    clearTimeout(ui.pulseTimer);
    ui.pulseTimer = setTimeout(() => {
      if (ui.pulseTabId === pulsing) ui.pulseTabId = null;
      ui.pulseTimer = null;
    }, 360);
  }

  els.tabList.replaceChildren(fragment);
  els.tabList.scrollTop = scrollTop;
  restoreListFocus(capturedFocus);

  renderTabsCount(filtered.length);

  const noTabs = ui.tabs.length === 0;
  const noMatches = !noTabs && filtered.length === 0;
  els.tabList.hidden = filtered.length === 0;
  els.emptyState.hidden = filtered.length !== 0;
  if (filtered.length === 0) {
    els.emptyText.textContent = noTabs ? t('emptyNoTabs') : t('emptyNoResults', [ui.query.trim()]);
    els.emptyAction.hidden = !noMatches;
    els.emptyAction.textContent = t('emptyClearSearch');
  }

  if (ensureActiveVisible) {
    const activeRow = els.tabList.querySelector('.tab-row.is-active');
    if (activeRow) activeRow.scrollIntoView({ block: 'nearest' });
  }
}

function keepEditingFocus(event) {
  // While a row is being edited, let the click land on the pressed button
  // instead of blurring the editor (and rebuilding the list) on mousedown.
  if (ui.editingTabId !== null) event.preventDefault();
}

function buildTabRow(tab) {
  if (tab.id === ui.editingTabId) return buildEditRow(tab);

  const li = document.createElement('li');
  li.className = 'tab-row';
  li.dataset.tabId = String(tab.id);
  li.classList.toggle('is-active', Boolean(tab.active));
  li.classList.toggle('has-alias', Boolean(tab.alias));

  const label = displayTitle(tab, t('untitledTab'));
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'tab-main';
  main.setAttribute('aria-label', tab.active ? t('rowFocusCurrent') : t('rowSwitch', [label]));
  main.title = tab.url || label;
  main.addEventListener('pointerdown', keepEditingFocus);
  main.addEventListener('click', () => onRowMainClick(tab.id));
  main.append(createFavicon(tab));

  const titles = document.createElement('span');
  titles.className = 'tab-titles';
  const titleLine = document.createElement('span');
  titleLine.className = 'title-line';

  const title = document.createElement('span');
  title.className = 'tab-title';
  if (tab.alias) {
    title.classList.add('is-aliased');
    if (ui.pulseTabId === tab.id) title.classList.add('pulse');
    title.textContent = tab.alias;
    title.title = tab.alias;
  } else {
    title.textContent = label;
    title.title = label;
  }
  titleLine.append(title);

  if (tab.audible) {
    const audio = svgIcon('volume', 'icon-audio');
    audio.setAttribute('role', 'img');
    audio.setAttribute('aria-label', t('rowAudible'));
    titleLine.append(audio);
  }
  if (tab.active) {
    const badge = document.createElement('span');
    badge.className = 'row-badge';
    badge.textContent = t('rowCurrent');
    titleLine.append(badge);
  } else if (tab.alias && tab.source === 'rule') {
    const badge = document.createElement('span');
    badge.className = 'row-badge row-badge-rule';
    badge.textContent = t('rowRuleBadge');
    badge.title = t('rowRuleBadgeHint');
    titleLine.append(badge);
  }
  titles.append(titleLine);

  if (tab.alias) {
    const reported = typeof tab.nativeTitle === 'string' ? tab.nativeTitle.trim() : '';
    const titleNow = (tab.title || '').trim();
    const nativeText =
      reported ||
      (tab.nativeTitle === '' ? hostOf(tab.url) : titleNow && titleNow !== tab.alias ? titleNow : '');
    if (nativeText && nativeText !== tab.alias) {
      const native = document.createElement('span');
      native.className = 'tab-native';
      native.textContent = nativeText;
      native.title = nativeText;
      titles.append(native);
    }
  }
  main.append(titles);
  li.append(main);

  const actions = document.createElement('div');
  actions.className = 'row-actions';

  if (tab.alias) {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'icon-btn reset';
    reset.setAttribute('aria-label', t('rowReset', [label]));
    reset.title = t('rowReset', [label]);
    reset.append(svgIcon('undo'));
    reset.addEventListener('pointerdown', keepEditingFocus);
    reset.addEventListener('click', (event) => {
      event.stopPropagation();
      onRowReset(tab.id);
    });
    actions.append(reset);
  }

  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'icon-btn edit';
  edit.setAttribute('aria-label', t('rowEdit', [label]));
  edit.title = t('rowEdit', [label]);
  edit.append(svgIcon('pencil'));
  edit.addEventListener('pointerdown', keepEditingFocus);
  edit.addEventListener('click', (event) => {
    event.stopPropagation();
    onRowEdit(tab.id);
  });
  actions.append(edit);

  li.append(actions);
  return li;
}

function buildEditRow(tab) {
  const li = document.createElement('li');
  li.className = 'tab-row is-editing';
  li.dataset.tabId = String(tab.id);
  li.classList.toggle('has-alias', Boolean(tab.alias));

  const label = displayTitle(tab, t('untitledTab'));
  const wrap = document.createElement('div');
  wrap.className = 'row-edit';
  wrap.append(createFavicon(tab));

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'row-input';
  input.maxLength = ALIAS_MAX_LENGTH;
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.setAttribute('enterkeyhint', 'done');
  input.setAttribute('aria-label', t('rowInputLabel', [label]));
  input.placeholder = (tab.title || '').trim() || t('heroPlaceholderFallback');
  input.value = tab.alias || '';

  const commitLive = () => {
    renameTab(tab.id, input.value, { source: 'row' });
  };

  input.addEventListener('input', (event) => {
    if (event.isComposing) return;
    commitLive();
  });
  input.addEventListener('compositionend', commitLive);

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      commitInlineEdit(tab.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelInlineEdit(tab.id);
    }
  });

  input.addEventListener('blur', () => {
    if (ui.editingTabId !== tab.id) return;
    const current = ui.tabs.find((item) => item.id === tab.id);
    ui.pulseTabId = current?.alias ? tab.id : null;
    finishInlineEdit({ render: true });
  });

  wrap.append(input);
  li.append(wrap);
  return li;
}

// ---------------------------------------------------------------------------
// Renaming
// ---------------------------------------------------------------------------

function renameTab(tabId, rawTitle, { source = 'hero' } = {}) {
  const tab = ui.tabs.find((item) => item.id === tabId);
  if (!tab) return Promise.resolve(null);

  const title = normalizeAlias(rawTitle, ALIAS_MAX_LENGTH);
  const nextAlias = title || null;
  const token = (ui.renameTokens.get(tabId) || 0) + 1;
  ui.renameTokens.set(tabId, token);

  tab.alias = nextAlias;
  if (!nextAlias) {
    tab.nativeTitle = null;
    tab.source = null;
    tab.ruleId = null;
    tab.suppressed = true;
  } else {
    tab.source = 'manual';
    tab.ruleId = null;
    tab.suppressed = false;
  }
  if (tabId === ui.activeTabId) ui.saveError = false;

  const refreshList = () => {
    if (ui.editingTabId !== null) return;
    renderList();
  };

  renderCounts();
  if (tabId === ui.activeTabId) syncHeroField();
  refreshList();

  return sendMessage({ type: MSG.RENAME_TAB, tabId, title })
    .then((res) => {
      if (ui.renameTokens.get(tabId) !== token) return res;
      const current = ui.tabs.find((item) => item.id === tabId);
      const serverAlias = res?.ok ? (res.alias ?? null) : nextAlias;
      if (res?.ok) {
        if (typeof res.rev === 'number') {
          ui.tabRevs.set(tabId, Math.max(ui.tabRevs.get(tabId) ?? -Infinity, res.rev));
        }
        if (current) {
          current.alias = serverAlias;
          if (res.nativeTitle !== undefined) current.nativeTitle = res.nativeTitle ?? null;
          if (res.source !== undefined) current.source = serverAlias ? (res.source ?? 'manual') : null;
          if (res.ruleId !== undefined) current.ruleId = serverAlias ? (res.ruleId ?? null) : null;
          if (res.suppressed !== undefined) current.suppressed = Boolean(res.suppressed);
        }
        if (tabId === ui.activeTabId) {
          ui.lastApply = {
            tabId,
            title: serverAlias,
            url: current?.url ?? tab.url,
            applied: res.applied,
            reason: res.reason,
          };
          ui.saveError = false;
        }
      } else if (tabId === ui.activeTabId) {
        ui.saveError = true;
      }

      renderCounts();
      if (tabId === ui.activeTabId) {
        if (current) renderHeroContext(current);
        syncHeroField();
      }
      // Only rebuild the list when the worker corrected the alias; keeping the
      // existing rows preserves the commit pulse and any inline editor.
      if (current && serverAlias !== nextAlias) refreshList();
      return res;
    })
    .catch(() => {
      if (ui.renameTokens.get(tabId) !== token) return null;
      if (tabId === ui.activeTabId) {
        ui.saveError = true;
        syncHeroField();
      }
      return null;
    });
}

function onRowReset(tabId) {
  if (ui.editingTabId !== null) finishInlineEdit({ render: false });
  ui.pulseTabId = null;
  renameTab(tabId, '', { source: 'row' });
}

function focusRowControl(tabId, selector) {
  const row = els.tabList.querySelector(`.tab-row[data-tab-id="${tabId}"]`);
  const target = row?.querySelector(selector);
  if (target) {
    target.focus();
    return true;
  }
  return false;
}

function focusSearch() {
  els.searchInput.focus();
}

// ---------------------------------------------------------------------------
// Inline editor (non-active rows)
// ---------------------------------------------------------------------------

function startInlineEdit(tabId) {
  const tab = ui.tabs.find((item) => item.id === tabId);
  if (!tab) return;
  if (ui.editingTabId !== null) finishInlineEdit({ render: false });
  ui.editingTabId = tabId;
  ui.editingBaseline = tab.alias || '';
  renderList();
  const input = els.tabList.querySelector('.row-input');
  if (input) {
    input.focus({ preventScroll: true });
    input.select();
  }
}

function finishInlineEdit({ render = true } = {}) {
  if (ui.editingTabId === null) return;
  ui.editingTabId = null;
  ui.editingBaseline = '';
  if (render) renderList();
  if (ui.refreshQueued) {
    ui.refreshQueued = false;
    scheduleRefresh(0);
  }
}

function commitInlineEdit(tabId) {
  const input = els.tabList.querySelector('.row-input');
  const normalized = normalizeAlias(input ? input.value : '', ALIAS_MAX_LENGTH);
  const tab = ui.tabs.find((item) => item.id === tabId);
  if (tab) tab.alias = normalized || null;
  finishInlineEdit({ render: false });
  ui.pulseTabId = normalized ? tabId : null;
  renameTab(tabId, normalized, { source: 'row' });
  if (!focusRowControl(tabId, '.icon-btn.edit')) focusSearch();
}

function cancelInlineEdit(tabId) {
  const baseline = ui.editingBaseline;
  const tab = ui.tabs.find((item) => item.id === tabId);
  if (tab) tab.alias = baseline || null;
  finishInlineEdit({ render: false });
  ui.pulseTabId = null;
  renameTab(tabId, baseline, { source: 'row' });
  if (!focusRowControl(tabId, '.icon-btn.edit')) focusSearch();
}

// ---------------------------------------------------------------------------
// Row actions
// ---------------------------------------------------------------------------

function onRowMainClick(tabId) {
  if (ui.editingTabId !== null) finishInlineEdit({ render: true });
  const tab = ui.tabs.find((item) => item.id === tabId);
  if (!tab) return;
  if (tab.active) {
    focusHero();
    return;
  }
  api.tabs.update(tabId, { active: true }).then(
    () => window.close(),
    () => {},
  );
}

function onRowEdit(tabId) {
  const tab = ui.tabs.find((item) => item.id === tabId);
  if (!tab) return;
  if (tab.active) {
    if (ui.editingTabId !== null) finishInlineEdit({ render: true });
    focusHero();
    return;
  }
  startInlineEdit(tabId);
}

// ---------------------------------------------------------------------------
// State refresh & events
// ---------------------------------------------------------------------------

async function refresh({ initial = false } = {}) {
  if (ui.editingTabId !== null) {
    ui.refreshQueued = true;
    return;
  }
  const token = ++ui.refreshToken;
  let win;
  try {
    win = await api.windows.getCurrent();
  } catch {
    return;
  }
  if (token !== ui.refreshToken) return;

  const res = await sendMessage({ type: MSG.GET_STATE, windowId: win?.id });
  if (token !== ui.refreshToken) return;
  if (!res?.ok || !Array.isArray(res.tabs)) return;

  const previousActive = ui.activeTabId;
  ui.windowId = win?.id ?? null;
  ui.tabs = res.tabs;
  for (const tab of res.tabs) {
    if (typeof tab.rev !== 'number') continue;
    const known = ui.tabRevs.get(tab.id);
    ui.tabRevs.set(tab.id, known === undefined ? tab.rev : Math.max(known, tab.rev));
  }
  ui.activeTabId = res.tabs.find((tab) => tab.active)?.id ?? null;
  const activeChanged = previousActive !== ui.activeTabId;
  if (activeChanged) {
    ui.lastApply = null;
    ui.saveError = false;
  }

  renderCounts();
  renderSearchChrome();
  renderHero({
    syncInput: true,
    forceInput: activeChanged || initial,
    context: true,
    contextForce: activeChanged || initial,
  });
  renderList({ ensureActiveVisible: initial || (activeChanged && !ui.query.trim()) });
  if (initial) focusHeroInitial();
}

function scheduleRefresh(delay = 80) {
  if (ui.editingTabId !== null) {
    ui.refreshQueued = true;
    return;
  }
  clearTimeout(ui.refreshTimer);
  ui.refreshTimer = setTimeout(() => {
    ui.refreshTimer = null;
    void refresh();
  }, delay);
}

function onAliasChanged(message) {
  const tab = ui.tabs.find((item) => item.id === message.tabId);
  if (!tab) {
    scheduleRefresh();
    return;
  }
  // Alias updates carry a monotonic revision; ignore broadcasts that an
  // earlier request left in flight after a newer state was already applied.
  if (typeof message.rev === 'number') {
    const known = ui.tabRevs.get(message.tabId);
    if (known !== undefined && message.rev < known) return;
    ui.tabRevs.set(message.tabId, Math.max(known ?? -Infinity, message.rev));
  }
  const nextAlias = message.alias ?? null;
  const aliasChanged = tab.alias !== nextAlias;
  const nativeChanged = message.nativeTitle !== undefined && tab.nativeTitle !== (message.nativeTitle ?? null);
  const nextSource = message.source !== undefined ? (nextAlias ? (message.source ?? 'manual') : null) : (tab.source ?? null);
  const sourceChanged = nextSource !== (tab.source ?? null);
  const nextRuleId = message.ruleId !== undefined ? (nextAlias ? (message.ruleId ?? null) : null) : (tab.ruleId ?? null);
  const ruleChanged = nextRuleId !== (tab.ruleId ?? null);
  const nextSuppressed = message.suppressed !== undefined ? Boolean(message.suppressed) : Boolean(tab.suppressed);
  const suppressedChanged = message.suppressed !== undefined && nextSuppressed !== Boolean(tab.suppressed);
  if (!aliasChanged && !nativeChanged && !sourceChanged && !ruleChanged && !suppressedChanged) return;

  tab.alias = nextAlias;
  if (message.nativeTitle !== undefined) tab.nativeTitle = message.nativeTitle ?? null;
  if (message.source !== undefined) tab.source = nextSource;
  if (message.ruleId !== undefined) tab.ruleId = nextRuleId;
  if (message.suppressed !== undefined) tab.suppressed = nextSuppressed;

  renderCounts();
  if (tab.id === ui.activeTabId) {
    if (aliasChanged && document.activeElement !== els.heroInput) els.heroInput.value = nextAlias || '';
    renderHeroContext(tab);
    syncHeroField();
  }
  if (ui.editingTabId !== null) ui.refreshQueued = true;
  else renderList();
}

function clearSearch() {
  els.searchInput.value = '';
  ui.query = '';
  renderSearchChrome();
  renderList({ resetScroll: true });
}

const KEY_LABEL_KEYS = {
  Shift: 'keyShift',
  Alt: 'keyAlt',
  Option: 'keyAlt',
  Ctrl: 'keyCtrl',
  Control: 'keyCtrl',
  Command: 'keyCmd',
  MacCtrl: 'keyCtrl',
  '⌘': 'keyCmd',
};

async function renderShortcutHint() {
  let shortcut = '';
  try {
    const commands = await api.commands.getAll();
    shortcut = commands.find((command) => command.name === '_execute_action')?.shortcut || '';
  } catch {
    shortcut = '';
  }

  els.shortcutHint.replaceChildren();
  if (!shortcut) {
    const text = document.createElement('span');
    text.className = 'shortcut-text';
    text.textContent = t('footerNoShortcut');
    els.shortcutHint.append(text);
    return;
  }

  const prefix = document.createElement('span');
  prefix.className = 'shortcut-text';
  prefix.textContent = t('footerShortcutPrefix');

  const keys = document.createElement('span');
  keys.className = 'keys';
  for (const part of shortcut.split('+').map((item) => item.trim()).filter(Boolean)) {
    const kbd = document.createElement('kbd');
    const labelKey = KEY_LABEL_KEYS[part];
    kbd.textContent = labelKey ? t(labelKey) : part;
    keys.append(kbd);
  }
  els.shortcutHint.append(prefix, keys);
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

async function openOptionsPage() {
  const tab = activeTab();
  if (tab) {
    try {
      await api.storage.session.set({
        [OPTIONS_SEED_KEY]: { url: tab.url || '', title: contextTitle(tab) },
      });
    } catch {
      // Seeding the test panel is optional.
    }
  }
  try {
    await api.tabs.create({ url: api.runtime.getURL('options/options.html') });
    window.close();
  } catch (error) {
    console.warn('[Tabalias] openOptions:', error);
  }
}

function bindEvents() {
  els.openSettings.addEventListener('click', () => {
    void openOptionsPage();
  });

  // Hero editor: live rename, Enter commits and closes, Escape restores.
  els.heroInput.addEventListener('focus', () => {
    const tab = activeTab();
    ui.heroBaseline = tab?.alias || '';
    ui.heroTabId = tab?.id ?? null;
  });

  const commitHeroLive = () => {
    const tab = activeTab();
    if (!tab) return;
    if (ui.heroTabId !== tab.id) {
      ui.heroBaseline = tab.alias || '';
      ui.heroTabId = tab.id;
    }
    renameTab(tab.id, els.heroInput.value, { source: 'hero' });
  };

  els.heroInput.addEventListener('input', (event) => {
    if (event.isComposing) return;
    commitHeroLive();
  });
  els.heroInput.addEventListener('compositionend', commitHeroLive);

  els.heroInput.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const tab = activeTab();
    if (!tab) return;

    if (event.key === 'Enter') {
      event.preventDefault();
      const normalized = normalizeAlias(els.heroInput.value, ALIAS_MAX_LENGTH);
      if ((tab.alias || '') !== normalized) renameTab(tab.id, normalized, { source: 'hero' });
      els.heroInput.value = normalized;
      window.close();
    } else if (event.key === 'Escape') {
      const baseline = ui.heroTabId === tab.id ? ui.heroBaseline : '';
      const current = normalizeAlias(els.heroInput.value, ALIAS_MAX_LENGTH);
      if (current !== baseline) {
        event.preventDefault();
        event.stopPropagation();
        els.heroInput.value = baseline;
        renameTab(tab.id, baseline, { source: 'hero' });
        els.heroInput.select();
      }
      // When nothing changed, let Escape close the popup as usual.
    }
  });

  els.heroInput.addEventListener('blur', () => {
    const tab = activeTab();
    if (tab) els.heroInput.value = tab.alias || '';
    ui.heroTabId = null;
  });

  els.heroReset.addEventListener('pointerdown', (event) => event.preventDefault());
  els.heroReset.addEventListener('click', () => {
    const tab = activeTab();
    if (!tab) return;
    els.heroInput.value = '';
    ui.heroBaseline = '';
    ui.heroTabId = tab.id;
    renameTab(tab.id, '', { source: 'hero' });
    els.heroInput.focus({ preventScroll: true });
  });

  // Search
  els.searchInput.addEventListener('input', () => {
    ui.query = els.searchInput.value;
    renderSearchChrome();
    renderList({ resetScroll: true });
  });

  els.searchInput.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && els.searchInput.value) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (event.key === 'ArrowDown') {
      const first = els.tabList.querySelector('.tab-main, .row-input');
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  els.searchClear.addEventListener('pointerdown', (event) => event.preventDefault());
  els.searchClear.addEventListener('click', () => {
    clearSearch();
    els.searchInput.focus();
  });

  els.emptyAction.addEventListener('click', () => {
    clearSearch();
    els.searchInput.focus();
  });

  // Arrow keys move between rows when a row button has focus.
  els.tabList.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const main = event.target.closest?.('.tab-main');
    if (!main) return;
    const rows = [...els.tabList.querySelectorAll('.tab-row')];
    const index = rows.indexOf(main.closest('.tab-row'));
    if (index < 0) return;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = rows[index + step];
    if (next) {
      const target = next.querySelector('.tab-main');
      if (target) {
        event.preventDefault();
        target.focus();
      }
    } else if (step === -1 && index === 0) {
      event.preventDefault();
      els.searchInput.focus();
    }
  });

  // Ctrl/Cmd+F jumps to the tab filter.
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      if (ui.editingTabId !== null) finishInlineEdit({ render: true });
      els.searchInput.focus();
      els.searchInput.select();
    }
  });
}

function bindChromeEvents() {
  api.tabs.onUpdated.addListener((_tabId, _changeInfo, tab) => {
    if (ui.windowId != null && tab?.windowId != null && tab.windowId !== ui.windowId) return;
    scheduleRefresh();
  });
  api.tabs.onRemoved.addListener((_tabId, removeInfo) => {
    if (ui.windowId != null && removeInfo?.windowId != null && removeInfo.windowId !== ui.windowId) return;
    scheduleRefresh();
  });
  api.tabs.onMoved.addListener((_tabId, moveInfo) => {
    if (moveInfo?.windowId !== ui.windowId) return;
    scheduleRefresh();
  });
  api.tabs.onActivated.addListener((activeInfo) => {
    if (activeInfo.windowId !== ui.windowId) return;
    scheduleRefresh(30);
  });
  api.tabs.onAttached.addListener((_tabId, attachInfo) => {
    if (attachInfo.newWindowId !== ui.windowId) return;
    scheduleRefresh();
  });
  api.tabs.onDetached.addListener((_tabId, detachInfo) => {
    if (detachInfo.oldWindowId !== ui.windowId) return;
    scheduleRefresh();
  });
  api.tabs.onReplaced.addListener((_addedTabId, _removedTabId, replaceInfo) => {
    if (replaceInfo?.windowId !== ui.windowId) return;
    scheduleRefresh();
  });
  api.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== MSG.ALIAS_CHANGED) return;
    onAliasChanged(message);
  });
}

function cacheElements() {
  for (const id of [
    'aliasCount',
    'openSettings',
    'heroHeading',
    'heroContext',
    'heroFavicon',
    'heroNativeTitle',
    'aliasField',
    'heroInput',
    'heroReset',
    'heroStatus',
    'heroStatusText',
    'tabsHeading',
    'tabsCount',
    'searchBox',
    'searchInput',
    'searchClear',
    'tabList',
    'emptyState',
    'emptyText',
    'emptyAction',
    'shortcutHint',
  ]) {
    els[id] = $(id);
  }
}

async function init() {
  cacheElements();
  applyStaticText();
  bindEvents();
  bindChromeEvents();
  renderCounts();
  renderSearchChrome();
  await Promise.all([refresh({ initial: true }), renderShortcutHint()]);
}

init();
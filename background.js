// Tabalias service worker.
// Owns the alias table for the current browser session, evaluates automatic
// rename rules stored in api.storage.local and keeps every renamed tab's
// content script in sync across reloads and navigations.

import { ALIAS_MAX_LENGTH, canInjectIntoUrl, hostOf, nextRevision, normalizeAlias } from './lib/core.js';
import { MSG, RULES_KEY, STORAGE_KEY } from './lib/protocol.js';
import { compileRulesConfig, evaluateCompiledRules } from './lib/rules.js';
import { api, IS_GECKO } from './lib/api.js';

const MENU_ID = 'tabalias-rename';
const CONTENT_SCRIPT = 'content.js';

/** @type {{ seq: number, aliases: Record<string, { title: string, rev: number, updatedAt: number, source?: 'manual'|'rule', ruleId?: string, nativeTitle?: string }>, suppressed: Record<string, true> } | null} */
let state = null;
let loadPromise = null;
let writeChain = Promise.resolve();

/** @type {{ enabled: boolean, rules: any[], compiled: any[] } | null} */
let rulesState = null;
let rulesLoadPromise = null;

// Per-tab task chains keep renames, rule evaluations and native-title reports
// for one tab in a predictable order without blocking other tabs.
const tabChains = new Map();

function enqueueTab(tabId, task) {
  const previous = tabChains.get(tabId) || Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  tabChains.set(tabId, settled);
  settled.then(() => {
    if (tabChains.get(tabId) === settled) tabChains.delete(tabId);
  });
  return run;
}

// ---------------------------------------------------------------------------
// Session alias state
// ---------------------------------------------------------------------------

function loadState() {
  if (state) return Promise.resolve(state);
  if (!loadPromise) {
    loadPromise = api.storage.session
      .get(STORAGE_KEY)
      .then((stored) => {
        const raw = stored?.[STORAGE_KEY];
        const aliases = raw && typeof raw === 'object' && raw.aliases && typeof raw.aliases === 'object' ? raw.aliases : {};
        const suppressed = raw && typeof raw === 'object' && raw.suppressed && typeof raw.suppressed === 'object' ? raw.suppressed : {};
        state = { seq: Number(raw?.seq) || 0, aliases, suppressed };
        return state;
      })
      .catch(() => {
        state = { seq: 0, aliases: {}, suppressed: {} };
        return state;
      });
  }
  return loadPromise;
}

function persist() {
  if (!state) return writeChain;
  const snapshot = { seq: state.seq, aliases: {}, suppressed: {} };
  for (const [tabId, entry] of Object.entries(state.aliases)) snapshot.aliases[tabId] = { ...entry };
  for (const [tabId, flag] of Object.entries(state.suppressed || {})) if (flag) snapshot.suppressed[tabId] = true;
  writeChain = writeChain
    .then(() => api.storage.session.set({ [STORAGE_KEY]: snapshot }))
    .catch((error) => {
      console.warn('[Tabalias] No se pudo guardar el estado:', error);
    });
  return writeChain;
}

// ---------------------------------------------------------------------------
// Rules (api.storage.local)
// ---------------------------------------------------------------------------

function applyRulesDocument(raw) {
  rulesState = compileRulesConfig(raw);
  rulesLoadPromise = Promise.resolve(rulesState);
  return rulesState;
}

function loadRules() {
  if (rulesState) return Promise.resolve(rulesState);
  if (!rulesLoadPromise) {
    rulesLoadPromise = api.storage.local
      .get(RULES_KEY)
      .then((stored) => {
        if (!rulesState) rulesState = compileRulesConfig(stored?.[RULES_KEY]);
        return rulesState;
      })
      .catch(() => {
        if (!rulesState) rulesState = compileRulesConfig(null);
        return rulesState;
      });
  }
  return rulesLoadPromise;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function broadcast(message) {
  try {
    const pending = api.runtime.sendMessage(message);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch {
    // No popup listening; nothing to do.
  }
}

function entrySource(entry) {
  return entry?.source === 'rule' ? 'rule' : 'manual';
}

function broadcastAlias(tabId, entry, rev = entry?.rev ?? state?.seq ?? 0) {
  broadcast({
    type: MSG.ALIAS_CHANGED,
    tabId,
    alias: entry?.title ?? null,
    nativeTitle: typeof entry?.nativeTitle === 'string' ? entry.nativeTitle : null,
    source: entry ? entrySource(entry) : null,
    ruleId: entry?.ruleId ?? null,
    suppressed: !entry && Boolean(state?.suppressed?.[tabId]),
    rev,
  });
}

function clearSuppression(st, tabId) {
  if (!st.suppressed || !st.suppressed[tabId]) return false;
  delete st.suppressed[tabId];
  return true;
}

function cleanNativeTitle(raw) {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function toClientTab(tab, st) {
  const entry = st.aliases[tab.id];
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    title: tab.title || '',
    alias: entry?.title ?? null,
    nativeTitle: typeof entry?.nativeTitle === 'string' ? entry.nativeTitle : null,
    rev: entry?.rev ?? st.seq,
    source: entry ? entrySource(entry) : null,
    ruleId: entry?.ruleId ?? null,
    suppressed: Boolean(st.suppressed?.[tab.id]),
    url: tab.url || tab.pendingUrl || '',
    favIconUrl: tab.favIconUrl || '',
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned),
    audible: Boolean(tab.audible),
    discarded: Boolean(tab.discarded),
    status: tab.status || 'complete',
  };
}

function nativeTitleForEntry(previousEntry, tab, nextTitle) {
  if (previousEntry && typeof previousEntry.nativeTitle === 'string') return previousEntry.nativeTitle;
  const current = typeof tab?.title === 'string' ? tab.title : '';
  if (current && current !== nextTitle && (!previousEntry || current !== previousEntry.title)) return current;
  return undefined;
}

// ---------------------------------------------------------------------------
// Applying aliases to tabs
// ---------------------------------------------------------------------------

function sendApply(tabId, payload) {
  return api.tabs.sendMessage(tabId, payload).then(
    () => true,
    () => false,
  );
}

/**
 * Push the current alias (or its removal) to a tab's content script.
 * Falls back to injecting the content script when the extension was just
 * installed, updated or reloaded and the tab still has no live copy.
 */
async function applyToTab(tab, st, entry) {
  if (!tab) return { applied: false, reason: 'missing' };
  if (tab.discarded) return { applied: false, reason: 'discarded' };

  const payload = { type: MSG.APPLY_TITLE, title: entry?.title ?? null, rev: entry?.rev ?? st.seq };
  if (await sendApply(tab.id, payload)) return { applied: true };

  if (!entry) return { applied: false, reason: 'none' };
  if (tab.status === 'loading') return { applied: false, reason: 'loading' };
  if (!canInjectIntoUrl(tab.url || tab.pendingUrl || '')) return { applied: false, reason: 'restricted' };

  try {
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: [CONTENT_SCRIPT] });
  } catch {
    return { applied: false, reason: 'blocked' };
  }
  return (await sendApply(tab.id, payload)) ? { applied: true } : { applied: false, reason: 'blocked' };
}

// ---------------------------------------------------------------------------
// Automatic rules
// ---------------------------------------------------------------------------

/**
 * Evaluate the rules for one tab and reconcile its alias. Must run inside
 * enqueueTab(tabId). Manual aliases are never overwritten; only tabs without
 * an alias or with a rule-sourced alias participate.
 *
 * hints.url              URL to test (defaults to the tab URL)
 * hints.nativeTitle      authoritative page title (content script report or
 *                        tab title update); also refreshes stored nativeTitle
 * hints.freshNavigation  new document: the stored native title is stale, and
 *                        title rules wait until a title is known
 */
async function evaluateTabLocked(tabId, hints = {}) {
  const st = await loadState();
  const rules = await loadRules();
  const tab = await api.tabs.get(tabId).catch(() => null);
  if (!tab) return { changed: false, entry: null };

  const entry = st.aliases[tabId];

  if (entry && entrySource(entry) !== 'rule') {
    if (typeof hints.nativeTitle === 'string') {
      const nativeTitle = cleanNativeTitle(hints.nativeTitle);
      if (entry.nativeTitle !== nativeTitle) {
        entry.nativeTitle = nativeTitle;
        await persist();
        broadcastAlias(tabId, entry);
      }
    }
    return { changed: false, entry };
  }

  // The user removed this tab's alias on purpose: keep the page's own title
  // until the tab navigates or reloads (or a manual alias is typed again).
  if (!entry && st.suppressed?.[tabId]) return { changed: false, entry: null };

  const url = hints.url || tab.url || tab.pendingUrl || '';
  let title; // string when known, undefined when not known yet

  if (typeof hints.nativeTitle === 'string') {
    title = cleanNativeTitle(hints.nativeTitle);
  } else if (hints.freshNavigation) {
    title = undefined;
  } else if (entry) {
    if (typeof entry.nativeTitle === 'string') title = entry.nativeTitle;
    else if (tab.title && tab.title !== entry.title) title = cleanNativeTitle(tab.title);
    else title = undefined;
  } else {
    const tabTitle = typeof tab.title === 'string' ? cleanNativeTitle(tab.title) : '';
    title = tab.status === 'loading' && !tabTitle ? undefined : tabTitle;
  }

  const match = rules.enabled ? evaluateCompiledRules(rules.compiled, { url, host: hostOf(url), title }) : null;

  if (match) {
    const knownNative = typeof title === 'string' ? title : undefined;

    if (entry && entry.title === match.alias && entry.ruleId === match.rule.id) {
      let changed = false;
      if (knownNative !== undefined && entry.nativeTitle !== knownNative) {
        entry.nativeTitle = knownNative;
        changed = true;
      }
      if (changed) {
        await persist();
        broadcastAlias(tabId, entry);
      }
      return { changed, entry };
    }

    const rev = nextRevision(st.seq);
    st.seq = rev;
    const nextEntry = {
      title: match.alias,
      rev,
      updatedAt: Date.now(),
      source: 'rule',
      ruleId: match.rule.id,
    };
    if (knownNative !== undefined) nextEntry.nativeTitle = knownNative;
    clearSuppression(st, tabId);
    st.aliases[tabId] = nextEntry;
    await persist();
    broadcastAlias(tabId, nextEntry, rev);
    await applyToTab(tab, st, nextEntry);
    return { changed: true, entry: nextEntry };
  }

  // No rule matches any more: drop a previous rule alias and restore the title.
  // Manual aliases were already returned above and are left untouched.
  if (entry) {
    const rev = nextRevision(st.seq);
    st.seq = rev;
    delete st.aliases[tabId];
    await persist();
    broadcastAlias(tabId, null, rev);
    await applyToTab(tab, st, null);
    return { changed: true, entry: null };
  }

  return { changed: false, entry: null };
}

async function applyRulesToAllTabs() {
  const tabs = await api.tabs.query({}).catch(() => []);
  await Promise.all(tabs.map((tab) => enqueueTab(tab.id, () => evaluateTabLocked(tab.id, {}))));
}

/** Reapply manual aliases and evaluate rules on every open tab (install/startup). */
async function syncAllTabs() {
  const tabs = await api.tabs.query({}).catch(() => []);
  for (const tab of tabs) {
    await enqueueTab(tab.id, async () => {
      const st = await loadState();
      const entry = st.aliases[tab.id];
      if (entry && entrySource(entry) !== 'rule') {
        const freshTab = await api.tabs.get(tab.id).catch(() => tab);
        if (freshTab) await applyToTab(freshTab, st, entry);
      } else {
        await evaluateTabLocked(tab.id, {});
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Message API
// ---------------------------------------------------------------------------

async function handleMessage(message, sender) {
  switch (message?.type) {
    case MSG.GET_MY_ALIAS: {
      const tabId = sender?.tab?.id;
      if (typeof tabId !== 'number') {
        const st = await loadState();
        return { title: null, rev: st.seq };
      }
      return enqueueTab(tabId, async () => {
        const st = await loadState();
        const tab = await api.tabs.get(tabId).catch(() => null);
        if (!tab) return { title: null, rev: st.seq };
        // A new document means a new navigation: let rules try again.
        if (tab.status === 'loading' && clearSuppression(st, tabId)) await persist();
        await evaluateTabLocked(tabId, {
          url: sender.url || tab.url || tab.pendingUrl,
          freshNavigation: tab.status === 'loading',
        });
        const entry = st.aliases[tabId];
        return { title: entry?.title ?? null, rev: entry?.rev ?? st.seq };
      });
    }

    case MSG.GET_STATE: {
      const st = await loadState();
      const windowId = Number(message.windowId);
      let tabs;
      try {
        tabs = Number.isFinite(windowId)
          ? await api.tabs.query({ windowId })
          : await api.tabs.query({ currentWindow: true });
      } catch {
        tabs = await api.tabs.query({ currentWindow: true });
      }
      tabs.sort((a, b) => a.index - b.index);
      return { ok: true, tabs: tabs.map((tab) => toClientTab(tab, st)) };
    }

    case MSG.RENAME_TAB: {
      const tabId = Number(message.tabId);
      if (!Number.isFinite(tabId)) return { ok: false, error: 'missing-tab' };
      return enqueueTab(tabId, async () => {
        const st = await loadState();
        const tab = await api.tabs.get(tabId).catch(() => null);
        if (!tab) return { ok: false, error: 'missing-tab' };

        const title = normalizeAlias(message.title, ALIAS_MAX_LENGTH);
        const rev = nextRevision(st.seq);
        st.seq = rev;

        const previous = st.aliases[tabId];
        let entry = null;
        if (title) {
          entry = { title, rev, updatedAt: Date.now(), source: 'manual' };
          const native = nativeTitleForEntry(previous, tab, title);
          if (native !== undefined) entry.nativeTitle = native;
          st.aliases[tabId] = entry;
          clearSuppression(st, tabId);
        } else {
          // Removing an alias suppresses automatic rules on this tab until it
          // navigates, reloads or receives a new manual alias.
          delete st.aliases[tabId];
          st.suppressed[tabId] = true;
        }
        await persist();
        broadcastAlias(tabId, entry, rev);

        const result = await applyToTab(tab, st, entry);
        return {
          ok: true,
          tabId,
          alias: title || null,
          nativeTitle: entry?.nativeTitle ?? null,
          source: entry ? entrySource(entry) : null,
          ruleId: null,
          suppressed: !entry && Boolean(st.suppressed?.[tabId]),
          rev,
          ...result,
        };
      });
    }

    case MSG.REPORT_NATIVE: {
      const tabId = sender?.tab?.id;
      if (typeof tabId !== 'number') return { ok: false };
      return enqueueTab(tabId, async () => {
        await evaluateTabLocked(tabId, { nativeTitle: cleanNativeTitle(message.title) });
        return { ok: true };
      });
    }

    default:
      return { ok: false, error: 'unknown-message' };
  }
}

// ---------------------------------------------------------------------------
// Browser event wiring
// ---------------------------------------------------------------------------

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const pending = handleMessage(message, sender);
  if (IS_GECKO) {
    // Firefox-style listener: return the promise directly.
    return pending.catch((error) => ({ ok: false, error: String(error?.message || error) }));
  }
  pending.then(
    (response) => sendResponse(response),
    (error) => sendResponse({ ok: false, error: String(error?.message || error) }),
  );
  return true;
});

api.runtime.onInstalled.addListener(() => {
  ensureMenus();
  void syncAllTabs();
});

api.runtime.onStartup.addListener(async () => {
  // Tab ids are reassigned on every browser launch; never carry aliases over.
  state = { seq: 0, aliases: {}, suppressed: {} };
  loadPromise = Promise.resolve(state);
  await persist();
  ensureMenus();
  await syncAllTabs();
});

// Settings page writes rules to storage.local; react even if the worker was asleep.
api.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !Object.prototype.hasOwnProperty.call(changes, RULES_KEY)) return;
  applyRulesDocument(changes[RULES_KEY].newValue);
  void applyRulesToAllTabs();
});

api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const navigation = typeof changeInfo.url === 'string' || changeInfo.status === 'loading';
  const titleChanged = typeof changeInfo.title === 'string';
  const completed = changeInfo.status === 'complete';
  if (!navigation && !titleChanged && !completed) return;

  void enqueueTab(tabId, async () => {
    const st = await loadState();
    const navUrl = changeInfo.url || tab?.url;

    if (navigation) {
      const freshNavigation = changeInfo.status === 'loading' || tab?.status === 'loading';
      // Navigating is a fresh start for automatic rules on this tab.
      if (clearSuppression(st, tabId)) await persist();
      await evaluateTabLocked(tabId, { url: navUrl, freshNavigation });
    }

    if (titleChanged) {
      const entry = st.aliases[tabId];
      const echoOfAlias = Boolean(entry && changeInfo.title === entry.title);
      if (!echoOfAlias) {
        await evaluateTabLocked(tabId, { nativeTitle: changeInfo.title, url: navUrl });
      }
    }

    if (completed) {
      const currentTab = await api.tabs.get(tabId).catch(() => null);
      if (!currentTab) return;
      const entry = st.aliases[tabId];
      if (entry && entrySource(entry) !== 'rule') {
        await applyToTab(currentTab, st, entry);
      } else {
        await evaluateTabLocked(tabId, {});
      }
    }
  });
});

api.tabs.onRemoved.addListener((tabId) => {
  void enqueueTab(tabId, async () => {
    const st = await loadState();
    const hadAlias = Boolean(st.aliases[tabId]);
    const hadSuppression = clearSuppression(st, tabId);
    if (!hadAlias && !hadSuppression) return;
    delete st.aliases[tabId];
    await persist();
  });
});

if (api.tabs.onReplaced) api.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void enqueueTab(addedTabId, async () => {
    const st = await loadState();
    const oldEntry = st.aliases[removedTabId];
    if (!oldEntry) {
      // Keep a manual "no alias" choice across tab id swaps (e.g. discard).
      if (st.suppressed?.[removedTabId]) {
        delete st.suppressed[removedTabId];
        st.suppressed[addedTabId] = true;
        await persist();
      }
      return;
    }
    const rev = nextRevision(st.seq);
    st.seq = rev;
    delete st.aliases[removedTabId];
    clearSuppression(st, removedTabId);
    const nextEntry = { ...oldEntry, rev, updatedAt: Date.now() };
    st.aliases[addedTabId] = nextEntry;
    await persist();
    broadcastAlias(addedTabId, nextEntry, rev);

    const tab = await api.tabs.get(addedTabId).catch(() => null);
    if (tab) await applyToTab(tab, st, nextEntry);
  });
});

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------

// Firefox exposes the API as menus (contextMenus is an alias); Chromium only
// has contextMenus.
const menus = api.menus ?? api.contextMenus;

function ensureMenus() {
  if (!menus) return;
  menus.removeAll(() => {
    void api.runtime.lastError;
    menus.create(
      {
        id: MENU_ID,
        title: api.i18n.getMessage('contextMenuRename') || 'Renombrar esta pestaña con Tabalias…',
        contexts: ['page', 'action'],
      },
      () => void api.runtime.lastError,
    );
  });
}

menus?.onClicked.addListener((info) => {
  if (info.menuItemId !== MENU_ID) return;
  if (typeof api.action?.openPopup !== 'function') return;
  try {
    const pending = api.action.openPopup();
    if (pending && typeof pending.catch === 'function') {
      pending.catch((error) => console.warn('[Tabalias] openPopup:', error));
    }
  } catch (error) {
    console.warn('[Tabalias] openPopup:', error);
  }
});
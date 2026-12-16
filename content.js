// Tabalias content script.
// Shows the tab's alias as document.title and keeps it there when the page
// rewrites its own title (SPAs, live counters, video sites, and so on).
// It never creates a <title> while the parser is still running, so pages that
// already have one keep a single title element. On pages without a title the
// provisional element it creates is adopted/replaced if the page adds its own,
// and removed again when the alias goes away; the page's title always comes
// back intact.
(() => {
  'use strict';

  if (window.top !== window) return;
  if (globalThis.__tabaliasContentLoaded) return;
  globalThis.__tabaliasContentLoaded = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const isGecko = typeof api.runtime?.getBrowserInfo === 'function';

  const MSG_GET = 'tabalias:get-my-alias';
  const MSG_APPLY = 'tabalias:apply-title';
  const MSG_REPORT = 'tabalias:report-native-title';
  const REPORT_DELAY = 120;

  let active = false; // an alias is currently in force
  let alias = null; // alias text
  let naturalTitle = null; // the page's own title, as last seen
  let lastWritten = null; // alias we last wrote (separates our writes from the page's)
  let lastRev = -1; // newest revision received from the service worker
  let observedTitle = null;
  let observedHead = null;
  let titleObserver = null;
  let headObserver = null;
  let headWaitObserver = null;
  let nativeReportTimer = null;
  let lastReportedNative = null;
  let placeholderTitle = null; // <title> we created for a page that had none

  // Let the service worker know the page's own title so the popup can still
  // show it (and search by it) while the tab is wearing an alias.
  function scheduleNativeReport() {
    if (!active || naturalTitle === null || naturalTitle === lastReportedNative) return;
    if (nativeReportTimer) clearTimeout(nativeReportTimer);
    nativeReportTimer = setTimeout(() => {
      nativeReportTimer = null;
      if (!active || naturalTitle === null || naturalTitle === lastReportedNative) return;
      lastReportedNative = naturalTitle;
      api.runtime.sendMessage({ type: MSG_REPORT, title: naturalTitle }).catch(() => {});
    }, REPORT_DELAY);
  }

  function cancelNativeReport() {
    if (nativeReportTimer) {
      clearTimeout(nativeReportTimer);
      nativeReportTimer = null;
    }
    lastReportedNative = null;
  }

  function htmlTitleElements() {
    const found = [];
    const titles = document.getElementsByTagName('title');
    for (let i = 0; i < titles.length; i += 1) {
      // Only HTML <title> counts for document.title; skip SVG <title> elements.
      if (titles[i].namespaceURI === 'http://www.w3.org/1999/xhtml') found.push(titles[i]);
    }
    return found;
  }

  function findTitleElement() {
    return htmlTitleElements()[0] || null;
  }

  function noteNaturalTitle(title) {
    if (naturalTitle === title) return;
    naturalTitle = title;
    // Once the page writes a real title into the placeholder element it is the
    // page's own title element, not ours to remove any more.
    if (placeholderTitle && title !== '') placeholderTitle = null;
    scheduleNativeReport();
  }

  function writeAlias() {
    if (!active || !alias) return;
    if (document.title !== alias) {
      document.title = alias;
      lastWritten = alias;
    } else {
      lastWritten = alias;
      if (naturalTitle === null) noteNaturalTitle(alias); // page's own title happens to match
    }
  }

  function enforce() {
    if (!active || !alias) return;
    const titleEl = findTitleElement();
    if (!titleEl) {
      if (document.readyState === 'loading') return; // let the parser add the real <title>
      if (naturalTitle === null) {
        naturalTitle = '';
        scheduleNativeReport();
      }
      writeAlias(); // parsing finished: safe to create the title element now
      if (naturalTitle === '' && !placeholderTitle) {
        const created = findTitleElement();
        if (created) placeholderTitle = created;
      }
      observeTitle();
      return;
    }
    const current = document.title;
    if (current === alias) {
      lastWritten = alias;
      if (naturalTitle === null) noteNaturalTitle(current);
      return;
    }
    if (current !== lastWritten) noteNaturalTitle(current);
    document.title = alias;
    lastWritten = alias;
  }

  function observeTitle() {
    const next = findTitleElement();
    if (next === observedTitle) return;
    if (titleObserver) {
      titleObserver.disconnect();
      titleObserver = null;
    }
    observedTitle = next;
    if (next) {
      titleObserver = new MutationObserver(enforce);
      titleObserver.observe(next, { childList: true, characterData: true, subtree: true });
    }
  }

  function onHeadMutation() {
    if (!active) return;
    if (placeholderTitle) {
      if (!placeholderTitle.isConnected) {
        placeholderTitle = null;
      } else {
        const other = htmlTitleElements().find((el) => el !== placeholderTitle);
        if (other) {
          // The page had no title when the alias was applied, so we created the
          // element. Now the page added its own <title>: drop our placeholder
          // so the page's title becomes document.title, then override it.
          if (titleObserver) {
            titleObserver.disconnect();
            titleObserver = null;
          }
          observedTitle = null;
          placeholderTitle.remove();
          placeholderTitle = null;
          observeTitle();
          enforce();
          return;
        }
      }
    }
    observeTitle();
    enforce();
  }

  function attachObservers() {
    if (!active) return;
    const head = document.head;
    if (!head) {
      if (!headWaitObserver) {
        headWaitObserver = new MutationObserver(() => {
          if (!active || !document.head) return;
          headWaitObserver.disconnect();
          headWaitObserver = null;
          attachObservers();
        });
        headWaitObserver.observe(document, { childList: true, subtree: true });
      }
      return;
    }
    if (headObserver && observedHead !== head) {
      headObserver.disconnect();
      headObserver = null;
    }
    if (!headObserver) {
      observedHead = head;
      headObserver = new MutationObserver(onHeadMutation);
      headObserver.observe(head, { childList: true });
    }
    observeTitle();
    enforce();
  }

  function stopEngine() {
    if (titleObserver) {
      titleObserver.disconnect();
      titleObserver = null;
    }
    if (headObserver) {
      headObserver.disconnect();
      headObserver = null;
    }
    if (headWaitObserver) {
      headWaitObserver.disconnect();
      headWaitObserver = null;
    }
    observedTitle = null;
    observedHead = null;
  }

  function setAlias(nextTitle) {
    if (!active) {
      active = true;
      alias = nextTitle;
      naturalTitle = null;
      lastWritten = null;
      cancelNativeReport();
      attachObservers();
      return;
    }
    alias = nextTitle;
    enforce();
  }

  function clearAlias() {
    if (!active) {
      alias = null;
      return;
    }
    active = false;
    alias = null;
    const restore = naturalTitle;
    const placeholder = placeholderTitle;
    lastWritten = null;
    cancelNativeReport();
    stopEngine();
    placeholderTitle = null;
    if (placeholder && placeholder.isConnected) {
      // The page never had a title of its own: remove the one we created.
      placeholder.remove();
    } else if (restore !== null && document.title !== restore) {
      if (restore !== '' || findTitleElement()) document.title = restore;
    }
    naturalTitle = null;
  }

  function applyState(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (typeof payload.rev === 'number' && Number.isFinite(payload.rev)) {
      if (payload.rev < lastRev) return;
      lastRev = payload.rev;
    }
    const title = typeof payload.title === 'string' && payload.title ? payload.title : null;
    if (title) setAlias(title);
    else clearAlias();
  }

  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== MSG_APPLY) return undefined;
    applyState(message);
    if (isGecko) return { ok: true };
    sendResponse({ ok: true });
    return undefined;
  });

  document.addEventListener('readystatechange', () => {
    if (active) enforce();
  });

  api.runtime.sendMessage({ type: MSG_GET }).then(applyState).catch(() => {});
})();
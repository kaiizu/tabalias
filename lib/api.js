// Cross-browser WebExtension handle: `browser` in Firefox-based browsers,
// `chrome` in Chromium-based browsers. Firefox's browser.* APIs return promises;
// Chromium's MV3 chrome.* APIs do too for everything used here.
export const api = globalThis.browser ?? globalThis.chrome;
export const IS_GECKO = typeof api?.runtime?.getBrowserInfo === 'function';

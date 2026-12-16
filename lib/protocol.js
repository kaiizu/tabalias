// Message names and storage keys shared by the service worker and the popup.
export const MSG = Object.freeze({
  GET_STATE: 'tabalias:get-state',
  RENAME_TAB: 'tabalias:rename-tab',
  GET_MY_ALIAS: 'tabalias:get-my-alias',
  APPLY_TITLE: 'tabalias:apply-title',
  REPORT_NATIVE: 'tabalias:report-native-title',
  ALIAS_CHANGED: 'tabalias:alias-changed',
});

export const STORAGE_KEY = 'tabalias:state';
export const RULES_KEY = 'tabalias:rules';
export const OPTIONS_SEED_KEY = 'tabalias:options-seed';
// Tabalias — advanced settings (automatic rename rules).

import { hostOf } from '../lib/core.js';
import { OPTIONS_SEED_KEY, RULES_KEY } from '../lib/protocol.js';
import { api } from '../lib/api.js';
import {
  RULE_LIMITS,
  compileRule,
  compileRulesConfig,
  evaluateCompiledRules,
  normalizeRulesConfig,
  renderAliasTemplate,
} from '../lib/rules.js';

const MATCH_TYPES = ['contains', 'equals', 'startsWith', 'endsWith', 'glob', 'regex'];
const TARGETS = ['url', 'host', 'title'];

const MATCH_LABEL_KEYS = {
  contains: 'matchContains',
  equals: 'matchEquals',
  startsWith: 'matchStartsWith',
  endsWith: 'matchEndsWith',
  glob: 'matchGlob',
  regex: 'matchRegex',
};
const TARGET_LABEL_KEYS = { url: 'targetUrl', host: 'targetHost', title: 'targetTitle' };
const TARGET_SHORT_KEYS = { url: 'targetUrlShort', host: 'targetHostShort', title: 'targetTitleShort' };
const PATTERN_HELP_KEYS = {
  contains: 'patternHelpContains',
  equals: 'patternHelpEquals',
  startsWith: 'patternHelpStartsWith',
  endsWith: 'patternHelpEndsWith',
  glob: 'patternHelpGlob',
  regex: 'patternHelpRegex',
};
const PATTERN_PLACEHOLDER_KEYS = {
  url: 'patternPlaceholderUrl',
  host: 'patternPlaceholderHost',
  title: 'patternPlaceholderTitle',
};

const EXAMPLE_DEFS = [
  { key: 'gmail', target: 'url', match: 'contains', pattern: 'mail.google.com', labelKey: 'exampleGmailLabel', aliasKey: 'exampleGmailAlias' },
  { key: 'docs', target: 'url', match: 'contains', pattern: 'docs.google.com', labelKey: 'exampleDocsLabel', aliasKey: 'exampleDocsAlias' },
  { key: 'youtube', target: 'url', match: 'contains', pattern: 'youtube.com', labelKey: 'exampleYoutubeLabel', aliasKey: 'exampleYoutubeAlias' },
  { key: 'github', target: 'url', match: 'contains', pattern: 'github.com', labelKey: 'exampleGithubLabel', aliasKey: 'exampleGithubAlias' },
];

const DEFAULT_TEST = { url: 'https://mail.google.com/mail/u/0/#inbox', title: 'Inbox (3) — Gmail' };
const TEST_STORAGE_KEY = 'tabalias:test-v1';

const els = {};
const ui = {
  config: { enabled: true, rules: [] },
  editing: null, // { mode: 'new' | 'edit', ruleId, draft }
  testUrl: DEFAULT_TEST.url,
  testTitle: DEFAULT_TEST.title,
  menuOpen: false,
  toastTimer: null,
  toastHideTimer: null,
  toastAction: null,
};
let ed = null; // references to the open editor controls

function t(key, substitutions) {
  return api.i18n.getMessage(key, substitutions) || key;
}

function el(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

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

function newRuleId() {
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// Static text
// ---------------------------------------------------------------------------

function applyStaticText() {
  document.documentElement.lang = api.i18n.getUILanguage() || 'es';
  document.title = t('optionsPageTitle');

  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  for (const node of document.querySelectorAll('[data-i18n-aria-label]')) node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel));
  for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

async function loadConfig() {
  try {
    const stored = await api.storage.local.get(RULES_KEY);
    return normalizeRulesConfig(stored?.[RULES_KEY]);
  } catch {
    return normalizeRulesConfig(null);
  }
}

async function persistConfig(config) {
  try {
    await api.storage.local.set({ [RULES_KEY]: config });
    return true;
  } catch {
    return false;
  }
}

async function loadTestValues() {
  try {
    const stored = await api.storage.session.get(OPTIONS_SEED_KEY);
    const seed = stored?.[OPTIONS_SEED_KEY];
    await api.storage.session.remove(OPTIONS_SEED_KEY);
    if (seed && typeof seed === 'object' && (typeof seed.url === 'string' || typeof seed.title === 'string')) {
      return { url: typeof seed.url === 'string' ? seed.url : '', title: typeof seed.title === 'string' ? seed.title : '' };
    }
  } catch {
    // No seed available.
  }
  try {
    const raw = localStorage.getItem(TEST_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.url === 'string' && typeof parsed.title === 'string') return parsed;
    }
  } catch {
    // Ignore unreadable local test values.
  }
  return { ...DEFAULT_TEST };
}

function saveTestValues() {
  try {
    localStorage.setItem(TEST_STORAGE_KEY, JSON.stringify({ url: ui.testUrl, title: ui.testTitle }));
  } catch {
    // Not critical.
  }
}

function testSubject() {
  return { url: ui.testUrl, host: hostOf(ui.testUrl), title: ui.testTitle };
}

// ---------------------------------------------------------------------------
// Commit helper
// ---------------------------------------------------------------------------

async function commitConfig(nextConfig, { undoable = false, toastMessage = '', focus = null } = {}) {
  const previous = ui.config;
  const normalized = normalizeRulesConfig(nextConfig);
  ui.config = normalized;
  renderAll();
  if (focus) focusRuleAction(focus.ruleId, focus.action);

  const ok = await persistConfig(normalized);
  if (!ok) {
    ui.config = previous;
    renderAll();
    showToast(t('errorSaveFailed'));
    return false;
  }
  if (toastMessage) {
    if (undoable) {
      showToast(toastMessage, {
        actionLabel: t('toastUndo'),
        onAction: () => {
          teardownEditor();
          void commitConfig(previous);
        },
      });
    } else {
      showToast(toastMessage);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Rendering: master, rules, test panel
// ---------------------------------------------------------------------------

function renderAll() {
  renderMaster();
  renderRules();
  renderTestResult();
  renderMenuAvailability();
  updateEditorPreview();
}

function renderMaster() {
  els.masterToggle.setAttribute('aria-checked', String(ui.config.enabled));
  els.masterCard.classList.toggle('is-off', !ui.config.enabled);
  els.pausedBanner.hidden = ui.config.enabled;
}

function renderRules() {
  const focused = captureRuleFocus();
  const rules = ui.config.rules;
  const hasEditor = ui.editing !== null;
  const editingId = ui.editing?.mode === 'edit' ? ui.editing.ruleId : null;

  const count = rules.length;
  els.ruleCount.textContent = t(count === 1 ? 'ruleCountOne' : 'ruleCountMany', [String(count)]);
  els.ruleCount.dataset.empty = count === 0 ? 'true' : 'false';
  els.newRuleBtn.disabled = hasEditor || count >= RULE_LIMITS.MAX_RULES;
  els.emptyNewBtn.disabled = count >= RULE_LIMITS.MAX_RULES;

  els.ruleList.replaceChildren();
  rules.forEach((rule, index) => {
    els.ruleList.append(buildRuleCard(rule, index, { hasEditor, editingId }));
  });

  const showEmpty = count === 0 && !hasEditor;
  els.rulesEmpty.hidden = !showEmpty;
  els.ruleList.hidden = count === 0;

  if (focused) {
    const button = ruleButton(focused.ruleId, focused.action);
    if (button && !button.disabled) button.focus({ preventScroll: true });
  }
}

function renderMenuAvailability() {
  const hasEditor = ui.editing !== null;
  els.exportBtn.disabled = false;
  els.importBtn.disabled = hasEditor;
  els.deleteAllBtn.disabled = hasEditor || ui.config.rules.length === 0;
}

function captureRuleFocus() {
  const active = document.activeElement;
  if (!active || !els.ruleList.contains(active)) return null;
  const row = active.closest('.rule-card');
  if (!row || !row.dataset.ruleId || !active.dataset.action) return null;
  return { ruleId: row.dataset.ruleId, action: active.dataset.action };
}

function ruleButton(ruleId, action) {
  const rows = els.ruleList.querySelectorAll('.rule-card');
  for (const row of rows) {
    if (row.dataset.ruleId === String(ruleId)) return row.querySelector(`[data-action="${action}"]`);
  }
  return null;
}

function focusRuleAction(ruleId, action) {
  if (!ruleId) return;
  const fallbacks = [action, action === 'up' ? 'down' : action === 'down' ? 'up' : null, 'toggle', 'edit'].filter(Boolean);
  for (const candidate of fallbacks) {
    const button = ruleButton(ruleId, candidate);
    if (button && !button.disabled) {
      button.focus({ preventScroll: true });
      return;
    }
  }
}

function buildRuleCard(rule, index, { hasEditor, editingId }) {
  const n = index + 1;
  const isBeingEdited = editingId === rule.id;
  const li = el('li', 'rule-card');
  li.dataset.ruleId = rule.id;
  li.classList.toggle('is-disabled', !rule.enabled);
  li.classList.toggle('is-editing', isBeingEdited);

  const order = el('div', 'rule-order', String(n));
  order.setAttribute('aria-hidden', 'true');

  const toggle = el('button', 'switch');
  toggle.type = 'button';
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(Boolean(rule.enabled)));
  toggle.setAttribute('aria-label', t('ruleToggleLabel', [String(n)]));
  toggle.dataset.action = 'toggle';
  toggle.disabled = isBeingEdited;
  toggle.append(el('span', 'switch-thumb'));
  toggle.addEventListener('click', () => toggleRule(rule.id));

  const body = el('div', 'rule-body');
  const meta = el('div', 'rule-meta');
  meta.append(el('span', 'chip chip-target', t(TARGET_SHORT_KEYS[rule.target] || 'targetUrlShort')));
  meta.append(el('span', 'chip', t(MATCH_LABEL_KEYS[rule.match] || 'matchContains')));
  if (rule.caseSensitive) {
    const caseChip = el('span', 'chip', 'Aa');
    caseChip.title = t('ruleCaseBadge');
    meta.append(caseChip);
  }
  if (!rule.enabled) meta.append(el('span', 'chip chip-paused', t('rulePaused')));

  const expression = el('div', 'rule-expression');
  const pattern = el('code', 'rule-pattern', rule.pattern);
  pattern.title = rule.pattern;
  const arrow = el('span', 'rule-arrow', '→');
  arrow.setAttribute('aria-hidden', 'true');
  const alias = el('span', 'rule-alias', rule.alias);
  expression.append(pattern, arrow, alias);
  body.append(meta, expression);

  const actions = el('div', 'rule-actions');

  const up = el('button', 'icon-btn');
  up.type = 'button';
  up.dataset.action = 'up';
  up.setAttribute('aria-label', t('ruleMoveUp', [String(n)]));
  up.title = t('ruleMoveUp', [String(n)]);
  up.disabled = index === 0 || isBeingEdited;
  up.append(svgIcon('arrow-up'));
  up.addEventListener('click', () => moveRule(rule.id, -1));

  const down = el('button', 'icon-btn');
  down.type = 'button';
  down.dataset.action = 'down';
  down.setAttribute('aria-label', t('ruleMoveDown', [String(n)]));
  down.title = t('ruleMoveDown', [String(n)]);
  down.disabled = index === ruleCountMinusOne() || isBeingEdited;
  down.append(svgIcon('arrow-down'));
  down.addEventListener('click', () => moveRule(rule.id, 1));

  const edit = el('button', 'icon-btn action-edit');
  edit.type = 'button';
  edit.dataset.action = 'edit';
  edit.setAttribute('aria-label', t('ruleEdit', [String(n)]));
  edit.title = t('ruleEdit', [String(n)]);
  edit.disabled = hasEditor;
  edit.append(svgIcon('pencil'));
  edit.addEventListener('click', () => openEditRule(rule.id));

  const remove = el('button', 'icon-btn action-delete');
  remove.type = 'button';
  remove.dataset.action = 'delete';
  remove.setAttribute('aria-label', t('ruleDelete', [String(n)]));
  remove.title = t('ruleDelete', [String(n)]);
  remove.disabled = isBeingEdited;
  remove.append(svgIcon('trash'));
  remove.addEventListener('click', () => deleteRule(rule.id));

  actions.append(up, down, edit, remove);
  li.append(order, toggle, body, actions);
  return li;
}

function ruleCountMinusOne() {
  return ui.config.rules.length - 1;
}

// ---------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------

function renderExamples() {
  els.exampleGrid.replaceChildren();
  for (const def of EXAMPLE_DEFS) {
    const button = el('button', 'example-btn');
    button.type = 'button';
    button.dataset.example = def.key;
    const label = el('span', 'example-label', t(def.labelKey));
    const code = el('span', 'example-code');
    code.append(el('span', '', def.pattern), el('span', 'arrow', '→'), el('span', '', t(def.aliasKey)));
    button.append(label, code);
    button.addEventListener('click', () => addExample(def));
    els.exampleGrid.append(button);
  }
}

function addExample(def) {
  if (ui.editing) return;
  if (ui.config.rules.length >= RULE_LIMITS.MAX_RULES) {
    showToast(t('errorTooManyRules'));
    return;
  }
  const rule = {
    id: newRuleId(),
    enabled: true,
    match: def.match,
    target: def.target,
    pattern: def.pattern,
    alias: t(def.aliasKey),
    caseSensitive: false,
  };
  void commitConfig({ ...ui.config, rules: [...ui.config.rules, rule] }, {
    toastMessage: t('toastExampleAdded'),
    undoable: true,
  });
}

// ---------------------------------------------------------------------------
// Rule actions
// ---------------------------------------------------------------------------

function toggleRule(ruleId) {
  const next = {
    ...ui.config,
    rules: ui.config.rules.map((rule) => (rule.id === ruleId ? { ...rule, enabled: !rule.enabled } : rule)),
  };
  void commitConfig(next, { focus: { ruleId, action: 'toggle' } });
}

function moveRule(ruleId, delta) {
  const rules = ui.config.rules.slice();
  const index = rules.findIndex((rule) => rule.id === ruleId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= rules.length) return;
  [rules[index], rules[target]] = [rules[target], rules[index]];
  void commitConfig({ ...ui.config, rules }, { focus: { ruleId, action: delta < 0 ? 'up' : 'down' } });
}

function deleteRule(ruleId) {
  const rules = ui.config.rules;
  if (!rules.some((rule) => rule.id === ruleId)) return;
  void commitConfig({ ...ui.config, rules: rules.filter((rule) => rule.id !== ruleId) }, {
    toastMessage: t('toastRuleDeleted'),
    undoable: true,
  });
}

function deleteAllRules() {
  if (ui.editing || ui.config.rules.length === 0) return;
  closeMenu();
  void commitConfig({ ...ui.config, rules: [] }, {
    toastMessage: t('toastAllDeleted'),
    undoable: true,
  });
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

function createSelect(id, entries, value) {
  const wrap = el('div', 'select-wrap');
  const select = document.createElement('select');
  select.id = id;
  for (const [optionValue, labelKey] of entries) {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = t(labelKey);
    select.append(option);
  }
  select.value = value;
  wrap.append(select, svgIcon('chevron', 'select-chevron'));
  return { wrap, select };
}

function openNewRule() {
  if (ui.editing) return;
  if (ui.config.rules.length >= RULE_LIMITS.MAX_RULES) {
    showToast(t('errorTooManyRules'));
    return;
  }
  ui.editing = {
    mode: 'new',
    ruleId: null,
    draft: { id: null, enabled: true, match: 'contains', target: 'url', pattern: '', alias: '', caseSensitive: false },
  };
  renderEditor();
  renderRules();
  renderMenuAvailability();
  els.editorHost.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function openEditRule(ruleId) {
  if (ui.editing) return;
  const rule = ui.config.rules.find((item) => item.id === ruleId);
  if (!rule) return;
  ui.editing = { mode: 'edit', ruleId, draft: { ...rule } };
  renderEditor();
  renderRules();
  renderMenuAvailability();
  els.editorHost.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function teardownEditor() {
  ui.editing = null;
  ed = null;
  els.editorHost.replaceChildren();
}

function cancelEditor({ focusNew = false } = {}) {
  if (!ui.editing) return;
  teardownEditor();
  renderRules();
  renderMenuAvailability();
  if (focusNew) els.newRuleBtn.focus({ preventScroll: true });
}

function renderEditor() {
  const editing = ui.editing;
  if (!editing) {
    teardownEditor();
    return;
  }
  const draft = editing.draft;

  const root = el('div', 'rule-editor');
  root.setAttribute('role', 'form');
  root.setAttribute('aria-labelledby', 'editorTitle');

  const head = el('div', 'editor-head');
  const title = el('h3', '', t(editing.mode === 'edit' ? 'editorEditTitle' : 'editorNewTitle'));
  title.id = 'editorTitle';
  const close = el('button', 'icon-btn');
  close.type = 'button';
  close.id = 'editorClose';
  close.setAttribute('aria-label', t('editorClose'));
  close.title = t('editorClose');
  close.append(svgIcon('x'));
  close.addEventListener('click', () => cancelEditor({ focusNew: true }));
  head.append(title, close);

  const form = el('form');
  form.id = 'ruleForm';
  form.noValidate = true;

  const grid = el('div', 'editor-grid two');

  const targetField = el('div', 'field');
  const targetLabel = el('label', '', t('fieldTarget'));
  targetLabel.htmlFor = 'ruleTarget';
  const targetSelect = createSelect('ruleTarget', TARGETS.map((value) => [value, TARGET_LABEL_KEYS[value]]), draft.target);
  targetField.append(targetLabel, targetSelect.wrap);

  const matchField = el('div', 'field');
  const matchLabel = el('label', '', t('fieldMatch'));
  matchLabel.htmlFor = 'ruleMatch';
  const matchSelect = createSelect('ruleMatch', MATCH_TYPES.map((value) => [value, MATCH_LABEL_KEYS[value]]), draft.match);
  matchField.append(matchLabel, matchSelect.wrap);

  grid.append(targetField, matchField);

  const patternField = el('div', 'field');
  const patternLabel = el('label', '', t('fieldPattern'));
  patternLabel.htmlFor = 'rulePattern';
  const pattern = document.createElement('input');
  pattern.type = 'text';
  pattern.id = 'rulePattern';
  pattern.className = 'mono-input';
  pattern.autocomplete = 'off';
  pattern.autocapitalize = 'off';
  pattern.spellcheck = false;
  pattern.maxLength = RULE_LIMITS.PATTERN_MAX;
  pattern.value = draft.pattern;
  const patternHelp = el('p', 'field-help');
  patternHelp.id = 'patternHelp';
  patternField.append(patternLabel, pattern, patternHelp);

  const aliasField = el('div', 'field');
  const aliasLabel = el('label', '', t('fieldAlias'));
  aliasLabel.htmlFor = 'ruleAlias';
  const alias = document.createElement('input');
  alias.type = 'text';
  alias.id = 'ruleAlias';
  alias.autocomplete = 'off';
  alias.autocapitalize = 'off';
  alias.spellcheck = false;
  alias.maxLength = RULE_LIMITS.TEMPLATE_MAX;
  alias.placeholder = t('aliasPlaceholder');
  alias.value = draft.alias;
  const aliasHelp = el('p', 'field-help', t('aliasHelp'));
  aliasField.append(aliasLabel, alias, aliasHelp);

  const checkRow = el('label', 'check-row');
  const checkInput = document.createElement('input');
  checkInput.type = 'checkbox';
  checkInput.id = 'ruleCase';
  checkInput.checked = draft.caseSensitive === true;
  checkRow.append(checkInput, el('span', 'check-box'), el('span', '', t('fieldCase')));

  const preview = el('div', 'editor-preview');
  preview.id = 'editorPreview';
  const previewContent = el('div', 'preview-content');
  previewContent.id = 'editorPreviewContent';
  preview.append(el('span', 'preview-label', t('editorPreviewLabel')), previewContent);

  const error = el('p', 'form-error');
  error.id = 'editorError';
  error.setAttribute('role', 'alert');
  error.hidden = true;

  const actions = el('div', 'editor-actions');
  const cancel = el('button', 'btn btn-ghost', t('editorCancel'));
  cancel.type = 'button';
  cancel.id = 'editorCancel';
  cancel.addEventListener('click', () => cancelEditor({ focusNew: true }));
  const save = el('button', 'btn btn-primary', t(editing.mode === 'edit' ? 'editorSaveEdit' : 'editorSave'));
  save.type = 'submit';
  save.id = 'editorSave';
  actions.append(cancel, save);

  form.append(grid, patternField, aliasField, checkRow, preview, error, actions);
  root.append(head, form);
  els.editorHost.replaceChildren(root);

  ed = {
    root,
    form,
    target: targetSelect.select,
    match: matchSelect.select,
    pattern,
    alias,
    check: checkInput,
    patternHelp,
    previewContent,
    error,
    save,
  };

  const clearError = () => {
    error.hidden = true;
    error.textContent = '';
    pattern.removeAttribute('aria-invalid');
    alias.removeAttribute('aria-invalid');
  };

  const onTextInput = () => {
    draft.pattern = pattern.value;
    draft.alias = alias.value;
    clearError();
    updateEditorPreview();
  };
  pattern.addEventListener('input', onTextInput);
  alias.addEventListener('input', onTextInput);
  targetSelect.select.addEventListener('change', () => {
    draft.target = targetSelect.select.value;
    clearError();
    updateEditorDynamic();
  });
  matchSelect.select.addEventListener('change', () => {
    draft.match = matchSelect.select.value;
    clearError();
    updateEditorDynamic();
  });
  checkInput.addEventListener('change', () => {
    draft.caseSensitive = checkInput.checked;
    clearError();
    updateEditorPreview();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveEditor();
  });

  updateEditorDynamic();
  pattern.focus({ preventScroll: true });
}

function updateEditorDynamic() {
  if (!ui.editing || !ed) return;
  const draft = ui.editing.draft;
  ed.patternHelp.textContent = t(PATTERN_HELP_KEYS[draft.match] || 'patternHelpContains');
  ed.pattern.placeholder = t(PATTERN_PLACEHOLDER_KEYS[draft.target] || 'patternPlaceholderUrl');
  updateEditorPreview();
}

function setPreviewText(text, { error = false } = {}) {
  if (!ed) return;
  const content = ed.previewContent;
  content.classList.toggle('is-error', error);
  content.replaceChildren(el('span', 'preview-text', text));
}

function updateEditorPreview() {
  if (!ui.editing || !ed) return;
  const draft = ui.editing.draft;
  if (draft.pattern.trim() === '' || draft.alias.trim() === '') {
    setPreviewText(t('editorPreviewIncomplete'));
    return;
  }
  const compiled = compileRule(draft);
  if (!compiled.ok) {
    if (compiled.code === 'regex-invalid') setPreviewText(t('errorRegexInvalid', [compiled.message]), { error: true });
    else setPreviewText(t('editorPreviewIncomplete'));
    return;
  }
  const subject = testSubject();
  const value = compiled.rule.target === 'url' ? subject.url : compiled.rule.target === 'host' ? subject.host : subject.title;
  const captures = typeof value === 'string' ? compiled.test(value) : null;
  if (!captures) {
    setPreviewText(t('editorPreviewNoMatch'));
    return;
  }
  const alias = renderAliasTemplate(compiled.rule.alias, captures, subject);
  if (!alias) {
    setPreviewText(t('editorPreviewEmptyResult'));
    return;
  }
  ed.previewContent.classList.remove('is-error');
  ed.previewContent.replaceChildren(el('span', 'preview-text', t('editorPreviewResult')), el('span', 'preview-alias', alias));
}

function editorFail(errorKey, field, substitutions) {
  if (!ed) return;
  ed.error.textContent = t(errorKey, substitutions);
  ed.error.hidden = false;
  if (field) {
    ed[field].setAttribute('aria-invalid', 'true');
    ed[field].focus();
  }
}

async function saveEditor() {
  if (!ui.editing || !ed) return;
  const editing = ui.editing;
  const draft = editing.draft;
  draft.target = ed.target.value;
  draft.match = ed.match.value;
  draft.pattern = ed.pattern.value;
  draft.alias = ed.alias.value;
  draft.caseSensitive = ed.check.checked;

  const compiled = compileRule(draft);
  if (!compiled.ok) {
    if (compiled.code === 'pattern-required') return editorFail('errorPatternRequired', 'pattern');
    if (compiled.code === 'pattern-too-long') return editorFail('errorPatternTooLong', 'pattern');
    if (compiled.code === 'alias-required') return editorFail('errorAliasRequired', 'alias');
    if (compiled.code === 'alias-too-long') return editorFail('errorAliasTooLong', 'alias');
    if (compiled.code === 'regex-invalid') return editorFail('errorRegexInvalid', 'pattern', [compiled.message || '']);
    return editorFail('errorSaveFailed', null);
  }

  const existing = editing.mode === 'edit' ? ui.config.rules.find((rule) => rule.id === editing.ruleId) : null;
  if (editing.mode === 'edit' && !existing) {
    cancelEditor({ focusNew: true });
    return;
  }
  if (editing.mode === 'new' && ui.config.rules.length >= RULE_LIMITS.MAX_RULES) {
    editorFail('errorTooManyRules', null);
    return;
  }

  const rule = {
    id: existing ? existing.id : newRuleId(),
    enabled: existing ? existing.enabled !== false : true,
    match: compiled.rule.match,
    target: compiled.rule.target,
    pattern: compiled.rule.pattern,
    alias: compiled.rule.alias,
    caseSensitive: compiled.rule.caseSensitive,
  };

  const rules = existing
    ? ui.config.rules.map((item) => (item.id === rule.id ? rule : item))
    : [...ui.config.rules, rule];

  teardownEditor();
  await commitConfig({ ...ui.config, rules }, { focus: { ruleId: rule.id, action: 'edit' } });
}

// ---------------------------------------------------------------------------
// Test panel
// ---------------------------------------------------------------------------

function renderTestResult() {
  const container = els.testResult;
  container.replaceChildren();
  container.dataset.state = 'idle';

  const label = el('div', 'test-result-label', t('testResultLabel'));

  if (!ui.config.enabled) {
    container.dataset.state = 'off';
    container.append(label, el('p', 'test-result-text', t('testDisabled')));
    return;
  }

  const enabledCount = ui.config.rules.filter((rule) => rule.enabled).length;
  if (enabledCount === 0) {
    container.append(label, el('p', 'test-result-text', t('testNoRules')));
    return;
  }

  const compiled = compileRulesConfig(ui.config).compiled;
  const result = evaluateCompiledRules(compiled, testSubject());
  if (!result) {
    container.dataset.state = 'nomatch';
    container.append(label, el('p', 'test-result-text', t('testNoMatch')));
    return;
  }

  container.dataset.state = 'match';
  const index = ui.config.rules.findIndex((rule) => rule.id === result.rule.id);
  const alias = el('div', 'test-result-alias', result.alias);
  const meta = el('div', 'test-result-meta');
  meta.append(el('span', '', t('testMatchedRule', [String(index + 1)])));
  const code = el('code', '', result.rule.pattern);
  code.title = result.rule.pattern;
  meta.append(code);
  container.append(el('div', 'test-result-label', t('testResultAlias')), alias, meta);
}

// ---------------------------------------------------------------------------
// Overflow menu, export/import
// ---------------------------------------------------------------------------

function openMenu() {
  ui.menuOpen = true;
  els.actionsMenu.hidden = false;
  els.menuBtn.setAttribute('aria-expanded', 'true');
  const first = els.actionsMenu.querySelector('.menu-item:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
}

function closeMenu({ focusButton = false } = {}) {
  if (!ui.menuOpen) return;
  ui.menuOpen = false;
  els.actionsMenu.hidden = true;
  els.menuBtn.setAttribute('aria-expanded', 'false');
  if (focusButton) els.menuBtn.focus({ preventScroll: true });
}

function exportRules() {
  closeMenu();
  const payload = {
    app: 'Tabalias',
    version: 1,
    enabled: ui.config.enabled,
    rules: ui.config.rules.map((rule) => ({
      id: rule.id,
      enabled: rule.enabled,
      target: rule.target,
      match: rule.match,
      pattern: rule.pattern,
      alias: rule.alias,
      caseSensitive: rule.caseSensitive,
    })),
  };
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = t('exportFileName');
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast(t('toastExported'));
}

async function importRulesFromFile(file) {
  try {
    const text = await file.text();
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      showToast(t('toastImportError'));
      return;
    }
    let candidate;
    if (Array.isArray(raw)) candidate = { rules: raw };
    else if (raw && typeof raw === 'object' && Array.isArray(raw.rules)) candidate = { rules: raw.rules };
    else {
      showToast(t('toastImportError'));
      return;
    }
    const normalized = normalizeRulesConfig({ enabled: ui.config.enabled, rules: candidate.rules });
    if (normalized.rules.length === 0) {
      showToast(t('toastImportError'));
      return;
    }
    teardownEditor();
    await commitConfig(normalized, {
      toastMessage: t('toastImported', [String(normalized.rules.length)]),
      undoable: true,
    });
  } catch {
    showToast(t('toastReadError'));
  }
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

function hideToast() {
  clearTimeout(ui.toastTimer);
  clearTimeout(ui.toastHideTimer);
  els.toast.classList.remove('is-visible');
  ui.toastHideTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 220);
}

function showToast(message, { actionLabel = '', onAction = null, duration = null } = {}) {
  clearTimeout(ui.toastTimer);
  clearTimeout(ui.toastHideTimer);
  const total = duration ?? (actionLabel && onAction ? 6500 : 3200);
  els.toastMsg.textContent = message;
  ui.toastAction = onAction;
  if (actionLabel && onAction) {
    els.toastAction.hidden = false;
    els.toastAction.textContent = actionLabel;
  } else {
    els.toastAction.hidden = true;
    els.toastAction.textContent = '';
    ui.toastAction = null;
  }
  els.toastTimer.style.setProperty('--toast-duration', `${total}ms`);
  els.toast.hidden = false;
  els.toast.classList.remove('is-visible');
  void els.toast.offsetWidth;
  els.toast.classList.add('is-visible');
  ui.toastTimer = setTimeout(hideToast, total);
}

// ---------------------------------------------------------------------------
// Events & init
// ---------------------------------------------------------------------------

function handleStorageChange(changes, areaName) {
  if (areaName !== 'local' || !Object.prototype.hasOwnProperty.call(changes, RULES_KEY)) return;
  const incoming = normalizeRulesConfig(changes[RULES_KEY].newValue);
  if (JSON.stringify(incoming) === JSON.stringify(ui.config)) return;
  ui.config = incoming;
  if (ui.editing && ui.editing.mode === 'edit' && !ui.config.rules.some((rule) => rule.id === ui.editing.ruleId)) {
    teardownEditor();
  }
  renderAll();
}

function bindEvents() {
  els.masterToggle.addEventListener('click', () => {
    void commitConfig({ ...ui.config, enabled: !ui.config.enabled });
  });

  els.newRuleBtn.addEventListener('click', openNewRule);
  els.emptyNewBtn.addEventListener('click', openNewRule);

  els.menuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (ui.menuOpen) closeMenu();
    else openMenu();
  });
  els.exportBtn.addEventListener('click', exportRules);
  els.importBtn.addEventListener('click', () => {
    closeMenu();
    els.importFile.value = '';
    els.importFile.click();
  });
  els.deleteAllBtn.addEventListener('click', deleteAllRules);
  els.importFile.addEventListener('change', () => {
    const file = els.importFile.files?.[0];
    if (file) void importRulesFromFile(file);
  });

  els.toastAction.addEventListener('click', () => {
    const action = ui.toastAction;
    hideToast();
    if (action) action();
  });

  els.editorHost.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !ui.editing) return;
    event.preventDefault();
    event.stopPropagation();
    cancelEditor({ focusNew: true });
  });

  const updateTest = () => {
    ui.testUrl = els.testUrl.value;
    ui.testTitle = els.testTitleInput.value;
    saveTestValues();
    renderTestResult();
    updateEditorPreview();
  };
  els.testUrl.addEventListener('input', updateTest);
  els.testTitleInput.addEventListener('input', updateTest);

  document.addEventListener('pointerdown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (ui.menuOpen && !(target && target.closest('.menu-wrap'))) closeMenu();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && ui.menuOpen) {
      event.preventDefault();
      closeMenu({ focusButton: true });
    }
  });

  api.storage.onChanged.addListener(handleStorageChange);
}

function cacheElements() {
  for (const id of [
    'masterCard',
    'masterToggle',
    'ruleCount',
    'newRuleBtn',
    'menuBtn',
    'actionsMenu',
    'exportBtn',
    'importBtn',
    'deleteAllBtn',
    'pausedBanner',
    'editorHost',
    'ruleList',
    'rulesEmpty',
    'emptyNewBtn',
    'exampleGrid',
    'testUrl',
    'testTitleInput',
    'testResult',
    'importFile',
    'toast',
    'toastMsg',
    'toastAction',
    'toastTimer',
  ]) {
    els[id] = document.getElementById(id);
  }
}

async function init() {
  cacheElements();
  applyStaticText();
  bindEvents();
  renderExamples();
  ui.config = await loadConfig();
  const test = await loadTestValues();
  ui.testUrl = test.url;
  ui.testTitle = test.title;
  els.testUrl.value = test.url;
  els.testTitleInput.value = test.title;
  renderAll();
}

init();
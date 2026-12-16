// Rule engine for Tabalias: compile user rules, match URLs/domains/titles and
// render alias templates. Pure functions shared by the service worker, the
// options page and the unit tests.

import { ALIAS_MAX_LENGTH, normalizeAlias } from './core.js';

export const RULE_LIMITS = Object.freeze({
  PATTERN_MAX: 500,
  TEMPLATE_MAX: 160,
  MAX_RULES: 200,
});

export const MATCH_TYPES = Object.freeze(['contains', 'equals', 'startsWith', 'endsWith', 'glob', 'regex']);
export const MATCH_TARGETS = Object.freeze(['url', 'host', 'title']);

/**
 * Normalize a stored/draft rules document into { enabled, rules }.
 * Invalid or empty rules are dropped; valid fields are kept as typed.
 */
export function normalizeRulesConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const enabled = source.enabled !== false;
  const list = Array.isArray(source.rules) ? source.rules : [];
  const rules = [];
  const seenIds = new Set();
  for (let index = 0; index < list.length && rules.length < RULE_LIMITS.MAX_RULES; index += 1) {
    const rule = normalizeRule(list[index], rules.length, seenIds);
    if (!rule) continue;
    // A stored rule with a broken regular expression could never match; drop
    // it here so import, storage and the options page all agree on what exists.
    if (rule.match === 'regex') {
      let valid = true;
      try {
        new RegExp(rule.pattern, rule.caseSensitive ? '' : 'i');
      } catch {
        valid = false;
      }
      if (!valid) continue;
    }
    seenIds.add(rule.id);
    rules.push(rule);
  }
  return { enabled, rules };
}

function normalizeRule(raw, index, seenIds) {
  if (!raw || typeof raw !== 'object') return null;
  const pattern = typeof raw.pattern === 'string' ? raw.pattern : '';
  if (pattern.trim() === '' || pattern.length > RULE_LIMITS.PATTERN_MAX) return null;
  const alias = typeof raw.alias === 'string' ? raw.alias.trim() : '';
  if (alias === '' || Array.from(alias).length > RULE_LIMITS.TEMPLATE_MAX) return null;

  let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  if (!id) {
    let n = index + 1;
    while (seenIds.has(`rule-${n}`)) n += 1;
    id = `rule-${n}`;
  }
  if (seenIds.has(id)) {
    let n = 2;
    while (seenIds.has(`${id}-${n}`)) n += 1;
    id = `${id}-${n}`;
  }

  return {
    id,
    enabled: raw.enabled !== false,
    match: MATCH_TYPES.includes(raw.match) ? raw.match : 'contains',
    target: MATCH_TARGETS.includes(raw.target) ? raw.target : 'url',
    pattern,
    alias,
    caseSensitive: raw.caseSensitive === true,
  };
}

export function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turn a wildcard pattern into an anchored regular expression source.
 * `*` matches any run of characters, `?` matches one character, and both
 * become capture groups. `\*`, `\?` and `\\` are literal escapes.
 */
export function globToRegExp(pattern) {
  let source = '^';
  let captures = 0;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length && '*?\\'.includes(pattern[i + 1])) {
      source += escapeRegExp(pattern[i + 1]);
      i += 1;
    } else if (ch === '*') {
      source += '([\\s\\S]*)';
      captures += 1;
    } else if (ch === '?') {
      source += '([\\s\\S])';
      captures += 1;
    } else {
      source += escapeRegExp(ch);
    }
  }
  source += '$';
  return { source, captures };
}

/**
 * Compile a rule for matching. Returns:
 *   { ok: true, rule, test(value) -> string[] | null }   (match array, [0] = whole match)
 *   { ok: false, code, message? }
 */
export function compileRule(input) {
  const rule = input && typeof input === 'object' ? input : {};
  const pattern = typeof rule.pattern === 'string' ? rule.pattern : '';
  const alias = typeof rule.alias === 'string' ? rule.alias.trim() : '';
  if (pattern.trim() === '') return { ok: false, code: 'pattern-required' };
  if (pattern.length > RULE_LIMITS.PATTERN_MAX) return { ok: false, code: 'pattern-too-long' };
  if (alias === '') return { ok: false, code: 'alias-required' };
  if (Array.from(alias).length > RULE_LIMITS.TEMPLATE_MAX) return { ok: false, code: 'alias-too-long' };

  const match = MATCH_TYPES.includes(rule.match) ? rule.match : 'contains';
  const target = MATCH_TARGETS.includes(rule.target) ? rule.target : 'url';
  const caseSensitive = rule.caseSensitive === true;
  const normalized = {
    id: typeof rule.id === 'string' && rule.id ? rule.id : 'rule',
    enabled: rule.enabled !== false,
    match,
    target,
    pattern,
    alias,
    caseSensitive,
  };

  if (match === 'glob' || match === 'regex') {
    let regex;
    try {
      const source = match === 'glob' ? globToRegExp(pattern).source : pattern;
      regex = new RegExp(source, caseSensitive ? '' : 'i');
    } catch (error) {
      return { ok: false, code: 'regex-invalid', message: String(error?.message || error) };
    }
    return {
      ok: true,
      rule: normalized,
      test(value) {
        const found = regex.exec(value);
        return found ? Array.from(found) : null;
      },
    };
  }

  const needle = caseSensitive ? pattern : pattern.toLowerCase();
  if (match === 'equals') {
    return {
      ok: true,
      rule: normalized,
      test(value) {
        const haystack = caseSensitive ? value : value.toLowerCase();
        return haystack === needle ? [value] : null;
      },
    };
  }
  if (match === 'contains') {
    return {
      ok: true,
      rule: normalized,
      test(value) {
        const haystack = caseSensitive ? value : value.toLowerCase();
        const at = haystack.indexOf(needle);
        return at >= 0 ? [value.slice(at, at + needle.length)] : null;
      },
    };
  }
  if (match === 'startsWith') {
    return {
      ok: true,
      rule: normalized,
      test(value) {
        const haystack = caseSensitive ? value : value.toLowerCase();
        return haystack.startsWith(needle) ? [value.slice(0, needle.length)] : null;
      },
    };
  }
  if (match === 'endsWith') {
    return {
      ok: true,
      rule: normalized,
      test(value) {
        const haystack = caseSensitive ? value : value.toLowerCase();
        return haystack.endsWith(needle) ? [value.slice(value.length - needle.length)] : null;
      },
    };
  }
  return { ok: false, code: 'match-invalid' };
}

/** Normalize a stored rules document and compile its valid rules. */
export function compileRulesConfig(raw) {
  const config = normalizeRulesConfig(raw);
  const compiled = config.rules.map((rule) => compileRule(rule)).filter((entry) => entry.ok);
  return { enabled: config.enabled, rules: config.rules, compiled };
}

export function templateUsesTitle(template) {
  return /\{\s*title\s*\}/i.test(String(template ?? ''));
}

/**
 * Fill an alias template.
 *   $0       whole match (for simple types: the matched substring)
 *   $1..$9   wildcard captures (glob) or regex groups
 *   $$       literal dollar
 *   {title}  page's native title
 *   {host}   domain (without www)
 *   {url}    full address
 * The result is whitespace-normalized, trimmed and capped like a manual alias.
 */
export function renderAliasTemplate(template, captures, context = {}) {
  const list = Array.isArray(captures) ? captures : [];
  const title = typeof context.title === 'string' ? context.title : '';
  const host = typeof context.host === 'string' ? context.host : '';
  const url = typeof context.url === 'string' ? context.url : '';
  const text = String(template ?? '');
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '$') {
      const next = text[i + 1];
      if (next === '$') {
        out += '$';
        i += 1;
        continue;
      }
      if (next >= '0' && next <= '9') {
        out += list[Number(next)] ?? '';
        i += 1;
        continue;
      }
      out += '$';
      continue;
    }
    if (ch === '{') {
      const end = text.indexOf('}', i + 1);
      if (end > i + 1) {
        const token = text.slice(i + 1, end).trim().toLowerCase();
        if (token === 'title') {
          out += title;
          i = end;
          continue;
        }
        if (token === 'host') {
          out += host;
          i = end;
          continue;
        }
        if (token === 'url') {
          out += url;
          i = end;
          continue;
        }
      }
    }
    out += ch;
  }
  return normalizeAlias(out, ALIAS_MAX_LENGTH);
}

/**
 * Pick the first enabled rule that matches the subject and produces a non-empty
 * alias. `subject` is { url, host, title }: title === undefined means "not known
 * yet", so title rules and templates using {title} wait for a later pass.
 */
export function evaluateCompiledRules(compiledRules, subject) {
  const context = {
    title: typeof subject?.title === 'string' ? subject.title : '',
    host: typeof subject?.host === 'string' ? subject.host : '',
    url: typeof subject?.url === 'string' ? subject.url : '',
  };
  const list = Array.isArray(compiledRules) ? compiledRules : [];
  for (const compiled of list) {
    if (!compiled || compiled.ok !== true) continue;
    const rule = compiled.rule;
    if (!rule.enabled) continue;
    const value = rule.target === 'url' ? subject?.url : rule.target === 'host' ? subject?.host : subject?.title;
    if (typeof value !== 'string') continue;
    if (subject?.title === undefined && templateUsesTitle(rule.alias)) continue;
    const captures = compiled.test(value);
    if (!captures) continue;
    const alias = renderAliasTemplate(rule.alias, captures, context);
    if (alias) return { rule, alias };
  }
  return null;
}
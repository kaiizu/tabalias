import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RULE_LIMITS,
  compileRule,
  compileRulesConfig,
  escapeRegExp,
  evaluateCompiledRules,
  globToRegExp,
  normalizeRulesConfig,
  renderAliasTemplate,
  templateUsesTitle,
} from '../lib/rules.js';

const ok = (rule) => {
  const compiled = compileRule(rule);
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  return compiled;
};

test('normalizeRulesConfig supplies defaults, sanitizes fields and drops invalid rules', () => {
  assert.deepEqual(normalizeRulesConfig(null), { enabled: true, rules: [] });
  assert.deepEqual(normalizeRulesConfig({ enabled: false }), { enabled: false, rules: [] });

  const config = normalizeRulesConfig({
    enabled: false,
    rules: [
      null,
      'nope',
      { pattern: '   ', alias: 'Vacía' },
      { pattern: 'x', alias: '   ' },
      { pattern: 'x'.repeat(RULE_LIMITS.PATTERN_MAX + 1), alias: 'Larga' },
      { pattern: 'x', alias: 'y'.repeat(RULE_LIMITS.TEMPLATE_MAX + 1) },
      { pattern: '  spaced  ', alias: '  Alias  ', match: 'nope', target: 'nope', caseSensitive: 'yes', enabled: 0 },
      { id: 'keep-me', pattern: 'ok', alias: 'Bien', match: 'glob', target: 'title', caseSensitive: true },
      { id: 'broken-regex', pattern: '(', alias: 'Rota', match: 'regex', target: 'title' },
      { pattern: 'no-id', alias: 'Sin id' },
    ],
  });
  assert.equal(config.enabled, false);
  assert.equal(config.rules.length, 3);
  assert.deepEqual(config.rules[0], {
    id: 'rule-1', enabled: true, match: 'contains', target: 'url', pattern: '  spaced  ', alias: 'Alias', caseSensitive: false,
  });
  assert.deepEqual(config.rules[1], {
    id: 'keep-me', enabled: true, match: 'glob', target: 'title', pattern: 'ok', alias: 'Bien', caseSensitive: true,
  });
  assert.equal(config.rules[2].id, 'rule-3');

  // Duplicate ids stay addressable and the rule count is capped.
  const capped = normalizeRulesConfig({ rules: Array.from({ length: RULE_LIMITS.MAX_RULES + 5 }, (_, i) => ({ id: 'same', pattern: `p${i}`, alias: `a${i}` })) });
  assert.equal(capped.rules.length, RULE_LIMITS.MAX_RULES);
  assert.equal(new Set(capped.rules.map((r) => r.id)).size, RULE_LIMITS.MAX_RULES);
});

test('compileRule reports validation errors', () => {
  assert.equal(compileRule({ pattern: '', alias: 'x' }).code, 'pattern-required');
  assert.equal(compileRule({ pattern: '   ', alias: 'x' }).code, 'pattern-required');
  assert.equal(compileRule({ pattern: 'x', alias: '' }).code, 'alias-required');
  assert.equal(compileRule({ pattern: 'x'.repeat(RULE_LIMITS.PATTERN_MAX + 1), alias: 'x' }).code, 'pattern-too-long');
  assert.equal(compileRule({ pattern: 'x', alias: 'y'.repeat(RULE_LIMITS.TEMPLATE_MAX + 1) }).code, 'alias-too-long');
  const badRegex = compileRule({ pattern: '(', alias: 'x', match: 'regex' });
  assert.equal(badRegex.ok, false);
  assert.equal(badRegex.code, 'regex-invalid');
  assert.ok(badRegex.message.length > 0);
  assert.equal(compileRule({ pattern: '[a-', alias: 'x', match: 'regex' }).code, 'regex-invalid');
  // Any glob is valid because syntax characters are escaped.
  assert.equal(compileRule({ pattern: '([*?', alias: 'x', match: 'glob' }).ok, true);
});

test('simple match types honour caseSensitive and expose $0', () => {
  const contains = ok({ match: 'contains', target: 'url', pattern: 'mail.google.com', alias: 'Correo' });
  assert.deepEqual(contains.test('https://mail.google.com/mail/u/0/'), ['mail.google.com']);
  assert.equal(contains.test('https://example.com/'), null);
  // Matching preserves the original casing of the value.
  assert.deepEqual(ok({ match: 'contains', pattern: 'gmail', alias: 'x' }).test('Gmail Inbox'), ['Gmail']);
  assert.equal(ok({ match: 'contains', pattern: 'Gmail', alias: 'x', caseSensitive: true }).test('gmail inbox'), null);
  assert.deepEqual(ok({ match: 'contains', pattern: 'música', alias: 'x' }).test('MÚSICA'), ['MÚSICA']);
  assert.equal(ok({ match: 'contains', pattern: 'musica', alias: 'x' }).test('Música'), null, 'accents are not folded');

  const equals = ok({ match: 'equals', target: 'host', pattern: 'github.com', alias: 'GH' });
  assert.deepEqual(equals.test('github.com'), ['github.com']);
  assert.deepEqual(equals.test('GitHub.com'), ['GitHub.com']);
  assert.equal(equals.test('gist.github.com'), null);
  assert.equal(equals.test('github.com.evil.test'), null);
  assert.equal(ok({ match: 'equals', pattern: 'GitHub.com', alias: 'x', caseSensitive: true }).test('github.com'), null);

  const starts = ok({ match: 'startsWith', target: 'title', pattern: 'inbox', alias: 'x' });
  assert.deepEqual(starts.test('Inbox (3) — Gmail'), ['Inbox']);
  assert.equal(starts.test('My Inbox'), null);

  const ends = ok({ match: 'endsWith', target: 'title', pattern: '— video', alias: 'x' });
  assert.deepEqual(ends.test('(2) Lo-fi beats — Video'), ['— Video']);
  assert.equal(ends.test('Video — extra'), null);
});

test('glob supports *, ?, escapes, literal metacharacters and captures', () => {
  const compiled = ok({ match: 'glob', target: 'url', pattern: '*://*.github.com/*', alias: 'x' });
  assert.deepEqual(compiled.test('https://gist.github.com/user/repo'), ['https://gist.github.com/user/repo', 'https', 'gist', 'user/repo']);
  assert.equal(compiled.test('https://github.com/user/repo'), null);
  assert.deepEqual(compiled.test('https://gist.github.com/'), ['https://gist.github.com/', 'https', 'gist', '']);
  assert.equal(compiled.test('https://gist.github.com'), null);

  const single = ok({ match: 'glob', pattern: 'a?c*', alias: 'x' });
  assert.deepEqual(single.test('abcdef'), ['abcdef', 'b', 'def']);
  assert.equal(single.test('acdef'), null);

  const escaped = ok({ match: 'glob', pattern: 'a\\*b?\\\\', alias: 'x' });
  assert.deepEqual(escaped.test('a*bc\\'), ['a*bc\\', 'c']);
  assert.equal(escaped.test('aXXbc\\'), null);

  // Regex metacharacters other than * and ? are literal.
  const meta = ok({ match: 'glob', pattern: 'file (1).*', alias: 'x' });
  assert.deepEqual(meta.test('file (1).txt'), ['file (1).txt', 'txt']);
  assert.equal(meta.test('file 1Xtxt'), null);

  const caseless = ok({ match: 'glob', pattern: 'MAIL.*', alias: 'x' });
  assert.ok(caseless.test('mail.google.com'));
  const sensitive = ok({ match: 'glob', pattern: 'MAIL.*', alias: 'x', caseSensitive: true });
  assert.equal(sensitive.test('mail.google.com'), null);

  assert.equal(globToRegExp('*a?').captures, 2);
  assert.equal(globToRegExp('a\\*b\\?c').captures, 0);
  assert.equal(escapeRegExp('a+b(c).[d]'), 'a\\+b\\(c\\)\\.\\[d\\]');
});

test('regex matches JavaScript patterns, flags and groups', () => {
  const compiled = ok({ match: 'regex', target: 'title', pattern: '^\\((\\d+)\\) (.*?) — Video$', alias: 'Video $1: $2' });
  assert.deepEqual(compiled.test('(2) Lo-fi beats — Video'), ['(2) Lo-fi beats — Video', '2', 'Lo-fi beats']);
  assert.equal(compiled.test('Lo-fi — Video'), null);
  const sensitive = ok({ match: 'regex', target: 'title', pattern: '^\\((\\d+)\\) (.*?) — Video$', alias: 'x', caseSensitive: true });
  assert.deepEqual(sensitive.test('(2) Lo-fi — Video'), ['(2) Lo-fi — Video', '2', 'Lo-fi']);
  assert.equal(sensitive.test('(2) Lo-fi — video'), null);
  const caseless = ok({ match: 'regex', target: 'title', pattern: '^\\((\\d+)\\) (.*?) — video$', alias: 'x' });
  assert.deepEqual(caseless.test('(2) Lo-fi — VIDEO'), ['(2) Lo-fi — VIDEO', '2', 'Lo-fi']);
  const unanchored = ok({ match: 'regex', target: 'url', pattern: 'docs\\.google\\.com/document/d/([\\w-]+)', alias: 'x' });
  assert.deepEqual(unanchored.test('https://docs.google.com/document/d/abc_123/edit'), ['docs.google.com/document/d/abc_123', 'abc_123']);
  assert.equal(ok({ match: 'regex', pattern: 'abc', alias: 'x', caseSensitive: true }).test('ABC'), null);
});

test('renderAliasTemplate fills captures, variables and escapes', () => {
  assert.equal(renderAliasTemplate('Correo', [], {}), 'Correo');
  assert.equal(renderAliasTemplate('[$0] $1/$2', ['whole', 'one', 'two'], {}), '[whole] one/two');
  assert.equal(renderAliasTemplate('A $$ $9 $x', ['whole'], {}), 'A $ $x');
  assert.equal(renderAliasTemplate('{title} · {host}', ['x'], { title: 'Inbox (3) — Gmail', host: 'mail.google.com' }), 'Inbox (3) — Gmail · mail.google.com');
  assert.equal(renderAliasTemplate('{ TITLE } en {host} ({url})', [], { title: 'Hola', host: 'example.com', url: 'https://example.com/a' }), 'Hola en example.com (https://example.com/a)');
  assert.equal(renderAliasTemplate('{unknown} {title}', [], { title: 'T' }), '{unknown} T');
  // Replacement text is not expanded a second time.
  assert.equal(renderAliasTemplate('{title}', [], { title: '$1 {host}' }), '$1 {host}');
  // Normalization: whitespace collapses, trims and caps at the alias limit.
  assert.equal(renderAliasTemplate('  $1   $2  ', ['whole', 'Uno', 'Dos'], {}), 'Uno Dos');
  assert.equal(renderAliasTemplate('   ', [], { title: '' }), '');
  assert.equal(Array.from(renderAliasTemplate('x'.repeat(200), [], {})).length, 80);
  assert.equal(templateUsesTitle('Hola {title}'), true);
  assert.equal(templateUsesTitle('Hola { title }'), true);
  assert.equal(templateUsesTitle('Hola {host} $1'), false);
});

test('evaluateCompiledRules picks the first matching enabled rule and waits for titles', () => {
  const config = compileRulesConfig({
    enabled: true,
    rules: [
      { id: 'a', pattern: 'never', alias: 'Nunca', target: 'title', match: 'contains' },
      { id: 'b', pattern: 'mail', alias: 'Correo', target: 'url', match: 'contains' },
      { id: 'c', pattern: '.*', alias: 'Todo', target: 'title', match: 'regex' },
      { id: 'd', pattern: 'mail.google.com', alias: 'Correo {title}', target: 'host', match: 'equals' },
    ],
  });
  const full = { url: 'https://mail.google.com/mail/u/0/', host: 'mail.google.com', title: 'Inbox (3) — Gmail' };
  assert.deepEqual(evaluateCompiledRules(config.compiled, full).rule.id, 'b');
  assert.equal(evaluateCompiledRules(config.compiled, full).alias, 'Correo');
  assert.equal(evaluateCompiledRules(config.compiled, { url: 'https://example.com', host: 'example.com', title: 'Hola' }).alias, 'Todo');
  assert.equal(evaluateCompiledRules(config.compiled, { url: 'https://example.com', host: 'example.com', title: 'Hola' }).rule.id, 'c');
  assert.equal(evaluateCompiledRules(config.compiled, { url: 'https://example.com', host: 'example.com', title: undefined }), null);

  // Rules targeting title or using {title} wait until the title is known.
  const titleRules = compileRulesConfig({
    rules: [
      { id: 'title', pattern: '.*', alias: 'Con título', target: 'title', match: 'regex' },
      { id: 'url-title', pattern: 'example', alias: 'Sitio: {title}', target: 'url', match: 'contains' },
    ],
  });
  assert.equal(evaluateCompiledRules(titleRules.compiled, { url: 'https://example.com', host: 'example.com', title: undefined }), null);
  assert.equal(evaluateCompiledRules(titleRules.compiled, { url: 'https://example.com', host: 'example.com' }), null);
  const withTitle = evaluateCompiledRules(titleRules.compiled, { url: 'https://example.com', host: 'example.com', title: 'Portada' });
  assert.deepEqual([withTitle.rule.id, withTitle.alias], ['title', 'Con título']);
  // With the title rule disabled, the URL rule with {title} wins.
  const alt = compileRulesConfig({ rules: [{ id: 'title', enabled: false, pattern: '.*', alias: 'Con título', target: 'title', match: 'regex' }, { id: 'url-title', pattern: 'example', alias: 'Sitio: {title}', target: 'url', match: 'contains' }] });
  assert.equal(evaluateCompiledRules(alt.compiled, { url: 'https://example.com', host: 'example.com', title: 'Portada' }).alias, 'Sitio: Portada');

  // A matching rule that yields an empty alias falls through to the next one.
  const emptyFirst = compileRulesConfig({
    rules: [
      { id: 'empty', pattern: 'x', alias: '{title}', target: 'url', match: 'contains' },
      { id: 'fallback', pattern: 'x', alias: 'Respaldo', target: 'url', match: 'contains' },
    ],
  });
  const result = evaluateCompiledRules(emptyFirst.compiled, { url: 'https://x.test', host: 'x.test', title: '' });
  assert.equal(result.rule.id, 'fallback');
  assert.equal(result.alias, 'Respaldo');
});

test('compileRulesConfig keeps valid rules, skips broken regexes and reports enabled', () => {
  const config = compileRulesConfig({
    enabled: false,
    rules: [
      { id: 'good', pattern: 'x', alias: 'X', match: 'contains', target: 'url' },
      { id: 'bad', pattern: '(', alias: 'Y', match: 'regex', target: 'title' },
      { id: 'bad2', pattern: '  ', alias: 'Z' },
    ],
  });
  assert.equal(config.enabled, false);
  assert.equal(config.rules.length, 1);
  assert.equal(config.rules[0].id, 'good');
  assert.equal(config.compiled.length, 1);
  assert.equal(config.compiled[0].rule.id, 'good');
  assert.equal(evaluateCompiledRules(null, {}), null);
});
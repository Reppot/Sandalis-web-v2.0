import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const locales = ['cs', 'de', 'en', 'es', 'fr', 'pl', 'pt', 'ru', 'uk', 'zh'];

async function source(relativePath) {
  return readFile(path.join(repo, relativePath), 'utf8');
}

function catalogEntries(locale, text) {
  const file = ts.createSourceFile(`${locale}.ts`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== locale) continue;
      let object = declaration.initializer;
      while (object && (ts.isAsExpression(object) || ts.isSatisfiesExpression(object) || ts.isTypeAssertionExpression(object) || ts.isParenthesizedExpression(object))) object = object.expression;
      if (!object || !ts.isObjectLiteralExpression(object)) continue;
      return new Map(object.properties.filter(ts.isPropertyAssignment).map((property) => {
        const key = ts.isStringLiteral(property.name) ? property.name.text : property.name.getText(file);
        const value = ts.isStringLiteral(property.initializer) ? property.initializer.text : '';
        return [key, value];
      }));
    }
  }
  throw new Error(`Could not read ${locale} message catalog`);
}

test('desktop section receives the selected desktop locale', async () => {
  const shell = await source('desktop/renderer/DesktopShell.tsx');
  const i18n = await source('frontend/src/shared/i18n/index.tsx');

  assert.match(shell, /chronumLocale=/, 'the iframe URL must carry the shell locale');
  assert.match(i18n, /chronumLocale/, 'the embedded app must read the shell locale');
  assert.match(i18n, /addEventListener\(["']storage["']/, 'other same-origin views must stay in sync after a language change');
});

test('all ten message catalogs cover the complete Russian key set', async () => {
  const catalogs = new Map();
  for (const locale of locales) {
    catalogs.set(locale, catalogEntries(locale, await source(`frontend/src/shared/i18n/messages/${locale}.ts`)));
  }
  const baseKeys = catalogs.get('ru').keys();
  for (const locale of locales) {
    const missing = [...baseKeys].filter((key) => !catalogs.get(locale).has(key));
    assert.deepEqual(missing, [], `${locale} is missing translations for: ${missing.join(', ')}`);
    const empty = [...catalogs.get(locale)].filter(([, value]) => !value).map(([key]) => key);
    assert.deepEqual(empty, [], `${locale} has empty translations for: ${empty.join(', ')}`);
  }
});

test('all desktop shell labels define one entry per supported language', async () => {
  const text = await source('desktop/renderer/desktop-i18n.tsx');
  const file = ts.createSourceFile('desktop-i18n.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let dictionary;
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === 'translations') dictionary = declaration.initializer;
    }
  }
  assert.ok(dictionary && ts.isObjectLiteralExpression(dictionary), 'desktop translation table exists');
  for (const entry of dictionary.properties) {
    if (!ts.isPropertyAssignment(entry) || !ts.isArrayLiteralExpression(entry.initializer)) continue;
    const values = entry.initializer.elements;
    assert.equal(values.length, locales.length, `${entry.name.getText(file)} must include all ten languages`);
    assert.ok(values.every(ts.isStringLiteral), `${entry.name.getText(file)} must contain plain translations`);
  }
});

test('guide UI labels use the shared translation catalog for every language', async () => {
  const guide = await source('frontend/src/features/guide/ui/GuideWorkspace.tsx');
  for (const key of [
    'guide.section.basics', 'guide.section.tools', 'guide.section.clan', 'guide.section.site', 'guide.section.account',
    'guide.openSection', 'guide.planning.aria', 'guide.planning.workflow', 'guide.planning.open',
    'guide.shot.chapterFrames', 'guide.shot.previous', 'guide.shot.counter', 'guide.shot.next',
    'guide.shot.notes', 'guide.shot.notesTitle',
  ]) assert.ok(guide.includes(key), `guide UI label must use ${key}`);
  assert.doesNotMatch(guide, /locale === "ru" \? "(?:Основы|Инструменты|Работа клана|Связь и помощь|Профиль и настройки|Открыть раздел|Как пользоваться планированием|Рабочий порядок|Открыть планирование|Кадры главы|Предыдущий экран|Экран|Следующий экран|Пояснения к экрану|Что здесь можно сделать)"/, 'guide controls must not hard-code Russian/English pairs');
});

test('English home greeting is not allowed to fall back to Russian', async () => {
  const english = catalogEntries('en', await source('frontend/src/shared/i18n/messages/en.ts'));
  assert.equal(english.get('home.hello'), 'Hi, {name}!');
  assert.equal(english.get('home.helloGuest'), 'Welcome!');
  assert.equal(english.get('nav.tools.label'), 'Tools');
  assert.equal(english.get('tools.heroTitle'), 'Terminal tools');
  const russianText = [...english].filter(([, value]) => /\p{Script=Cyrillic}/u.test(value)).map(([key]) => key);
  assert.deepEqual(russianText, [], `English contains Cyrillic text in: ${russianText.join(', ')}`);
});

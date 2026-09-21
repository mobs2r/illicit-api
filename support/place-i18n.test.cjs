const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Place menu and rules have complete translations in all offered locales', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'arcade-lab/place-i18n.js'), 'utf8');
  const { placeText, placeMeta } = await import('data:text/javascript,' + encodeURIComponent(source));
  const keys = [
    'main', 'adult', 'brush', 'erase', 'inspect', 'clear', 'layers', 'pixels',
    'reference', 'referenceOpacity', 'removeReference', 'localOnly', 'rules',
    'rulesTitle', 'how', 'keep', 'boundaries', 'adultRules', 'paint', 'retry',
    'painting', 'howBody', 'keepBody', 'boundaryBody', 'adultBody', 'safeBoundaryBody'
  ];
  for (const locale of ['en', 'fr-CA', 'es', 'de', 'ru', 'zh-Hans', 'ja', 'uk', 'ko']) {
    for (const key of keys) assert.ok(placeText(locale, key) && placeText(locale, key) !== key, `${locale}: ${key}`);
    assert.equal(placeMeta(locale).length, 9);
  }
  assert.equal(placeText('en', 'rules'), 'Rules & Controls');
  assert.equal(placeText('uk', 'main'), 'Основна');
});

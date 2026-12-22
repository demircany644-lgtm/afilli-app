// Run: node --experimental-strip-types --test lib/reader-core/test/locales.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countryFromDeviceLocale, defaultLanguageForCountry, deviceLanguage,
  isRightToLeftLanguage, isSupportedCountry, isSupportedLanguage,
  localeLanguageName, localeRegionName, splitTranslationText,
} from '../src/index.ts';

test('country and language inputs are normalized without guessing location', () => {
  assert.equal(countryFromDeviceLocale('tr_TR'), 'TR');
  assert.equal(countryFromDeviceLocale('en'), '');
  assert.equal(deviceLanguage('de-DE'), 'de');
  assert.equal(deviceLanguage('xx-ZZ'), 'tr');
  assert.equal(isSupportedCountry('tr'), true);
  assert.equal(isSupportedCountry('ZZ'), false);
  assert.equal(isSupportedLanguage('pt-BR'), true);
  assert.equal(isSupportedLanguage('xx'), false);
});

test('country defaults and right-to-left language flags are stable', () => {
  assert.equal(defaultLanguageForCountry('TR'), 'tr');
  assert.equal(defaultLanguageForCountry('US'), 'en');
  assert.equal(defaultLanguageForCountry('ZZ'), 'en');
  assert.equal(isRightToLeftLanguage('ar'), true);
  assert.equal(isRightToLeftLanguage('fa-IR'), true);
  assert.equal(isRightToLeftLanguage('de'), false);
});

test('country and language labels use localized names with safe fallback', () => {
  assert.equal(localeLanguageName('en', 'tr').length > 0, true);
  assert.equal(localeRegionName('TR', 'en').length > 0, true);
  assert.ok(localeRegionName('ZZ', 'en').length > 0);
});

test('translation chunking respects limits and preserves every character', () => {
  const source = `İlk paragraf.\n\n${'kelime '.repeat(900)}son.`;
  const chunks = splitTranslationText(source, 900);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 900 && chunk.length > 0));
  assert.equal(chunks.join(''), source);
});

test('translation chunking rejects invalid limits and preserves short text', () => {
  assert.deepEqual(splitTranslationText('short', 8), ['short']);
  assert.throws(() => splitTranslationText('abc', 0), /positive integer/);
  const emojiText = '😀'.repeat(12);
  const emojiParts = splitTranslationText(emojiText, 3);
  assert.equal(emojiParts.join(''), emojiText);
  assert.ok(emojiParts.every(part => part.length <= 3));
});

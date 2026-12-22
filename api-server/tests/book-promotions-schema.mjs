import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('book promotion migration is additive, enables IBAN payment links, and guards production setup', async () => {
  const sql = (await readFile(new URL('../tools/book-promotions.sql', import.meta.url), 'utf8')).replace(/--[^\n]*/g, '');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS book_promotion_settings/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS book_promotion_requests/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS paid_price_3_kurus/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS paid_price_5_kurus/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS paid_price_7_kurus/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS paid_price_10_kurus/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS payment_request_id/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS amount_kurus/);
  assert.match(sql, /'book_promotion'/);
  assert.match(sql, /paid_price_3_kurus IS NULL OR paid_price_3_kurus > 0/);
  assert.match(sql, /ON DELETE SET NULL/);
  assert.match(sql, /book_promotion_one_open_per_book/);
  assert.match(sql, /book_promotion_approved','book_promotion_rejected/);
  assert.match(sql, /status IN \('pending','active'\)/);
  assert.doesNotMatch(sql, /(?:^|;)\s*(DROP|TRUNCATE|DELETE|UPDATE)\b/i);
  assert.doesNotMatch(sql, /ALTER TABLE book_promotion_settings\s+DROP\b/i);
  const runner = await readFile(new URL('../tools/apply-book-promotions.ts', import.meta.url), 'utf8');
  assert.match(runner, /assertDevelopmentDatabaseTarget\(/);
  assert.match(runner, /development-db-guard/);
  assert.match(runner, /paid_price_3_kurus.*paid_price_7_kurus.*paid_price_10_kurus/s);
});

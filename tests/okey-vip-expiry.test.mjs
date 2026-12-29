import assert from 'node:assert/strict';
import test from 'node:test';
import { getOkeyVipExpiryWarningDate } from '../lib/okey-vip-expiry.ts';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

test('permanent VIP and non-VIP access do not show an expiry warning', () => {
  assert.equal(getOkeyVipExpiryWarningDate(true, null, NOW), null);
  assert.equal(getOkeyVipExpiryWarningDate(false, new Date(NOW + 1000).toISOString(), NOW), null);
});

test('temporary VIP warns through the exact three-day boundary only', () => {
  const expiryAtBoundary = new Date(NOW + THREE_DAYS).toISOString();
  assert.equal(getOkeyVipExpiryWarningDate(true, expiryAtBoundary, NOW)?.toISOString(), expiryAtBoundary);
  assert.equal(getOkeyVipExpiryWarningDate(true, new Date(NOW + THREE_DAYS + 1).toISOString(), NOW), null);
});

test('expired, immediately expiring, and invalid VIP dates do not show a warning', () => {
  assert.equal(getOkeyVipExpiryWarningDate(true, new Date(NOW).toISOString(), NOW), null);
  assert.equal(getOkeyVipExpiryWarningDate(true, new Date(NOW - 1).toISOString(), NOW), null);
  assert.equal(getOkeyVipExpiryWarningDate(true, 'not-a-date', NOW), null);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const admin = readFileSync(new URL('../app/admin.tsx', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../components/profile/AdminRetiredStoreAccess.tsx', import.meta.url), 'utf8');
const premiumRoute = readFileSync(new URL('../../api-server/src/routes/admin.ts', import.meta.url), 'utf8');
const premiumLibrary = readFileSync(new URL('../../api-server/src/lib/premium.ts', import.meta.url), 'utf8');

test('administrator Premium requests include a separate store-retirement audit panel', () => {
  assert.match(admin, /<AdminRetiredStoreAccess userId=\{userId\} live=\{live\} \/>/);
  assert.match(panel, /affectedAccountCount/);
  assert.match(panel, /webIbanGrantAccountCount/);
  assert.match(panel, /Mağaza Premium erişimi iptal edildi/);
  assert.match(panel, /Web IBAN Premium onayı/);
  assert.match(panel, /storeTransactionId/);
  assert.match(panel, /storeOriginalTransactionId/);
});

test('the audit endpoint is admin-protected, read-only and classifies Web grants separately', () => {
  assert.match(premiumRoute, /router\.get\('\/admin\/retired-store-access'[\s\S]*?adminActor\(req\)[\s\S]*?Cache-Control', 'private, no-store'/);
  assert.match(premiumLibrary, /m\.source='paid' AND m\.status='revoked' AND m\.revoked_at IS NOT NULL/);
  assert.match(premiumLibrary, /p\.purpose='profile_product'[\s\S]*?p\.profile_product_key='afilli_premium' AND p\.status='approved'/);
  assert.match(premiumLibrary, /'store_revoked'::text AS "accessType"/);
  assert.match(premiumLibrary, /'web_iban'::text AS "accessType"/);
});

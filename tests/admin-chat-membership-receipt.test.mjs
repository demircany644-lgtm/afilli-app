import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const adminMemberships = readFileSync(new URL('../components/profile/AdminChatMemberships.tsx', import.meta.url), 'utf8');
const adminRoute = readFileSync(new URL('../app/admin.tsx', import.meta.url), 'utf8');

test('superadmin payment cards fetch and show their authenticated receipt', () => {
  assert.match(adminRoute, /t === 'subscriptions' && o\.role === 'superadmin' \? <AdminChatMemberships/);
  assert.match(adminMemberships, /getCommunityChatPaymentReceipt\(receiptViewRequestId,[\s\S]*\.\.\.actorRequest\(userId\)/);
  assert.match(adminMemberships, /responseType: 'blob'[\s\S]*fetcher: expoFetch/);
  assert.match(adminMemberships, /testID=\{`button-view-chat-payment-receipt-\$\{request\.id\}`\}/);
  assert.match(adminMemberships, /testID="admin-chat-payment-receipt-image"/);
});

test('receipt viewer exposes loading and failed-access states and cancels closed requests', () => {
  assert.match(adminMemberships, /testID="admin-chat-payment-receipt-loading"[\s\S]*ActivityIndicator/);
  assert.match(adminMemberships, /testID="admin-chat-payment-receipt-error"[\s\S]*Dekont açılamadı/);
  assert.match(adminMemberships, /controller\.abort\(\)/);
  assert.match(adminMemberships, /testID="button-close-chat-payment-receipt"/);
});

test('approval stays blocked without receipt details and all decisions require a reason', () => {
  assert.match(adminMemberships, /!request\.receiptReady \|\| !request\.bankReference \|\| !request\.paymentDate/);
  assert.match(adminMemberships, /if \(reason\.length < 3\)/);
  assert.doesNotMatch(adminMemberships, /decision === 'approve' \? 'Transfer yönetici tarafından doğrulandı\.'/);
});

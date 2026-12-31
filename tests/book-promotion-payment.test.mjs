import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('published books show the paid-promotion action beneath copy in the native shelf', async () => {
  const [shelf, payment] = await Promise.all([
    read('../components/writer/WriterShelf.tsx'),
    read('../components/writer/BookPromotionPayment.tsx'),
  ]);
  assert.match(shelf, /<BookPromotionPaymentButton[\s\S]*?published \/>/);
  assert.match(payment, /Platform\.OS !== 'web'/);
  assert.match(payment, /pathname: '\/web-purchase', params: \{ kind: 'book_promotion', bookId \}/);
  assert.match(payment, /purpose: 'book_promotion'/);
  assert.match(payment, /durationDays: duration as 3 \| 7 \| 10/);
  assert.match(payment, /useRequestCommunityChatPaymentReceiptUpload/);
  assert.match(payment, /Dekont iletildi/);
});

test('an uncertain payment-request retry reuses its client ID and refreshes the request state', async () => {
  const [payment, route, retry] = await Promise.all([
    read('../components/writer/BookPromotionPayment.tsx'),
    read('../../api-server/src/routes/community-chat-membership.ts'),
    read('../../api-server/src/lib/community-chat-payment-retry.ts'),
  ]);
  assert.match(payment, /const createClientId = React\.useRef<string \| null>\(null\)/);
  assert.match(payment, /clientId: createClientId\.current \?\? \(createClientId\.current = randomUUID\(\)\)/);
  assert.match(payment, /if \(duration !== price\.durationDays\) createClientId\.current = null/);
  assert.match(payment, /Tanıtım ödeme talebi oluşturulamadı\.[\s\S]*await refresh\(\)\.catch\(\(\) => undefined\)/);
  assert.match(route, /community-chat-payment-create:\$\{actor\.id\}:\$\{input\.purpose\}:\$\{input\.clientId\}/);
  assert.match(route, /getReapplicationStatus\(\s*actor\.id,\s*input\.purpose,\s*db/);
  assert.match(retry, /ORDER BY created_at DESC,id DESC\s*LIMIT 1/);
  assert.match(retry, /\['awaiting_payment', 'awaiting_receipt', 'under_review'\]\.includes\(latest\.status\)/);
});

test('native admin can edit all three prices and review paid receipts', async () => {
  const [settings, review] = await Promise.all([
    read('../components/profile/AdminBookPromotions.tsx'),
    read('../components/profile/AdminBookPromotionPayments.tsx'),
  ]);
  assert.match(settings, /PAID_DURATIONS = \[3, 7, 10\]/);
  assert.match(settings, /AdminBookPromotionPayments/);
  assert.match(review, /GetAdminCommunityChatPaymentRequests/);
  assert.match(review, /decidePayment\(payment\.id, 'approve'\)/);
  assert.match(review, /decidePayment\(payment\.id, 'reject'\)/);
});

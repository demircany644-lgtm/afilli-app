import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { communityChatRoomProofObject } from '../src/lib/bulletin-storage.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) throw new Error('Development fixtures only');
const base = 'http://localhost:80/api', marker = randomUUID().replaceAll('-', '');
const password = `Promo test ${randomUUID()}`, bookId = randomUUID(), chapterId = randomUUID();
const users = [`promo_${marker}_author`, `promo_${marker}_other`, `promo_${marker}_admin`];
const emails = users.map((_, i) => `promo-${marker}-${i}@example.com`);
const [authorId, otherId] = users;
const document = {
  title: `Promotion ${marker}`, description: 'Synthetic promotion fixture', cover: 'preset:paper',
  genres: ['Roman'], ageRating: 'all', completion: 'ongoing', language: 'Türkçe',
  chapters: [{ id: chapterId, title: 'İlk bölüm', html: '<p>Yayımlanmış örnek bölüm.</p>', status: 'published' }],
};
let checks = 0;
async function api(path, token = null, method = 'GET', data, expected = 200, client = 'native') {
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': client,
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text();
  let parsed = null;
  if (text) { try { parsed = JSON.parse(text); } catch { parsed = text; } }
  assert.equal(response.status, expected, `${method} ${path}: ${typeof parsed === 'string' ? parsed : parsed?.error ?? ''}`);
  checks++;
  return parsed;
}
const requestInput = (durationDays, clientRequestId = randomUUID()) => ({ durationDays, clientRequestId });

async function attachReceipt(requestId, token, markerByte) {
  const buffer = await sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: markerByte * 13, g: markerByte * 29, b: markerByte * 47 } },
  }).png().toBuffer();
  const clientId = randomUUID();
  const upload = await api(`/community-chat/payment-requests/${requestId}/receipt`, token, 'POST', {
    clientId, contentType: 'image/png', size: buffer.length,
  });
  const response = await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: buffer });
  assert.ok(response.ok);
  receiptPaths.push(`${requestId}/${clientId}/source`, `${requestId}/${clientId}/receipt.jpg`);
  return api(`/community-chat/payment-requests/${requestId}/receipt/complete`, token, 'POST', { clientId });
}

let originalSettings;
let promotionCheckoutConfigured = false;
let originalBankSettings;
const promotionIds = [];
const paymentIds = [];
const receiptPaths = [];

try {
  originalSettings = (await pool.query(`SELECT enabled,allowed_durations,paid_price_3_kurus,paid_price_5_kurus,paid_price_7_kurus,
    paid_price_10_kurus,updated_by,updated_at FROM book_promotion_settings WHERE id=true`)).rows[0];
  originalBankSettings = (await pool.query(`SELECT bank_name,iban,payee_name,payment_description
    FROM community_chat_membership_settings WHERE id=true`)).rows[0];
  promotionCheckoutConfigured = Boolean(originalBankSettings?.bank_name?.trim()
    && originalBankSettings?.iban?.trim() && originalBankSettings?.payee_name?.trim());
  if (!originalSettings) throw new Error('Run the development book-promotions migration first.');
  const hash = await hashPassword(password);
  for (let i = 0; i < users.length; i++) {
    await pool.query('INSERT INTO community_users(id,nickname,avatar) VALUES($1,$2,NULL)', [users[i], `PromoYazar${i}-${marker}`]);
    await pool.query('INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)',
      [users[i], emails[i], hash, i === 2 ? 'admin' : 'user']);
  }
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,writer_data,published_data,publication,published_at,writer_revision)
    VALUES($1::uuid,$2,$3::text,$4,'',$5,$5,'published',now(),1)`, [bookId, authorId, bookId, document.title, document]);
  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  const [author, other, admin] = sessions.map(s => s.token);

  await api('/admin/book-promotion-settings', other, 'GET', undefined, 403);
  const adminSettings = await api('/admin/book-promotion-settings', admin);
  assert.equal(adminSettings.enabled, originalSettings.enabled);
  assert.deepEqual(adminSettings.allowedDurations, originalSettings.allowed_durations);
  assert.deepEqual(adminSettings.paidPrices, [
    { durationDays: 3, priceKurus: originalSettings.paid_price_3_kurus },
    { durationDays: 7, priceKurus: originalSettings.paid_price_7_kurus },
    { durationDays: 10, priceKurus: originalSettings.paid_price_10_kurus },
  ]);
  assert.equal(adminSettings.checkoutAvailable, promotionCheckoutConfigured, 'IBAN availability must match configured bank details.');
  await api('/authored-books/not-a-uuid/promotion', author, 'GET', undefined, 400);
  await api(`/authored-books/${bookId}/promotion`, null, 'GET', undefined, 401);
  await api(`/authored-books/${bookId}/promotion`, other, 'GET', undefined, 404);
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest, null);
  await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(5), 400);
  await api(`/authored-books/${bookId}/promotion-requests`, other, 'POST', requestInput(7), 404);

  const limitedSettings = await api('/admin/book-promotion-settings', admin, 'PUT', { enabled: true, allowedDurations: [3, 7] });
  assert.deepEqual(limitedSettings.allowedDurations, [3, 7]);
  assert.deepEqual(limitedSettings.paidPrices, adminSettings.paidPrices, 'Legacy free-setting updates must preserve paid prices.');
  await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(15), 400);
  await api('/admin/book-promotion-settings', admin, 'PUT', { enabled: false, allowedDurations: [3, 7, 15, 30] });
  await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(7), 409);
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).enabled, false);
  await api('/admin/book-promotion-settings', admin, 'PUT', { enabled: true, allowedDurations: [3, 7, 15, 30] });

  const paidPrices = [
    { durationDays: 3, priceKurus: 12500 },
    { durationDays: 7, priceKurus: 18900 },
    { durationDays: 10, priceKurus: 29900 },
  ];
  const savedPrices = await api('/admin/book-promotion-settings', admin, 'PUT', {
    enabled: true, allowedDurations: [3, 7, 15, 30], paidPrices,
  });
  assert.deepEqual(savedPrices.paidPrices, paidPrices);
  assert.equal(savedPrices.checkoutAvailable, promotionCheckoutConfigured);
  assert.deepEqual((await api(`/authored-books/${bookId}/promotion`, author)).paidPrices, paidPrices,
    'The owner can see admin prices for a published book before checkout.');
  const legacyUpdate = await api('/admin/book-promotion-settings', admin, 'PUT', {
    enabled: true, allowedDurations: [3, 7],
  });
  assert.deepEqual(legacyUpdate.paidPrices, paidPrices,
    'A free-only settings update from an older client must preserve configured paid prices.');
  await api('/admin/book-promotion-settings', admin, 'PUT', {
    enabled: true, allowedDurations: [3, 7, 15, 30],
  });
  await api('/admin/book-promotion-settings', admin, 'PUT', {
    enabled: true, allowedDurations: [3, 7, 15, 30],
    paidPrices: [
      { durationDays: 3, priceKurus: 0 },
      { durationDays: 7, priceKurus: 100 },
      { durationDays: 10, priceKurus: 200 },
    ],
  }, 400);
  await api('/admin/book-promotion-settings', admin, 'PUT', {
    enabled: true, allowedDurations: [3, 7, 15, 30],
    paidPrices: [
      { durationDays: 3, priceKurus: 100 },
      { durationDays: 3, priceKurus: 200 },
      { durationDays: 10, priceKurus: 300 },
    ],
  }, 400);

  if (!promotionCheckoutConfigured) {
    await api('/community-chat/payment-requests', author, 'POST', {
      clientId: randomUUID(), purpose: 'book_promotion', promotionBookId: bookId, durationDays: 7,
    }, 409, 'web');
  }
  await pool.query(`UPDATE community_chat_membership_settings
    SET bank_name='Tanıtım test bankası',iban='TR330006100519786457841326',
      payee_name='Afilli test hesabı',payment_description='Kitap tanıtımı test ödemesi' WHERE id=true`);
  assert.equal((await api('/admin/book-promotion-settings', admin)).checkoutAvailable, true);
  await api('/community-chat/payment-requests', author, 'POST', {
    clientId: randomUUID(), purpose: 'book_promotion', promotionBookId: bookId, durationDays: 7,
  }, 403);
  const paymentClientId = randomUUID();
  const [paidCheckout, concurrentReplay] = await Promise.all([
    api('/community-chat/payment-requests', author, 'POST', {
      clientId: paymentClientId, purpose: 'book_promotion', promotionBookId: bookId, durationDays: 7,
    }, 201, 'web'),
    api('/community-chat/payment-requests', author, 'POST', {
      clientId: paymentClientId, purpose: 'book_promotion', promotionBookId: bookId, durationDays: 7,
    }, 201, 'web'),
  ]);
  paymentIds.push(paidCheckout.request.id);
  assert.equal(paidCheckout.request.amountKurus, 18900);
  assert.equal(paidCheckout.request.promotionBookId, bookId);
  assert.equal(paidCheckout.bank.amountKurus, 18900);
  assert.equal(concurrentReplay.request.id, paidCheckout.request.id,
    'simultaneous retries with the same client identity must reuse one payment request');
  await pool.query(`UPDATE authored_books SET publication='draft' WHERE id=$1`, [bookId]);
  await api(`/community-chat/payment-requests/${paidCheckout.request.id}/checkout`, author, 'GET', undefined, 409);
  await pool.query(`UPDATE authored_books SET publication='published' WHERE id=$1`, [bookId]);
  await api('/community-chat/payment-requests', other, 'POST', {
    clientId: randomUUID(), purpose: 'book_promotion', promotionBookId: bookId, durationDays: 7,
  }, 404, 'web');
  await api('/community-chat/payment-requests', author, 'POST', {
    clientId: randomUUID(), purpose: 'book_promotion', promotionBookId: bookId, durationDays: 7,
  }, 409, 'web');
  await api(`/admin/community-chat/payment-requests/${paidCheckout.request.id}`, admin, 'PUT', {
    decision: 'approve', reason: 'Dekont ve ödeme doğrulanmadan onaylanmamalı.',
  }, 409);
  const paidPromotion = (await api(`/authored-books/${bookId}/promotion`, author)).latestRequest;
  promotionIds.push(paidPromotion.id);
  assert.equal(paidPromotion.paymentRequestId, paidCheckout.request.id);
  assert.equal(paidPromotion.paymentAmountKurus, 18900);
  assert.equal(paidPromotion.status, 'pending');
  assert.ok(!(await api('/discovery/promoted-books')).some((book) => book.id === bookId),
    'a paid request must not appear before server-side approval');
  const freeQueueWhilePaidPending = await api('/admin/book-promotion-requests?status=pending', admin);
  assert.ok(!freeQueueWhilePaidPending.items.some((item) => item.id === paidPromotion.id));
  const paymentHistory = await api('/community-chat/membership', author);
  assert.ok(!paymentHistory.payments.some((item) => item.id === paidCheckout.request.id),
    'book promotion payments must stay out of chat membership history');
  await api(`/community-chat/payment-requests/${paidCheckout.request.id}/transfer`, author, 'PATCH', {
    paymentDate: new Date().toISOString().slice(0, 10), bankReference: `PROMO-${marker.slice(0, 12)}`,
  });
  await api(`/admin/community-chat/payment-requests/${paidCheckout.request.id}`, admin, 'PUT', {
    decision: 'approve', reason: 'Dekont görseli olmadan onaylanmamalı.',
  }, 409);
  assert.equal((await attachReceipt(paidCheckout.request.id, author, 7)).ready, true);
  const receiptPendingPromotion = (await api(`/authored-books/${bookId}/promotion`, author)).latestRequest;
  assert.equal(receiptPendingPromotion.status, 'pending',
    'a receipt is not approval until an administrator verifies the bank transfer');
  assert.equal(receiptPendingPromotion.paymentStatus, 'under_review');
  assert.ok(!(await api('/discovery/promoted-books')).some((book) => book.id === bookId));
  const paymentQueue = await api('/admin/community-chat/payment-requests?purpose=book_promotion', admin);
  assert.ok(paymentQueue.some((item) => item.id === paidCheckout.request.id
    && item.promotionBookTitle === document.title && item.receiptReady));
  const paidDecision = await api(`/admin/community-chat/payment-requests/${paidCheckout.request.id}`, admin, 'PUT', {
    decision: 'approve', reason: 'Banka transferi testte doğrulandı.',
  });
  assert.equal(paidDecision.status, 'approved');
  const approvalNotices = (await api('/book-notifications', author)).items.filter((notice) => notice.kind === 'book_promotion');
  assert.equal(approvalNotices.length, 1, 'the paid approval creates one author-only inbox notice');
  const approvalNotice = approvalNotices[0];
  assert.equal(approvalNotice.actorId, authorId);
  assert.equal(approvalNotice.bookId, bookId);
  assert.match(approvalNotice.body, new RegExp(document.title));
  assert.match(approvalNotice.body, /tarihinde oluşturduğun/);
  assert.match(approvalNotice.body, /7 günlük ücretli tanıtım talebin/);
  assert.match(approvalNotice.body, /189,00/);
  assert.match(approvalNotice.body, /onaylandı/);
  assert.doesNotMatch(JSON.stringify(approvalNotice), /Banka transferi testte doğrulandı|PROMO-|dekont|iban/i,
    'the notice must not expose bank, receipt, or private review details');
  assert.ok(!(await api('/book-notifications', other)).items.some((notice) => notice.kind === 'book_promotion'),
    'another account must not see the author notice');
  await api(`/book-notifications/${approvalNotice.id}`, author, 'PATCH', undefined, 204);
  assert.equal((await api('/book-notifications', author)).items.find((notice) => notice.id === approvalNotice.id)?.read, true,
    'opening the notice marks it read');
  await api(`/admin/community-chat/payment-requests/${paidCheckout.request.id}`, admin, 'PUT', {
    decision: 'approve', reason: 'Tekrar gönderilen onay.',
  });
  assert.equal((await api('/book-notifications', author)).items.filter((notice) => notice.kind === 'book_promotion').length, 1,
    'replaying an approval does not create a duplicate notice');
  const paidRequestAfterApproval = (await api(`/authored-books/${bookId}/promotion`, author)).latestRequest;
  assert.equal(paidRequestAfterApproval.status, 'active');
  assert.equal(paidRequestAfterApproval.decision, 'paid');
  assert.equal(paidRequestAfterApproval.paymentStatus, 'approved');
  assert.ok(new Date(paidRequestAfterApproval.expiresAt).getTime() - new Date(paidRequestAfterApproval.startsAt).getTime() > 6 * 86_400_000);
  await pool.query(`UPDATE authored_books SET publication='draft' WHERE id=$1`, [bookId]);
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest.status, 'active',
    'an owner can still open the exact promotion status after unpublishing the book');
  await pool.query(`UPDATE authored_books SET publication='published' WHERE id=$1`, [bookId]);
  assert.ok((await api('/discovery/promoted-books')).some((book) => book.id === bookId));
  assert.ok((await api('/community-chat/rooms', author)).roomNotices.some((notice) => notice.kind === 'book_promotion_approved'));
  await pool.query('UPDATE book_promotion_requests SET expires_at=clock_timestamp()-interval \'1 second\' WHERE id=$1', [paidPromotion.id]);
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest.status, 'expired');

  const rejectedPayment = await api('/community-chat/payment-requests', author, 'POST', {
    clientId: randomUUID(), purpose: 'book_promotion', promotionBookId: bookId, durationDays: 3,
  }, 201, 'web');
  paymentIds.push(rejectedPayment.request.id);
  const rejectedPaidPromotion = (await api(`/authored-books/${bookId}/promotion`, author)).latestRequest;
  promotionIds.push(rejectedPaidPromotion.id);
  await api(`/community-chat/payment-requests/${rejectedPayment.request.id}/transfer`, author, 'PATCH', {
    paymentDate: new Date().toISOString().slice(0, 10), bankReference: `PROMO-REJECT-${marker.slice(0, 10)}`,
  });
  await attachReceipt(rejectedPayment.request.id, author, 9);
  const rejectedPaidDecision = await api(`/admin/community-chat/payment-requests/${rejectedPayment.request.id}`, admin, 'PUT', {
    decision: 'reject', reason: 'Banka hareketi eşleşmedi.',
  });
  assert.equal(rejectedPaidDecision.status, 'rejected');
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest.status, 'rejected');
  const rejectedNotices = (await api('/book-notifications', author)).items.filter((notice) => notice.kind === 'book_promotion');
  assert.equal(rejectedNotices.length, 2, 'a paid rejection also creates one author notice');
  const rejectedNotice = rejectedNotices.find((notice) => notice.id !== approvalNotice.id);
  assert.ok(rejectedNotice);
  assert.equal(rejectedNotice.actorId, authorId);
  assert.equal(rejectedNotice.bookId, bookId);
  assert.match(rejectedNotice.body, new RegExp(document.title));
  assert.match(rejectedNotice.body, /3 günlük ücretli tanıtım talebin/);
  assert.match(rejectedNotice.body, /125,00/);
  assert.match(rejectedNotice.body, /reddedildi/);
  const noticesAfterNewDecision = (await api('/book-notifications', author)).items;
  assert.equal(noticesAfterNewDecision.find((notice) => notice.id === approvalNotice.id)?.body, approvalNotice.body,
    'a later request for the same book must not change the original approval notice');
  assert.doesNotMatch(JSON.stringify(rejectedNotice), /Banka hareketi eşleşmedi|PROMO-REJECT|dekont|iban/i,
    'the rejection notice excludes the private reason, bank reference, and receipt details');
  assert.ok(!(await api('/book-notifications', other)).items.some((notice) => notice.kind === 'book_promotion'));
  await api(`/admin/community-chat/payment-requests/${rejectedPayment.request.id}`, admin, 'PUT', {
    decision: 'reject', reason: 'Tekrar gönderilen red.',
  });
  assert.equal((await api('/book-notifications', author)).items.filter((notice) => notice.kind === 'book_promotion').length, 2,
    'replaying a rejection does not create a duplicate notice');
  assert.ok(!(await api('/discovery/promoted-books')).some((book) => book.id === bookId),
    'a rejected paid request must never appear on the promoted shelf');

  const clientRequestId = randomUUID();
  const pending = await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(7, clientRequestId), 201);
  promotionIds.push(pending.id);
  assert.equal(pending.status, 'pending'); assert.equal(pending.decision, null); assert.equal(pending.durationDays, 7);
  assert.equal((await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(7, clientRequestId), 201)).id, pending.id);
  await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(3), 409);
  assert.ok(!(await api('/discovery/promoted-books')).some(book => book.id === bookId));
  const pendingPage = await api('/admin/book-promotion-requests?status=pending', admin);
  assert.ok(pendingPage.items.some(row => row.id === pending.id));
  await api('/admin/book-promotion-requests?status=pending', other, 'GET', undefined, 403);
  await api('/admin/book-promotion-requests/not-a-uuid/decision', admin, 'POST', { decision: 'approve_free' }, 400);

  const approved = await api(`/admin/book-promotion-requests/${pending.id}/decision`, admin, 'POST',
    { decision: 'approve_free', reason: 'Ücretsiz onay.' });
  assert.equal(approved.status, 'active'); assert.equal(approved.decision, 'free');
  assert.ok(approved.startsAt && approved.expiresAt);
  assert.ok(new Date(approved.expiresAt).getTime() - new Date(approved.startsAt).getTime() > 6 * 86_400_000);
  const feed = await api('/discovery/promoted-books');
  const ownPromotion = feed.find(book => book.id === bookId);
  assert.ok(ownPromotion); assert.equal(ownPromotion.title, document.title);
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest.status, 'active');
  await api(`/admin/book-promotion-requests/${pending.id}/decision`, admin, 'POST', { decision: 'reject' });
  assert.ok(!(await api('/discovery/promoted-books')).some(book => book.id === bookId));
  await api(`/admin/book-promotion-requests/${pending.id}/decision`, admin, 'POST', { decision: 'approve_free' });

  await pool.query('UPDATE book_promotion_requests SET expires_at=clock_timestamp()-interval \'1 second\' WHERE id=$1', [pending.id]);
  assert.ok(!(await api('/discovery/promoted-books')).some(book => book.id === bookId));
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest.status, 'expired');

  const rejected = await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(3), 201);
  promotionIds.push(rejected.id);
  const rejectedResult = await api(`/admin/book-promotion-requests/${rejected.id}/decision`, admin, 'POST',
    { decision: 'reject', reason: 'İçerik incelemesi.' });
  assert.equal(rejectedResult.status, 'rejected'); assert.equal(rejectedResult.decision, 'reject');
  const finalRequest = await api(`/authored-books/${bookId}/promotion-requests`, author, 'POST', requestInput(30), 201);
  promotionIds.push(finalRequest.id);
  assert.equal((await api('/admin/book-promotion-requests?status=pending', admin)).items[0].id, finalRequest.id);
  assert.equal((await api(`/authored-books/${bookId}/promotion`, author)).latestRequest.status, 'pending');
  assert.ok(checks >= 25);
  console.log(`PASS ${checks} book-promotion API checks: ownership, free requests, admin settings, approval, feed visibility, expiry, and rejection.`);
} finally {
  const cleanup = await pool.connect();
  try {
    await cleanup.query('BEGIN');
    if (promotionIds.length) await cleanup.query('DELETE FROM book_promotion_requests WHERE id=ANY($1::uuid[])', [promotionIds]);
    if (paymentIds.length) {
      await cleanup.query('DELETE FROM community_chat_payment_events WHERE request_id=ANY($1::uuid[])', [paymentIds]);
      await cleanup.query('DELETE FROM community_chat_payment_requests WHERE id=ANY($1::uuid[])', [paymentIds]);
    }
    await cleanup.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
    await cleanup.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [users]);
    await cleanup.query('DELETE FROM authored_books WHERE id=$1', [bookId]);
    await cleanup.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [users]);
    await cleanup.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await cleanup.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await cleanup.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    if (originalSettings) {
      await cleanup.query(`UPDATE book_promotion_settings SET enabled=$1,allowed_durations=$2,paid_price_3_kurus=$3,
        paid_price_5_kurus=$4,paid_price_7_kurus=$5,paid_price_10_kurus=$6,updated_by=$7,updated_at=$8 WHERE id=true`,
      [originalSettings.enabled, originalSettings.allowed_durations, originalSettings.paid_price_3_kurus,
        originalSettings.paid_price_5_kurus, originalSettings.paid_price_7_kurus, originalSettings.paid_price_10_kurus,
        originalSettings.updated_by, originalSettings.updated_at]);
    }
    if (originalBankSettings) {
      await cleanup.query(`UPDATE community_chat_membership_settings SET bank_name=$1,iban=$2,
        payee_name=$3,payment_description=$4 WHERE id=true`,
      [originalBankSettings.bank_name, originalBankSettings.iban,
        originalBankSettings.payee_name, originalBankSettings.payment_description]);
    }
    await cleanup.query('COMMIT');
  } catch (error) {
    await cleanup.query('ROLLBACK');
    throw error;
  } finally {
    cleanup.release();
    for (const path of receiptPaths) {
      await communityChatRoomProofObject(path).delete({ ignoreNotFound: true }).catch(() => {});
    }
    await pool.end();
  }
}

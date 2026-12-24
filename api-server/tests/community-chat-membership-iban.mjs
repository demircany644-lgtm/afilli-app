import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pool, COMMUNITY_CHAT_SHARED_ROOM_ID } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { communityChatRoomProofObject } from '../src/lib/bulletin-storage.ts';
import { sweepDueCommunityChatMembershipActivationNotices } from '../src/lib/community-chat-membership-notices.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development sessions only');
}

const tag = randomUUID().replaceAll('-', '');
const users = ['member-a', 'member-b', 'reader', 'admin', 'superadmin'].map((name) => `af_iban_${tag}_${name}`);
const emails = users.map((_, index) => `iban-${index}-${tag}@example.com`);
const password = `Synthetic-${randomUUID()}`;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const createdRequestIds = [];
const createdRoomIds = [];
const createdProofPaths = [];
let checks = 0;

async function api(path, token = null, method = 'GET', data, expected = 200, client = 'native') {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': client,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.clone().text();
  assert.equal(response.status, expected, `${method} ${path} expected ${expected}, got ${response.status}: ${text}`);
  checks++;
  return expected === 204 ? null : (text ? JSON.parse(text) : null);
}

async function concurrentApi(path, token, method, data) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(data),
  });
  const text = await response.text();
  checks++;
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function waitUntilDatabaseTime(timestamp) {
  await pool.query(
    `SELECT pg_sleep(GREATEST(
      0::double precision,
      EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))::double precision + 0.2
    ))`,
    [new Date(timestamp).toISOString()],
  );
}

async function rawGet(path, token, expected = 200) {
  const response = await fetch(base + path, {
    method: 'GET',
    headers: {
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  assert.equal(response.status, expected, `GET ${path} expected ${expected}, got ${response.status}`);
  checks++;
  return response;
}

async function makeSyntheticReceipt(seedByte, format = 'png') {
  const img = sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: (seedByte * 37) % 255, g: (seedByte * 73) % 255, b: (seedByte * 113) % 255 },
    },
  });
  return format === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 90 }).toBuffer();
}

async function uploadReceipt(requestId, token, buffer, contentType, expectedCompleteStatus = 200) {
  const clientId = randomUUID();
  const signed = await api(`/community-chat/payment-requests/${requestId}/receipt`, token, 'POST', {
    clientId, contentType, size: buffer.length,
  }, 200);
  assert.equal(signed.ready, false);
  assert.ok(signed.uploadUrl, 'signed uploadUrl must be returned');
  const putRes = await fetch(signed.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: buffer,
  });
  assert.ok(putRes.ok, `Receipt PUT failed with status ${putRes.status}`);
  checks++;
  createdProofPaths.push(`${requestId}/${clientId}/source`, `${requestId}/${clientId}/receipt.jpg`);
  return api(`/community-chat/payment-requests/${requestId}/receipt/complete`, token, 'POST', {
    clientId,
  }, expectedCompleteStatus);
}

async function createProfileProductRequest(token, profileProductKey, bankReferenceSuffix, seedByte) {
  const request = await api('/community-chat/payment-requests', token, 'POST', {
    clientId: randomUUID(), purpose: 'profile_product', profileProductKey,
  }, 201, 'web');
  createdRequestIds.push(request.request.id);
  await api(`/community-chat/payment-requests/${request.request.id}/transfer`, token, 'PATCH', {
    paymentDate: '2026-12-10', bankReference: `PROFILE-${tag.slice(0, 8)}-${bankReferenceSuffix}`,
  }, 200);
  const receipt = await makeSyntheticReceipt(seedByte, 'png');
  await uploadReceipt(request.request.id, token, receipt, 'image/png', 200);
  return request;
}

const originalSettings = (await pool.query(
  `SELECT bank_name,iban,payee_name,payment_description,profile_premium_price_try,writer_badge_price_try,
    master_writer_badge_price_try,room_fee_try,room_duration_days,features
   FROM community_chat_membership_settings WHERE id=true`,
)).rows[0] ?? null;
const originalPlans = (await pool.query(
  'SELECT id,plan_key,tier,name,price_try,duration_days,features,enabled,sort_order FROM community_chat_membership_plans ORDER BY sort_order,created_at,id',
)).rows;

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [
      users[index], `IBAN Test ${index + 1} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(
      'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role) VALUES($1,$2,$3,true,$4)',
      [users[index], emails[index], passwordHash, index === 3 ? 'admin' : index === 4 ? 'superadmin' : 'user'],
    );
  }
  const sessions = await Promise.all(emails.map((email) => api('/auth/login', null, 'POST', { email, password })));
  const [memberA, memberB, reader, admin, superadmin] = sessions.map((session) => session.token);

  // 1. Admin-only settings access & configuration
  await api('/admin/community-chat/membership-settings', reader, 'GET', undefined, 403);
  await api('/admin/community-chat/membership-settings', admin, 'GET', undefined, 403);
  const currentAdminSettings = await api('/admin/community-chat/membership-settings', superadmin, 'GET', undefined, 200);
  const testIban = 'TR330006100519786457841326';
  const vipPlanKey = `vip-test-${tag.slice(0, 8)}`;
  const premiumPlanKey = `prem-test-${tag.slice(0, 8)}`;

  const updatedSettings = await api('/admin/community-chat/membership-settings', superadmin, 'PUT', {
    bankName: 'Test Bankası A.Ş.',
    iban: testIban,
    payeeName: 'Afilli Test Hesabı',
    paymentDescription: 'Açıklamaya referans kodunu yazınız.',
    profilePremiumPriceTry: 1000,
    writerBadgePriceTry: 200,
    masterWriterBadgePriceTry: 400,
    roomFeeTry: 250,
    roomDurationDays: 30,
    plans: [
      ...originalPlans.map((p) => ({
        id: p.id, planKey: p.plan_key, tier: p.tier, name: p.name, priceTry: Number(p.price_try),
        durationDays: Number(p.duration_days), features: Array.isArray(p.features) ? p.features : [],
        enabled: p.enabled, sortOrder: Number(p.sort_order),
      })),
      {
        planKey: vipPlanKey, tier: 'vip', name: 'Aylık VIP Sohbet', priceTry: 99, durationDays: 30,
        features: ['VIP rozeti', 'Özel mesaj balonu', 'Özel tepkiler'], enabled: true, sortOrder: 1,
      },
      {
        planKey: premiumPlanKey, tier: 'premium', name: 'Aylık Premium Sohbet', priceTry: 199, durationDays: 45,
        features: ['Premium rozeti', 'Mesaj vurgulama', 'Uzun sesli mesaj'], enabled: true, sortOrder: 2,
      },
    ],
    features: currentAdminSettings.features.map((f) => ({ ...f, enabled: true })),
  }, 200);
  assert.equal(updatedSettings.iban, testIban);
  assert.equal(updatedSettings.roomFeeTry, 250);
  assert.equal(updatedSettings.profilePremiumPriceTry, 1000);

  // 2. IBAN privacy and profile product prices: public overview never leaks bank details
  const overviewBefore = await api('/community-chat/membership', memberA, 'GET', undefined, 200);
  assert.equal(overviewBefore.membership, null);
  assert.equal('iban' in overviewBefore, false, 'IBAN must not be exposed on general overview');
  assert.ok(overviewBefore.plans.some((p) => p.planKey === vipPlanKey));
  assert.deepEqual(overviewBefore.profilePrices, {
    afilliPremiumTry: 1000, writerBadgeTry: 200, masterWriterBadgeTry: 400,
  });
  await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: randomUUID(), purpose: 'profile_product', profileProductKey: 'writer_badge_writer',
  }, 403, 'native');
  await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: randomUUID(), purpose: 'membership', planKey: vipPlanKey,
  }, 403, 'native');
  await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: randomUUID(), purpose: 'book_promotion', promotionBookId: randomUUID(), durationDays: 3,
  }, 403, 'native');
  await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: randomUUID(), purpose: 'room', roomTitle: `Native ${tag.slice(0, 6)}`,
  }, 403, 'native');

  // 3. Web profile-product requests use administrator prices and grant only after bank/receipt approval
  const writerBadgeRequest = await createProfileProductRequest(memberA, 'writer_badge_writer', 'BADGE', 7);
  assert.equal(writerBadgeRequest.request.profileProductKey, 'writer_badge_writer');
  assert.equal(writerBadgeRequest.request.amountTry, 200);
  assert.equal(writerBadgeRequest.request.planName, 'Yazar Rozeti');
  await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: randomUUID(), purpose: 'profile_product', profileProductKey: 'writer_badge_master',
  }, 409, 'web');
  const productQueue = await api('/admin/community-chat/payment-requests?purpose=profile_product', superadmin, 'GET', undefined, 200);
  assert.ok(productQueue.some((item) => item.id === writerBadgeRequest.request.id));
  assert.ok(productQueue.every((item) => item.purpose === 'profile_product'));
  const writerBadgeApproved = await api(`/admin/community-chat/payment-requests/${writerBadgeRequest.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Rozet ödemesi banka hareketinde doğrulandı.',
  }, 200);
  assert.equal(writerBadgeApproved.status, 'approved');
  const memberANotifications = await api('/book-notifications', memberA, 'GET', undefined, 200);
  const writerBadgeNotice = memberANotifications.items.find((item) =>
    item.kind === 'profile_product' && item.body.includes('Yazar Rozeti'));
  assert.ok(writerBadgeNotice?.body.includes('onaylandı') && writerBadgeNotice.body.includes('etkinleştirildi'));
  assert.equal(writerBadgeNotice.actorId, users[0]);
  for (const privateField of ['referenceCode', 'bankReference', 'paymentDate', 'amountTry', 'receiptClientId']) {
    assert.equal(privateField in writerBadgeNotice, false, `profile-product notice must not expose ${privateField}`);
  }
  const memberBInboxBeforeDecision = await api('/book-notifications', memberB, 'GET', undefined, 200);
  assert.ok(!memberBInboxBeforeDecision.items.some((item) => item.id === writerBadgeNotice.id),
    'another account must never receive the purchaser notification');
  const writerProfile = await api(`/profiles/${users[0]}`, memberA, 'GET', undefined, 200);
  assert.ok(writerProfile.purchasedWriterBadges.includes('writer'));
  await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: randomUUID(), purpose: 'profile_product', profileProductKey: 'writer_badge_writer',
  }, 409, 'web');

  const premiumProductRequest = await createProfileProductRequest(reader, 'afilli_premium', 'PREMIUM', 8);
  assert.equal(premiumProductRequest.request.amountTry, 1000);
  assert.equal(premiumProductRequest.request.durationDays, 30);
  const premiumProductApproved = await api(`/admin/community-chat/payment-requests/${premiumProductRequest.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Afilli Premium ödemesi banka hareketinde doğrulandı.',
  }, 200);
  assert.equal(premiumProductApproved.status, 'approved');
  const premiumProfile = await api('/my-profile', reader, 'GET', undefined, 200);
  assert.equal(premiumProfile.premium, true);
  const premiumPeriod = await pool.query(
    `SELECT source,status,started_at,expires_at FROM premium_memberships WHERE user_id=$1`,
    [users[2]],
  );
  assert.equal(premiumPeriod.rows[0].source, 'paid');
  assert.equal(premiumPeriod.rows[0].status, 'active');
  assert.ok(Math.abs(
    new Date(premiumPeriod.rows[0].expires_at).getTime() - new Date(premiumPeriod.rows[0].started_at).getTime()
      - 30 * 24 * 60 * 60 * 1000,
  ) < 5000);

  const rejectedBadgeRequest = await createProfileProductRequest(memberB, 'writer_badge_master', 'REJECT', 9);
  assert.equal(rejectedBadgeRequest.request.amountTry, 400);
  const rejectedBadge = await api(`/admin/community-chat/payment-requests/${rejectedBadgeRequest.request.id}`, superadmin, 'PUT', {
    decision: 'reject', reason: 'Banka hareketi eşleşmedi.',
  }, 200);
  assert.equal(rejectedBadge.status, 'rejected');
  const rejectedBadgeRetry = await pool.query(
    'SELECT retry_after,decided_at FROM community_chat_payment_requests WHERE id=$1',
    [rejectedBadgeRequest.request.id],
  );
  const rejectedBadgeRetryMs = new Date(rejectedBadgeRetry.rows[0].retry_after).getTime()
    - new Date(rejectedBadgeRetry.rows[0].decided_at).getTime();
  assert.ok(Math.abs(rejectedBadgeRetryMs - 24 * 60 * 60 * 1000) < 5000,
    'rejection must schedule the next application exactly 24 hours later');
  const memberBNotifications = await api('/book-notifications', memberB, 'GET', undefined, 200);
  const rejectedBadgeNotice = memberBNotifications.items.find((item) =>
    item.kind === 'profile_product' && item.body.includes('Usta Yazar Rozeti'));
  assert.ok(rejectedBadgeNotice?.body.includes('reddedildi') && rejectedBadgeNotice.body.includes('Erişim tanımlanmadı'));
  assert.ok(!rejectedBadgeNotice.body.includes('Banka hareketi eşleşmedi.'), 'private payment review reasons stay out of notices');
  const memberANotificationsAfterRejection = await api('/book-notifications', memberA, 'GET', undefined, 200);
  assert.ok(!memberANotificationsAfterRejection.items.some((item) => item.id === rejectedBadgeNotice.id),
    'rejection notice must stay with its purchaser');
  const rejectedBadgeProfile = await api(`/profiles/${users[1]}`, memberB, 'GET', undefined, 200);
  assert.ok(!rejectedBadgeProfile.purchasedWriterBadges.includes('master'));
  const retryDeadline = new Date(Date.now() + 60_000);
  await pool.query('UPDATE community_chat_payment_requests SET retry_after=$2 WHERE id=$1',
    [rejectedBadgeRequest.request.id, retryDeadline]);
  const blockedRetryClientId = randomUUID();
  const blockedRetry = await api('/community-chat/payment-requests', memberB, 'POST', {
    clientId: blockedRetryClientId, purpose: 'profile_product', profileProductKey: 'writer_badge_master',
  }, 409, 'web');
  assert.equal(blockedRetry.code, 'payment_reapplication_wait');
  assert.equal(blockedRetry.retryAfter, retryDeadline.toISOString());
  assert.match(blockedRetry.error, /yeniden başvuramazsın/);
  assert.equal((await pool.query('SELECT 1 FROM community_chat_payment_requests WHERE client_id=$1',
    [blockedRetryClientId])).rowCount, 0, 'a blocked retry must not create another payment request');

  await pool.query('UPDATE community_chat_payment_requests SET retry_after=$2 WHERE id=$1',
    [rejectedBadgeRequest.request.id, new Date(Date.now() - 60_000)]);
  const permittedRetry = await api('/community-chat/payment-requests', memberB, 'POST', {
    clientId: randomUUID(), purpose: 'profile_product', profileProductKey: 'writer_badge_master',
  }, 201, 'web');
  createdRequestIds.push(permittedRetry.request.id);
  assert.equal(permittedRetry.request.status, 'awaiting_payment');

  // 4. Create membership payment request & resume checkout
  const clientId1 = randomUUID();
  const created1 = await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: clientId1, purpose: 'membership', planKey: vipPlanKey,
  }, 201, 'web');
  createdRequestIds.push(created1.request.id);
  assert.equal(created1.request.status, 'awaiting_payment');
  assert.equal(created1.bank.iban, testIban);
  assert.equal(created1.bank.amountTry, 99);
  assert.ok(created1.bank.referenceCode.startsWith('AF-'));

  const resumed = await api(`/community-chat/payment-requests/${created1.request.id}/checkout`, memberA, 'GET', undefined, 200);
  assert.equal(resumed.bank.iban, testIban);
  assert.equal(resumed.bank.referenceCode, created1.bank.referenceCode);
  await api(`/community-chat/payment-requests/${created1.request.id}/checkout`, reader, 'GET', undefined, 404);

  // 4. Cannot approve before transfer details & receipt
  await api(`/admin/community-chat/payment-requests/${created1.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Dekontsuz onay denemesi',
  }, 409);

  // 5. Submit transfer details & PNG receipt (verifies PNG -> JPEG normalization + constraint)
  const bankRef1 = `EFT-${tag.slice(0, 10)}-1`;
  const afterTransfer1 = await api(`/community-chat/payment-requests/${created1.request.id}/transfer`, memberA, 'PATCH', {
    paymentDate: '2026-12-10', bankReference: bankRef1,
  }, 200);
  assert.equal(afterTransfer1.status, 'awaiting_receipt');
  assert.equal('receiptClientId' in afterTransfer1, false, 'transfer response must not expose internal receiptClientId');
  await rawGet(`/community-chat/payment-requests/${created1.request.id}/receipt`, superadmin, 404);
  await api(`/admin/community-chat/payment-requests/${created1.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Banka ödemesi kontrol edildi.',
  }, 409);

  const receiptBuf1 = await makeSyntheticReceipt(1, 'png');
  const receiptDone1 = await uploadReceipt(created1.request.id, memberA, receiptBuf1, 'image/png', 200);
  assert.equal(receiptDone1.ready, true);

  // 6. Unauthorized users cannot view queue, view receipt, or decide
  await api('/admin/community-chat/payment-requests', reader, 'GET', undefined, 403);
  await api('/admin/community-chat/payment-requests', admin, 'GET', undefined, 403);
  await rawGet(`/community-chat/payment-requests/${created1.request.id}/receipt`, reader, 403);
  await rawGet(`/community-chat/payment-requests/${created1.request.id}/receipt`, admin, 403);
  await api(`/admin/community-chat/payment-requests/${created1.request.id}`, reader, 'PUT', {
    decision: 'approve', reason: 'Yetkisiz onay',
  }, 403);
  await api(`/admin/community-chat/payment-requests/${created1.request.id}`, admin, 'PUT', {
    decision: 'approve', reason: 'Normal yönetici onay veremez',
  }, 403);

  // Owner and superadmin CAN view the receipt
  const ownerReceiptRes = await rawGet(`/community-chat/payment-requests/${created1.request.id}/receipt`, memberA, 200);
  assert.equal(ownerReceiptRes.headers.get('content-type'), 'image/jpeg');
  const adminReceiptRes = await rawGet(`/community-chat/payment-requests/${created1.request.id}/receipt`, superadmin, 200);
  assert.equal(adminReceiptRes.headers.get('content-type'), 'image/jpeg');
  const adminReceiptBytes = Buffer.from(await adminReceiptRes.arrayBuffer());
  assert.ok(adminReceiptBytes.length > 3);
  assert.deepEqual(adminReceiptBytes.subarray(0, 3), Buffer.from([0xff, 0xd8, 0xff]), 'authorized receipt response must contain a JPEG image');
  await api(`/admin/community-chat/payment-requests/${created1.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: '   ',
  }, 400);

  // 7. Duplicate receipt & duplicate bank reference prevention across users
  const createdDup = await api('/community-chat/payment-requests', memberB, 'POST', {
    clientId: randomUUID(), purpose: 'membership', planKey: vipPlanKey,
  }, 201, 'web');
  createdRequestIds.push(createdDup.request.id);
  await api(`/community-chat/payment-requests/${createdDup.request.id}/transfer`, memberB, 'PATCH', {
    paymentDate: '2026-12-10', bankReference: bankRef1,
  }, 409);
  const bankRef2 = `EFT-${tag.slice(0, 10)}-2`;
  await api(`/community-chat/payment-requests/${createdDup.request.id}/transfer`, memberB, 'PATCH', {
    paymentDate: '2026-12-10', bankReference: bankRef2,
  }, 200);
  // Uploading the exact same receipt image must be rejected with 409
  await uploadReceipt(createdDup.request.id, memberB, receiptBuf1, 'image/png', 409);

  // 8. Superadmin rejects memberB's request (after uploading unique receipt) -> notice sent, no membership
  const receiptBuf2 = await makeSyntheticReceipt(2, 'jpeg');
  await uploadReceipt(createdDup.request.id, memberB, receiptBuf2, 'image/jpeg', 200);
  const rejected = await api(`/admin/community-chat/payment-requests/${createdDup.request.id}`, superadmin, 'PUT', {
    decision: 'reject', reason: 'Banka hareketi eşleşmedi.',
  }, 200);
  assert.equal(rejected.status, 'rejected');
  const memberBState = await api('/community-chat/membership', memberB, 'GET', undefined, 200);
  assert.equal(memberBState.membership, null);
  const memberBRooms = await api('/community-chat/rooms', memberB, 'GET', undefined, 200);
  assert.ok(memberBRooms.roomNotices.some((n) => n.kind === 'membership_rejected'));

  // 9. Superadmin approves memberA's VIP membership -> active, accurate start/end dates, notice sent
  const approved = await api(`/admin/community-chat/payment-requests/${created1.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Banka havalesi doğrulandı.',
  }, 200);
  assert.equal(approved.status, 'approved');
  assert.ok(approved.resultId);

  const memberAAfter = await api('/community-chat/membership', memberA, 'GET', undefined, 200);
  assert.equal(memberAAfter.membership?.tier, 'vip');
  const durationMs = new Date(memberAAfter.membership.expiresAt).getTime() - new Date(memberAAfter.membership.startsAt).getTime();
  assert.ok(Math.abs(durationMs - 30 * 24 * 60 * 60 * 1000) < 5000, 'VIP duration should be 30 days');
  const memberARooms = await api('/community-chat/rooms', memberA, 'GET', undefined, 200);
  assert.ok(memberARooms.roomNotices.some((n) => n.kind === 'membership_approved'));

  // 10. Cross-device sync: second login for memberA sees the exact same membership
  const secondDevice = await api('/auth/login', null, 'POST', { email: emails[0], password }, 200);
  const syncedMembership = await api('/community-chat/membership', secondDevice.token, 'GET', undefined, 200);
  assert.equal(syncedMembership.membership?.id, memberAAfter.membership.id);
  assert.equal(syncedMembership.membership?.tier, 'vip');

  // 11. VIP benefits work in shared room, and VIP NEVER grants moderation/admin privileges
  // VIP cannot save Premium-only violet avatarFrame
  await api('/community-chat/membership/preferences', memberA, 'PUT', {
    bubbleTheme: 'rose', textColor: 'gold', font: 'serif', effect: 'glow', avatarFrame: 'violet',
  }, 403);
  const savedPrefs = await api('/community-chat/membership/preferences', memberA, 'PUT', {
    bubbleTheme: 'rose', textColor: 'gold', font: 'serif', effect: 'glow', avatarFrame: 'gold',
  }, 200);
  assert.equal(savedPrefs.bubbleTheme, 'rose');
  assert.equal(savedPrefs.avatarFrame, 'gold');

  const vipMessage = await api('/community-chat/messages', memberA, 'POST', {
    clientId: randomUUID(), roomId: COMMUNITY_CHAT_SHARED_ROOM_ID, body: 'VIP test mesajı',
  }, 201);
  assert.equal(vipMessage.sender.membershipTier, 'vip');
  assert.equal(vipMessage.sender.avatarFrame, 'gold');

  // VIP reaction allowed for memberA, blocked for non-VIP reader
  await api(`/community-chat/messages/${vipMessage.id}/reaction`, memberA, 'PUT', { emoji: '✨' }, 200);
  await api(`/community-chat/messages/${vipMessage.id}/reaction`, reader, 'PUT', { emoji: '✨' }, 403);

  // VIP must NOT get moderation or admin powers
  await api(`/admin/community-chat/mutes/${users[2]}`, memberA, 'PUT', {
    mutedUntil: new Date(Date.now() + 3600_000).toISOString(), reason: 'VIP susturamaz',
  }, 403);

  // 12. Paid private room flow: old free endpoint blocked, paid room payment -> approval -> owner can mute only own room
  await api('/community-chat/room-requests', memberB, 'POST', {
    title: 'Ücretsiz Oda Denemesi', description: 'Reddedilmeli',
  }, 410);

  const roomPayment = await api('/community-chat/payment-requests', memberB, 'POST', {
    clientId: randomUUID(), purpose: 'room', roomTitle: `Ücretli Oda ${tag.slice(0, 6)}`, roomDescription: 'IBAN onaylı özel oda',
  }, 201, 'web');
  createdRequestIds.push(roomPayment.request.id);
  assert.equal(roomPayment.request.amountTry, 250);
  await api(`/community-chat/payment-requests/${roomPayment.request.id}/transfer`, memberB, 'PATCH', {
    paymentDate: '2026-12-10', bankReference: `ROOM-EFT-${tag.slice(0, 8)}`,
  }, 200);
  const receiptBuf3 = await makeSyntheticReceipt(3, 'png');
  await uploadReceipt(roomPayment.request.id, memberB, receiptBuf3, 'image/png', 200);
  const approvedRoomReq = await api(`/admin/community-chat/payment-requests/${roomPayment.request.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Oda ücreti banka hesabında doğrulandı.',
  }, 200);
  assert.equal(approvedRoomReq.status, 'approved');
  assert.ok(approvedRoomReq.resultId);
  createdRoomIds.push(approvedRoomReq.resultId);

  // Owner can mute reader inside their own room, but NOT in the shared room
  await api(`/community-chat/rooms/${approvedRoomReq.resultId}/mutes/${users[2]}`, memberB, 'PUT', {
    mutedUntil: new Date(Date.now() + 3600_000).toISOString(), reason: 'Kendi odasında susturma',
  }, 200);
  await api(`/community-chat/rooms/${COMMUNITY_CHAT_SHARED_ROOM_ID}/mutes/${users[2]}`, memberB, 'PUT', {
    mutedUntil: new Date(Date.now() + 3600_000).toISOString(), reason: 'Ana odada susturma yetkisi yok',
  }, 403);

  // 13. Superadmin can reject an awaiting_payment request (prevents checkout deadlock)
  const abandonedReq = await api('/community-chat/payment-requests', reader, 'POST', {
    clientId: randomUUID(), purpose: 'membership', planKey: vipPlanKey,
  }, 201, 'web');
  createdRequestIds.push(abandonedReq.request.id);
  const rejectedAbandoned = await api(`/admin/community-chat/payment-requests/${abandonedReq.request.id}`, superadmin, 'PUT', {
    decision: 'reject', reason: 'Kullanıcı yanlış paket seçti, talep iptal edildi.',
  }, 200);
  assert.equal(rejectedAbandoned.status, 'rejected');
  const rejectedProfile = await api('/community-chat/membership', reader, 'GET', undefined, 200);
  assert.equal(rejectedProfile.membership, null, 'a rejected request must not be shown as an active subscription');

  // Manual assignments use the configured package and explicit server dates.
  const grantStart = new Date(Date.now() - 60_000).toISOString();
  const grantEnd = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  const grantBody = {
    planKey: vipPlanKey, startsAt: grantStart, expiresAt: grantEnd,
    reason: 'Yönetici onaylı örnek üyelik.',
  };
  await api(`/admin/community-chat/memberships/${users[2]}`, reader, 'POST', grantBody, 403);
  await api(`/admin/accounts/${users[2]}`, reader, 'PATCH', {
    role: 'superadmin', reason: 'Kullanıcı kendi rolünü yükseltemez.',
  }, 403);
  await api(`/admin/community-chat/memberships/${users[2]}`, admin, 'POST', grantBody, 403);
  await api(`/admin/community-chat/memberships/${users[2]}`, superadmin, 'POST', {
    ...grantBody, expiresAt: new Date(Date.now() + 366 * 24 * 60 * 60 * 1000).toISOString(),
  }, 400);
  const manualGrant = await api(`/admin/community-chat/memberships/${users[2]}`, superadmin, 'POST', grantBody, 201);
  assert.equal(manualGrant.tier, 'vip');
  assert.equal(manualGrant.planName, 'Aylık VIP Sohbet');
  assert.equal(new Date(manualGrant.startsAt).getTime(), new Date(grantStart).getTime());
  assert.equal(new Date(manualGrant.expiresAt).getTime(), new Date(grantEnd).getTime());
  const immediateGrantNotice = await pool.query(
    'SELECT kind,message FROM community_chat_room_notices WHERE event_key=$1',
    [`chat-membership:${manualGrant.id}:granted`],
  );
  assert.equal(immediateGrantNotice.rows[0]?.kind, 'membership_approved');
  assert.match(immediateGrantNotice.rows[0]?.message ?? '', /etkinleştirildi/);
  const activeReaderMembership = await api('/community-chat/membership', reader, 'GET', undefined, 200);
  assert.equal(activeReaderMembership.membership.id, manualGrant.id);
  const grantRoster = await api('/admin/community-chat/memberships', superadmin, 'GET', undefined, 200);
  const readerRosterRecord = grantRoster.items.find((membership) => membership.userId === users[2] && membership.tier === 'vip');
  assert.equal(readerRosterRecord.accountRole, 'user', 'subscription tier must not replace the account role');
  assert.equal(readerRosterRecord.active, true);
  assert.equal((await pool.query('SELECT role FROM afilli_auth_accounts WHERE user_id=$1', [users[2]])).rows[0].role, 'user');

  // Expired records remain in history but stop appearing as active.
  await pool.query('UPDATE community_chat_memberships SET expires_at=clock_timestamp()-interval \'1 second\' WHERE id=$1', [manualGrant.id]);
  const expiredReaderMembership = await api('/community-chat/membership', reader, 'GET', undefined, 200);
  assert.equal(expiredReaderMembership.membership, null);
  const expiredRoster = await api('/admin/community-chat/memberships', superadmin, 'GET', undefined, 200);
  const expiredRecord = expiredRoster.items.find((membership) => membership.userId === users[2] && membership.id === manualGrant.id);
  assert.equal(expiredRecord.active, false);

  // Future-dated Premium assignments stay inactive until the start boundary, then expire without losing history.
  const futureStartMs = Date.now() + 5_000;
  const futureEndMs = futureStartMs + 5_000;
  const futureStart = new Date(futureStartMs).toISOString();
  const futureEnd = new Date(futureEndMs).toISOString();
  const futureGrant = await api(`/admin/community-chat/memberships/${users[2]}`, superadmin, 'POST', {
    ...grantBody, planKey: premiumPlanKey, startsAt: futureStart, expiresAt: futureEnd,
  }, 201);
  assert.equal(futureGrant.tier, 'premium');
  assert.equal(futureGrant.planName, 'Aylık Premium Sohbet');
  const scheduledGrantNotices = await pool.query(
    `SELECT kind,event_key,message FROM community_chat_room_notices
      WHERE recipient_id=$1 AND event_key LIKE $2 ORDER BY event_key`,
    [users[2], `chat-membership:${futureGrant.id}:%`],
  );
  assert.equal(scheduledGrantNotices.rowCount, 1);
  assert.equal(scheduledGrantNotices.rows[0].kind, 'membership_approved');
  assert.equal(scheduledGrantNotices.rows[0].event_key, `chat-membership:${futureGrant.id}:scheduled`);
  assert.match(scheduledGrantNotices.rows[0].message, /başlayacak/);
  assert.doesNotMatch(scheduledGrantNotices.rows[0].message, /etkinleştirildi|artık etkin/);
  const futureProfile = await api('/community-chat/membership', reader, 'GET', undefined, 200);
  assert.equal(futureProfile.membership, null);
  assert.equal(futureProfile.scheduledMembership.id, futureGrant.id);
  assert.equal(futureProfile.scheduledMembership.tier, 'premium');
  assert.equal(new Date(futureProfile.scheduledMembership.startsAt).getTime(), futureStartMs);
  assert.equal(new Date(futureProfile.scheduledMembership.expiresAt).getTime(), futureEndMs);
  const futureRoster = await api('/admin/community-chat/memberships', superadmin, 'GET', undefined, 200);
  const scheduledRosterRecord = futureRoster.items.find((membership) => membership.id === futureGrant.id);
  assert.equal(scheduledRosterRecord.active, false);

  const premiumPreferences = {
    bubbleTheme: 'glass', textColor: 'violet', font: 'serif', effect: 'celebration', avatarFrame: 'violet',
  };
  await api('/community-chat/membership/preferences', reader, 'PUT', premiumPreferences, 403);
  const beforeStartMessage = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: COMMUNITY_CHAT_SHARED_ROOM_ID, body: 'Gelecek üyelik henüz başlamadı',
  }, 201);
  assert.equal(beforeStartMessage.sender.membershipTier, null);
  assert.equal(beforeStartMessage.sender.avatarFrame, null);
  await pool.query(
    `INSERT INTO chat_room_presence(room_id,user_id,connection_id,expires_at)
     VALUES($1::uuid,$2,$3::uuid,clock_timestamp()+interval '2 minutes')`,
    [COMMUNITY_CHAT_SHARED_ROOM_ID, users[2], randomUUID()],
  );
  const onlineBeforeStart = await api(
    `/community-chat/online?roomId=${COMMUNITY_CHAT_SHARED_ROOM_ID}`, reader, 'GET', undefined, 200,
  );
  const scheduledOnlineUser = onlineBeforeStart.items.find((user) => user.id === users[2]);
  assert.ok(scheduledOnlineUser);
  assert.equal(scheduledOnlineUser.membershipTier, null);
  assert.equal(scheduledOnlineUser.avatarFrame, null);

  await waitUntilDatabaseTime(futureStart);
  assert.ok([0, 1].includes(await sweepDueCommunityChatMembershipActivationNotices()));
  assert.equal(await sweepDueCommunityChatMembershipActivationNotices(), 0, 'activation notice must be idempotent');
  const activatedGrantNotices = await pool.query(
    `SELECT kind,event_key,message FROM community_chat_room_notices
      WHERE recipient_id=$1 AND event_key LIKE $2 ORDER BY event_key`,
    [users[2], `chat-membership:${futureGrant.id}:%`],
  );
  assert.equal(activatedGrantNotices.rowCount, 2);
  const activationNotice = activatedGrantNotices.rows.find(
    (notice) => notice.event_key === `chat-membership:${futureGrant.id}:activated`,
  );
  assert.ok(activationNotice);
  assert.match(activationNotice.message, /artık etkin/);
  const activeFutureProfile = await api('/community-chat/membership', reader, 'GET', undefined, 200);
  assert.equal(activeFutureProfile.membership.id, futureGrant.id);
  assert.equal(activeFutureProfile.membership.tier, 'premium');
  assert.equal(new Date(activeFutureProfile.membership.startsAt).getTime(), futureStartMs);
  assert.equal(new Date(activeFutureProfile.membership.expiresAt).getTime(), futureEndMs);
  assert.equal(activeFutureProfile.scheduledMembership, null);
  assert.equal(activeFutureProfile.preferences.canCustomize, true);
  const savedPremiumPreferences = await api(
    '/community-chat/membership/preferences', reader, 'PUT', premiumPreferences, 200,
  );
  assert.equal(savedPremiumPreferences.bubbleTheme, 'glass');
  assert.equal(savedPremiumPreferences.textColor, 'violet');
  assert.equal(savedPremiumPreferences.effect, 'celebration');
  assert.equal(savedPremiumPreferences.avatarFrame, 'violet');
  const afterStartMessage = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: COMMUNITY_CHAT_SHARED_ROOM_ID, body: 'Premium üyelik başladı',
  }, 201);
  assert.equal(afterStartMessage.sender.membershipTier, 'premium');
  assert.equal(afterStartMessage.sender.avatarFrame, 'violet');
  const onlineAfterStart = await api(
    `/community-chat/online?roomId=${COMMUNITY_CHAT_SHARED_ROOM_ID}`, reader, 'GET', undefined, 200,
  );
  const activeOnlineUser = onlineAfterStart.items.find((user) => user.id === users[2]);
  assert.equal(activeOnlineUser?.membershipTier, 'premium');
  assert.equal(activeOnlineUser?.avatarFrame, 'violet');
  const activeFutureRoster = await api('/admin/community-chat/memberships', superadmin, 'GET', undefined, 200);
  assert.equal(activeFutureRoster.items.find((membership) => membership.id === futureGrant.id).active, true);

  await waitUntilDatabaseTime(futureEnd);
  const expiredFutureProfile = await api('/community-chat/membership', reader, 'GET', undefined, 200);
  assert.equal(expiredFutureProfile.membership, null);
  assert.equal(expiredFutureProfile.scheduledMembership, null);
  assert.equal(expiredFutureProfile.preferences.canCustomize, false);
  assert.equal(expiredFutureProfile.preferences.avatarFrame, 'none');
  await api('/community-chat/membership/preferences', reader, 'PUT', premiumPreferences, 403);
  const onlineAfterExpiry = await api(
    `/community-chat/online?roomId=${COMMUNITY_CHAT_SHARED_ROOM_ID}`, reader, 'GET', undefined, 200,
  );
  const expiredOnlineUser = onlineAfterExpiry.items.find((user) => user.id === users[2]);
  assert.equal(expiredOnlineUser?.membershipTier, null);
  assert.equal(expiredOnlineUser?.avatarFrame, null);
  const expiredFutureRoster = await api('/admin/community-chat/memberships', superadmin, 'GET', undefined, 200);
  const expiredFutureRecord = expiredFutureRoster.items.find((membership) => membership.id === futureGrant.id);
  assert.equal(expiredFutureRecord.active, false);
  assert.equal(expiredFutureRecord.revokedAt, null);
  assert.equal(new Date(expiredFutureRecord.startsAt).getTime(), futureStartMs);
  assert.equal(new Date(expiredFutureRecord.expiresAt).getTime(), futureEndMs);
  const preservedFutureHistory = await pool.query(
    'SELECT starts_at,expires_at,revoked_at FROM community_chat_memberships WHERE id=$1',
    [futureGrant.id],
  );
  assert.equal(preservedFutureHistory.rowCount, 1, 'expired membership must remain in history');
  assert.equal(preservedFutureHistory.rows[0].revoked_at, null);
  assert.equal(new Date(preservedFutureHistory.rows[0].starts_at).getTime(), futureStartMs);
  assert.equal(new Date(preservedFutureHistory.rows[0].expires_at).getTime(), futureEndMs);
  const messageHistoryAfterExpiry = await api(
    `/community-chat/messages?roomId=${COMMUNITY_CHAT_SHARED_ROOM_ID}`, reader, 'GET', undefined, 200,
  );
  const expiredMessage = messageHistoryAfterExpiry.items.find((message) => message.id === afterStartMessage.id);
  assert.ok(expiredMessage, 'messages sent during the membership must remain in history');
  assert.equal(expiredMessage.sender.membershipTier, null);
  assert.equal(expiredMessage.sender.avatarFrame, null);

  // Scheduled assignments can still be revoked without deleting their history.
  const revokeScheduledStart = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const revokeScheduledEnd = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString();
  const revokeScheduledGrant = await api(`/admin/community-chat/memberships/${users[1]}`, superadmin, 'POST', {
    ...grantBody, startsAt: revokeScheduledStart, expiresAt: revokeScheduledEnd,
  }, 201);
  const revokedScheduleNotice = await pool.query(
    `SELECT event_key FROM community_chat_room_notices WHERE recipient_id=$1 AND event_key LIKE $2`,
    [users[1], `chat-membership:${revokeScheduledGrant.id}:%`],
  );
  assert.equal(revokedScheduleNotice.rows[0]?.event_key, `chat-membership:${revokeScheduledGrant.id}:scheduled`);
  const memberBScheduledProfile = await api('/community-chat/membership', memberB, 'GET', undefined, 200);
  assert.equal(memberBScheduledProfile.membership, null);
  assert.equal(memberBScheduledProfile.scheduledMembership.id, revokeScheduledGrant.id);
  await api(`/admin/community-chat/memberships/${users[1]}`, superadmin, 'DELETE', {
    reason: 'Gelecek tarihli atama iptal edildi.',
  }, 200);
  const revokedScheduledHistory = await pool.query(
    'SELECT revoked_at FROM community_chat_memberships WHERE id=$1',
    [revokeScheduledGrant.id],
  );
  assert.ok(revokedScheduledHistory.rows[0].revoked_at, 'revocation must preserve the scheduled membership record');
  const memberBAfterScheduledRevoke = await api('/community-chat/membership', memberB, 'GET', undefined, 200);
  assert.equal(memberBAfterScheduledRevoke.scheduledMembership, null);

  // Concurrent overlapping admin assignments for one user must leave only one record.
  const concurrentStartMs = Date.now() + 2 * 60 * 60 * 1000;
  const concurrentEndMs = concurrentStartMs + 3 * 60 * 60 * 1000;
  const overlappingStartMs = concurrentStartMs + 60 * 60 * 1000;
  const overlappingEndMs = concurrentEndMs + 60 * 60 * 1000;
  const concurrentAssignments = await Promise.all([
    concurrentApi(`/admin/community-chat/memberships/${users[1]}`, superadmin, 'POST', {
      ...grantBody,
      startsAt: new Date(concurrentStartMs).toISOString(),
      expiresAt: new Date(concurrentEndMs).toISOString(),
    }),
    concurrentApi(`/admin/community-chat/memberships/${users[1]}`, superadmin, 'POST', {
      ...grantBody,
      startsAt: new Date(overlappingStartMs).toISOString(),
      expiresAt: new Date(overlappingEndMs).toISOString(),
    }),
  ]);
  assert.deepEqual(
    concurrentAssignments.map(({ status }) => status).sort(),
    [201, 409],
    'exactly one of two concurrent overlapping assignments must be accepted',
  );
  const acceptedConcurrent = concurrentAssignments.find(({ status }) => status === 201);
  assert.ok(acceptedConcurrent?.body?.id, 'the accepted assignment must return its membership');
  const concurrentHistory = await pool.query(
    `SELECT id,starts_at,expires_at FROM community_chat_memberships
      WHERE user_id=$1 AND revoked_at IS NULL
        AND starts_at<$3::timestamptz AND expires_at>$2::timestamptz`,
    [users[1], new Date(concurrentStartMs).toISOString(), new Date(overlappingEndMs).toISOString()],
  );
  assert.equal(concurrentHistory.rowCount, 1, 'the rejected concurrent assignment must leave no membership row');
  assert.equal(concurrentHistory.rows[0].id, acceptedConcurrent.body.id);

  // Exact end-to-start adjacency is not an overlap and remains assignable.
  const adjacentEndMs = new Date(acceptedConcurrent.body.expiresAt).getTime() + 60 * 60 * 1000;
  const adjacentGrant = await api(`/admin/community-chat/memberships/${users[1]}`, superadmin, 'POST', {
    ...grantBody,
    startsAt: new Date(acceptedConcurrent.body.expiresAt).toISOString(),
    expiresAt: new Date(adjacentEndMs).toISOString(),
  }, 201);
  assert.equal(
    new Date(adjacentGrant.startsAt).getTime(),
    new Date(acceptedConcurrent.body.expiresAt).getTime(),
    'an assignment starting exactly when the previous one ends must be accepted',
  );
  const adjacentHistory = await pool.query(
    `SELECT id,starts_at,expires_at FROM community_chat_memberships
      WHERE user_id=$1 AND revoked_at IS NULL AND starts_at >= $2::timestamptz
        AND starts_at < $3::timestamptz`,
    [users[1], new Date(concurrentStartMs).toISOString(), new Date(adjacentEndMs).toISOString()],
  );
  assert.equal(adjacentHistory.rowCount, 2, 'both adjacent assignments must remain in history');

  // 14. Superadmin roster + manual revoke + verify avatarFrame clears immediately after revoke
  const roster = await api('/admin/community-chat/memberships', superadmin, 'GET', undefined, 200);
  assert.ok(roster.items.some((m) => m.userId === users[0] && m.active));
  await api(`/admin/community-chat/memberships/${users[0]}`, superadmin, 'DELETE', {
    reason: 'Test sonrası kaldırma doğrulaması',
  }, 200);
  const afterRevoke = await api('/community-chat/membership', memberA, 'GET', undefined, 200);
  assert.equal(afterRevoke.membership, null);
  const messagesAfterRevoke = await api(`/community-chat/messages?roomId=${COMMUNITY_CHAT_SHARED_ROOM_ID}`, reader, 'GET', undefined, 200);
  const revokedMsg = messagesAfterRevoke.items.find((m) => m.id === vipMessage.id);
  assert.ok(revokedMsg, 'VIP message should still exist in history');
  assert.equal(revokedMsg.sender.membershipTier, null, 'membershipTier must clear after revoke');
  assert.equal(revokedMsg.sender.avatarFrame, null, 'avatarFrame must clear after revoke');

   console.log(`PASS ${checks} IBAN payment checks: profile product pricing and mobile block, receipt approval/rejection and entitlements, chat membership, cross-device sync, VIP benefits, paid private rooms and scoped owner moderation.`);
} finally {
  const cleanupErrors = [];
  try {
    // Delete synthetic proof objects from storage
    await Promise.allSettled(createdProofPaths.map((p) => communityChatRoomProofObject(p).delete({ ignoreNotFound: true })));

    // Restore original settings & plans
    if (originalSettings) {
      await pool.query(
        `UPDATE community_chat_membership_settings SET bank_name=$1,iban=$2,payee_name=$3,
          payment_description=$4,profile_premium_price_try=$5,writer_badge_price_try=$6,
          master_writer_badge_price_try=$7,room_fee_try=$8,room_duration_days=$9,features=$10::jsonb WHERE id=true`,
        [
          originalSettings.bank_name, originalSettings.iban, originalSettings.payee_name,
          originalSettings.payment_description, originalSettings.profile_premium_price_try,
          originalSettings.writer_badge_price_try, originalSettings.master_writer_badge_price_try,
          originalSettings.room_fee_try, originalSettings.room_duration_days, JSON.stringify(originalSettings.features),
        ],
      );
    }
    await pool.query('DELETE FROM community_chat_membership_plans WHERE plan_key LIKE $1 OR plan_key LIKE $2', [
      `vip-test-${tag.slice(0, 8)}`, `prem-test-${tag.slice(0, 8)}`,
    ]);

    // Clean up synthetic test rows in FK-safe order
    await pool.query('DELETE FROM community_chat_room_mutes WHERE user_id=ANY($1::text[]) OR muted_by=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_messages WHERE sender_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_room_notices WHERE recipient_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM profile_purchased_badges WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM premium_memberships WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM premium_applications WHERE user_id=ANY($1::text[])', [users]);
    if (createdRoomIds.length) {
      await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [createdRoomIds]);
    }
    await pool.query('DELETE FROM community_chat_memberships WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM chat_room_presence WHERE user_id=ANY($1::text[])', [users]);
    if (createdRequestIds.length) {
      await pool.query('DELETE FROM community_chat_payment_events WHERE request_id=ANY($1::uuid[])', [createdRequestIds]);
      await pool.query('DELETE FROM community_chat_payment_requests WHERE id=ANY($1::uuid[])', [createdRequestIds]);
    }
    await pool.query('DELETE FROM community_chat_membership_preferences WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  } catch (err) {
    cleanupErrors.push(err);
  } finally {
    await pool.end();
  }
  assert.equal(cleanupErrors.length, 0, `Cleanup failed: ${cleanupErrors.map(String).join('; ')}`);
}

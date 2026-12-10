import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pool, COMMUNITY_CHAT_SHARED_ROOM_ID } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { communityChatRoomProofObject } from '../src/lib/bulletin-storage.ts';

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

async function api(path, token = null, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.clone().text();
  assert.equal(response.status, expected, `${method} ${path} expected ${expected}, got ${response.status}: ${text}`);
  checks++;
  return expected === 204 ? null : (text ? JSON.parse(text) : null);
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

const originalSettings = (await pool.query(
  'SELECT bank_name,iban,payee_name,payment_description,room_fee_try,room_duration_days,features FROM community_chat_membership_settings WHERE id=true',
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

  // 2. IBAN privacy: ordinary membership overview does NOT leak bank IBAN before checkout
  const overviewBefore = await api('/community-chat/membership', memberA, 'GET', undefined, 200);
  assert.equal(overviewBefore.membership, null);
  assert.equal('iban' in overviewBefore, false, 'IBAN must not be exposed on general overview');
  assert.ok(overviewBefore.plans.some((p) => p.planKey === vipPlanKey));

  // 3. Create membership payment request & resume checkout
  const clientId1 = randomUUID();
  const created1 = await api('/community-chat/payment-requests', memberA, 'POST', {
    clientId: clientId1, purpose: 'membership', planKey: vipPlanKey,
  }, 201);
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

  // 7. Duplicate receipt & duplicate bank reference prevention across users
  const createdDup = await api('/community-chat/payment-requests', memberB, 'POST', {
    clientId: randomUUID(), purpose: 'membership', planKey: vipPlanKey,
  }, 201);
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
  }, 201);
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
  }, 201);
  createdRequestIds.push(abandonedReq.request.id);
  const rejectedAbandoned = await api(`/admin/community-chat/payment-requests/${abandonedReq.request.id}`, superadmin, 'PUT', {
    decision: 'reject', reason: 'Kullanıcı yanlış paket seçti, talep iptal edildi.',
  }, 200);
  assert.equal(rejectedAbandoned.status, 'rejected');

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

  console.log(`PASS ${checks} IBAN chat membership & paid private room checks: bank/plan config, IBAN privacy, receipt upload & dedupe, superadmin approval/rejection, cross-device sync, VIP chat benefits without mod powers, paid private room & scoped owner mute.`);
} finally {
  const cleanupErrors = [];
  try {
    // Delete synthetic proof objects from storage
    await Promise.allSettled(createdProofPaths.map((p) => communityChatRoomProofObject(p).delete({ ignoreNotFound: true })));

    // Restore original settings & plans
    if (originalSettings) {
      await pool.query(
        `UPDATE community_chat_membership_settings SET bank_name=$1,iban=$2,payee_name=$3,
          payment_description=$4,room_fee_try=$5,room_duration_days=$6,features=$7::jsonb WHERE id=true`,
        [
          originalSettings.bank_name, originalSettings.iban, originalSettings.payee_name,
          originalSettings.payment_description, originalSettings.room_fee_try,
          originalSettings.room_duration_days, JSON.stringify(originalSettings.features),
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
    if (createdRoomIds.length) {
      await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [createdRoomIds]);
    }
    await pool.query('DELETE FROM community_chat_memberships WHERE user_id=ANY($1::text[])', [users]);
    if (createdRequestIds.length) {
      await pool.query('DELETE FROM community_chat_payment_events WHERE request_id=ANY($1::uuid[])', [createdRequestIds]);
      await pool.query('DELETE FROM community_chat_payment_requests WHERE id=ANY($1::uuid[])', [createdRequestIds]);
    }
    await pool.query('DELETE FROM community_chat_membership_preferences WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [users]);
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

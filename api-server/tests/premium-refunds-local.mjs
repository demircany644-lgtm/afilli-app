import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { processRevenueCatPremiumEvent, premiumAccount } from '../src/lib/premium.ts';
import { bookNotifications, readBookNotification } from '../src/lib/book-notifications.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Premium refund tests are development-only.');
}

const marker = randomUUID().replaceAll('-', '');
const users = [`premium_refund_${marker}_1`, `premium_refund_${marker}_2`];
const applicationIds = [];
const previousBillingSetting = process.env.AFILLI_BILLING_ENABLED;
process.env.AFILLI_BILLING_ENABLED = 'false';

async function seed(userId, suffix, transactionId, originalTransactionId, lastEventAt, expiresAt) {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [userId, `Refund${suffix}`]);
  const application = await pool.query(`INSERT INTO premium_applications
    (user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status)
    VALUES($1,$2,'$rc_monthly',$3,'afilli_premium_monthly','Afilli Premium','active')
    RETURNING id`, [userId, `test-package-${suffix}`, `test-product-${suffix}`]);
  const applicationId = application.rows[0].id;
  applicationIds.push(applicationId);
  await pool.query(`INSERT INTO premium_memberships
    (user_id,application_id,source,status,product_id,product_identifier,started_at,expires_at,verified_at,
      store_transaction_id,store_original_transaction_id,last_store_event_at,last_store_event_id)
    VALUES($1,$2,'paid','active',$3,'afilli_premium_monthly',now(),$4,now(),$5,$6,$7,$8)`,
  [userId, applicationId, `test-product-${suffix}`, expiresAt,
    transactionId, originalTransactionId, lastEventAt, lastEventAt ? `evt-baseline-${suffix}` : null]);
  await pool.query(`INSERT INTO premium_style_preferences
    (user_id,profile_frame,profile_background,chat_effect,store_design,username_color,username_effect)
    VALUES($1,'gold','wine','rose','night','gold','rose')`, [userId]);
  return applicationId;
}

try {
  const now = Date.now();
  const expiry = new Date(now + 30 * 86_400_000);
  const firstApplication = await seed(users[0], 'one', 'tx-current', 'original-current', null, expiry);
  await seed(users[1], 'two', 'tx-current-two', 'original-current-two',
    new Date(now - 10_000), new Date(now + 30 * 86_400_000));

  const refund = {
    id: `evt-refund-${marker}`, type: 'REFUND', appUserId: users[0],
    productId: 'afilli_premium_monthly', eventTimestamp: new Date(now),
    expirationAt: expiry, transactionId: 'tx-current', originalTransactionId: 'original-current',
    cancellationReason: null,
  };
  assert.deepEqual(await processRevenueCatPremiumEvent(refund), { processed: true, reason: 'revoked' });
  const firstState = await pool.query(`SELECT m.status,m.revoked_at,a.status AS application_status,
      p.profile_frame,p.profile_background,p.chat_effect,p.store_design,p.username_color,p.username_effect
    FROM premium_memberships m
    JOIN premium_applications a ON a.id=m.application_id
    JOIN premium_style_preferences p ON p.user_id=m.user_id
    WHERE m.user_id=$1`, [users[0]]);
  assert.equal(firstState.rows[0].status, 'revoked');
  assert.ok(firstState.rows[0].revoked_at);
  assert.equal(firstState.rows[0].application_status, 'expired');
  assert.deepEqual([
    firstState.rows[0].profile_frame, firstState.rows[0].profile_background,
    firstState.rows[0].chat_effect, firstState.rows[0].store_design,
    firstState.rows[0].username_color, firstState.rows[0].username_effect,
  ], ['gold', 'wine', 'rose', 'night', 'gold', 'rose']);

  const premium = await premiumAccount(users[0]);
  assert.equal(premium.active, false, 'a revoked paid membership does not become Premium automatically');
  assert.equal(premium.source, null);
  assert.deepEqual([
    premium.preferences.profileFrame, premium.preferences.profileBackground,
    premium.preferences.chatEffect, premium.preferences.storeDesign,
    premium.preferences.usernameColor, premium.preferences.usernameEffect,
  ], ['gold', 'wine', 'rose', 'night', 'gold', 'rose']);

  const duplicate = await processRevenueCatPremiumEvent(refund);
  assert.deepEqual(duplicate, { processed: false, reason: 'out_of_order_or_duplicate' });
  const notices = await pool.query(`SELECT count(*)::int AS count FROM social_notifications
    WHERE recipient_id=$1 AND application_id=$2 AND kind='premium_status'`,
  [users[0], firstApplication]);
  assert.equal(notices.rows[0].count, 1);
  const inbox = await bookNotifications(users[0]);
  assert.equal(inbox.unreadCount, 1);
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].applicationId, firstApplication);
  assert.equal(inbox.items[0].kind, 'premium_status');
  assert.equal(inbox.items[0].body,
    'Mağaza iadesi nedeniyle Afilli Premium erişimin kaldırıldı. Kaydedilmiş görünüm tercihlerin korundu.');
  await readBookNotification(users[0], inbox.items[0].id);
  const openedInbox = await bookNotifications(users[0]);
  assert.equal(openedInbox.unreadCount, 0);
  assert.equal(openedInbox.items.length, 1, 'opening a notice marks it read instead of duplicating it');
  assert.equal(openedInbox.items[0].read, true);

  const oldRefund = await processRevenueCatPremiumEvent({
    ...refund, id: `evt-old-${marker}`, appUserId: users[1],
    eventTimestamp: new Date(now), expirationAt: new Date(now - 60_000),
    transactionId: 'tx-old', originalTransactionId: 'original-old',
  });
  assert.deepEqual(oldRefund, { processed: false, reason: 'transaction_mismatch' });
  const secondState = await pool.query(`SELECT status FROM premium_memberships WHERE user_id=$1`, [users[1]]);
  assert.equal(secondState.rows[0].status, 'active');

  console.log('PASS refund notice: one inbox item with Premium destination, all saved styles retained, and free-mode Premium data remains available.');
} finally {
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM premium_style_preferences WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM premium_memberships WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM premium_applications WHERE id=ANY($1::uuid[])', [applicationIds]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  if (previousBillingSetting === undefined) delete process.env.AFILLI_BILLING_ENABLED;
  else process.env.AFILLI_BILLING_ENABLED = previousBillingSetting;
  await pool.end();
}

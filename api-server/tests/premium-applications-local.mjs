import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { refreshPremiumEntitlement, schedulePremiumExpiryReminders } from '../src/lib/premium.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api', marker = randomUUID().replaceAll('-', '');
const password = `Premium test ${randomUUID()}`;
const users = [], applicationIds = [];
let checks = 0;

async function run() {
async function api(path, token, body, expected = 200, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const content = await response.text();
  const data = content ? JSON.parse(content) : null;
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${data?.error ?? ''}`);
  checks++;
  return data;
}

async function seed(role, index) {
  const id = `premium_${marker}_${index}`, email = `premium-${marker}-${index}@example.com`;
  users.push(id);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Premium${index}`]);
  await pool.query('INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)',
    [id, email, await hashPassword(password), role]);
  const login = await api('/auth/login', null, { email, password }, 200);
  return { id, email, token: login.token };
}

async function application(userId, index, status = 'pending') {
  const result = await pool.query(`INSERT INTO premium_applications
    (user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
  [userId, `test-package-${index}`, '$rc_monthly', `test-product-${index}`, `test.sku.${index}`, 'Sentetik Premium plan', status]);
  applicationIds.push(result.rows[0].id);
  return result.rows[0].id;
}

try {
  const admin = await seed('admin', 0), paidUser = await seed('user', 1), freeUser = await seed('user', 2),
    rejectedUser = await seed('user', 3), expiredUser = await seed('user', 4), renewedUser = await seed('user', 5),
    reminderUser = await seed('user', 6), cancelledUser = await seed('user', 7), featureUser = await seed('user', 8),
    paidFeatureUser = await seed('user', 9);
  await api('/premium/config', null, undefined, 401);
  const config = await api('/premium/config', freeUser.token);
  if (!config.billingEnabled) {
    assert.equal(config.configured, false);
    assert.deepEqual(config.packages, []);
    assert.equal(config.androidPublicKey, null);
    const freeApplication = await api('/premium/applications', freeUser.token, {}, 201);
    applicationIds.push(freeApplication.id);
    assert.equal(freeApplication.status, 'pending');
    assert.equal(freeApplication.packageIdentifier, null);
    assert.equal(freeApplication.productIdentifier, null);
    assert.equal(freeApplication.planName, 'Ücretsiz Premium başvurusu');
    assert.equal((await api('/premium/me', freeUser.token)).active, false,
      'free application requests do not activate Premium before administrator approval');
    await api('/premium/applications', freeUser.token, {}, 409);
    await api('/premium/applications', freeUser.token, {
      packageIdentifier: 'unused', productIdentifier: 'unused', platform: 'android',
    }, 410);
    await api(`/admin/premium-applications/${freeApplication.id}/decision`, freeUser.token,
      { decision: 'free', reason: 'Kullanıcı yetkisi yok' }, 403);
    await api(`/admin/premium-applications/${freeApplication.id}/decision`, admin.token,
      { decision: 'paid', reason: 'Ödeme kapalı' }, 503);
    const pendingQueue = await api('/admin/premium-applications', admin.token);
    assert.ok(pendingQueue.items.some((item) => item.id === freeApplication.id
      && item.packageIdentifier === null && item.productIdentifier === null));
    const freeDecision = await api(`/admin/premium-applications/${freeApplication.id}/decision`, admin.token,
      { decision: 'free', reason: 'Ücretsiz Premium başvurusu onaylandı' });
    assert.equal(freeDecision.status, 'active');
    const freeAccount = await api('/premium/me', freeUser.token);
    assert.equal(freeAccount.active, true);
    assert.equal(freeAccount.source, 'free');
    assert.equal(freeAccount.expiresAt, null);
    assert.ok((await api('/book-notifications', freeUser.token)).items
      .some((item) => item.applicationId === freeApplication.id && item.body.includes('ücretsiz')));

    const rejectedFreeRequest = await api('/premium/applications', rejectedUser.token, {}, 201);
    applicationIds.push(rejectedFreeRequest.id);
    const rejectedDecision = await api(`/admin/premium-applications/${rejectedFreeRequest.id}/decision`, admin.token,
      { decision: 'reject', reason: 'Ücretsiz başvuru reddedildi' });
    assert.equal(rejectedDecision.status, 'rejected');
    assert.equal((await api('/premium/me', rejectedUser.token)).active, false);

    const legacyPaymentId = await application(paidUser.id, 1, 'paid_approved');
    assert.equal((await api('/premium/me', paidUser.token)).active, false,
      'old payment-approved rows do not grant access without verified membership');
    const legacyQueue = await api('/admin/premium-applications', admin.token);
    assert.ok(legacyQueue.items.some((item) => item.id === legacyPaymentId && item.status === 'paid_approved'),
      'legacy payment-approved requests remain visible to administrators for review');
    const legacyDecision = await api(`/admin/premium-applications/${legacyPaymentId}/decision`, admin.token,
      { decision: 'reject', reason: 'Eski ödeme başvurusu yönetici tarafından kapatıldı' });
    assert.equal(legacyDecision.status, 'rejected');
    assert.equal((await api('/premium/me', paidUser.token)).active, false);
    const rejectedLegacyInbox = await api('/book-notifications', paidUser.token);
    assert.ok(rejectedLegacyInbox.items.some((item) => item.applicationId === legacyPaymentId
      && item.kind === 'premium_status' && item.body.includes('reddedildi')));

    const legacyFreeId = await application(featureUser.id, 9, 'paid_approved');
    assert.equal((await api('/premium/me', featureUser.token)).active, false,
      'a separate legacy payment-approved request also grants no access before review');
    const legacyFreeDecision = await api(`/admin/premium-applications/${legacyFreeId}/decision`, admin.token,
      { decision: 'free', reason: 'Eski başvuru ücretsiz olarak onaylandı' });
    assert.equal(legacyFreeDecision.status, 'active');
    const legacyFreeAccount = await api('/premium/me', featureUser.token);
    assert.equal(legacyFreeAccount.active, true);
    assert.equal(legacyFreeAccount.source, 'free');
    assert.equal(legacyFreeAccount.application.status, 'active');
    const legacyFreeInbox = await api('/book-notifications', featureUser.token);
    assert.ok(legacyFreeInbox.items.some((item) => item.applicationId === legacyFreeId
      && item.kind === 'premium_status' && item.body.includes('ücretsiz')));
    await api('/premium/restore', freeUser.token, {}, 503);
    await api('/premium/feature-requests', freeUser.token, {
      featureIds: ['username_color'], packageIdentifier: 'unused',
      productIdentifier: 'unused', platform: 'android',
    }, 503);
    await api('/premium/preferences', freeUser.token,
      { profileFrame: 'classic', profileBackground: 'classic', chatEffect: 'none', storeDesign: 'classic',
        usernameColor: 'default', usernameEffect: 'none' }, 200, 'PUT');
    const freeProfile = await api(`/profiles/${freeUser.id}`, freeUser.token);
    assert.equal(freeProfile.premium, true, 'only the explicitly approved free request activates Premium membership');
    assert.equal(freeProfile.premiumPreferences.profileFrame, 'classic');
    assert.equal(freeProfile.premiumPreferences.usernameColor, 'default');
    const freeStyled = await api('/premium/preferences', freeUser.token,
      { profileFrame: 'gold', profileBackground: 'wine', chatEffect: 'rose', storeDesign: 'night',
        usernameColor: 'gold', usernameEffect: 'rose' }, 200, 'PUT');
    assert.equal(freeStyled.profileFrame, 'gold');
    assert.equal((await api(`/profiles/${freeUser.id}`, freeUser.token)).premiumPreferences.usernameColor, 'gold');
    const freeHistory = await api('/admin/history', admin.token);
    assert.ok(freeHistory.items.some((item) => item.targetType === 'premium_application'
      && item.targetId === freeApplication.id));
    console.log(`PASS ${checks} billing-off checks: free requests require administrator approval, legacy payment requests need explicit review, and appearance options remain free.`);
    return;
  }
  assert.equal(config.configured, config.packages.length > 0);
  if (config.configured) {
    assert.ok(config.packages.every((item) => item.platform === 'android'));
    assert.equal(typeof config.androidPublicKey, 'string');
  } else {
    assert.deepEqual(config.packages, []);
  }
  assert.equal(config.iosPublicKey, null);
  await api('/premium/features', null, undefined, 401);
  const featureCatalog = await api('/premium/features', featureUser.token);
  assert.deepEqual(featureCatalog.items.map((item) => item.id).sort(),
    ['profile_frame', 'profile_background', 'chat_effect', 'store_design', 'username_color', 'username_effect'].sort());
  await api('/admin/premium-feature-requests', featureUser.token, undefined, 403);
  await api('/premium/feature-requests', featureUser.token, {
    featureIds: ['username_color'], packageIdentifier: 'not-a-current-package',
    productIdentifier: 'not-a-current-product', platform: 'android',
  }, 409);
  if (config.configured) {
    const availablePlan = config.packages[0];
    const featureRequest = await api('/premium/feature-requests', featureUser.token, {
      featureIds: ['username_color'], packageIdentifier: availablePlan.packageIdentifier,
      productIdentifier: availablePlan.productIdentifier, platform: availablePlan.platform,
    }, 201);
    assert.equal(featureRequest.status, 'pending');
    const ownFeatureAccount = await api('/premium/feature-requests/me', featureUser.token);
    assert.equal(ownFeatureAccount.requests[0].id, featureRequest.id);
    assert.equal(ownFeatureAccount.requests[0].status, 'pending');
    const featureQueue = await api('/admin/premium-feature-requests', admin.token);
    const queueEntry = featureQueue.items.find((item) => item.id === featureRequest.id);
    assert.equal(queueEntry.nickname, 'Premium8');
    assert.equal(queueEntry.email, featureUser.email);
    assert.deepEqual(queueEntry.featureIds, ['username_color']);
    const freeFeatureApproval = await api(`/admin/premium-feature-requests/${featureRequest.id}/decision`,
      admin.token, { decision: 'free', reason: 'Kullanıcıya ücretsiz görünüm rengi verildi' });
    assert.equal(freeFeatureApproval.status, 'approved');
    const approvedFeatures = await api('/premium/feature-requests/me', featureUser.token);
    assert.deepEqual(approvedFeatures.entitlements.map((item) => [item.featureId, item.source, item.enabled]),
      [['username_color', 'free', true]]);
    const styledPreferences = await api('/premium/preferences', featureUser.token, {
      profileFrame: 'classic', profileBackground: 'classic', chatEffect: 'none',
      storeDesign: 'classic', usernameColor: 'gold', usernameEffect: 'none',
    }, 200, 'PUT');
    assert.equal(styledPreferences.usernameColor, 'gold');
    const styledProfile = await api(`/profiles/${featureUser.id}`, featureUser.token);
    assert.equal(styledProfile.premiumNameColor, 'gold');
    await api('/premium/feature-entitlements/username_color', featureUser.token, { enabled: false }, 200, 'PUT');
    const freelyChanged = await api('/premium/preferences', featureUser.token, {
      profileFrame: 'classic', profileBackground: 'classic', chatEffect: 'none',
      storeDesign: 'classic', usernameColor: 'rose', usernameEffect: 'none',
    }, 200, 'PUT');
    assert.equal(freelyChanged.usernameColor, 'rose');
    assert.equal((await api(`/profiles/${featureUser.id}`, featureUser.token)).premiumNameColor, 'rose');
    await api('/premium/feature-entitlements/username_color', featureUser.token, { enabled: true }, 200, 'PUT');
    const featureInbox = await api('/book-notifications', featureUser.token);
    assert.ok(featureInbox.items.some((item) => item.body.includes('özellikleri talebin onaylandı')));

    const paidFeatureRequest = await api('/premium/feature-requests', paidFeatureUser.token, {
      featureIds: ['profile_frame'], packageIdentifier: availablePlan.packageIdentifier,
      productIdentifier: availablePlan.productIdentifier, platform: availablePlan.platform,
    }, 201);
    const paidFeatureApproval = await api(`/admin/premium-feature-requests/${paidFeatureRequest.id}/decision`,
      admin.token, { decision: 'paid', reason: 'Mevcut mağaza planıyla ücretli onay' });
    assert.equal(paidFeatureApproval.status, 'payment_pending');
    assert.ok(paidFeatureApproval.premiumApplicationId);
    const paidFeatureAccount = await api('/premium/feature-requests/me', paidFeatureUser.token);
    assert.equal(paidFeatureAccount.requests[0].status, 'payment_pending');
    assert.equal(paidFeatureAccount.entitlements.length, 0);
    const paidFeaturePremium = await api('/premium/me', paidFeatureUser.token);
    assert.equal(paidFeaturePremium.application.status, 'paid_approved');
    await api(`/premium/applications/${paidFeatureApproval.premiumApplicationId}/verify`,
      paidFeatureUser.token, {}, 409);
    assert.equal((await api('/premium/feature-requests/me', paidFeatureUser.token)).entitlements.length, 0);
  }

  const paidId = await application(paidUser.id, 1);
  const freeId = await application(freeUser.id, 2);
  const rejectedId = await application(rejectedUser.id, 3);
  const expiredId = await application(expiredUser.id, 4, 'active');
  await pool.query(`INSERT INTO premium_memberships
    (user_id,application_id,source,status,product_id,product_identifier,expires_at,verified_at)
    VALUES($1,$2,'paid','active','expired-product','expired.sku',now()-interval '1 second',now()-interval '30 days')`,
  [expiredUser.id, expiredId]);
  const renewedId = await application(renewedUser.id, 5, 'active');
  await pool.query(`INSERT INTO premium_memberships
    (user_id,application_id,source,status,product_id,product_identifier,expires_at,verified_at)
    VALUES($1,$2,'paid','active','renewed-product','renewed.sku',now()+interval '3 hours',now()-interval '30 minutes')`,
  [renewedUser.id, renewedId]);
  const reminderId = await application(reminderUser.id, 6, 'active');
  await pool.query(`INSERT INTO premium_memberships
    (user_id,application_id,source,status,product_id,product_identifier,expires_at,verified_at)
    VALUES($1,$2,'paid','active','reminder-product','reminder.sku',now()+interval '2 days',now())`,
  [reminderUser.id, reminderId]);
  const cancelledId = await application(cancelledUser.id, 7, 'expired');
  await pool.query(`INSERT INTO premium_memberships
    (user_id,application_id,source,status,product_id,product_identifier,expires_at,verified_at,revoked_at)
    VALUES($1,$2,'paid','expired','cancelled-product','cancelled.sku',now()+interval '2 days',now(),now())`,
  [cancelledUser.id, cancelledId]);
  await schedulePremiumExpiryReminders();
  await schedulePremiumExpiryReminders();
  const reminderRows = await pool.query(`SELECT recipient_id,event_key FROM social_notifications
    WHERE recipient_id=ANY($1::text[]) AND kind='premium_status'
      AND event_key LIKE 'premium:%:expiry-reminder:%'`, [[renewedUser.id, reminderUser.id, cancelledUser.id]]);
  assert.equal(reminderRows.rows.length, 2);
  assert.ok(reminderRows.rows.every(row => row.recipient_id !== cancelledUser.id));
  const reminderInbox = await api('/book-notifications', reminderUser.token);
  assert.ok(reminderInbox.items.some(item => item.applicationId === reminderId
    && item.kind === 'premium_status' && item.body.includes('sona erecek')));
  const renewedBeforeExpiryInbox = await api('/book-notifications', renewedUser.token);
  assert.ok(renewedBeforeExpiryInbox.items.some(item => item.applicationId === renewedId
    && item.body.includes('sona erecek')));
  const queue = await api('/admin/premium-applications', admin.token);
  const entry = queue.items.find((item) => item.id === paidId);
  assert.equal(entry.nickname, 'Premium1');
  assert.equal(entry.email, paidUser.email);
  assert.equal(entry.planName, 'Sentetik Premium plan');

  assert.equal((await api('/premium/me', paidUser.token)).application.id, paidId);
  await api(`/admin/premium-applications/${freeId}/decision`, freeUser.token,
    { decision: 'free', reason: 'Kullanıcı yetkisi yok' }, 403);
  await api(`/admin/premium-applications/${paidId}/decision`, admin.token,
    { decision: 'free', reason: ' ' }, 400);

  const paidApproval = await api(`/admin/premium-applications/${paidId}/decision`, admin.token,
    { decision: 'paid', reason: 'Ücretli başvuru uygun görüldü' });
  assert.equal(paidApproval.status, 'paid_approved');
  await api(`/admin/premium-applications/${paidId}/decision`, admin.token,
    { decision: 'free', reason: 'Yinelenen karar' }, 409);
  await api(`/premium/applications/${paidId}/verify`, paidUser.token, {}, 409);
  await api('/premium/restore', paidUser.token, {}, 409);
  assert.equal((await api('/premium/me', paidUser.token)).active, false);

  const paidInbox = await api('/book-notifications', paidUser.token);
  assert.ok(paidInbox.items.some((item) => item.applicationId === paidId && item.kind === 'premium_status'
    && item.body.includes('ödeme')));
  const freeApproval = await api(`/admin/premium-applications/${freeId}/decision`, admin.token,
    { decision: 'free', reason: 'Ücretsiz Premium desteği' });
  assert.equal(freeApproval.status, 'active');
  const freeAccount = await api('/premium/me', freeUser.token);
  assert.equal(freeAccount.active, true);
  assert.equal(freeAccount.source, 'free');
  assert.equal(freeAccount.expiresAt, null);
  await api('/premium/preferences', freeUser.token,
    { profileFrame: 'gold', profileBackground: 'wine', chatEffect: 'rose', storeDesign: 'night',
      usernameColor: 'gold', usernameEffect: 'rose' }, 200, 'PUT');
  const profile = await api(`/profiles/${freeUser.id}`, freeUser.token);
  assert.equal(profile.premium, true);
  assert.equal(profile.premiumPreferences.profileFrame, 'gold');
  assert.equal(profile.premiumPreferences.chatEffect, 'rose');
  await api(`/admin/premium-applications/${freeId}/decision`, admin.token,
    { decision: 'reject', reason: 'Tekrarlanan karar' }, 409);
  await api(`/admin/premium-applications/${rejectedId}/decision`, admin.token,
    { decision: 'reject', reason: 'Bu başvuru reddedildi' });
  assert.equal((await api('/premium/me', rejectedUser.token)).application.status, 'rejected');
  const freeInbox = await api('/book-notifications', freeUser.token);
  assert.ok(freeInbox.items.some((item) => item.applicationId === freeId && item.body.includes('ücretsiz')));

  const expiredAccount = await api('/premium/me', expiredUser.token);
  assert.equal(expiredAccount.active, false);
  assert.equal(expiredAccount.application.status, 'expired');
  await api('/premium/preferences', expiredUser.token,
    { profileFrame: 'gold', profileBackground: 'wine', chatEffect: 'rose', storeDesign: 'night',
      usernameColor: 'gold', usernameEffect: 'rose' }, 200, 'PUT');
  const expiredInbox = await api('/book-notifications', expiredUser.token);
  assert.ok(expiredInbox.items.some((item) => item.applicationId === expiredId
    && item.kind === 'premium_status' && item.body.includes('süren sona erdi')),
  JSON.stringify(expiredInbox.items));

  const renewedUntil = new Date(Date.now() + 30 * 86_400_000);
  await refreshPremiumEntitlement(renewedUser.id, async (owner, productId, productIdentifier) => {
    assert.equal(owner, renewedUser.id);
    assert.equal(productId, 'renewed-product');
    assert.equal(productIdentifier, 'renewed.sku');
    return renewedUntil;
  });
  const renewedMembership = (await pool.query(
    'SELECT status,expires_at FROM premium_memberships WHERE user_id=$1', [renewedUser.id],
  )).rows[0];
  assert.equal(renewedMembership.status, 'active');
  assert.equal(new Date(renewedMembership.expires_at).getTime(), renewedUntil.getTime());
  assert.equal((await api('/premium/me', renewedUser.token)).active, true);
  const renewedInbox = await api('/book-notifications', renewedUser.token);
  assert.ok(renewedInbox.items.some((item) => item.applicationId === renewedId
    && item.kind === 'premium_status' && item.body.includes('üyeliğin yenilendi')),
  JSON.stringify(renewedInbox.items));
  const renewedReminderRows = await pool.query(`SELECT id FROM social_notifications
    WHERE recipient_id=$1 AND application_id=$2 AND event_key LIKE 'premium:%:expiry-reminder:%'`,
  [renewedUser.id, renewedId]);
  assert.equal(renewedReminderRows.rows.length, 1);
  assert.ok(!renewedInbox.items.some(item => item.applicationId === renewedId && item.body.includes('sona erecek')),
    JSON.stringify(renewedInbox.items));

  const history = await api('/admin/history', admin.token);
  assert.ok(history.items.some((item) => item.targetType === 'premium_application' && applicationIds.includes(item.targetId)));
  console.log(`PASS ${checks} premium API checks: access control, admin decisions, subscription flow, free appearance changes, notifications, and audit.`);
} finally {
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR (target_type=$2 AND target_id=ANY($3::text[]))',
    [users, 'premium_application', applicationIds]);
  await pool.query('DELETE FROM premium_applications WHERE id=ANY($1::uuid[])', [applicationIds]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  await pool.end();
}
}

await run();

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
    paidFeatureUser = await seed('user', 9), paginationUser = await seed('user', 10),
    emptyFeatureUser = await seed('user', 11);
  const paginationIds = Array.from({ length: 27 }, () => randomUUID());
  await pool.query(`INSERT INTO premium_feature_requests(user_id,id,feature_ids,status,created_at)
    SELECT $1,id,ARRAY['username_color'],'rejected',
      $3::timestamptz + ((ordinality-1)/2)*interval '1 microsecond'
    FROM unnest($2::uuid[]) WITH ORDINALITY AS seed(id,ordinality)`,
  [paginationUser.id, paginationIds, '2026-01-02T03:04:05.123Z']);
  const expectedFeatureRequestOrder = (await pool.query(
    'SELECT id FROM premium_feature_requests WHERE user_id=$1 ORDER BY created_at DESC,id DESC',
    [paginationUser.id],
  )).rows.map((row) => row.id);
  const firstFeaturePage = await api('/premium/feature-requests/me', paginationUser.token);
  assert.equal(firstFeaturePage.requests.length, 25);
  assert.ok(firstFeaturePage.nextCursor);
  const secondFeaturePage = await api(`/premium/feature-requests/me?${new URLSearchParams({ cursor: firstFeaturePage.nextCursor })}`,
    paginationUser.token);
  assert.equal(secondFeaturePage.requests.length, 2);
  assert.equal(secondFeaturePage.nextCursor, null);
  const allFeatureRequestIds = [...firstFeaturePage.requests, ...secondFeaturePage.requests].map((item) => item.id);
  assert.deepEqual(allFeatureRequestIds, expectedFeatureRequestOrder,
    'cursor pages must neither skip nor duplicate rows with tied or submillisecond created_at values');
  await api(`/premium/feature-requests/me?${new URLSearchParams({ cursor: firstFeaturePage.nextCursor })}`,
    freeUser.token, undefined, 400);
  await api('/premium/feature-requests/me?cursor=not-a-cursor', paginationUser.token, undefined, 400);
  const emptyFeatureHistory = await api('/premium/feature-requests/me', emptyFeatureUser.token);
  assert.deepEqual(emptyFeatureHistory.requests, []);
  assert.equal(emptyFeatureHistory.nextCursor, null);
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
      { decision: 'paid', reason: 'Ödeme kaldırıldı' }, 410);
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
    await api('/premium/restore', freeUser.token, {}, 410);
    await api('/premium/feature-requests', freeUser.token, {
      featureIds: ['username_color'], packageIdentifier: 'unused',
      productIdentifier: 'unused', platform: 'android',
    }, 410);
    await api('/premium/feature-entitlements/username_color', freeUser.token, { enabled: false }, 410, 'PUT');
    await api('/premium/revenuecat/webhook', null, {}, 410);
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

    const concurrentUser = await seed('user', 12);
    const submitConcurrentApplication = async () => {
      const response = await fetch(`${base}/premium/applications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Afilli-Client': 'native',
          Authorization: `Bearer ${concurrentUser.token}`,
        },
        body: JSON.stringify({}),
      });
      const content = await response.text();
      return { status: response.status, data: content ? JSON.parse(content) : null };
    };
    const concurrentResults = await Promise.all([
      submitConcurrentApplication(),
      submitConcurrentApplication(),
    ]);
    checks += concurrentResults.length;
    const createdApplications = concurrentResults.filter((result) => result.status === 201);
    applicationIds.push(...createdApplications.map((result) => result.data.id));
    assert.deepEqual(
      concurrentResults.map((result) => result.status).sort((a, b) => a - b),
      [201, 409],
      JSON.stringify(concurrentResults),
    );
    assert.match(concurrentResults.find((result) => result.status === 409).data.error,
      /Zaten sonuç bekleyen bir Afilli Premium başvurun var/);
    const persistedConcurrent = await pool.query(
      `SELECT id,status FROM premium_applications WHERE user_id=$1 AND status IN ('pending','paid_approved')`,
      [concurrentUser.id],
    );
    assert.equal(persistedConcurrent.rows.length, 1);
    assert.equal(persistedConcurrent.rows[0].id, createdApplications[0].data.id);
    assert.equal(persistedConcurrent.rows[0].status, 'pending');

    const approvalRaceUser = await seed('user', 15);
    const approvalRaceApplication = await api('/premium/applications', approvalRaceUser.token, {}, 201);
    applicationIds.push(approvalRaceApplication.id);
    const approvalRaceLock = await pool.connect();
    const approvalRacePid = (await approvalRaceLock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    let approvalRequest, competingApplicationRequest;
    const countAccountLockWaiters = async () => (await approvalRaceLock.query(`SELECT count(*)::int AS count
      FROM pg_stat_activity a
      WHERE $1=ANY(pg_blocking_pids(a.pid)) AND a.wait_event_type='Lock'`, [approvalRacePid])).rows[0].count;
    const waitForAccountLockWaiters = async (expected) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (await countAccountLockWaiters() >= expected) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return false;
    };
    try {
      const lockName = `premium-application:${approvalRaceUser.id}`;
      await approvalRaceLock.query('BEGIN');
      await approvalRaceLock.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockName]);
      approvalRequest = fetch(`${base}/admin/premium-applications/${approvalRaceApplication.id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
          Authorization: `Bearer ${admin.token}` },
        body: JSON.stringify({ decision: 'free', reason: 'Yarış koşulu sentetik kontrolü' }),
      }).then(async (response) => {
        const content = await response.text();
        return { status: response.status, data: content ? JSON.parse(content) : null };
      });
      assert.equal(await waitForAccountLockWaiters(1), true,
        'administrator approval must wait on the same account lock as new applications');

      competingApplicationRequest = fetch(`${base}/premium/applications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
          Authorization: `Bearer ${approvalRaceUser.token}` },
        body: JSON.stringify({}),
      }).then(async (response) => {
        const content = await response.text();
        return { status: response.status, data: content ? JSON.parse(content) : null };
      });
      assert.equal(await waitForAccountLockWaiters(2), true,
        'the competing application must queue behind the administrator approval');

      await approvalRaceLock.query('COMMIT');
      const [raceDecision, raceApplication] = await Promise.all([approvalRequest, competingApplicationRequest]);
      checks += 2;
      assert.equal(raceDecision.status, 200, JSON.stringify(raceDecision));
      assert.equal(raceDecision.data.status, 'active');
      assert.equal(raceApplication.status, 409, JSON.stringify(raceApplication));
      assert.match(raceApplication.data.error, /Zaten etkin bir Afilli Premium üyeliğin var/);

      const raceState = await pool.query(`SELECT
          (SELECT count(*)::int FROM premium_memberships WHERE user_id=$1 AND status='active'
            AND (source='free' OR expires_at>now())) AS active_memberships,
          (SELECT count(*)::int FROM premium_applications WHERE user_id=$1
            AND status IN ('pending','paid_approved')) AS open_applications`,
      [approvalRaceUser.id]);
      assert.deepEqual(raceState.rows[0], { active_memberships: 1, open_applications: 0 },
        'approval and a competing request must leave one active membership and no open application');
    } finally {
      await approvalRaceLock.query('ROLLBACK').catch(() => {});
      approvalRaceLock.release();
      if (approvalRequest) await approvalRequest.catch(() => {});
      if (competingApplicationRequest) await competingApplicationRequest.catch(() => {});
    }

    const isolatedUserA = await seed('user', 13), isolatedUserB = await seed('user', 14);
    const submitFreeApplication = async (token) => {
      const response = await fetch(`${base}/premium/applications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Afilli-Client': 'native',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      const content = await response.text();
      return { status: response.status, data: content ? JSON.parse(content) : null };
    };
    const lockHolder = await pool.connect();
    let blockedApplication;
    try {
      const lockName = `premium-application:${isolatedUserA.id}`;
      await lockHolder.query('BEGIN');
      await lockHolder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockName]);
      blockedApplication = submitFreeApplication(isolatedUserA.token);

      let accountAIsWaitingForItsLock = false;
      const waitDeadline = Date.now() + 5000;
      while (!accountAIsWaitingForItsLock && Date.now() < waitDeadline) {
        const waitingLock = await lockHolder.query(`SELECT EXISTS(
          SELECT 1 FROM pg_locks l
          JOIN pg_stat_activity a ON a.pid=l.pid
          WHERE l.locktype='advisory' AND l.granted=false
            AND l.classid=0::oid AND l.objid=(hashtext($1)::bigint & 4294967295)::oid
            AND l.objsubid=1 AND a.wait_event_type='Lock'
        ) AS waiting`, [lockName]);
        accountAIsWaitingForItsLock = waitingLock.rows[0].waiting;
        if (!accountAIsWaitingForItsLock) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(accountAIsWaitingForItsLock, true,
        'the first account request must reach and wait on its own advisory lock');

      let accountARequestSettled = false;
      blockedApplication.then(
        () => { accountARequestSettled = true; },
        () => { accountARequestSettled = true; },
      );
      let timeout;
      const independentApplication = await Promise.race([
        submitFreeApplication(isolatedUserB.token),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('The second account was blocked by another account’s application lock')), 5000);
        }),
      ]).finally(() => clearTimeout(timeout));
      checks++;
      assert.equal(independentApplication.status, 201, JSON.stringify(independentApplication));
      assert.equal(accountARequestSettled, false,
        'the first account must remain blocked while the second account completes');
      applicationIds.push(independentApplication.data.id);

      await lockHolder.query('COMMIT');
      const firstApplication = await blockedApplication;
      checks++;
      assert.equal(firstApplication.status, 201, JSON.stringify(firstApplication));
      applicationIds.push(firstApplication.data.id);

      const [accountA, accountB] = await Promise.all([
        api('/premium/me', isolatedUserA.token),
        api('/premium/me', isolatedUserB.token),
      ]);
      assert.equal(accountA.application.id, firstApplication.data.id);
      assert.equal(accountB.application.id, independentApplication.data.id);
      assert.notEqual(accountA.application.id, accountB.application.id);
      assert.equal(accountA.application.status, 'pending');
      assert.equal(accountB.application.status, 'pending');
      const isolatedRows = await pool.query(`SELECT user_id,id,status FROM premium_applications
        WHERE user_id=ANY($1::text[]) AND status IN ('pending','paid_approved')`, [
        [isolatedUserA.id, isolatedUserB.id],
      ]);
      assert.equal(isolatedRows.rows.length, 2);
      assert.deepEqual(
        isolatedRows.rows.map((row) => [row.user_id, row.id, row.status]).sort((a, b) => a[0].localeCompare(b[0])),
        [
          [isolatedUserA.id, firstApplication.data.id, 'pending'],
          [isolatedUserB.id, independentApplication.data.id, 'pending'],
        ].sort((a, b) => a[0].localeCompare(b[0])),
      );
    } finally {
      await lockHolder.query('ROLLBACK').catch(() => {});
      lockHolder.release();
      if (blockedApplication) await blockedApplication.catch(() => {});
    }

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

  await api(`/admin/premium-applications/${paidId}/decision`, admin.token,
    { decision: 'paid', reason: 'Eski mağaza ödemesi kaldırıldı' }, 410);
  await api(`/admin/premium-applications/${paidId}/decision`, admin.token,
    { decision: 'free', reason: 'Yinelenen karar' }, 409);
  await api(`/premium/applications/${paidId}/verify`, paidUser.token, {}, 410);
  await api('/premium/restore', paidUser.token, {}, 410);
  assert.equal((await api('/premium/me', paidUser.token)).active, false);

  const paidInbox = await api('/book-notifications', paidUser.token);
  assert.ok(!paidInbox.items.some((item) => item.applicationId === paidId && item.kind === 'premium_status'));
  assert.equal((await api('/admin/premium-applications', admin.token)).items.find((item) => item.id === paidId)?.status,
    'pending', 'blocked store payment must not change the application state');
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

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRevenueCatConfig, parseRevenueCatWebhookEvent, requirePremiumPlatform,
  revenueCatWebhookAccessChange, revenueCatWebhookAuthorizationMatches,
  verifyActiveRevenueCatEntitlement,
} from '../src/lib/revenuecat-premium.ts';
import { processRevenueCatPremiumEvent, revokeLegacyStorePremiumAccess } from '../src/lib/premium.ts';

test('store retirement revokes store-backed Premium but preserves Web IBAN grants', async () => {
  const statements = [];
  const database = {
    query: async (sql, params = []) => {
      statements.push({ sql, params });
      return sql.includes('UPDATE premium_memberships')
        ? { rows: [{ userId: 'store-user', applicationId: 'store-app' }], rowCount: 1 }
        : { rows: [], rowCount: 1 };
    },
  };
  const count = await revokeLegacyStorePremiumAccess(async (run) => run(database));
  assert.equal(count, 1);
  const updateMembership = statements.find(({ sql }) => sql.includes('UPDATE premium_memberships'));
  assert.match(updateMembership.sql, /source='paid' AND status='active'/);
  assert.match(updateMembership.sql, /product_id IS NOT NULL OR product_identifier IS NOT NULL/);
  assert.match(updateMembership.sql, /store_transaction_id IS NOT NULL OR store_original_transaction_id IS NOT NULL/);
  assert.equal(statements.find(({ sql }) => sql.includes('UPDATE premium_applications')).params[0], 'store-app');
  const entitlementUpdate = statements.find(({ sql }) => sql.includes('UPDATE premium_feature_entitlements'));
  assert.match(entitlementUpdate.sql, /source='paid'/);
  assert.match(entitlementUpdate.sql, /premium_application_id=\$2/);
  const notice = statements.find(({ sql }) => sql.includes('INSERT INTO social_notifications'));
  assert.equal(notice.params[4].includes('para iadesi değildir'), true);
});

const fixture = () => ({
  current: {
    items: [{
      package: {
        id: 'pkg_monthly',
        lookup_key: '$rc_monthly',
        display_name: 'Monthly Premium',
        products: [
          { product: { id: 'prod_ios', store_identifier: 'afilli.monthly.ios', app_id: 'app_ios', display_name: 'Monthly' } },
          { product: { id: 'prod_android', store_identifier: 'afilli.monthly.android', app_id: 'app_android', display_name: 'Monthly' } },
        ],
      },
    }],
  },
  apps: { items: [{ id: 'app_ios', type: 'app_store' }, { id: 'app_android', type: 'play_store' }] },
  keys: { app_ios: { items: [{ key: 'appl_public_ios' }] }, app_android: { items: [{ key: 'goog_public_android' }] } },
});

test('config publishes only current offering packages with store-specific public keys', () => {
  const data = fixture();
  const config = buildRevenueCatConfig('proj_test', {
    items: [
      { is_current: false, items: [{ package: { id: 'old', lookup_key: 'old', products: [] } }] },
      { is_current: true, ...data.current },
    ],
  }, data.apps, data.keys);
  assert.equal(config.configured, true);
  assert.equal(config.iosPublicKey, 'appl_public_ios');
  assert.equal(config.androidPublicKey, 'goog_public_android');
  assert.deepEqual(config.packages.map((item) => [item.packageIdentifier, item.productIdentifier, item.platform]), [
    ['$rc_monthly', 'afilli.monthly.ios', 'ios'],
    ['$rc_monthly', 'afilli.monthly.android', 'android'],
  ]);
  assert.equal(Object.hasOwn(config.packages[0], 'price'), false);
});

test('config reads RevenueCat API v2 nested package and product lists', () => {
  const config = buildRevenueCatConfig('proj_test', {
    items: [{
      id: 'offering_live',
      is_current: true,
      packages: { items: [{
        id: 'pkg_live_monthly',
        lookup_key: '$rc_monthly',
        display_name: 'Afilli Premium Aylık',
        products: { items: [{
          eligibility_criteria: 'all',
          product: {
            id: 'prod_live_android',
            store_identifier: 'afilli_premium_monthly:afilli_premium_monthly',
            app_id: 'app_android',
            display_name: 'Afilli Premium Aylık',
          },
        }] },
      }] },
    }],
  }, {
    items: [{ id: 'app_android', type: 'play_store' }],
  }, {
    app_android: { items: [{ key: 'goog_public_android' }] },
  });

  assert.equal(config.configured, true);
  assert.equal(config.androidPublicKey, 'goog_public_android');
  assert.deepEqual(config.packages.map((item) => [
    item.packageIdentifier, item.productIdentifier, item.platform,
  ]), [[
    '$rc_monthly', 'afilli_premium_monthly:afilli_premium_monthly', 'android',
  ]]);
});

test('missing project or current offering fails closed without inventing packages', () => {
  const data = fixture();
  assert.deepEqual(buildRevenueCatConfig(null, data.current, data.apps, data.keys).packages, []);
  const unavailable = buildRevenueCatConfig('proj_test', { items: [] }, data.apps, data.keys);
  assert.equal(unavailable.configured, false);
  assert.ok(unavailable.message);
  assert.deepEqual(unavailable.packages, []);
});

test('invalid platform cannot be used to submit an application', () => {
  assert.equal(requirePremiumPlatform('ios'), 'ios');
  assert.equal(requirePremiumPlatform('android'), 'android');
  assert.throws(() => requirePremiumPlatform('web'), (error) => error.status === 400);
});

test('purchase verification requires an active matching non-expired RevenueCat entitlement', async () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  const proxy = async (_connector, path) => {
    assert.match(path, /customers\/user%2F1\/active_entitlements/);
    return { ok: true, json: async () => ({ items: [
      { product_id: 'another_product', expires_at: future },
      { product_id: 'prod_monthly', product_identifier: 'afilli.monthly', expires_at: future },
    ] }) };
  };
  const verified = await verifyActiveRevenueCatEntitlement('user/1', 'prod_monthly', 'afilli.monthly', 'proj_test', proxy);
  assert.ok(verified instanceof Date);
  assert.ok(verified.getTime() > Date.now());

  const expiredProxy = async () => ({ ok: true, json: async () => ({ items: [
    { product_id: 'prod_monthly', product_identifier: 'afilli.monthly', expires_at: '2000-01-01T00:00:00Z' },
  ] }) });
  assert.equal(await verifyActiveRevenueCatEntitlement('u', 'prod_monthly', 'afilli.monthly', 'proj_test', expiredProxy), null);
  const mismatchedProxy = async () => ({ ok: true, json: async () => ({ items: [
    { product_id: 'not-the-plan', expires_at: future },
  ] }) });
  assert.equal(await verifyActiveRevenueCatEntitlement('u', 'prod_monthly', 'afilli.monthly', 'proj_test', mismatchedProxy), null);
  assert.equal(await verifyActiveRevenueCatEntitlement('u', 'prod_monthly', 'afilli.monthly', null, proxy), null);
});

test('RevenueCat webhook authorization and payload validation fail closed', () => {
  assert.equal(revenueCatWebhookAuthorizationMatches('secret-value', 'secret-value'), true);
  assert.equal(revenueCatWebhookAuthorizationMatches('secret-value', 'other-value'), false);
  assert.equal(revenueCatWebhookAuthorizationMatches(undefined, 'secret-value'), false);
  assert.equal(revenueCatWebhookAuthorizationMatches('secret-value', undefined), false);

  const event = parseRevenueCatWebhookEvent({ event: {
    id: 'evt_refund', type: 'refund', app_user_id: 'user-1', product_id: 'afilli.monthly',
    event_timestamp_ms: 1_800_000_000_000, expiration_at_ms: 1_800_000_000_000,
    transaction_id: 'tx-1', original_transaction_id: 'original-1',
  } });
  assert.equal(event?.type, 'REFUND');
  assert.equal(event?.transactionId, 'tx-1');
  assert.equal(event?.expirationAt?.getTime(), 1_800_000_000_000);
  assert.equal(parseRevenueCatWebhookEvent({ event: { id: 'incomplete' } }), null);
});

test('RevenueCat classifies refunds and expirations, not ordinary cancellation, as access changes', () => {
  const makeEvent = (overrides = {}) => ({
    id: 'evt', type: 'REFUND', appUserId: 'user-1', productId: 'afilli.monthly',
    eventTimestamp: new Date('2026-11-28T12:00:00Z'), expirationAt: new Date('2026-12-28T12:00:00Z'),
    transactionId: 'tx-1', originalTransactionId: 'original-1', cancellationReason: null,
    ...overrides,
  });
  assert.equal(revenueCatWebhookAccessChange(makeEvent()), 'revoked');
  assert.equal(revenueCatWebhookAccessChange(makeEvent({ type: 'EXPIRATION' })), 'expired');
  assert.equal(revenueCatWebhookAccessChange(makeEvent({ type: 'CANCELLATION' })), null);
  assert.equal(revenueCatWebhookAccessChange(makeEvent({
    type: 'CANCELLATION', cancellationReason: 'CUSTOMER_SUPPORT',
    expirationAt: new Date('2026-11-28T12:00:30Z'),
  })), 'revoked');
});

test('refund handling is idempotent and rejects duplicate, old, or unrelated transactions', async () => {
  const membership = {
    applicationId: 'application-1', userId: 'user-1', applicationStatus: 'active', decidedBy: 'admin-1',
    status: 'active', expiresAt: new Date('2026-12-28T12:00:00Z'), productId: 'product-1',
    productIdentifier: 'afilli.monthly', storeTransactionId: 'tx-current',
    storeOriginalTransactionId: 'original-current', lastStoreEventAt: new Date('2026-11-28T11:00:00Z'),
    lastStoreEventId: 'evt-renewal',
  };
  let noticeCount = 0, applicationExpired = false;
  const db = {
    async query(sql, params = []) {
      if (sql.includes('FROM premium_memberships m')) return { rows: [{ ...membership }] };
      if (sql.includes('UPDATE premium_memberships SET status=$2')) {
        membership.status = params[1];
        membership.lastStoreEventAt = params[2];
        membership.lastStoreEventId = params[3];
        return { rowCount: 1 };
      }
      if (sql.includes("UPDATE premium_applications SET status='expired'")) {
        applicationExpired = true;
        return { rowCount: 1 };
      }
      if (sql.includes('INSERT INTO social_notifications')) {
        noticeCount++;
        return { rowCount: 1 };
      }
      if (sql.includes('UPDATE premium_memberships SET')) {
        membership.lastStoreEventAt = params[1];
        membership.lastStoreEventId = params[2];
        return { rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const inTransaction = async (fn) => fn(db);
  const event = (overrides = {}) => ({
    id: 'evt-refund', type: 'REFUND', appUserId: 'user-1', productId: 'afilli.monthly',
    eventTimestamp: new Date('2026-11-28T12:00:00Z'), expirationAt: new Date('2026-12-28T12:00:00Z'),
    transactionId: 'tx-current', originalTransactionId: 'original-current', cancellationReason: null,
    ...overrides,
  });

  const revoked = await processRevenueCatPremiumEvent(event(), inTransaction);
  assert.deepEqual(revoked, { processed: true, reason: 'revoked' });
  assert.equal(membership.status, 'revoked');
  assert.equal(applicationExpired, true);
  assert.equal(noticeCount, 1);

  const duplicate = await processRevenueCatPremiumEvent(event(), inTransaction);
  assert.equal(duplicate.processed, false);
  assert.equal(noticeCount, 1);

  membership.status = 'active';
  membership.lastStoreEventAt = new Date('2026-11-28T12:00:00Z');
  membership.lastStoreEventId = 'evt-newer';
  const older = await processRevenueCatPremiumEvent(event({
    id: 'evt-old-refund', eventTimestamp: new Date('2026-11-28T11:30:00Z'),
  }), inTransaction);
  assert.equal(older.processed, false);
  assert.equal(membership.status, 'active');

  const unrelated = await processRevenueCatPremiumEvent(event({
    id: 'evt-wrong-transaction', eventTimestamp: new Date('2026-11-28T12:30:00Z'),
    transactionId: 'tx-old', originalTransactionId: 'original-old',
    expirationAt: new Date('2026-11-28T10:00:00Z'),
  }), inTransaction);
  assert.equal(unrelated.processed, false);
  assert.equal(membership.status, 'active');
  assert.equal(noticeCount, 1);
});

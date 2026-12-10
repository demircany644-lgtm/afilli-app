import { Router, type IRouter } from 'express';
import { pool, type PoolClient } from '@workspace/db';
import {
  CreatePremiumApplicationBody, CreatePremiumApplicationResponse, GetPremiumConfigResponse,
  GetMyPremiumResponse, VerifyPremiumPurchaseResponse, UpdatePremiumPreferencesBody,
  UpdatePremiumPreferencesResponse, GetPremiumFeaturesResponse, GetMyPremiumFeatureRequestsResponse,
  CreatePremiumFeatureRequestBody, CreatePremiumFeatureRequestResponse, UpdatePremiumFeatureEntitlementBody,
  UpdatePremiumFeatureEntitlementResponse,
  GetMyPremiumFeatureRequestsQueryParams, type PremiumFeatureId,
} from '@workspace/api-zod';
import { route, requirePerson, parse, fail, transaction, uuid } from '../lib/community';
import {
  parseRevenueCatWebhookEvent, revenueCatConfig, revenueCatWebhookAuthorizationMatches,
  verifyActiveRevenueCatEntitlement,
} from '../lib/revenuecat-premium';
import {
  premiumAccount, refreshPremiumEntitlement, notifyPremiumStatus, applicationRecord,
  processRevenueCatPremiumEvent,
} from '../lib/premium';
import { PREMIUM_FEATURES, isPremiumFeatureId,
  grantPremiumFeatures, notifyPremiumFeatureRequest } from '../lib/premium-features';
import { billingEnabled } from '../lib/billing';
import { coinPremiumActiveSql } from '../lib/coin-premium-shared';

const router: IRouter = Router();

router.post('/premium/revenuecat/webhook', route(async (req, res) => {
  const expectedAuthorization = process.env.REVENUECAT_WEBHOOK_AUTHORIZATION;
  if (!expectedAuthorization?.trim()) return fail(503, 'RevenueCat bildirim anahtarı sunucuda yapılandırılmadı.');
  if (!revenueCatWebhookAuthorizationMatches(req.header('Authorization'), expectedAuthorization)) {
    return fail(401, 'RevenueCat bildirimi doğrulanamadı.');
  }
  const event = parseRevenueCatWebhookEvent(req.body);
  if (!event) return fail(400, 'RevenueCat bildirimi geçerli değil.');
  const result = await processRevenueCatPremiumEvent(event);
  res.json({ received: true, ...result });
}));

async function grantPaidFeatureRequestForApplication(db: PoolClient, applicationId: string, userId: string) {
  const request = (await db.query<{
    id: string; featureIds: PremiumFeatureId[]; decidedBy: string | null;
  }>(`SELECT id,feature_ids AS "featureIds",decided_by AS "decidedBy"
    FROM premium_feature_requests WHERE premium_application_id=$1 AND user_id=$2 AND status='payment_pending'
    FOR UPDATE`, [applicationId, userId])).rows[0];
  if (!request) return;
  await grantPremiumFeatures(db, userId, request.id, request.featureIds, 'paid', request.decidedBy);
  await db.query(`UPDATE premium_feature_requests SET status='approved',decided_at=clock_timestamp()
    WHERE id=$1 AND status='payment_pending'`, [request.id]);
  await notifyPremiumFeatureRequest(db, userId, request.decidedBy ?? userId, request.id, 'approved', applicationId);
}

function featureRequestRecord(row: {
  id: string; featureIds: PremiumFeatureId[]; planName: string | null; status: string;
  createdAt: Date; premiumApplicationId: string | null;
}) {
  return { ...row, createdAt: new Date(row.createdAt).toISOString() };
}

const FEATURE_REQUEST_PAGE_SIZE = 25;

function decodeFeatureRequestCursor(cursor: string | undefined, userId: string) {
  if (!cursor) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    if (Buffer.from(decoded).toString('base64url') !== cursor) return fail(400, 'Özellik geçmişi sayfası geçersiz. Yeniden yükle.');
    const value: unknown = JSON.parse(decoded);
    if (!value || typeof value !== 'object') return fail(400, 'Özellik geçmişi sayfası geçersiz. Yeniden yükle.');
    const candidate = value as { userId?: unknown; createdAt?: unknown; id?: unknown };
    if (candidate.userId !== userId || typeof candidate.createdAt !== 'string'
      || candidate.createdAt.length > 64 || !Number.isFinite(Date.parse(candidate.createdAt))) {
      return fail(400, 'Özellik geçmişi sayfası geçersiz. Yeniden yükle.');
    }
    return {
      createdAt: candidate.createdAt,
      id: uuid(candidate.id),
    };
  } catch {
    return fail(400, 'Özellik geçmişi sayfası geçersiz. Yeniden yükle.');
  }
}

function encodeFeatureRequestCursor(userId: string, createdAt: string, id: string) {
  return Buffer.from(JSON.stringify({ userId, createdAt, id })).toString('base64url');
}

router.get('/premium/config', route(async (req, res) => {
  await requirePerson(req);
  const enabled = billingEnabled();
  const config = enabled ? await revenueCatConfig() : {
    configured: false, message: 'Ödemeler geçici olarak kapalı. Premium özellikleri ücretsiz kullanabilirsin.',
    iosPublicKey: null, androidPublicKey: null, packages: [],
  };
  res.json(GetPremiumConfigResponse.parse({
    billingEnabled: enabled,
    configured: config.configured,
    message: config.message,
    iosPublicKey: config.iosPublicKey,
    androidPublicKey: config.androidPublicKey,
    packages: config.packages.map(({ packageIdentifier, productIdentifier, productName, platform }) =>
      ({ packageIdentifier, productIdentifier, productName, platform })),
  }));
}));

router.get('/premium/features', route(async (req, res) => {
  await requirePerson(req);
  res.json(GetPremiumFeaturesResponse.parse({ items: PREMIUM_FEATURES }));
}));

router.get('/premium/me', route(async (req, res) => {
  const actor = await requirePerson(req);
  await refreshPremiumEntitlement(actor.id);
  res.json(GetMyPremiumResponse.parse(await premiumAccount(actor.id)));
}));

router.post('/premium/coin-pass/purchase', route(async () => fail(
  410,
  'Coin Premium kartı kullanımdan kaldırıldı. Mevcut Premium süreleri bitiş tarihine kadar geçerlidir.',
  'COIN_FEATURE_RETIRED',
)));

router.get('/premium/feature-requests/me', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { cursor: rawCursor } = parse(GetMyPremiumFeatureRequestsQueryParams, req.query);
  const cursor = decodeFeatureRequestCursor(rawCursor, actor.id);
  await refreshPremiumEntitlement(actor.id);
  const [requests, entitlements] = await Promise.all([
    pool.query<{ id: string; featureIds: PremiumFeatureId[]; planName: string | null; status: string;
      createdAt: Date; cursorCreatedAt: string; premiumApplicationId: string | null }>(`SELECT id,feature_ids AS "featureIds",
        plan_name AS "planName",status,created_at AS "createdAt",
        created_at::text AS "cursorCreatedAt",premium_application_id AS "premiumApplicationId"
      FROM premium_feature_requests
      WHERE user_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
      ORDER BY created_at DESC,id DESC LIMIT $4`,
    [actor.id, cursor?.createdAt ?? null, cursor?.id ?? null, FEATURE_REQUEST_PAGE_SIZE + 1]),
    pool.query<{ featureId: PremiumFeatureId; source: 'free' | 'paid'; enabled: boolean; grantedAt: Date }>(`SELECT
        feature_id AS "featureId",source,enabled,granted_at AS "grantedAt"
      FROM premium_feature_entitlements WHERE user_id=$1 ORDER BY granted_at DESC,feature_id`, [actor.id]),
  ]);
  const hasMore = requests.rows.length > FEATURE_REQUEST_PAGE_SIZE;
  const page = requests.rows.slice(0, FEATURE_REQUEST_PAGE_SIZE);
  res.json(GetMyPremiumFeatureRequestsResponse.parse({
    requests: page.map(featureRequestRecord),
    entitlements: entitlements.rows.map((row) => ({ ...row, grantedAt: new Date(row.grantedAt).toISOString() })),
    nextCursor: hasMore
      ? encodeFeatureRequestCursor(actor.id, page.at(-1)!.cursorCreatedAt, page.at(-1)!.id)
      : null,
  }));
}));

router.post('/premium/feature-requests', route(async (req, res) => {
  const actor = await requirePerson(req);
  if (!billingEnabled()) return fail(503, 'Premium talepleri ve satın alma geçici olarak kapalı; özellikleri ücretsiz kullanabilirsin.');
  await refreshPremiumEntitlement(actor.id);
  const input = parse(CreatePremiumFeatureRequestBody, req.body);
  const featureIds = input.featureIds;
  if (new Set(featureIds).size !== featureIds.length) return fail(400, 'Aynı özellik birden fazla seçilemez.');
  for (const featureId of featureIds) {
    const existing = await pool.query(`SELECT 1 FROM premium_feature_entitlements
      WHERE user_id=$1 AND feature_id=$2 AND (source='free' OR EXISTS(
        SELECT 1 FROM premium_memberships m WHERE m.user_id=$1 AND m.status='active'
          AND (m.source='free' OR m.expires_at>now())) OR ${coinPremiumActiveSql('$1')})`,
    [actor.id, featureId]);
    if (existing.rowCount) return fail(409, 'Bu özellik zaten hesabında tanımlı. Abonelikler sayfasından açıp kapatabilirsin.');
  }

  type FeaturePlan = NonNullable<Awaited<ReturnType<typeof revenueCatConfig>>['packages'][number]>;
  let selected: FeaturePlan | null = null;
  if (input.packageIdentifier || input.productIdentifier || input.platform) {
    if (!input.packageIdentifier || !input.productIdentifier || !input.platform) return fail(400, 'Mağaza planı bilgisi eksik.');
    const config = await revenueCatConfig();
    selected = config.packages.find((item) =>
      item.packageIdentifier === input.packageIdentifier
      && item.productIdentifier === input.productIdentifier
      && item.platform === input.platform) ?? null;
    if (!config.configured || !selected) return fail(409, 'Bu plan artık güncel mağaza teklifinde değil. Planları yenile.');
  }

  const created = await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`premium-feature-request:${actor.id}`]);
    const activePaid = (await db.query<{
      packageId: string; packageIdentifier: string; productId: string; productIdentifier: string; planName: string;
    }>(`SELECT a.package_id AS "packageId",a.package_identifier AS "packageIdentifier",
        a.product_id AS "productId",a.product_identifier AS "productIdentifier",a.plan_name AS "planName"
      FROM premium_memberships m JOIN premium_applications a ON a.id=m.application_id
      WHERE m.user_id=$1 AND m.source='paid' AND m.status='active' AND m.expires_at>now()
      LIMIT 1 FOR UPDATE OF m`, [actor.id])).rows[0];
    const activeCoinPass = await db.query(`SELECT 1 WHERE ${coinPremiumActiveSql('$1')}`, [actor.id]);
    if (activePaid || activeCoinPass.rowCount) return fail(409, 'Aktif Premium üyeliğin zaten bu özelliklere erişiyor. İstek yerine özelliği açıp kapatabilirsin.');
    const packageChoice = selected;
    if (!packageChoice) return fail(400, 'Talep için güncel bir Premium planı seç.');
    const existingApplication = await db.query(`SELECT 1 FROM premium_applications WHERE user_id=$1
      AND status IN ('pending','paid_approved') FOR UPDATE`, [actor.id]);
    if (existingApplication.rowCount) return fail(409, 'Önce bekleyen Premium başvurunu sonuçlandır.');
    const openRequest = await db.query(`SELECT 1 FROM premium_feature_requests WHERE user_id=$1
      AND status IN ('pending','payment_pending') FOR UPDATE`, [actor.id]);
    if (openRequest.rowCount) return fail(409, 'Zaten sonuç bekleyen bir özellik talebin var.');
    const row = (await db.query(`INSERT INTO premium_feature_requests
      (user_id,feature_ids,package_id,package_identifier,product_id,product_identifier,plan_name,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,'pending')
      RETURNING id,feature_ids AS "featureIds",plan_name AS "planName",status,created_at AS "createdAt",
        premium_application_id AS "premiumApplicationId"`,
    [actor.id, featureIds, packageChoice.packageId, packageChoice.packageIdentifier, packageChoice.productId,
      packageChoice.productIdentifier, packageChoice.productName])).rows[0];
    await notifyPremiumFeatureRequest(db, actor.id, actor.id, row.id, 'pending');
    return row;
  });
  res.status(201).json(CreatePremiumFeatureRequestResponse.parse(featureRequestRecord(created)));
}));

router.put('/premium/feature-entitlements/:featureId', route(async (req, res) => {
  const actor = await requirePerson(req);
  if (!billingEnabled()) return fail(503, 'Özellik satın alma ve yönetici tahsisleri geçici olarak kapalı.');
  const featureId = req.params.featureId;
  if (!isPremiumFeatureId(featureId)) return fail(404, 'Bu özellik bulunamadı.');
  const input = parse(UpdatePremiumFeatureEntitlementBody, req.body);
  const row = await transaction(async (db) => {
    const existing = (await db.query<{ featureId: PremiumFeatureId; source: 'free' | 'paid'; enabled: boolean; grantedAt: Date }>(`UPDATE premium_feature_entitlements e
      SET enabled=$3,updated_at=clock_timestamp()
      WHERE e.user_id=$1 AND e.feature_id=$2
        AND (e.source='free' OR EXISTS(SELECT 1 FROM premium_memberships m WHERE m.user_id=e.user_id
          AND m.status='active' AND (m.source='free' OR m.expires_at>now())) OR ${coinPremiumActiveSql('e.user_id')})
      RETURNING e.feature_id AS "featureId",e.source,e.enabled,e.granted_at AS "grantedAt"`,
    [actor.id, featureId, input.enabled])).rows[0];
    if (existing) return existing;
    const membership = (await db.query<{ source: 'free' | 'paid' }>(`SELECT source FROM premium_memberships
      WHERE user_id=$1 AND status='active' AND (source='free' OR expires_at>now()) FOR UPDATE`, [actor.id])).rows[0];
    const coinPass = !membership && !!(await db.query(`SELECT 1 FROM coin_premium_passes
      WHERE user_id=$1 AND status='active' AND expires_at>now() FOR UPDATE`, [actor.id])).rowCount;
    if (!membership && !coinPass) return fail(403, 'Bu özellik şu anda hesabında kullanılabilir değil.');
    return (await db.query<{ featureId: PremiumFeatureId; source: 'free' | 'paid'; enabled: boolean; grantedAt: Date }>(`INSERT INTO premium_feature_entitlements
      (user_id,feature_id,request_id,source,enabled,granted_at,updated_at)
      VALUES($1,$2,NULL,$3,$4,clock_timestamp(),clock_timestamp())
      ON CONFLICT(user_id,feature_id) DO UPDATE SET source=excluded.source,enabled=excluded.enabled,updated_at=excluded.updated_at
      RETURNING feature_id AS "featureId",source,enabled,granted_at AS "grantedAt"`,
    [actor.id, featureId, membership?.source ?? 'paid', input.enabled])).rows[0];
  });
  if (!row) return fail(403, 'Bu özellik şu anda hesabında kullanılabilir değil.');
  res.json(UpdatePremiumFeatureEntitlementResponse.parse({ ...row, grantedAt: new Date(row.grantedAt).toISOString() }));
}));

router.post('/premium/applications', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input = parse(CreatePremiumApplicationBody, req.body);
  if (!billingEnabled()) {
    if (input.packageIdentifier || input.productIdentifier || input.platform) {
      return fail(410, 'Ödeme başvuruları kapalı; ücretsiz yönetici incelemesi için plan bilgisi göndermeden başvur.');
    }
    const created = await transaction(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`premium-application:${actor.id}`]);
      const active = await db.query(`SELECT 1 FROM premium_memberships WHERE user_id=$1 AND status='active'
        AND (source='free' OR expires_at>now()) FOR UPDATE`, [actor.id]);
      const coinPassActive = await db.query(`SELECT 1 WHERE ${coinPremiumActiveSql('$1')}`, [actor.id]);
      if (active.rowCount || coinPassActive.rowCount) return fail(409, 'Zaten etkin bir Afilli Premium üyeliğin var.');
      const pending = await db.query(`SELECT 1 FROM premium_applications WHERE user_id=$1
        AND status IN ('pending','paid_approved') FOR UPDATE`, [actor.id]);
      if (pending.rowCount) return fail(409, 'Zaten sonuç bekleyen bir Afilli Premium başvurun var.');
      const result = await db.query(`INSERT INTO premium_applications
        (user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status)
        VALUES($1,NULL,NULL,NULL,NULL,'Ücretsiz Premium başvurusu','pending')
        RETURNING id,package_identifier AS "packageIdentifier",product_identifier AS "productIdentifier",
          plan_name AS "planName",status,created_at AS "createdAt"`, [actor.id]);
      const application = result.rows[0];
      await notifyPremiumStatus(db, actor.id, actor.id, application.id, 'pending');
      return application;
    });
    return res.status(201).json(CreatePremiumApplicationResponse.parse(applicationRecord(created)));
  }
  if (!input.packageIdentifier || !input.productIdentifier || !input.platform) {
    return fail(400, 'Güncel Premium planı seç.');
  }
  const config = await revenueCatConfig();
  const selected = config.packages.find((item) =>
    item.packageIdentifier === input.packageIdentifier
    && item.productIdentifier === input.productIdentifier
    && item.platform === input.platform);
  if (!config.configured || !selected) return fail(409, 'Bu plan artık mevcut teklifte değil. Güncel planları yeniden yükle.');
  const created = await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`premium-application:${actor.id}`]);
    const active = await db.query(`SELECT 1 FROM premium_memberships WHERE user_id=$1 AND status='active'
      AND (source='free' OR expires_at>now()) FOR UPDATE`, [actor.id]);
    const coinPassActive = await db.query(`SELECT 1 WHERE ${coinPremiumActiveSql('$1')}`, [actor.id]);
    if (active.rowCount || coinPassActive.rowCount) return fail(409, 'Zaten etkin bir Afilli Premium üyeliğin var.');
    const pending = await db.query(`SELECT 1 FROM premium_applications WHERE user_id=$1
      AND status IN ('pending','paid_approved') FOR UPDATE`, [actor.id]);
    if (pending.rowCount) return fail(409, 'Zaten sonuç bekleyen bir Afilli Premium başvurun var.');
    const result = await db.query(`INSERT INTO premium_applications
      (user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status)
      VALUES($1,$2,$3,$4,$5,$6,'pending')
      RETURNING id,package_identifier AS "packageIdentifier",product_identifier AS "productIdentifier",
        plan_name AS "planName",status,created_at AS "createdAt"`,
    [actor.id, selected.packageId, selected.packageIdentifier, selected.productId,
      selected.productIdentifier, selected.productName]);
    return result.rows[0];
  });
  return res.status(201).json(CreatePremiumApplicationResponse.parse(applicationRecord(created)));
}));

router.post('/premium/applications/:id/verify', route(async (req, res) => {
  if (!billingEnabled()) return fail(503, 'Premium ödeme doğrulaması geçici olarak kapalı.');
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const application = (await pool.query<{
    id: string; userId: string; productId: string; productIdentifier: string; status: string; decidedBy: string | null;
  }>(`SELECT id,user_id AS "userId",product_id AS "productId",product_identifier AS "productIdentifier",
      status,decided_by AS "decidedBy"
    FROM premium_applications WHERE id=$1 AND user_id=$2`, [id, actor.id])).rows[0];
  if (!application) return fail(404, 'Başvuru bulunamadı.');
  if (application.status === 'active') return res.json(VerifyPremiumPurchaseResponse.parse(await premiumAccount(actor.id)));
  if (application.status !== 'paid_approved') return fail(409, 'Bu başvuru için ücretli ödeme onayı bulunmuyor.');
  const config = await revenueCatConfig();
  const expiresAt = await verifyActiveRevenueCatEntitlement(
    actor.id, application.productId, application.productIdentifier, config.projectId,
  );
  if (!expiresAt) return fail(409, 'RevenueCat bu plan için geçerli bir abonelik doğrulamadı. Premium açılmadı.');
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`premium-application:${id}`]);
    const current = (await db.query<{ user_id: string; status: string; decided_by: string | null }>(
      'SELECT user_id,status,decided_by FROM premium_applications WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!current || current.user_id !== actor.id) return fail(404, 'Başvuru bulunamadı.');
    if (current.status === 'active') return;
    if (current.status !== 'paid_approved') return fail(409, 'Başvurunun durumu ödeme sırasında değişti. Yenile ve tekrar kontrol et.');
    const membership = (await db.query<{ source: string; status: string; expires_at: Date | null }>(
      'SELECT source,status,expires_at FROM premium_memberships WHERE user_id=$1 FOR UPDATE', [actor.id])).rows[0];
    if (membership?.source === 'paid' && membership.status === 'active' && membership.expires_at && membership.expires_at > new Date()) {
      return fail(409, 'Bu hesapta zaten etkin bir Premium üyeliği var.');
    }
    if (expiresAt <= new Date()) return fail(409, 'Ödeme süresi dolmuş. Premium açılmadı.');
    await db.query(`INSERT INTO premium_memberships
      (user_id,application_id,source,status,product_id,product_identifier,started_at,expires_at,verified_at,granted_by,revoked_at)
      VALUES($1,$2,'paid','active',$3,$4,clock_timestamp(),$5,clock_timestamp(),NULL,NULL)
      ON CONFLICT(user_id) DO UPDATE SET application_id=excluded.application_id,source='paid',status='active',
        product_id=excluded.product_id,product_identifier=excluded.product_identifier,started_at=excluded.started_at,
        expires_at=excluded.expires_at,verified_at=excluded.verified_at,
        store_transaction_id=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.store_transaction_id ELSE NULL END,
        store_original_transaction_id=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.store_original_transaction_id ELSE NULL END,
        last_store_event_at=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.last_store_event_at ELSE NULL END,
        last_store_event_id=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.last_store_event_id ELSE NULL END,
        granted_by=NULL,revoked_at=NULL`,
    [actor.id, id, application.productId, application.productIdentifier, expiresAt]);
    await db.query("UPDATE premium_applications SET status='active' WHERE id=$1", [id]);
    await notifyPremiumStatus(db, actor.id, current.decided_by ?? actor.id, id, 'active');
    await grantPaidFeatureRequestForApplication(db, id, actor.id);
  });
  return res.json(VerifyPremiumPurchaseResponse.parse(await premiumAccount(actor.id)));
}));

router.post('/premium/restore', route(async (req, res) => {
  if (!billingEnabled()) return fail(503, 'Satın alımları geri yükleme geçici olarak kapalı.');
  const actor = await requirePerson(req);
  const candidate = (await pool.query<{
    id: string;
    productId: string;
    productIdentifier: string;
    status: string;
  }>(`SELECT a.id,a.product_id AS "productId",a.product_identifier AS "productIdentifier",
      a.status
    FROM premium_applications a
    LEFT JOIN premium_memberships m ON m.user_id=a.user_id AND m.application_id=a.id
    WHERE a.user_id=$1 AND (a.status='paid_approved' OR (a.status IN ('active','expired') AND m.source='paid'))
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1`, [actor.id])).rows[0];
  if (!candidate) return fail(409, 'Bu hesapta geri yüklenecek ücretli Premium satın alımı bulunamadı.');

  const config = await revenueCatConfig();
  const expiresAt = await verifyActiveRevenueCatEntitlement(
    actor.id, candidate.productId, candidate.productIdentifier, config.projectId,
  );
  if (!expiresAt) {
    await premiumAccount(actor.id);
    return fail(409, 'Mağazada etkin bir Premium üyeliği bulunamadı. Premium erişimi açılmadı.');
  }

  await transaction(async (db) => {
    const application = (await db.query<{ status: string; decided_by: string | null }>(
      'SELECT status,decided_by FROM premium_applications WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [candidate.id, actor.id],
    )).rows[0];
    if (!application || !['paid_approved', 'active', 'expired'].includes(application.status)) {
      return fail(409, 'Premium başvurusunun durumu değişti. Durumu yenileyip tekrar dene.');
    }
    const membership = (await db.query<{ source: string; status: string; expires_at: Date | null }>(
      'SELECT source,status,expires_at FROM premium_memberships WHERE user_id=$1 FOR UPDATE', [actor.id],
    )).rows[0];
    const previousExpiry = membership?.source === 'paid' && membership.expires_at
      ? new Date(membership.expires_at).getTime()
      : 0;
    const renewed = application.status === 'expired' || membership?.status === 'expired'
      || expiresAt.getTime() > previousExpiry + 1000;
    await db.query(`INSERT INTO premium_memberships
      (user_id,application_id,source,status,product_id,product_identifier,started_at,expires_at,verified_at,granted_by,revoked_at)
      VALUES($1,$2,'paid','active',$3,$4,clock_timestamp(),$5,clock_timestamp(),NULL,NULL)
      ON CONFLICT(user_id) DO UPDATE SET application_id=excluded.application_id,source='paid',status='active',
        product_id=excluded.product_id,product_identifier=excluded.product_identifier,
        expires_at=excluded.expires_at,verified_at=excluded.verified_at,
        store_transaction_id=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.store_transaction_id ELSE NULL END,
        store_original_transaction_id=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.store_original_transaction_id ELSE NULL END,
        last_store_event_at=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.last_store_event_at ELSE NULL END,
        last_store_event_id=CASE WHEN premium_memberships.application_id=excluded.application_id
          THEN premium_memberships.last_store_event_id ELSE NULL END,
        granted_by=NULL,revoked_at=NULL`,
    [actor.id, candidate.id, candidate.productId, candidate.productIdentifier, expiresAt]);
    await db.query("UPDATE premium_applications SET status='active' WHERE id=$1", [candidate.id]);
    await grantPaidFeatureRequestForApplication(db, candidate.id, actor.id);
    const notificationStatus = application.status === 'paid_approved' ? 'active' : renewed ? 'renewed' : null;
    if (notificationStatus) {
      const key = notificationStatus === 'renewed' ? `renewed:${expiresAt.toISOString()}` : notificationStatus;
      await notifyPremiumStatus(db, actor.id, application.decided_by ?? actor.id, candidate.id, notificationStatus, key);
    }
  });
  res.json(GetMyPremiumResponse.parse(await premiumAccount(actor.id)));
}));

router.put('/premium/preferences', route(async (req, res) => {
  const actor = await requirePerson(req), input = parse(UpdatePremiumPreferencesBody, req.body);
  const preferences = await transaction(async (db) => {
    return (await db.query(`INSERT INTO premium_style_preferences
      (user_id,profile_frame,profile_background,chat_effect,store_design,username_color,username_effect,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp())
      ON CONFLICT(user_id) DO UPDATE SET profile_frame=excluded.profile_frame,
        profile_background=excluded.profile_background,chat_effect=excluded.chat_effect,
        store_design=excluded.store_design,username_color=excluded.username_color,
        username_effect=excluded.username_effect,updated_at=excluded.updated_at
      RETURNING profile_frame AS "profileFrame",profile_background AS "profileBackground",
        chat_effect AS "chatEffect",store_design AS "storeDesign",username_color AS "usernameColor",
        username_effect AS "usernameEffect",updated_at AS "updatedAt"`,
    [actor.id, input.profileFrame, input.profileBackground, input.chatEffect, input.storeDesign,
      input.usernameColor, input.usernameEffect])).rows[0];
  });
  res.json(UpdatePremiumPreferencesResponse.parse({ ...preferences, updatedAt: new Date(preferences.updatedAt) }));
}));

export default router;

import { Router, type IRouter } from 'express';
import { createHash } from 'node:crypto';
import { pool } from '@workspace/db';
import { ChangeAdminBookPublicationBody, GetAdminBookPublicationResponse, ChangeAdminBookPublicationResponse, GetAdminBookRemovalHealthResponse,
  UpdateAdminAccountBody, UpdateAdminContentBody, UpdateAdminSettingsBody,
  GetAdminOverviewResponse, GetAdminAccountsResponse, UpdateAdminAccountResponse,
  GetAdminContentResponse, UpdateAdminContentResponse, GetAdminHistoryResponse, UpdateAdminSettingsResponse,
  type AdminAccount, type AdminContent } from '@workspace/api-zod';
import { route, parse, fail, uuid } from '../lib/community';
import { transaction } from '../lib/community';
import { bookPublicationState, changeBookPublication, getBookRemovalHealth } from '../lib/book-publication';
import { personId } from '../lib/social';
import { deletionScope, deleteAccount } from '../lib/admin-account-delete';
import { DeleteAdminAccountBody, GetAdminAccountDeletionResponse } from '@workspace/api-zod';
import { DecideAdminPremiumApplicationBody, DecideAdminPremiumApplicationResponse,
  GetAdminPremiumApplicationsResponse, GetAdminRetiredStoreAccessResponse } from '@workspace/api-zod';
import { adminActor, adminWrite, adminPage, reasonText, accountColumns, adminAccount, audit,
  contentSources, contentKind, contentSelect, contentRecord, saveAdminSettings, taskActor } from '../lib/admin';
import { grantFreePremium, notifyPremiumStatus, retiredStorePremiumAccess } from '../lib/premium';
import { adminAccountAppeals, decideAccountAppeal } from '../lib/account-appeals';
import { GetAdminAccountAppealsResponse, DecideAdminAccountAppealBody, DecideAdminAccountAppealResponse } from '@workspace/api-zod';
import { GetAdminPremiumFeatureRequestsResponse, DecideAdminPremiumFeatureRequestBody,
  DecideAdminPremiumFeatureRequestResponse, type PremiumFeatureId } from '@workspace/api-zod';
import { revenueCatConfig } from '../lib/revenuecat-premium';
import { grantPremiumFeatures, notifyPremiumFeatureRequest } from '../lib/premium-features';
import { billingEnabled } from '../lib/billing';
import { coinPremiumActiveSql } from '../lib/coin-premium-shared';
import { writerShareRewardPremiumSql } from '../lib/premium-features';
import { isPlatformOwner } from '../lib/platform-owner';
import { canAssignRole, canManageRole } from '../lib/role-policy';
import { identityEvent } from '../lib/direct-events';
import { notifyCommunityChat } from '../lib/community-chat-events';
import {
  DecideAdminWriterBookReviewBody, DecideAdminWriterBookReviewResponse,
  GetAdminWriterBookReviewsQueryParams, GetAdminWriterBookReviewsResponse,
} from '@workspace/api-zod';
import { CreateAdminNotificationBroadcastBody, CreateAdminNotificationBroadcastResponse } from '@workspace/api-zod';
import { decideAdminWriterBookReview, getAdminWriterBookReviews } from '../lib/writer-new-features';
import {
  restoreBulletinPostingPermission,
  revokeBulletinPostingPermission,
} from '../lib/bulletin-moderation';

const router: IRouter = Router();
router.post('/admin/notifications/broadcast', route(async (req, res) => {
  const input = parse(CreateAdminNotificationBroadcastBody, req.body);
  const title = input.title.trim().replace(/\s+/g, ' ');
  const body = input.body.trim().replace(/\s+/g, ' ');
  if (!title || !body) return fail(400, 'Duyuru başlığı ve metni boş olamaz.');
  const payloadHash = createHash('sha256').update(JSON.stringify([title, body])).digest('hex');
  const result = await adminWrite(req, false, async (db, actor) => {
    const existing = await db.query<{ id: string; payloadHash: string }>(
      `SELECT id,payload_hash AS "payloadHash" FROM push_notification_broadcasts
        WHERE created_by=$1 AND request_id=$2`, [actor.id, input.requestId]);
    if (existing.rows[0]) {
      if (existing.rows[0].payloadHash !== payloadHash) return fail(409, 'Bu istek kimliği farklı bir duyuruyla daha önce kullanılmış.');
      return { id: existing.rows[0].id };
    }
    const rate = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM push_notification_broadcasts
        WHERE created_by=$1 AND created_at>now()-interval '1 hour'`, [actor.id]);
    if (rate.rows[0].count >= 20) return fail(429, 'Bir saatte en fazla 20 duyuru kuyruğa alınabilir.');
    const snapshot = await db.query<{ maxUserId: string }>(`SELECT coalesce(max(a.user_id),$1) AS "maxUserId"
      FROM afilli_auth_accounts a JOIN community_users u ON u.id=a.user_id WHERE NOT a.disabled`, [actor.id]);
    const inserted = await db.query<{ id: string }>(`INSERT INTO push_notification_broadcasts
        (request_id,payload_hash,created_by,title,body,max_user_id)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
    [input.requestId, payloadHash, actor.id, title, body, snapshot.rows[0].maxUserId]);
    const id = inserted.rows[0].id;
    await audit(db, actor.id, 'admin_notification_broadcast_queued', 'push_notification_broadcast',
      id, `Duyuru kuyruğa alındı: ${title.slice(0, 80)}`, { title, requestId: input.requestId });
    return { id };
  });
  res.status(202).json(CreateAdminNotificationBroadcastResponse.parse({ id: result.id, status: 'queued' }));
}));
router.get('/admin/writer-book-reviews', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminWriterBookReviewsQueryParams, req.query);
  res.json(GetAdminWriterBookReviewsResponse.parse(await getAdminWriterBookReviews(
    query.status ?? 'pending', query.offset ?? 0,
  )));
}));
router.post('/admin/writer-book-reviews/:id/decision', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(DecideAdminWriterBookReviewBody, req.body);
  const review = await adminWrite(req, false, async (db, actor) => {
    const result = await decideAdminWriterBookReview(id, actor.id, input.decision, input.note, db);
    await audit(db, actor.id, `writer_book_review_${input.decision}`, 'writer_book_review', id,
      input.note ?? `Book review ${input.decision}`, { bookId: result.bookId, revision: result.revision });
    return result;
  });
  res.json(DecideAdminWriterBookReviewResponse.parse(review));
}));
router.get('/admin/overview', route(async (req, res) => {
  const actor = await taskActor(req);
  if (actor.role === 'operator') {
    res.json(GetAdminOverviewResponse.parse({
      role: actor.role, users: 0, disabledUsers: 0, books: 0, bulletins: 0, comments: 0, hiddenContent: 0,
    }));
    return;
  }
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM afilli_auth_accounts) AS users,
    (SELECT count(*)::int FROM afilli_auth_accounts WHERE disabled) AS "disabledUsers",
    (SELECT count(*)::int FROM authored_books) AS books,
    (SELECT count(*)::int FROM bulletins) AS bulletins,
    ((SELECT count(*) FROM writer_comments)+(SELECT count(*) FROM bulletin_comments))::int AS comments,
    ((SELECT count(*) FROM authored_books WHERE moderation_hidden)+(SELECT count(*) FROM bulletins WHERE moderation_hidden)
      +(SELECT count(*) FROM writer_comments WHERE moderation_hidden)+(SELECT count(*) FROM bulletin_comments WHERE moderation_hidden))::int AS "hiddenContent"`);
  res.json(GetAdminOverviewResponse.parse({ ...result.rows[0], role: actor.role }));
}));

router.get('/admin/premium-applications', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  const result = await pool.query(`SELECT p.id,p.user_id AS "userId",u.nickname,a.email,
      p.package_identifier AS "packageIdentifier",p.product_identifier AS "productIdentifier",
      p.plan_name AS "planName",p.status,p.created_at AS "createdAt"
    FROM premium_applications p JOIN community_users u ON u.id=p.user_id
    LEFT JOIN afilli_auth_accounts a ON a.user_id=p.user_id
    WHERE NOT EXISTS(SELECT 1 FROM premium_feature_requests fr WHERE fr.premium_application_id=p.id)
    ORDER BY p.created_at DESC,p.id DESC LIMIT 25 OFFSET $1`, [offset]);
  const total = (await pool.query(`SELECT count(*)::int AS n FROM premium_applications p
    WHERE NOT EXISTS(SELECT 1 FROM premium_feature_requests fr WHERE fr.premium_application_id=p.id)`)).rows[0].n as number;
  res.json(GetAdminPremiumApplicationsResponse.parse({
    items: result.rows,
    total, nextOffset: offset + 25 < total ? offset + 25 : null,
  }));
}));

router.get('/admin/retired-store-access', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(GetAdminRetiredStoreAccessResponse.parse(await retiredStorePremiumAccess(pool, offset)));
}));

router.get('/admin/premium-feature-requests', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  const result = await pool.query(`SELECT r.id,r.user_id AS "userId",u.nickname,coalesce(a.email,'') AS email,
      r.feature_ids AS "featureIds",r.plan_name AS "planName",r.status,
      r.created_at AS "createdAt",r.premium_application_id AS "premiumApplicationId"
    FROM premium_feature_requests r JOIN community_users u ON u.id=r.user_id
    LEFT JOIN afilli_auth_accounts a ON a.user_id=r.user_id
    ORDER BY CASE WHEN r.status='pending' THEN 0 WHEN r.status='payment_pending' THEN 1 ELSE 2 END,
      r.created_at DESC,r.id DESC LIMIT 25 OFFSET $1`, [offset]);
  const total = (await pool.query('SELECT count(*)::int AS n FROM premium_feature_requests')).rows[0].n as number;
  res.json(GetAdminPremiumFeatureRequestsResponse.parse({
    items: result.rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    total, nextOffset: offset + 25 < total ? offset + 25 : null,
  }));
}));

router.post('/admin/premium-feature-requests/:id/decision', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(DecideAdminPremiumFeatureRequestBody, req.body);
  if (input.decision === 'paid' && !billingEnabled()) return fail(410, 'Uygulama mağazası üzerinden ücretli özellik onayı kaldırıldı.');
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const request = (await db.query<{
      id: string; userId: string; featureIds: PremiumFeatureId[]; packageId: string | null;
      packageIdentifier: string | null; productId: string | null; productIdentifier: string | null;
      planName: string | null; status: string;
    }>(`SELECT id,user_id AS "userId",feature_ids AS "featureIds",package_id AS "packageId",
        package_identifier AS "packageIdentifier",product_id AS "productId",
        product_identifier AS "productIdentifier",plan_name AS "planName",status
      FROM premium_feature_requests WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!request) return fail(404, 'Özellik talebi bulunamadı.');
    if (request.status !== 'pending') return fail(409, 'Bu talep artık beklemede değil. Listeyi yenile.');

    let status: string;
    let applicationId: string | null = null;
    if (input.decision === 'reject') {
      status = 'rejected';
    } else if (input.decision === 'free') {
      await grantPremiumFeatures(db, request.userId, id, request.featureIds, 'free', actor.id);
      status = 'approved';
    } else {
      const activePaid = await db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM premium_memberships WHERE user_id=$1
        AND source='paid' AND status='active' AND expires_at>now()) OR ${coinPremiumActiveSql('$1')}
        OR ${writerShareRewardPremiumSql('$1')}`,
      [request.userId]);
      if (activePaid.rowCount) {
        await grantPremiumFeatures(db, request.userId, id, request.featureIds, 'paid', actor.id);
        status = 'approved';
      } else {
        if (!request.packageId || !request.packageIdentifier || !request.productId || !request.productIdentifier || !request.planName) {
          return fail(409, 'Talepte ödeme için güncel bir Premium planı bulunmuyor.');
        }
        const config = await revenueCatConfig();
        const packageStillAvailable = config.packages.some((item) =>
          item.packageId === request.packageId && item.packageIdentifier === request.packageIdentifier
          && item.productId === request.productId && item.productIdentifier === request.productIdentifier);
        if (!packageStillAvailable) return fail(409, 'Seçilen Premium planı artık mağazada yok. Kullanıcı yeni talep göndermeli.');
        const openApplication = await db.query(`SELECT 1 FROM premium_applications WHERE user_id=$1
          AND status IN ('pending','paid_approved') FOR UPDATE`, [request.userId]);
        if (openApplication.rowCount) return fail(409, 'Kullanıcının başka bir Premium ödeme başvurusu açık.');
        const application = (await db.query<{ id: string }>(`INSERT INTO premium_applications
          (user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status,decided_at,decided_by,decision)
          VALUES($1,$2,$3,$4,$5,$6,'paid_approved',clock_timestamp(),$7,'paid') RETURNING id`,
        [request.userId, request.packageId, request.packageIdentifier, request.productId, request.productIdentifier,
          request.planName, actor.id])).rows[0];
        applicationId = application.id;
        status = 'payment_pending';
      }
    }

    await db.query(`UPDATE premium_feature_requests SET status=$2,decision=$3,
        decided_at=clock_timestamp(),decided_by=$4,premium_application_id=coalesce($5,premium_application_id)
      WHERE id=$1`, [id, status, input.decision, actor.id, applicationId]);
    const saved = (await db.query(`SELECT r.id,r.user_id AS "userId",u.nickname,
        coalesce(a.email,'') AS email,r.feature_ids AS "featureIds",r.plan_name AS "planName",
        r.status,r.created_at AS "createdAt",r.premium_application_id AS "premiumApplicationId"
      FROM premium_feature_requests r JOIN community_users u ON u.id=r.user_id
      LEFT JOIN afilli_auth_accounts a ON a.user_id=r.user_id WHERE r.id=$1`, [id])).rows[0];
    await notifyPremiumFeatureRequest(db, request.userId, actor.id, id,
      status as 'payment_pending' | 'approved' | 'rejected', applicationId);
    await audit(db, actor.id, `premium.feature_request.${input.decision}`, 'premium_feature_request', id, reason,
      { userId: request.userId, featureIds: request.featureIds, packageIdentifier: request.packageIdentifier });
    return { ...saved, createdAt: new Date(saved.createdAt).toISOString() };
  });
  res.json(DecideAdminPremiumFeatureRequestResponse.parse(result));
}));

router.post('/admin/premium-applications/:id/decision', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(DecideAdminPremiumApplicationBody, req.body);
  if (input.decision === 'paid' && !billingEnabled()) return fail(410, 'Uygulama mağazası üzerinden Premium ücretli onayı kaldırıldı.');
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const owner = (await db.query<{ userId: string }>(
      'SELECT user_id AS "userId" FROM premium_applications WHERE id=$1', [id],
    )).rows[0];
    if (!owner) return fail(404, 'Başvuru bulunamadı.');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`premium-application:${owner.userId}`]);
    const application = (await db.query<{
      id: string; userId: string; status: string; planName: string; packageIdentifier: string | null;
      productIdentifier: string | null; nickname: string; email: string; createdAt: Date;
    }>(`SELECT p.id,p.user_id AS "userId",p.status,p.plan_name AS "planName",
        p.package_identifier AS "packageIdentifier",p.product_identifier AS "productIdentifier",
        u.nickname,coalesce(a.email,'') AS email,p.created_at AS "createdAt"
      FROM premium_applications p JOIN community_users u ON u.id=p.user_id
      LEFT JOIN afilli_auth_accounts a ON a.user_id=p.user_id WHERE p.id=$1 FOR UPDATE OF p`, [id])).rows[0];
    if (!application) return fail(404, 'Başvuru bulunamadı.');
    if (application.userId !== owner.userId) return fail(409, 'Başvurunun hesabı değişti. Listeyi yenile.');
    const legacyPaymentReview = !billingEnabled() && application.status === 'paid_approved'
      && input.decision !== 'paid';
    if (application.status !== 'pending' && !legacyPaymentReview) {
      return fail(409, 'Bu başvuru artık beklemede değil. Listeyi yenile.');
    }

    const status = input.decision === 'paid' ? 'paid_approved' : input.decision === 'free' ? 'active' : 'rejected';
    if (input.decision === 'free') {
      const active = await db.query(`SELECT 1 FROM premium_memberships WHERE user_id=$1 AND status='active'
        AND (source='free' OR expires_at>now()) FOR UPDATE`, [application.userId]);
      const coinPassActive = await db.query(`SELECT 1 WHERE ${coinPremiumActiveSql('$1')}`, [application.userId]);
      if (active.rowCount || coinPassActive.rowCount) return fail(409, 'Kullanıcının zaten etkin bir Premium üyeliği var.');
      await grantFreePremium(db, application.userId, id, actor.id);
    }
    await db.query(`UPDATE premium_applications SET status=$2,decision=$3,decided_at=clock_timestamp(),decided_by=$4
      WHERE id=$1`, [id, status, input.decision, actor.id]);
    await notifyPremiumStatus(db, application.userId, actor.id, id, input.decision === 'free' ? 'free' : status);
    await audit(db, actor.id, `premium.application.${input.decision}`, 'premium_application', id, reason,
      { userId: application.userId, packageIdentifier: application.packageIdentifier, productIdentifier: application.productIdentifier });
    return { ...application, status };
  });
  res.json(DecideAdminPremiumApplicationResponse.parse(result));
}));

router.get('/admin/account-appeals', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  res.json(GetAdminAccountAppealsResponse.parse(await adminAccountAppeals(offset)));
}));

router.post('/admin/account-appeals/:id/decision', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(DecideAdminAccountAppealBody, req.body);
  const result = await adminWrite(req, false, (db, actor) => decideAccountAppeal(db, actor, id, input));
  res.json(DecideAdminAccountAppealResponse.parse(result));
}));

router.get('/admin/accounts', route(async (req, res) => {
  await adminActor(req);
  const { offset, search } = adminPage(req.query);
  const condition = '(u.nickname ILIKE $1 OR a.email ILIKE $1)';
  const result = await pool.query<AdminAccount & { createdAt: Date }>(`SELECT ${accountColumns}
    FROM afilli_auth_accounts a JOIN community_users u ON u.id=a.user_id
    WHERE ${condition} ORDER BY a.created_at DESC,a.user_id LIMIT 25 OFFSET $2`, [search, offset]);
  const total = (await pool.query(`SELECT count(*)::int AS n FROM afilli_auth_accounts a
    JOIN community_users u ON u.id=a.user_id WHERE ${condition}`, [search])).rows[0].n as number;
  res.json(GetAdminAccountsResponse.parse({ items: result.rows.map(r => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })),
    total, nextOffset: offset + 25 < total ? offset + 25 : null }));
}));
router.get('/admin/accounts/:id/deletion', route(async (req, res) => {
  await adminActor(req, pool, true);
  res.json(GetAdminAccountDeletionResponse.parse(await deletionScope(pool, personId(req.params.id))));
}));
router.delete('/admin/accounts/:id', route(async (req, res) => {
  const id = personId(req.params.id), input = parse(DeleteAdminAccountBody, req.body);
  const reason = reasonText(input.reason);
  await adminWrite(req, true, (db, actor) => deleteAccount(db, actor.id, id, input.confirmation, reason));
  res.status(204).end();
}));
router.patch('/admin/accounts/:id', route(async (req, res) => {
  const id = personId(req.params.id), input = parse(UpdateAdminAccountBody, req.body), reason = reasonText(input.reason);
  if (input.role === undefined && input.disabled === undefined && input.nickname === undefined) return fail(400, 'Değiştirilecek bir alan seç.');
  const result = await adminWrite(req, false, async (db, actor) => {
    if (await isPlatformOwner(db, id)) return fail(403, 'Sahip hesabı değiştirilemez.');
    const before = await adminAccount(db, id);
    if (!canManageRole(actor.role, before.role)) return fail(403, 'Bu hesabı yönetme yetkin yok.');
    if (input.role !== undefined && !canAssignRole(actor.role, input.role)) {
      return fail(403, 'Bu rolü atama yetkin yok.');
    }
    const role = input.role ?? before.role, disabled = input.disabled ?? before.disabled;
    const nickname = input.nickname?.trim() ?? before.nickname;
    if (nickname.length < 3 || nickname.length > 15) return fail(400, 'Takma ad 3–15 karakter olmalı.');
    if (actor.id === id && (disabled || role !== before.role)) return fail(409, 'Kendi yetkini düşüremez veya kendi hesabını kapatamazsın.');
    if (before.role === 'superadmin' && !before.disabled && (disabled || role !== 'superadmin')) {
      const count = (await db.query("SELECT count(*)::int AS n FROM afilli_auth_accounts WHERE role='superadmin' AND NOT disabled")).rows[0].n;
      if (count <= 1) return fail(409, 'Son üst yönetici kaldırılamaz.');
    }
    if (disabled && role !== 'user' && role !== before.role) return fail(409, 'Engelli hesaba yönetici yetkisi verilemez.');
    await db.query('UPDATE afilli_auth_accounts SET role=$2,disabled=$3 WHERE user_id=$1', [id, role, disabled]);
    await db.query('UPDATE community_users SET nickname=$2 WHERE id=$1', [id, nickname]);
    // Privilege changes invalidate sessions and pending recovery codes; an old
    // bearer token must not retain access after demotion or disablement.
    if (disabled || role !== before.role) {
      await db.query('UPDATE afilli_auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
      await db.query('UPDATE afilli_auth_codes SET used_at=now() WHERE user_id=$1 AND used_at IS NULL', [id]);
    } else if (before.disabled && !disabled) {
      await db.query(`UPDATE afilli_auth_sessions SET access_mode='normal'
        WHERE user_id=$1 AND revoked_at IS NULL AND access_mode IN ('appeal','contact')`, [id]);
    }
    await audit(db, actor.id, 'account.update', 'account', id, reason,
      { before: { role: before.role, disabled: before.disabled }, after: { role, disabled }, nicknameChanged: nickname !== before.nickname });
    if (role !== before.role || disabled !== before.disabled || nickname !== before.nickname) {
      await notifyCommunityChat(db, 'appearance');
      await identityEvent(db, id);
    }
    return adminAccount(db, id);
  });
  res.json(UpdateAdminAccountResponse.parse(result));
}));
router.get('/admin/content', route(async (req, res) => {
  await adminActor(req);
  const kind = contentKind(req.query.kind), { offset, search } = adminPage(req.query);
  const c = contentSources[kind], condition = `(${c.title} ILIKE $1 OR ${c.body} ILIKE $1 OR u.nickname ILIKE $1)`;
  const result = await pool.query<AdminContent & { createdAt: Date }>(`${contentSelect(kind)}
    WHERE ${condition} ORDER BY t.created_at DESC NULLS LAST,t.id LIMIT 25 OFFSET $2`, [search, offset]);
  const total = (await pool.query(`SELECT count(*)::int AS n FROM ${c.table} t
    JOIN community_users u ON u.id=t.author_id WHERE ${condition}`, [search])).rows[0].n as number;
  res.json(GetAdminContentResponse.parse({ items: result.rows.map(contentRecord), total,
    nextOffset: offset + 25 < total ? offset + 25 : null }));
}));
router.patch('/admin/content/:kind/:id', route(async (req, res) => {
  const kind = contentKind(req.params.kind), id = uuid(req.params.id), input = parse(UpdateAdminContentBody, req.body);
  const reason = reasonText(input.reason), c = contentSources[kind];
  if (kind === 'book' && input.hidden) return fail(400, 'Kitap kaldırmak için zorunlu neden içeren yayın yönetimini kullanın.');
  const result = await adminWrite(req, false, async (db, actor) => {
    const before = (await db.query<{ moderation_hidden: boolean }>(`SELECT moderation_hidden FROM ${c.table} WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!before) return fail(404, 'İçerik bulunamadı.');
    await db.query(`UPDATE ${c.table} SET moderation_hidden=$2 WHERE id=$1`, [id, input.hidden]);
    await audit(db, actor.id, input.hidden ? 'content.hide' : 'content.restore', kind, id, reason,
      { before: before.moderation_hidden, after: input.hidden });
    return contentRecord((await db.query<AdminContent & { createdAt: Date }>(`${contentSelect(kind)} WHERE t.id=$1`, [id])).rows[0]);
  });
  res.json(UpdateAdminContentResponse.parse(result));
}));
router.get('/admin/book-removals/health', route(async (req, res) => {
  await adminActor(req);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(GetAdminBookRemovalHealthResponse.parse(await getBookRemovalHealth()));
}));
router.get('/admin/books/:id/publication', route(async (req, res) => {
  const id = uuid(req.params.id);
  await adminActor(req);
  const result = await transaction(async db => {
    await adminActor(req, db);
    return bookPublicationState(db, id);
  });
  res.json(GetAdminBookPublicationResponse.parse(result));
}));
router.post('/admin/books/:id/publication', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(ChangeAdminBookPublicationBody, req.body);
  const result = await adminWrite(req, false, (db, actor) => changeBookPublication(db, id, actor, input));
  res.json(ChangeAdminBookPublicationResponse.parse(result));
}));
router.get('/admin/history', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  const result = await pool.query(`SELECT h.id,coalesce(u.nickname,'Eski yönetici') AS actor,h.action,
    h.target_type AS "targetType",h.target_id AS "targetId",h.reason,h.created_at AS "createdAt"
    FROM admin_audit h LEFT JOIN community_users u ON u.id=h.actor_id
    ORDER BY h.created_at DESC,h.id DESC LIMIT 25 OFFSET $1`, [offset]);
  const total = (await pool.query('SELECT count(*)::int AS n FROM admin_audit')).rows[0].n as number;
  res.json(GetAdminHistoryResponse.parse({ items: result.rows.map(r => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })),
    total, nextOffset: offset + 25 < total ? offset + 25 : null }));
}));
router.put('/admin/settings', route(async (req, res) => {
  const input = parse(UpdateAdminSettingsBody, req.body);
  res.json(UpdateAdminSettingsResponse.parse(await saveAdminSettings(req, input)));
}));

router.get('/admin/bulletins', route(async (req, res) => {
  await adminActor(req);
  const { offset, search } = adminPage(req.query);
  const filter = req.query.status === 'hidden' ? 'AND p.moderation_hidden'
    : req.query.status === 'visible' ? 'AND NOT p.moderation_hidden' : '';
  const rows = await pool.query<{
    id: string;
    authorId: string;
    authorNickname: string;
    authorAvatar: string | null;
    authorPostingBanned: boolean;
    body: string;
    photos: Array<{ id: string; url: string }>;
    likeCount: number;
    commentCount: number;
    reportCount: number;
    hidden: boolean;
    createdAt: Date;
  }>(
    `SELECT p.id, p.author_id AS "authorId", u.nickname AS "authorNickname", u.avatar AS "authorAvatar",
       EXISTS(SELECT 1 FROM bulletin_posting_bans b WHERE b.user_id=p.author_id) AS "authorPostingBanned",
       p.body,
       coalesce((SELECT json_agg(json_build_object('id',x.id,'url','/api/bulletin-media/'||x.id) ORDER BY x.ord)
         FROM unnest(p.photo_ids) WITH ORDINALITY x(id,ord)),'[]') AS photos,
       (SELECT count(*)::int FROM bulletin_likes l WHERE l.post_id=p.id) AS "likeCount",
       (SELECT count(*)::int FROM bulletin_comments c WHERE c.post_id=p.id AND NOT c.deleted AND NOT c.moderation_hidden) AS "commentCount",
       (SELECT count(*)::int FROM bulletin_reports r WHERE r.bulletin_id=p.id AND r.status='pending') AS "reportCount",
       p.moderation_hidden AS hidden,
       p.created_at AS "createdAt"
     FROM bulletins p
     JOIN community_users u ON u.id=p.author_id
     WHERE (p.body ILIKE $1 OR u.nickname ILIKE $1) ${filter}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT 25 OFFSET $2`,
    [search, offset],
  );
  const total = (await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM bulletins p JOIN community_users u ON u.id=p.author_id
     WHERE (p.body ILIKE $1 OR u.nickname ILIKE $1) ${filter}`,
    [search],
  )).rows[0].n;
  res.json({
    items: rows.rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
  });
}));

router.delete('/admin/bulletins/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const reason = reasonText(typeof req.body?.reason === 'string' ? req.body.reason : 'Yönetici tarafından kaldırıldı.');
  await adminWrite(req, false, async (db, actor) => {
    const found = (await db.query<{ author_id: string; body: string }>(
      'SELECT author_id, left(body, 200) AS body FROM bulletins WHERE id=$1 FOR UPDATE',
      [id],
    )).rows[0];
    if (!found) return fail(404, 'Bülten bulunamadı.');
    await db.query(
      `DELETE FROM bulletin_reactions WHERE (target_type='post' AND target_id=$1)
        OR (target_type='comment' AND target_id IN (SELECT id FROM bulletin_comments WHERE post_id=$1))`,
      [id],
    );
    await db.query('DELETE FROM bulletins WHERE id=$1', [id]);
    await audit(db, actor.id, 'bulletin.delete', 'bulletin', id, reason, {
      authorId: found.author_id,
      bodyPreview: found.body,
    });
  });
  res.status(204).end();
}));

router.get('/admin/bulletin-reports', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  const status = req.query.status === 'dismissed' || req.query.status === 'removed' || req.query.status === 'all'
    ? String(req.query.status) : 'pending';
  const where = status === 'all' ? '' : 'WHERE r.status=$1';
  const params = status === 'all' ? [offset] : [status, offset];
  const limitParam = status === 'all' ? '$1' : '$2';
  const rows = await pool.query<{
    id: string;
    bulletinId: string;
    bulletinBody: string;
    bulletinHidden: boolean;
    authorId: string;
    authorNickname: string;
    authorPostingBanned: boolean;
    reporterId: string;
    reporterNickname: string;
    reason: string;
    details: string;
    status: string;
    createdAt: Date;
    reviewedAt: Date | null;
  }>(
    `SELECT r.id, r.bulletin_id AS "bulletinId", left(p.body, 500) AS "bulletinBody",
       p.moderation_hidden AS "bulletinHidden",
       p.author_id AS "authorId", a.nickname AS "authorNickname",
       EXISTS(SELECT 1 FROM bulletin_posting_bans b WHERE b.user_id=p.author_id) AS "authorPostingBanned",
       r.reporter_id AS "reporterId", rep.nickname AS "reporterNickname",
       r.reason, r.details, r.status, r.created_at AS "createdAt", r.reviewed_at AS "reviewedAt"
     FROM bulletin_reports r
     JOIN bulletins p ON p.id=r.bulletin_id
     JOIN community_users a ON a.id=p.author_id
     JOIN community_users rep ON rep.id=r.reporter_id
     ${where}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 25 OFFSET ${limitParam}`,
    params,
  );
  const totalRes = status === 'all'
    ? await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM bulletin_reports')
    : await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM bulletin_reports WHERE status=$1', [status]);
  const total = totalRes.rows[0].n;
  res.json({
    items: rows.rows.map((r) => ({
      ...r,
      createdAt: new Date(r.createdAt).toISOString(),
      reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : null,
    })),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
  });
}));

router.post('/admin/bulletin-reports/:id/resolve', route(async (req, res) => {
  const id = uuid(req.params.id);
  const action = req.body?.action;
  if (action !== 'dismiss' && action !== 'remove_bulletin' && action !== 'remove_and_ban_author') {
    return fail(400, 'Geçersiz şikâyet işlemi.');
  }
  const reason = reasonText(typeof req.body?.reason === 'string' ? req.body.reason : 'Yönetici incelemesi tamamlandı.');
  const result = await adminWrite(req, false, async (db, actor) => {
    const report = (await db.query<{ id: string; bulletin_id: string; status: string; author_id: string }>(
      `SELECT r.id, r.bulletin_id, r.status, p.author_id
       FROM bulletin_reports r JOIN bulletins p ON p.id=r.bulletin_id
       WHERE r.id=$1 FOR UPDATE OF r`,
      [id],
    )).rows[0];
    if (!report) return fail(404, 'Şikâyet bulunamadı.');
    if (action === 'dismiss') {
      await db.query(
        "UPDATE bulletin_reports SET status='dismissed', reviewed_by=$2, reviewed_at=now() WHERE id=$1",
        [id, actor.id],
      );
      await audit(db, actor.id, 'bulletin.report.dismiss', 'bulletin', report.bulletin_id, reason, { reportId: id });
      return { id, status: 'dismissed' };
    }
    await db.query(
      `DELETE FROM bulletin_reactions WHERE (target_type='post' AND target_id=$1)
        OR (target_type='comment' AND target_id IN (SELECT id FROM bulletin_comments WHERE post_id=$1))`,
      [report.bulletin_id],
    );
    await db.query('DELETE FROM bulletins WHERE id=$1', [report.bulletin_id]);
    await audit(db, actor.id, 'bulletin.report.remove', 'bulletin', report.bulletin_id, reason, {
      reportId: id,
      authorId: report.author_id,
    });
    if (action === 'remove_and_ban_author') {
      await revokeBulletinPostingPermission(db, actor, report.author_id, reason);
    }
    return { id, status: 'removed' };
  });
  res.json(result);
}));

router.get('/admin/bulletin-bans', route(async (req, res) => {
  await adminActor(req);
  const rows = await pool.query<{
    userId: string;
    nickname: string;
    email: string | null;
    reason: string;
    actorNickname: string;
    createdAt: Date;
  }>(
    `SELECT b.user_id AS "userId", u.nickname, a.email, b.reason,
       coalesce(act.nickname, 'Yönetici') AS "actorNickname", b.created_at AS "createdAt"
     FROM bulletin_posting_bans b
     JOIN community_users u ON u.id=b.user_id
     LEFT JOIN afilli_auth_accounts a ON a.user_id=b.user_id
     LEFT JOIN community_users act ON act.id=b.actor_id
     ORDER BY b.created_at DESC`,
  );
  res.json({
    items: rows.rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })),
  });
}));

router.put('/admin/bulletin-bans/:userId', route(async (req, res) => {
  const userId = personId(req.params.userId);
  const reason = reasonText(typeof req.body?.reason === 'string' ? req.body.reason : '');
  const result = await adminWrite(req, false, (db, actor) =>
    revokeBulletinPostingPermission(db, actor, userId, reason),
  );
  res.json(result);
}));

router.delete('/admin/bulletin-bans/:userId', route(async (req, res) => {
  const userId = personId(req.params.userId);
  const reason = reasonText(typeof req.body?.reason === 'string' ? req.body.reason : 'Bülten paylaşım yetkisi geri verildi.');
  const result = await adminWrite(req, false, (db, actor) =>
    restoreBulletinPostingPermission(db, actor, userId, reason),
  );
  res.json(result);
}));

export default router;

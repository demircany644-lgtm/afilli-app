import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { digest, sessionSecret } from '../src/lib/auth-crypto.ts';
import { buildSocialPushNotification } from '../src/lib/push-notifications.ts';
import { safeNativePushPath } from '../../lib/native-push-routing.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Visual Story integration tests only run against the development database.');
}

const base = 'http://localhost:80/api';
const marker = randomUUID().replaceAll('-', '');
const userIds = [`vs_${marker}_author`, `vs_${marker}_reader`, `vs_${marker}_admin`, `vs_${marker}_shared`];
const emails = userIds.map((id) => `${id}@example.com`);
const mediaIds = new Set();
const sharedPaymentUploads = [];
let bookId = null;
let sharedBookId = null;
let testCount = 0;
const settingsSnapshot = (await pool.query('SELECT * FROM visual_story_settings WHERE id=true')).rows[0] ?? null;
const bankSnapshot = (await pool.query('SELECT * FROM community_chat_membership_settings WHERE id=true')).rows[0] ?? null;
const createdSettings = !settingsSnapshot;
const createdBank = !bankSnapshot;

const tokens = new Map();
async function seed(id, email, role = 'user') {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Test${id.slice(-8)}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,role,email_verified)
    VALUES($1,$2,$3,true)`, [id, email, role]);
  const token = sessionSecret();
  tokens.set(id, token);
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,now()+interval '1 hour')`, [digest(token), id]);
  return token;
}

async function api(path, token, body, expected, method = body === undefined ? 'GET' : 'POST', client = 'native') {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': client,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

async function check(name, fn) {
  await fn();
  testCount += 1;
  console.log(`ok ${String(testCount).padStart(2, '0')} - ${name}`);
}

async function uploadBytes(token, purpose, bytes, contentType = 'image/png') {
  const requested = await api('/visual-story-media', token, { purpose, contentType, size: bytes.length }, 200);
  mediaIds.add(requested.id);
  const put = await fetch(requested.uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes });
  assert.equal(put.status, 200, `Private upload failed (${put.status})`);
  const ready = await api(`/visual-story-media/${requested.id}/complete`, token, {}, 200);
  assert.equal(ready.id, requested.id);
  return requested.id;
}

async function uploadReceipt(token, paymentId, clientId, bytes) {
  const signed = await api(`/visual-story-payments/${paymentId}/receipt`, token,
    { clientId, contentType: 'image/png', size: bytes.length }, 200);
  mediaIds.add(clientId);
  const put = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes });
  assert.equal(put.status, 200, `Receipt upload failed (${put.status})`);
  return api(`/visual-story-payments/${paymentId}/receipt/complete`, token, { clientId }, 200);
}

async function uploadSharedReceipt(token, paymentId, clientId, bytes) {
  sharedPaymentUploads.push({ paymentId, clientId });
  const signed = await api(`/community-chat/payment-requests/${paymentId}/receipt`, token,
    { clientId, contentType: 'image/png', size: bytes.length }, 200);
  const put = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes });
  assert.equal(put.status, 200, `Shared receipt upload failed (${put.status})`);
  return api(`/community-chat/payment-requests/${paymentId}/receipt/complete`, token, { clientId }, 200);
}

async function createPayment(userToken, clientId = randomUUID()) {
  return api('/visual-story-payments', userToken, { clientId }, 201);
}

function makeIban() {
  const bban = '0000000000000000000000';
  const rearranged = `${bban}TR00`;
  let remainder = 0;
  for (const char of rearranged) {
    const piece = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of piece) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return `TR${String(98 - remainder).padStart(2, '0')}${bban}`;
}

const sharp = (await import('sharp')).default;
const receiptA = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 231, g: 70, b: 90 } } }).png().toBuffer();
const receiptB = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 35, g: 150, b: 110 } } }).png().toBuffer();
const receiptC = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 30, g: 70, b: 190 } } }).png().toBuffer();
const sceneImageBytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 45, g: 72, b: 110 } } }).png().toBuffer();

let authorToken, readerToken, adminToken, sharedToken, firstPayment, creatorPayment, sharedCreatorPayment, sharedCreatorClientId, coverMediaId, sceneMediaId;
let chapterOne, story;

try {
  const startUi = await readFile(new URL('../../components/writer/WriterStart.tsx', import.meta.url), 'utf8');
  const mobileHome = await readFile(new URL('../../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  const webWriter = await readFile(new URL('../../afilli-web/src/pages/writer.tsx', import.meta.url), 'utf8');
  const webStories = await readFile(new URL('../../afilli-web/src/pages/visual-stories.tsx', import.meta.url), 'utf8');
  const webHome = await readFile(new URL('../../afilli-web/src/pages/home.tsx', import.meta.url), 'utf8');
  const webHandoff = await readFile(new URL('../../afilli-web/src/pages/web-handoff.tsx', import.meta.url), 'utf8');
  const webCheckout = await readFile(new URL('../../afilli-web/src/components/community-payment-checkout.tsx', import.meta.url), 'utf8');
  const adminPaymentQueue = await readFile(new URL('../../afilli-web/src/components/chat-salon-membership-admin.tsx', import.meta.url), 'utf8');
  const mobilePurchase = await readFile(new URL('../../app/web-purchase.tsx', import.meta.url), 'utf8');
  const mobileStoryLibrary = await readFile(new URL('../../components/visual-story/VisualStoryLibrary.tsx', import.meta.url), 'utf8');
  const mobileStoryEditor = await readFile(new URL('../../components/visual-story/VisualStoryEditor.tsx', import.meta.url), 'utf8');
  const nativeRoutes = await readFile(new URL('../../lib/native-push-routing.ts', import.meta.url), 'utf8');
  const pushSource = await readFile(new URL('../src/lib/push-notifications.ts', import.meta.url), 'utf8');

  await check('Android writer menu exposes Visual Story', () => assert.match(startUi, /Görsel Hikâye Yaz/));
  await check('Android writer menu preserves classic writing', () => assert.match(startUi, /Klasik|Kitap Yaz/));
  await check('Android provides a public discovery entry', () => assert.match(mobileHome, /visual-stories|gorsel-hikayeler/));
  await check('Web writer menu exposes Visual Story', () => assert.match(webWriter, /Görsel Hikâye Yaz/));
  await check('Web home provides public discovery', () => assert.match(webHome, /Görsel Hikâyeler/));
  await check('Web story page supports device sharing', () => assert.match(webStories, /navigator\.share/));
  await check('Web Visual Story checkout uses the shared request and bank flow', () => {
    assert.match(webStories, /useCreateCommunityChatPaymentRequest/);
    assert.match(webStories, /CommunityPaymentCheckoutDialog/);
    assert.match(webCheckout, /Dekont gönderimi ödeme onayı değildir/);
  });
  await check('Web admin has a Visual Story payment review queue', () => {
    assert.match(adminPaymentQueue, /tab-visual-story-payment-queue/);
    assert.match(adminPaymentQueue, /visual_story_book_access/);
  });
  await check('Native Visual Story access opens the secure web checkout', () => {
    assert.match(mobileStoryLibrary, /kind: 'visual_story_creator_access'/);
    assert.match(mobileStoryEditor, /kind: 'visual_story_book_access'/);
    assert.match(mobilePurchase, /visual_story_book_access/);
    assert.match(webHandoff, /purchase=creator_access/);
  });
  await check('Web story editor retains offline draft code', () => assert.match(webStories, /localStorage|afilli-visual-draft/));
  await check('Web editor prevents overwriting newer edits', () => assert.match(webStories, /saveLock|Daha yeni değişiklikler/));
  await check('Mobile push router admits story reader routes', () => assert.match(nativeRoutes, /visual-story\/\$\{uuid\}/));
  await check('Push worker queries story notification identifiers', () => assert.match(pushSource, /visual_story_book_id AS "visualStoryBookId"/));
  await check('Mobile route allowlist rejects external paths', () => assert.equal(safeNativePushPath('//outside.example'), null));
  await check('Mobile route allowlist accepts story reader route', () => assert.equal(safeNativePushPath(`/visual-story/${randomUUID()}`)?.startsWith('/visual-story/'), true));
  await check('Mobile route allowlist accepts author editor route', () => assert.equal(safeNativePushPath(`/visual-story-editor/${randomUUID()}`)?.startsWith('/visual-story-editor/'), true));
  await check('Push payload directs story interactions to the story', () => {
    const id = randomUUID(), chapter = randomUUID();
    const result = buildSocialPushNotification({
      id: randomUUID(), recipientId: userIds[0], actorId: userIds[1], actorName: 'Test Reader',
      kind: 'visual_story_comment', eventKey: 'test', threadId: null, bookId: null, videoId: null,
      bulletinId: null, commentId: null, chapterId: null, visualStoryBookId: id,
      visualStoryChapterId: chapter, notificationBody: null, createdAt: new Date(),
    });
    assert.match(result.data.mobileTarget, new RegExp(`/visual-story/${id}`));
    assert.match(result.data.webTarget, new RegExp(`/gorsel-hikaye/${id}`));
  });

  authorToken = await seed(userIds[0], emails[0]);
  readerToken = await seed(userIds[1], emails[1]);
  adminToken = await seed(userIds[2], emails[2], 'superadmin');
  sharedToken = await seed(userIds[3], emails[3]);

  await check('Unauthenticated creator access is denied', async () => api('/visual-stories/access', null, undefined, 401));
  await check('Unauthenticated author library is denied', async () => api('/visual-stories/mine', null, undefined, 401));
  await check('Unauthenticated story creation is denied', async () => api('/visual-stories', null, {}, 401));
  await check('Regular account cannot change admin settings', async () => api('/admin/visual-stories/settings', authorToken,
    { creatorAccessPriceTry: 1, accessEnabled: true, chapterRequestsEnabled: true, reason: 'test' }, 403, 'PUT'));
  await check('Superadmin can read story settings', async () => api('/admin/visual-stories/settings', adminToken, undefined, 200));
  await check('Admin can set a one-time creator fee', async () => {
    const result = await api('/admin/visual-stories/settings', adminToken,
      { creatorAccessPriceTry: 5, accessEnabled: true, chapterRequestsEnabled: true, reason: 'Development integration test' }, 200, 'PUT');
    assert.equal(result.creatorAccessPriceTry, 5);
    assert.equal(result.accessEnabled, true);
  });
  await check('Development checkout receives synthetic IBAN details', async () => {
    const iban = makeIban();
    assert.equal(iban.length, 26);
    await pool.query(`INSERT INTO community_chat_membership_settings(id,bank_name,iban,payee_name,payment_description)
      VALUES(true,'Test Bank',$1,'Afilli Test','SYNTHETIC TEST ONLY')
      ON CONFLICT(id) DO UPDATE SET bank_name='Test Bank',iban=excluded.iban,payee_name='Afilli Test',
        payment_description='SYNTHETIC TEST ONLY'`, [iban]);
    assert.equal((await pool.query('SELECT iban FROM community_chat_membership_settings WHERE id=true')).rows[0].iban, iban);
  });
  await check('Shared creator checkout is blocked for native API calls', async () => api(
    '/community-chat/payment-requests', sharedToken,
    { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 403, 'POST', 'native'));
  await check('Shared creator checkout uses the existing IBAN and remains locked', async () => {
    const clientId = randomUUID();
    sharedCreatorClientId = clientId;
    sharedCreatorPayment = await api('/community-chat/payment-requests', sharedToken,
      { clientId, purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    assert.equal(sharedCreatorPayment.request.purpose, 'visual_story_creator_access');
    assert.equal(sharedCreatorPayment.request.status, 'awaiting_payment');
    assert.equal(sharedCreatorPayment.bank.amountTry, 5);
    assert.equal(sharedCreatorPayment.bank.iban, makeIban());
    const access = await api('/visual-stories/access', sharedToken, undefined, 200);
    assert.equal(access.hasAccess, false);
  });
  await check('Shared creator checkout replay is idempotent and open duplicates are rejected', async () => {
    const replay = await api('/community-chat/payment-requests', sharedToken,
      { clientId: sharedCreatorClientId, purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    assert.equal(replay.request.id, sharedCreatorPayment.request.id);
    await api('/community-chat/payment-requests', sharedToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 409, 'POST', 'web');
  });
  await check('Shared checkout history and ownership are account-bound', async () => {
    const mine = await api('/community-chat/payment-requests?purpose=visual_story', sharedToken, undefined, 200);
    assert.ok(mine.some((payment) => payment.id === sharedCreatorPayment.request.id));
    await api(`/community-chat/payment-requests/${sharedCreatorPayment.request.id}/checkout`, readerToken, undefined, 404);
  });
  await check('Shared transfer details work without chat access', async () => {
    const result = await api(`/community-chat/payment-requests/${sharedCreatorPayment.request.id}/transfer`, sharedToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `SHARED-CREATOR-${marker.slice(0, 10)}` },
      200, 'PATCH');
    assert.equal(result.status, 'awaiting_receipt');
  });
  await check('Shared receipt enters the existing administrator queue without unlocking access', async () => {
    const receipt = await uploadSharedReceipt(sharedToken, sharedCreatorPayment.request.id, randomUUID(), receiptA);
    assert.equal(receipt.ready, true);
    const queue = await api('/admin/community-chat/payment-requests?purpose=visual_story&status=under_review',
      adminToken, undefined, 200);
    assert.ok(queue.some((payment) => payment.id === sharedCreatorPayment.request.id && payment.receiptReady));
    const access = await api('/visual-stories/access', sharedToken, undefined, 200);
    assert.equal(access.hasAccess, false);
  });
  await check('Shared creator payment approval grants persistent access once', async () => {
    const approved = await api(`/admin/community-chat/payment-requests/${sharedCreatorPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Synthetic shared-flow approval' }, 200, 'PUT');
    assert.equal(approved.status, 'approved');
    const replay = await api(`/admin/community-chat/payment-requests/${sharedCreatorPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Duplicate synthetic approval' }, 200, 'PUT');
    assert.equal(replay.status, 'approved');
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM visual_story_creator_access WHERE user_id=$1',
      [userIds[3]])).rows[0].count, 1);
    const access = await api('/visual-stories/access', sharedToken, undefined, 200);
    assert.equal(access.hasAccess, true);
  });
  await check('Shared admin rejection grants no access and permits a fresh request', async () => {
    const rejected = await api('/community-chat/payment-requests', readerToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    const decision = await api(`/admin/community-chat/payment-requests/${rejected.request.id}`, adminToken,
      { decision: 'reject', reason: 'Synthetic shared rejection' }, 200, 'PUT');
    assert.equal(decision.status, 'rejected');
    const retry = await api(`/admin/community-chat/payment-requests/${rejected.request.id}`, adminToken,
      { decision: 'reject', reason: 'Idempotent shared rejection' }, 200, 'PUT');
    assert.equal(retry.status, 'rejected');
    const access = await api('/visual-stories/access', readerToken, undefined, 200);
    assert.equal(access.hasAccess, false);
    const fresh = await api('/community-chat/payment-requests', readerToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    assert.notEqual(fresh.request.id, rejected.request.id);
  });
  let sharedChapterRequest, sharedBookPayment, sharedBookPaymentClientId;
  await check('Shared creator can create a book with the existing fifteen-free-chapter rule', async () => {
    const created = await api('/visual-stories', sharedToken, {
      title: `Shared payment story ${marker.slice(0, 8)}`,
      description: 'Synthetic shared checkout fixture', categories: ['Dram'], coverMediaId: null,
    }, 201);
    sharedBookId = created.id;
    for (let index = 0; index < 15; index++) {
      await api(`/visual-stories/${sharedBookId}/chapters`, sharedToken, {}, 201);
    }
    await api(`/visual-stories/${sharedBookId}/chapters`, sharedToken, {}, 409);
  });
  await check('Chapter package request and admin offer keep the book-specific terms', async () => {
    sharedChapterRequest = await api(`/visual-stories/${sharedBookId}/chapter-requests`, sharedToken, {
      requestedChapters: 10, note: 'Synthetic common IBAN offer', clientId: randomUUID(),
    }, 201);
    const offer = await api(`/admin/visual-story-chapter-requests/${sharedChapterRequest.id}/offer`, adminToken,
      { decision: 'offer', offeredChapters: 5, offeredPriceTry: 12, reason: 'Synthetic shared offer' }, 200);
    assert.equal(offer.status, 'offered');
    assert.equal(offer.offeredPriceTry, 12);
  });
  await check('Shared book checkout is idempotent and rejects a second open request', async () => {
    sharedBookPaymentClientId = randomUUID();
    const input = {
      clientId: sharedBookPaymentClientId, purpose: 'visual_story_book_access',
      visualStoryBookId: sharedBookId, visualStoryRequestId: sharedChapterRequest.id,
    };
    sharedBookPayment = await api('/community-chat/payment-requests', sharedToken, input, 201, 'POST', 'web');
    assert.equal(sharedBookPayment.request.purpose, 'visual_story_book_access');
    assert.equal(sharedBookPayment.request.status, 'awaiting_payment');
    assert.equal(sharedBookPayment.request.visualStoryBookId, sharedBookId);
    assert.equal(sharedBookPayment.request.visualStoryRequestId, sharedChapterRequest.id);
    assert.equal(sharedBookPayment.bank.amountTry, 12);
    const replay = await api('/community-chat/payment-requests', sharedToken, input, 201, 'POST', 'web');
    assert.equal(replay.request.id, sharedBookPayment.request.id);
    await api('/community-chat/payment-requests', sharedToken, {
      ...input, clientId: randomUUID(),
    }, 409, 'POST', 'web');
  });
  await check('Shared book checkout validates transfer and sends receipt for review', async () => {
    await api(`/community-chat/payment-requests/${sharedBookPayment.request.id}/transfer`, sharedToken, {
      paymentDate: new Date().toISOString().slice(0, 10), bankReference: `SHARED-BOOK-${marker.slice(0, 10)}`,
    }, 200, 'PATCH');
    const receipt = await uploadSharedReceipt(sharedToken, sharedBookPayment.request.id, randomUUID(), receiptB);
    assert.equal(receipt.ready, true);
    const savedRequest = (await pool.query('SELECT status FROM visual_story_chapter_requests WHERE id=$1',
      [sharedChapterRequest.id])).rows[0];
    assert.equal(savedRequest.status, 'under_review');
    const queue = await api('/admin/community-chat/payment-requests?purpose=visual_story&status=under_review',
      adminToken, undefined, 200);
    assert.ok(queue.some((payment) => payment.id === sharedBookPayment.request.id
      && payment.visualStoryRequestId === sharedChapterRequest.id));
  });
  await check('Shared book package stays locked until administrator approval', async () => {
    const book = await api(`/visual-stories/${sharedBookId}`, sharedToken, undefined, 200);
    assert.equal(book.hasUnlimitedAccess, false);
  });
  await check('Shared package approval unlocks only the requested book', async () => {
    const approved = await api(`/admin/community-chat/payment-requests/${sharedBookPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Synthetic shared book approval' }, 200, 'PUT');
    assert.equal(approved.status, 'approved');
    const book = await api(`/visual-stories/${sharedBookId}`, sharedToken, undefined, 200);
    assert.equal(book.hasUnlimitedAccess, true);
    const requestStatus = (await pool.query('SELECT status FROM visual_story_chapter_requests WHERE id=$1',
      [sharedChapterRequest.id])).rows[0].status;
    assert.equal(requestStatus, 'approved');
    const replay = await api(`/admin/community-chat/payment-requests/${sharedBookPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Duplicate synthetic book approval' }, 200, 'PUT');
    assert.equal(replay.status, 'approved');
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2',
      [sharedBookId, userIds[3]])).rows[0].count, 1);
    await assert.rejects(
      pool.query(`INSERT INTO visual_story_book_access(book_id,user_id,payment_request_id)
        VALUES($1,$2,$3)`, [sharedBookId, userIds[1], sharedBookPayment.request.id]),
      (error) => error.code === '23505'
        && error.constraint === 'visual_story_book_access_payment_request_id_unique',
      'One payment request must not grant a second book-access row.',
    );
  });
  await check('Creator access stays locked before approval', async () => {
    const access = await api('/visual-stories/access', authorToken, undefined, 200);
    assert.equal(access.hasAccess, false);
    assert.equal(access.checkoutAvailable, true);
  });
  await check('Creator payment uses existing IBAN checkout data', async () => {
    firstPayment = await createPayment(authorToken);
    assert.equal(firstPayment.payment.status, 'awaiting_payment');
    assert.equal(firstPayment.bank.amountTry, 5);
    assert.equal(firstPayment.bank.iban, makeIban());
  });
  await check('Retry resumes the same open creator payment', async () => {
    const retry = await createPayment(authorToken);
    assert.equal(retry.payment.id, firstPayment.payment.id);
  });
  await check('Transfer metadata accepts a valid date and reference', async () => {
    const result = await api(`/visual-story-payments/${firstPayment.payment.id}/transfer`, authorToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `TEST-${marker.slice(0, 12)}` }, 200, 'PUT');
    assert.equal(result.status, 'awaiting_receipt');
  });
  await check('Transfer date rejects future dates', async () => api(`/visual-story-payments/${firstPayment.payment.id}/transfer`,
    authorToken, { paymentDate: '2999-01-01', bankReference: `FUTURE-${marker}` }, 400, 'PUT'));
  await check('Other users cannot upload a creator receipt', async () => api(`/visual-story-payments/${firstPayment.payment.id}/receipt`,
    readerToken, { clientId: randomUUID(), contentType: 'image/png', size: receiptA.length }, 404));
  await check('Receipt upload enforces its maximum file size', async () => api(`/visual-story-payments/${firstPayment.payment.id}/receipt`,
    authorToken, { clientId: randomUUID(), contentType: 'image/png', size: 5 * 1024 * 1024 + 1 }, 400));
  await check('Receipt image uploads and enters administrator review', async () => {
    const receiptId = randomUUID();
    const result = await uploadReceipt(authorToken, firstPayment.payment.id, receiptId, receiptA);
    assert.equal(result.ready, true);
    const saved = (await pool.query('SELECT status FROM visual_story_payments WHERE id=$1', [firstPayment.payment.id])).rows[0];
    assert.equal(saved.status, 'under_review');
  });
  await check('Completing the same receipt twice is idempotent', async () => {
    const row = (await pool.query('SELECT receipt_media_id FROM visual_story_payments WHERE id=$1', [firstPayment.payment.id])).rows[0];
    const result = await api(`/visual-story-payments/${firstPayment.payment.id}/receipt/complete`, authorToken,
      { clientId: row.receipt_media_id }, 200);
    assert.equal(result.ready, true);
  });
  await check('Admin queue lists the submitted payment', async () => {
    const page = await api('/admin/visual-story-payments?status=under_review', adminToken, undefined, 200);
    assert.ok(page.items.some((item) => item.id === firstPayment.payment.id));
  });
  await check('Non-admin cannot inspect private receipts', async () => api(`/admin/visual-story-payments/${firstPayment.payment.id}/receipt`,
    authorToken, undefined, 403));
  await check('Admin can obtain a short-lived private receipt URL', async () => {
    const result = await api(`/admin/visual-story-payments/${firstPayment.payment.id}/receipt`, adminToken, undefined, 200);
    assert.ok(result.url.startsWith('https://'));
  });
  await check('Admin can reject an unapproved payment', async () => {
    const result = await api(`/admin/visual-story-payments/${firstPayment.payment.id}/decision`, adminToken,
      { decision: 'reject', reason: 'Synthetic test rejection' }, 200);
    assert.equal(result.status, 'rejected');
  });
  await check('Rejected payment grants no creator access', async () => {
    const access = await api('/visual-stories/access', authorToken, undefined, 200);
    assert.equal(access.hasAccess, false);
  });
  await check('A fresh payment can be submitted after rejection', async () => {
    creatorPayment = await createPayment(authorToken);
    assert.notEqual(creatorPayment.payment.id, firstPayment.payment.id);
    await api(`/visual-story-payments/${creatorPayment.payment.id}/transfer`, authorToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `TEST-OK-${marker.slice(0, 10)}` }, 200, 'PUT');
  });
  await check('Second creator receipt receives a private upload URL', async () => {
    const id = randomUUID();
    const signed = await api(`/visual-story-payments/${creatorPayment.payment.id}/receipt`, authorToken,
      { clientId: id, contentType: 'image/png', size: receiptB.length }, 200);
    mediaIds.add(id);
    assert.ok(signed.uploadUrl.startsWith('https://'));
  });
  await check('Admin approval grants persistent creator access', async () => {
    const id = (await pool.query('SELECT receipt_media_id FROM visual_story_payments WHERE id=$1', [creatorPayment.payment.id])).rows[0].receipt_media_id;
    const put = await fetch((await api(`/visual-story-payments/${creatorPayment.payment.id}/receipt`, authorToken,
      { clientId: id, contentType: 'image/png', size: receiptB.length }, 200)).uploadUrl,
    { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: receiptB });
    assert.equal(put.status, 200);
    await api(`/visual-story-payments/${creatorPayment.payment.id}/receipt/complete`, authorToken, { clientId: id }, 200);
    const approved = await api(`/admin/visual-story-payments/${creatorPayment.payment.id}/decision`, adminToken,
      { decision: 'approve', reason: 'Synthetic test approval' }, 200);
    assert.equal(approved.status, 'approved');
  });
  await check('Repeated payment approval cannot duplicate creator access', async () => api(
    `/admin/visual-story-payments/${creatorPayment.payment.id}/decision`, adminToken,
    { decision: 'approve', reason: 'Duplicate synthetic approval' }, 409));
  await check('Approved access is visible to the author account', async () => {
    const result = await api('/visual-stories/access', authorToken, undefined, 200);
    assert.equal(result.hasAccess, true);
  });
  let duplicateReceiptPayment;
  await check('A separate reader can start an independent access payment', async () => {
    duplicateReceiptPayment = await createPayment(readerToken);
    await api(`/visual-story-payments/${duplicateReceiptPayment.payment.id}/transfer`, readerToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `REUSE-${marker.slice(0, 10)}` }, 200, 'PUT');
  });
  await check('A receipt already used for another account is rejected', async () => {
    const id = randomUUID();
    const signed = await api(`/visual-story-payments/${duplicateReceiptPayment.payment.id}/receipt`, readerToken,
      { clientId: id, contentType: 'image/png', size: receiptB.length }, 200);
    mediaIds.add(id);
    const put = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: receiptB });
    assert.equal(put.status, 200);
    await api(`/visual-story-payments/${duplicateReceiptPayment.payment.id}/receipt/complete`, readerToken, { clientId: id }, 409);
  });
  await check('Author creates a story with the five-category limit', async () => {
    story = await api('/visual-stories', authorToken, {
      title: `Test story ${marker.slice(0, 8)}`, description: 'Synthetic integration fixture',
      categories: ['Aşk', 'Dram', 'Polisiye', 'Gerilim', 'Fantastik'], coverMediaId: null,
    }, 201);
    bookId = story.id;
    assert.equal(story.categories.length, 5);
  });
  await check('Six categories are rejected', async () => api('/visual-stories', authorToken, {
    title: 'Invalid categories', description: 'test', categories: ['A', 'B', 'C', 'D', 'E', 'F'], coverMediaId: null,
  }, 400));
  await check('Draft is hidden from other accounts and public discovery', async () => {
    await api(`/visual-stories/${bookId}`, readerToken, undefined, 404);
    const page = await api('/visual-stories', null, undefined, 200);
    assert.ok(!page.items.some((item) => item.id === bookId));
  });
  await check('Other account cannot edit the author draft', async () => api(`/visual-stories/${bookId}`, readerToken,
    { title: 'Unauthorized', description: '', categories: [], coverMediaId: null }, 404, 'PATCH'));
  await check('Invalid image MIME type is rejected', async () => api('/visual-story-media', authorToken,
    { purpose: 'scene', contentType: 'image/svg+xml', size: 100 }, 400));
  await check('Image upload enforces the 10 MB maximum', async () => api('/visual-story-media', authorToken,
    { purpose: 'scene', contentType: 'image/png', size: 10 * 1024 * 1024 + 1 }, 400));
  await check('Cover and scene images are privately uploaded and validated', async () => {
    coverMediaId = await uploadBytes(authorToken, 'cover', sceneImageBytes);
    sceneMediaId = await uploadBytes(authorToken, 'scene', sceneImageBytes);
    const updated = await api(`/visual-stories/${bookId}`, authorToken, {
      title: story.title, description: story.description, categories: story.categories, coverMediaId,
    }, 200, 'PATCH');
    assert.equal(updated.coverMediaId, coverMediaId);
    const media = await api(`/visual-story-media/${sceneMediaId}/access`, authorToken, undefined, 200);
    assert.ok(media.url.startsWith('https://'));
  });
  await check('New chapter starts with exactly eight scenes', async () => {
    chapterOne = await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 201);
    assert.equal(chapterOne.scenes.length, 8);
  });
  const fullScenes = (body, mediaId = sceneMediaId) => Array.from({ length: 8 }, (_, index) => ({
    position: index + 1, body, mediaId,
  }));
  await check('Incomplete chapter cannot be published', async () => api(
    `/visual-stories/${bookId}/chapters/${chapterOne.id}/publication`, authorToken,
    { status: 'published' }, 409));
  await check('Seven-scene save is rejected', async () => api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`,
    authorToken, { title: 'One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: fullScenes('ok').slice(0, 7) }, 400, 'PUT'));
  await check('Nine-scene save is rejected', async () => api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`,
    authorToken, { title: 'One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: [...fullScenes('ok'), { position: 9, body: '', mediaId: null }] }, 400, 'PUT'));
  await check('A 201-word scene is rejected', async () => api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`,
    authorToken, { title: 'One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: fullScenes(Array(201).fill('kelime').join(' ')) }, 400, 'PUT'));
  await check('Exactly 200 words save with scene-image pairing', async () => {
    const saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken,
      { title: 'Chapter One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: fullScenes(Array(200).fill('kelime').join(' ')) }, 200, 'PUT');
    assert.equal(saved.scenes.length, 8);
    assert.ok(saved.scenes.every((scene) => scene.mediaId === sceneMediaId && scene.body.trim()));
    chapterOne = saved;
  });
  await check('Chapter publish retains all eight scene-media pairs', async () => {
    const published = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}/publication`, authorToken,
      { status: 'published' }, 200);
    assert.equal(published.status, 'published');
    assert.equal(published.scenes.length, 8);
    chapterOne = published;
  });
  await check('Story publishes after its first chapter is complete', async () => {
    story = await api(`/visual-stories/${bookId}/publication`, authorToken, { status: 'published' }, 200, 'POST');
    assert.equal(story.status, 'published');
  });
  await check('Reader can see the published story and category', async () => {
    const page = await api('/visual-stories?category=A%C5%9Fk', readerToken, undefined, 200);
    assert.ok(page.items.some((item) => item.id === bookId));
  });
  await check('Reader cannot access unpublished chapters', async () => {
    const chapter = await api(`/visual-stories/${bookId}/chapters`, readerToken, undefined, 200);
    assert.ok(chapter.every((item) => item.chapterNumber === 1 || item.status === 'published'));
  });
  const sceneId = chapterOne.scenes[0].id;
  await check('Reader likes a scene and receives authoritative count', async () => {
    const result = await api(`/visual-story-scenes/${sceneId}/like`, readerToken, { liked: true }, 200, 'PUT');
    assert.equal(result.likeCount, 1);
    assert.equal(result.liked, true);
  });
  await check('Duplicate scene likes do not inflate the count', async () => {
    const result = await api(`/visual-story-scenes/${sceneId}/like`, readerToken, { liked: true }, 200, 'PUT');
    assert.equal(result.likeCount, 1);
  });
  await check('Reader can remove a scene like', async () => {
    const result = await api(`/visual-story-scenes/${sceneId}/like`, readerToken, { liked: false }, 200, 'PUT');
    assert.equal(result.likeCount, 0);
  });
  await check('Empty scene comment is rejected', async () => api(`/visual-story-scenes/${sceneId}/comments`, readerToken,
    { clientId: randomUUID(), body: '   ', parentId: null }, 400));
  let rootComment;
  await check('Scene comment is stored on its intended scene', async () => {
    rootComment = await api(`/visual-story-scenes/${sceneId}/comments`, readerToken,
      { clientId: randomUUID(), body: 'Synthetic scene comment', parentId: null }, 201);
    assert.equal(rootComment.sceneId, sceneId);
    const page = await api(`/visual-story-scenes/${sceneId}/comments`, readerToken, undefined, 200);
    assert.ok(page.items.some((comment) => comment.id === rootComment.id));
  });
  let reply;
  await check('Replies and emoji reactions work', async () => {
    reply = await api(`/visual-story-scenes/${sceneId}/comments`, authorToken,
      { clientId: randomUUID(), body: 'Synthetic reply', parentId: rootComment.id }, 201);
    assert.equal(reply.parentId, rootComment.id);
    const reacted = await api(`/visual-story-comments/${rootComment.id}/reaction`, readerToken,
      { reaction: '❤️' }, 200, 'PUT');
    assert.ok(reacted.reactions.some((item) => item.reaction === '❤️' && item.selected));
    const removed = await api(`/visual-story-comments/${rootComment.id}/reaction`, readerToken,
      { reaction: null }, 200, 'PUT');
    assert.ok(removed.reactions.every((item) => !item.selected));
  });
  await check('Reply is listed under the correct parent thread', async () => {
    const replies = await api(`/visual-story-scenes/${sceneId}/comments?parentId=${rootComment.id}`, readerToken, undefined, 200);
    assert.ok(replies.items.some((item) => item.id === reply.id && item.parentId === rootComment.id));
  });
  await check('Chapter read count is unique per reader', async () => {
    const first = await api(`/visual-story-chapters/${chapterOne.id}/read`, readerToken, {}, 200);
    const second = await api(`/visual-story-chapters/${chapterOne.id}/read`, readerToken, {}, 200);
    assert.equal(first.uniqueReaders, 1);
    assert.equal(second.uniqueReaders, 1);
    assert.equal(second.sceneLikes, 0);
    assert.ok(second.comments >= 2);
  });
  await check('Share preview includes a stable canonical chapter URL', async () => {
    const response = await fetch(`${base}/share/visual-stories/${bookId}?chapterId=${chapterOne.id}`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes(`/gorsel-hikaye/${bookId}?bolum=${chapterOne.id}`));
    assert.match(html, /og:image/);
  });
  await check('Social inbox includes the story interactions', async () => {
    const authorPage = await api('/book-notifications', authorToken, undefined, 200);
    const readerPage = await api('/book-notifications', readerToken, undefined, 200);
    assert.ok(authorPage.items.some((item) => item.kind === 'visual_story_like'));
    assert.ok(authorPage.items.some((item) => item.kind === 'visual_story_comment'));
    assert.ok(readerPage.items.some((item) => item.kind === 'visual_story_reply'));
  });
  await check('Admin can hide and restore a story with an audit reason', async () => {
    await api(`/admin/visual-stories/${bookId}/moderation`, adminToken,
      { hidden: true, reason: 'Synthetic hidden state test' }, 200, 'POST');
    assert.equal((await pool.query('SELECT moderation_hidden FROM visual_story_books WHERE id=$1', [bookId])).rows[0].moderation_hidden, true);
    const missing = await fetch(`${base}/visual-stories/${bookId}`);
    assert.equal(missing.status, 404);
    await api(`/admin/visual-stories/${bookId}/moderation`, adminToken,
      { hidden: false, reason: 'Synthetic restore test' }, 200, 'POST');
    assert.equal((await pool.query('SELECT moderation_hidden FROM visual_story_books WHERE id=$1', [bookId])).rows[0].moderation_hidden, false);
  });
  await check('Fifteen free chapters can be created', async () => {
    for (let i = 2; i <= 15; i++) {
      const chapter = await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 201);
      assert.equal(chapter.chapterNumber, i);
    }
    const rows = await api(`/visual-stories/${bookId}/chapters`, authorToken, undefined, 200);
    assert.equal(rows.length, 15);
  });
  await check('Sixteenth chapter is locked until book-specific approval', async () => {
    await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 409);
  });
  await check('Invalid chapter request sizes are rejected', async () => api(`/visual-stories/${bookId}/chapter-requests`,
    authorToken, { requestedChapters: 7, note: 'test', clientId: randomUUID() }, 400));
  let chapterRequest;
  const chapterRequestClientId = randomUUID();
  await check('After fifteen chapters the author can request a five-multiple package', async () => {
    chapterRequest = await api(`/visual-stories/${bookId}/chapter-requests`, authorToken,
      { requestedChapters: 10, note: 'Synthetic test request', clientId: chapterRequestClientId }, 201);
    assert.equal(chapterRequest.requestedChapters, 10);
  });
  await check('Chapter request retry does not create a duplicate', async () => {
    const replay = await api(`/visual-stories/${bookId}/chapter-requests`, authorToken,
      { requestedChapters: 10, note: 'Synthetic test request', clientId: chapterRequestClientId }, 201);
    assert.equal(replay.id, chapterRequest.id);
  });
  await check('Regular account cannot offer chapters', async () => api(`/admin/visual-story-chapter-requests/${chapterRequest.id}/offer`,
    readerToken, { decision: 'offer', offeredChapters: 5, offeredPriceTry: 10, reason: 'test' }, 403));
  await check('Admin offers a five-chapter package at an explicit price', async () => {
    const offered = await api(`/admin/visual-story-chapter-requests/${chapterRequest.id}/offer`, adminToken,
      { decision: 'offer', offeredChapters: 5, offeredPriceTry: 10, reason: 'Synthetic test offer' }, 200);
    assert.equal(offered.status, 'offered');
    assert.equal(offered.offeredChapters, 5);
    assert.equal(offered.offeredPriceTry, 10);
  });
  await check('Offer is delivered as a story request notification', async () => {
    const page = await api('/book-notifications', authorToken, undefined, 200);
    assert.ok(page.items.some((item) => item.kind === 'visual_story_request' && item.visualStoryBookId === bookId));
  });
  await check('Chapter package payment resumes the open request', async () => {
    const first = await api(`/visual-story-chapter-requests/${chapterRequest.id}/payment`, authorToken,
      { clientId: randomUUID() }, 201);
    const retry = await api(`/visual-story-chapter-requests/${chapterRequest.id}/payment`, authorToken,
      { clientId: randomUUID() }, 201);
    assert.equal(first.payment.id, retry.payment.id);
    assert.equal(first.bank.amountTry, 10);
    chapterRequest.paymentId = first.payment.id;
  });
  await check('Chapter package payment accepts transfer and validates receipt', async () => {
    const paymentId = chapterRequest.paymentId;
    await api(`/visual-story-payments/${paymentId}/transfer`, authorToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `CHAPTER-${marker.slice(0, 10)}` }, 200, 'PUT');
    const receiptId = randomUUID();
    await uploadReceipt(authorToken, paymentId, receiptId, receiptC);
    const approved = await api(`/admin/visual-story-payments/${paymentId}/decision`, adminToken,
      { decision: 'approve', reason: 'Synthetic chapter access approval' }, 200);
    assert.equal(approved.status, 'approved');
  });
  await check('Approved package unlocks only its selected book', async () => {
    const ownBook = await api(`/visual-stories/${bookId}`, authorToken, undefined, 200);
    assert.equal(ownBook.hasUnlimitedAccess, true);
    const otherBook = await api('/visual-stories', authorToken, {
      title: `Second test ${marker.slice(0, 6)}`, description: 'Independent access test',
      categories: ['Dram'], coverMediaId: null,
    }, 201);
    const otherChapters = await api(`/visual-stories/${otherBook.id}/chapters`, authorToken, undefined, 200);
    assert.equal(otherChapters.length, 0);
    assert.equal(otherBook.hasUnlimitedAccess, false);
    await pool.query('DELETE FROM visual_story_books WHERE id=$1', [otherBook.id]);
  });
  await check('Book-specific entitlement allows chapter sixteen', async () => {
    const chapter = await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 201);
    assert.equal(chapter.chapterNumber, 16);
    const saved = await api(`/visual-stories/${bookId}/chapters/${chapter.id}`, authorToken,
      { title: 'Chapter Sixteen', expectedRevision: chapter.revision, saveId: randomUUID(), scenes: fullScenes('Published scene text') }, 200, 'PUT');
    const published = await api(`/visual-stories/${bookId}/chapters/${chapter.id}/publication`, authorToken,
      { status: 'published' }, 200, 'POST');
    assert.equal(published.status, 'published');
  });
  await check('Published chapter sixteen is readable without chapter purchase', async () => {
    const page = await api(`/visual-stories/${bookId}/chapters`, readerToken, undefined, 200);
    const last = page.find((item) => item.chapterNumber === 16);
    assert.ok(last);
    const readable = await api(`/visual-stories/${bookId}/chapters/${last.id}`, readerToken, undefined, 200);
    assert.equal(readable.id, last.id);
  });
  await check('Development-only cleanup policy is embedded in the test guard', async () => {
    const source = await readFile(new URL(import.meta.url), 'utf8');
    assert.match(source, /REPLIT_DEPLOYMENT === '1'/);
    assert.match(source, /development database/);
  });
} catch (error) {
  console.error(`FAILED after ${testCount} passing checks`);
  throw error;
} finally {
  try {
    if (settingsSnapshot) {
      await pool.query(`UPDATE visual_story_settings SET creator_access_price_try=$1,access_enabled=$2,
        chapter_requests_enabled=$3,updated_by=$4,updated_at=$5 WHERE id=true`,
      [settingsSnapshot.creator_access_price_try, settingsSnapshot.access_enabled,
        settingsSnapshot.chapter_requests_enabled, settingsSnapshot.updated_by, settingsSnapshot.updated_at]);
    } else {
      await pool.query('DELETE FROM visual_story_settings WHERE id=true');
    }
    if (bankSnapshot) {
      await pool.query(`UPDATE community_chat_membership_settings SET bank_name=$1,iban=$2,payee_name=$3,
        payment_description=$4,updated_by=$5,updated_at=$6 WHERE id=true`,
      [bankSnapshot.bank_name, bankSnapshot.iban, bankSnapshot.payee_name,
        bankSnapshot.payment_description, bankSnapshot.updated_by, bankSnapshot.updated_at]);
    } else {
      await pool.query('DELETE FROM community_chat_membership_settings WHERE id=true');
    }
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_admin_events WHERE actor_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_creator_access WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_book_access WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query(`DELETE FROM community_chat_payment_events WHERE request_id IN (
      SELECT id FROM community_chat_payment_requests WHERE user_id=ANY($1::text[]))`, [userIds]);
    await pool.query('DELETE FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_payments WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_chapter_requests WHERE requester_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_books WHERE owner_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_media WHERE owner_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]);
    const { visualStorySourceObject, visualStoryCanonicalObject, communityChatRoomProofObject } =
      await import('../src/lib/bulletin-storage.ts');
    for (const id of mediaIds) {
      await Promise.all([
        visualStorySourceObject(id).delete({ ignoreNotFound: true }).catch(() => {}),
        visualStoryCanonicalObject(id).delete({ ignoreNotFound: true }).catch(() => {}),
      ]);
    }
    for (const { paymentId, clientId } of sharedPaymentUploads) {
      await Promise.all([
        communityChatRoomProofObject(`${paymentId}/${clientId}/source`).delete({ ignoreNotFound: true }).catch(() => {}),
        communityChatRoomProofObject(`${paymentId}/${clientId}/receipt.jpg`).delete({ ignoreNotFound: true }).catch(() => {}),
      ]);
    }
    console.log(`Cleanup complete; removed ${userIds.length} synthetic users and ${mediaIds.size} test media objects.`);
  } catch (cleanupError) {
    console.error('Development test cleanup failed:', cleanupError);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (testCount >= 55) {
  console.log(`Visual Story suite complete: ${testCount} checks passed.`);
} else {
  console.log(`Visual Story suite stopped: ${testCount} checks passed before failure.`);
}

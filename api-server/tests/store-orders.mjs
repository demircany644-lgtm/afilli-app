import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { storeProductObject } from '../src/lib/store-products.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api', marker = randomUUID().replaceAll('-', '');
const password = `Store test ${randomUUID()}`;
const users = [], orderIds = [], productIds = [], uploadIds = [];
let checks = 0;
let originalStoreActive = null;

async function api(path, token, body, expected = 200, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${data?.error ?? ''}`);
  checks++;
  return data;
}

async function seed(role, index) {
  const id = `store_${marker}_${index}`, email = `store-${marker}-${index}@example.com`;
  users.push(id);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Store${index}`]);
  await pool.query('INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)',
    [id, email, await hashPassword(password), role]);
  const login = await api('/auth/login', null, { email, password });
  return { id, email, token: login.token };
}

async function productMedia(id) {
  const response = await fetch(`${base}/store-product-media/${id}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.match(response.headers.get('cache-control') ?? '', /immutable/);
  const image = Buffer.from(await response.arrayBuffer());
  assert.equal((await sharp(image).metadata()).format, 'jpeg');
  checks++;
}

try {
  const admin = await seed('admin', 0), buyer = await seed('user', 1), other = await seed('user', 2);
  const originalSettings = await api('/admin/store-settings', admin.token);
  originalStoreActive = originalSettings.active;
  if (originalSettings.active) {
    await api('/admin/store-settings', admin.token,
      { active: false, reason: 'Test sırasında kapalı istek başlangıcı' }, 200, 'PUT');
  }
  await api('/store/cart', null, undefined, 401);
  const publicCatalog = await api('/store/catalog', null);
  assert.equal(publicCatalog.salesEnabled, false, 'physical checkout stays disabled');
  const catalog = await api('/store/catalog', buyer.token);
  assert.equal(catalog.salesEnabled, false, 'the store never enables paid checkout');
  assert.ok(catalog.products.length >= 4);
  const adminCatalog = await api('/admin/store-products', admin.token);
  assert.ok(adminCatalog.some((product) => product.id === catalog.products[0].id));
  await api('/admin/store-products', buyer.token, undefined, 403);

  const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#aa5533' } }).png().toBuffer();
  const uploadInput = { clientId: randomUUID(), contentType: 'image/png', size: png.length };
  await api('/admin/store-product-uploads', null, uploadInput, 401);
  await api('/admin/store-product-uploads', buyer.token, uploadInput, 403);
  const upload = await api('/admin/store-product-uploads', admin.token, uploadInput);
  uploadIds.push(upload.id);
  await api(`/admin/store-product-uploads/${upload.id}/complete`, other.token, undefined, 403, 'POST');
  const put = await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: png });
  assert.equal(put.status, 200); checks++;
  const complete = await api(`/admin/store-product-uploads/${upload.id}/complete`, admin.token, undefined, 200, 'POST');
  assert.equal(complete.imageKey, `upload:${upload.id}`);
  const created = await api('/admin/store-products', admin.token, {
    name: 'Synthetic Aksesuar', category: 'accessory', productType: 'Test ürün türü',
    sizeLabel: 'Test ölçüsü', priceKurus: 123456, imageKey: complete.imageKey,
  }, 201);
  productIds.push(created.id);
  assert.equal(created.priceKurus, 0, 'store items have no payment price in the client API');
  assert.equal(created.category, 'accessory');
  await productMedia(upload.id);
  const dynamicCatalog = await api('/store/catalog', null);
  assert.ok(dynamicCatalog.products.some((product) => product.id === created.id && product.imageKey === complete.imageKey));
  const first = catalog.products[0];

  const settings = await api('/admin/store-settings', admin.token);
  assert.equal(settings.salesEnabled, false);
  assert.equal(settings.salesReady, false, 'no checkout provider can turn requests into paid orders');
  await api('/admin/store-settings/sales', other.token, { salesEnabled: true, reason: 'Yetkisiz açma' }, 403, 'PUT');
  await api('/admin/store-settings/sales', admin.token,
    { salesEnabled: true, reason: 'Test için satış açma denemesi' }, 410, 'PUT');
  assert.equal((await api('/admin/store-settings', admin.token)).salesEnabled, false,
    'sales stay closed when checkout is not configured');

  await api('/store/cart/items', buyer.token, { productId: first.id }, 409);
  await api('/store/orders', buyer.token, {}, 409);
  await api('/admin/store-settings', admin.token,
    { active: true, reason: 'Test için ücretsiz istekleri açma' }, 200, 'PUT');
  const openCatalog = await api('/store/catalog', buyer.token);
  assert.equal(openCatalog.active, true);
  assert.equal(openCatalog.salesEnabled, false, 'opening free requests does not enable payment');

  await api('/store/cart/items', buyer.token, { productId: first.id });
  await api(`/store/cart/items/${first.id}`, buyer.token, { quantity: 2 }, 200, 'PATCH');
  const buyerCart = await api('/store/cart', buyer.token);
  assert.equal(buyerCart.items[0].quantity, 2);
  assert.equal(buyerCart.items[0].subtotalKurus, 0);
  assert.equal(buyerCart.totalKurus, 0);
  assert.equal((await api('/store/cart', other.token)).items.length, 0, 'cart is owner-scoped');
  await api('/store/cart/items', buyer.token, { productId: 'not-a-real-product' }, 404);
  await api('/store/orders', other.token, {}, 409);

  const submitted = await api('/store/orders', buyer.token, {}, 201);
  const orderId = submitted.id;
  orderIds.push(orderId);
  assert.equal(submitted.status, 'pending');
  assert.equal(submitted.totalKurus, 0);
  assert.equal(submitted.items[0].priceKurus, 0);
  assert.equal(submitted.items[0].quantity, 2);
  assert.equal((await api('/store/cart', buyer.token)).items.length, 0, 'submission clears only the buyer cart');

  const queue = await api('/admin/store-orders', admin.token);
  const entry = queue.items.find((item) => item.id === orderId);
  assert.equal(entry.nickname, 'Store1');
  assert.equal(entry.items[0].productId, first.id);
  assert.equal(entry.items[0].quantity, 2);
  await api('/admin/store-orders', other.token, undefined, 403);
  await api(`/admin/store-orders/${orderId}/decision`, other.token, { decision: 'free', reason: 'Yetkim yok' }, 403);
  await api(`/admin/store-orders/${orderId}/decision`, admin.token,
    { decision: 'paid', reason: 'Ücretli işlem için onaylandı' }, 400);
  const free = await api(`/admin/store-orders/${orderId}/decision`, admin.token,
    { decision: 'free', reason: 'Ücretsiz talep onayı' });
  assert.equal(free.status, 'approved_free');
  await api(`/admin/store-orders/${orderId}/decision`, admin.token, { decision: 'free', reason: 'Yinelenen karar' }, 409);
  const buyerOrders = await api('/store/orders', buyer.token);
  assert.equal(buyerOrders.items.find((item) => item.id === orderId).status, 'approved_free');
  const inbox = await api('/book-notifications', buyer.token);
  assert.ok(inbox.items.some((item) => item.kind === 'store_order' && item.body.includes('Ödeme alınmadı')));

  await api('/store/cart/items', buyer.token, { productId: first.id });
  const rejectedOrder = await api('/store/orders', buyer.token, {}, 201);
  orderIds.push(rejectedOrder.id);
  const rejected = await api(`/admin/store-orders/${rejectedOrder.id}/decision`, admin.token,
    { decision: 'reject', reason: 'Test talebini reddetme' });
  assert.equal(rejected.status, 'rejected');

  const history = await api('/admin/history', admin.token);
  assert.ok(history.items.some((item) => item.targetType === 'store_order' && orderIds.includes(item.targetId)));
  console.log(`PASS ${checks} store API checks: free request cart and order flow, admin approval/rejection, closed checkout, catalog, image uploads, notifications, and history.`);
} finally {
  if (originalStoreActive !== null) {
    await pool.query('UPDATE store_settings SET active=$1 WHERE id=true', [originalStoreActive]);
  }
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR (target_type=$2 AND target_id=ANY($3::text[]))',
    [users, 'store_order', orderIds]);
  await pool.query('DELETE FROM store_orders WHERE id=ANY($1::uuid[])', [orderIds]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) AND target_type IN ($2,$3,$4)',
    [users, 'store_product', 'store_product_upload', 'store_settings']);
  await pool.query('DELETE FROM store_products WHERE id=ANY($1::text[])', [productIds]);
  await pool.query('DELETE FROM store_product_uploads WHERE id=ANY($1::uuid[])', [uploadIds]);
  for (const id of uploadIds) {
    for (const kind of ['source', 'asset']) {
      await storeProductObject(id, kind).delete({ ignoreNotFound: true }).catch(() => {});
    }
  }
  await pool.query('DELETE FROM store_cart_items WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  await pool.end();
}

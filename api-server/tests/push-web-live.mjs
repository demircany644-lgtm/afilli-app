import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { processPushNotificationQueue } from '../src/lib/push-notifications.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Synthetic push delivery tests are development-only.');

const tag = randomUUID().replaceAll('-', '');
const recipientId = `af_push_live_${tag}_reader`;
const actorId = `af_push_live_${tag}_actor`;
const email = `push-live-${tag}@example.com`;
const password = `Synthetic-${randomUUID()}-9a`;
const appOrigin = process.env.AFFILLI_PUSH_TEST_ORIGIN
  || (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}` : 'http://localhost');
const apiBase = new URL('/api/', appOrigin);
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || '/repl/tools/bin/chromium';
const headless = process.env.AFFILLI_PUSH_TEST_HEADLESS !== 'false';
let browser;
let context;
let checks = 0;

async function waitForDelivery(page, eventKey, deadline = Date.now() + 30_000) {
  while (Date.now() < deadline) {
    const notice = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const notifications = await registration.getNotifications();
      const match = notifications.find(item => item.title === 'Afilli' && item.body.includes('takip etmeye başladı'));
      return match ? { title: match.title, body: match.body } : null;
    });
    if (notice) {
      const delivery = await pool.query(`SELECT d.status
        FROM push_notification_deliveries d JOIN push_notification_events e ON e.id=d.event_id
        WHERE e.recipient_id=$1 AND e.event_key=$2 LIMIT 1`, [recipientId, `social:${eventKey}`]);
      if (delivery.rows[0]?.status === 'delivered') return notice;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const delivery = await pool.query(`SELECT d.status,d.last_error AS "lastError"
    FROM push_notification_deliveries d JOIN push_notification_events e ON e.id=d.event_id
    WHERE e.recipient_id=$1 AND e.event_key=$2 LIMIT 1`, [recipientId, `social:${eventKey}`]);
  throw new Error(`Web Push was not shown in the browser; delivery status: ${JSON.stringify(delivery.rows[0] ?? null)}`);
}

try {
  const hash = await hashPassword(password);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4)',
    [recipientId, `PushTestOkur${tag.slice(0, 6)}`, actorId, `PushTestYazar${tag.slice(0, 6)}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
    VALUES($1,$2,$3,true)`, [recipientId, email, hash]);

  const login = await fetch(new URL('auth/login', apiBase), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200, `Test account login failed: ${await login.text()}`);
  const cookieHeader = login.headers.get('set-cookie') ?? login.headers.getSetCookie?.()[0] ?? '';
  const cookieValue = /(?:^|;\s*)afilli_session=([^;]+)/.exec(cookieHeader)?.[1];
  assert.ok(cookieValue, 'Browser login must return the normal Afilli session cookie.');
  checks++;

  browser = await chromium.launch({
    headless,
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  context = await browser.newContext({ permissions: ['notifications'], serviceWorkers: 'allow' });
  const origin = new URL(appOrigin);
  await context.addCookies([{
    name: 'afilli_session',
    value: cookieValue,
    domain: origin.hostname,
    path: '/api',
    secure: origin.protocol === 'https:' || origin.hostname === 'localhost',
    httpOnly: true,
    sameSite: 'None',
  }]);

  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const inboxEventKey = `follow:${actorId}:${tag}:inbox`;
  const inboxNotification = await pool.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key)
    VALUES($1,$2,'follow',$3) RETURNING id`, [recipientId, actorId, inboxEventKey]);
  const inboxNotificationId = inboxNotification.rows[0].id;
  await page.goto(origin.origin, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const browserSession = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session', { credentials: 'include' });
    const body = await response.json();
    return { status: response.status, authenticated: !!body.user };
  });
  if (!browserSession.authenticated) {
    throw new Error(`Browser session did not reach the push control: ${JSON.stringify(browserSession)}`);
  }
  checks++;
  await page.getByTestId('button-home-notifications').click();
  const inboxBadge = page.getByTestId('badge-home-notifications');
  await inboxBadge.waitFor({ state: 'visible', timeout: 15_000 });
  const unreadDot = page.getByTestId(`notification-unread-dot-${inboxNotificationId}`);
  await unreadDot.waitFor({ state: 'visible', timeout: 15_000 });
  await page.route('**/api/book-notifications/read-all', route => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'synthetic test outage' }),
  }));
  await page.getByTestId('button-mark-all-notifications-read').click();
  await page.waitForTimeout(250);
  assert.equal(await inboxBadge.isVisible(), true, 'A failed read-all request must leave the unread badge visible.');
  assert.equal(await unreadDot.isVisible(), true, 'A failed read-all request must leave the notification unread.');
  await page.unroute('**/api/book-notifications/read-all');
  const readAllResponse = page.waitForResponse(response =>
    response.url().includes('/api/book-notifications/read-all') && response.request().method() === 'PATCH');
  await page.getByTestId('button-mark-all-notifications-read').click();
  assert.equal((await readAllResponse).status(), 204);
  await inboxBadge.waitFor({ state: 'hidden', timeout: 10_000 });
  const markedRead = await pool.query('SELECT read FROM social_notifications WHERE id=$1', [inboxNotificationId]);
  assert.equal(markedRead.rows[0]?.read, true, 'Read-all must persist the server state.');
  checks += 5;
  await page.getByTestId('button-enable-push').waitFor({ state: 'visible', timeout: 20_000 });
  await page.getByTestId('button-enable-push').click();
  await page.waitForTimeout(5_000);
  const pushUi = await page.evaluate(() => ({
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
    message: document.querySelector('[role="status"]')?.textContent ?? '',
    worker: 'serviceWorker' in navigator,
    push: 'PushManager' in window,
  }));
  if (pushUi.permission === 'granted' && pushUi.push && pushUi.message.includes('Registration failed - permission denied')) {
    console.log(`SKIP live Web Push delivery: this ${headless ? 'headless' : 'headed'} Chromium has no usable push-service registration; app permission and login flow ran.`);
  } else if (!pushUi.message.includes('Bu tarayıcıda Afilli bildirimleri açıldı.')) {
    throw new Error(`Web Push setup failed in browser: ${JSON.stringify({ ...pushUi, pageErrors })}`);
  } else {
    const registered = await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
      WHERE owner_id=$1 AND platform='web' AND revoked_at IS NULL`, [recipientId]);
    assert.equal(registered.rows[0]?.count, 1, 'The browser UI must register one owned Web Push subscription.');
    checks++;

    const eventKey = `follow:${actorId}:${tag}:live-push`;
    await pool.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key)
      VALUES($1,$2,'follow',$3)`, [recipientId, actorId, eventKey]);
    await processPushNotificationQueue();
    const notification = await waitForDelivery(page, eventKey);
    assert.equal(notification.title, 'Afilli');
    assert.match(notification.body, /takip etmeye başladı/);
    assert.deepEqual(pageErrors, []);
    checks += 3;
    console.log(`PASS ${checks} live Web Push checks: browser permission, authenticated subscription, provider delivery, and service-worker notification display.`);
  }
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])',
    [[recipientId, actorId]]).catch(() => {});
  await pool.query('DELETE FROM push_notification_events WHERE recipient_id=ANY($1::text[])', [[recipientId, actorId]]).catch(() => {});
  await pool.query('DELETE FROM push_subscriptions WHERE owner_id=ANY($1::text[])', [[recipientId, actorId]]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [[recipientId, actorId]]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [[recipientId, actorId]]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [[recipientId, actorId]]).catch(() => {});
}

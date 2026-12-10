import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { accounts } from './helpers/accounts.mjs';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Book-share browser checks are development-only.');
}

const requireDb = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = requireDb('pg');
const pool = new Pool();
const browserUrl = 'http://127.0.0.1:9250/json';
const apiBase = 'http://localhost:80/api';
const sharedRoomId = randomUUID();
const suffix = randomUUID().slice(0, 8);
const title = `Kart Kontrol Kitabı ${suffix}`;
const nickname = `KartQA${suffix}`;
let user = null;
let sessionId = null;
let bookId = null;
let bulletinId = null;
let chatMessageId = null;
let socket = null;
let nextId = 0;
const pending = new Map();

async function browserCall(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await browserCall('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description?.split('\n')[0] ?? 'Browser evaluation failed');
  }
  return result.result.value;
}

async function waitFor(expression, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Browser condition timed out: ${expression.slice(0, 180)}`);
}

async function navigate(path) {
  await browserCall('Page.navigate', { url: `https://${process.env.REPLIT_DEV_DOMAIN}${path}` });
  await waitFor('document.readyState === "complete"');
}

async function verifyBookCard(testId, expectedHref) {
  await waitFor(`!!document.querySelector('[data-testid="${testId}"]')`);
  await evaluate(`document.querySelector('[data-testid="${testId}"]').scrollIntoView({ block: 'center' })`);
  await waitFor(`(()=>{const image=document.querySelector('[data-testid="${testId}"] img');return !!image&&image.complete&&image.naturalWidth>0})()`);
  const card = await evaluate(`(()=>{const e=document.querySelector('[data-testid="${testId}"]');const image=e?.querySelector('img');return {
    text:e?.innerText||'',href:e?.getAttribute('href'),label:e?.getAttribute('aria-label'),
    imageSrc:image?.getAttribute('src'),imageWidth:image?.naturalWidth,imageAlt:image?.alt,
  }})()`);
  assert.equal(card.href, expectedHref, `${testId}: book link`);
  assert.ok(card.text.includes(title), `${testId}: title is visible`);
  assert.ok(card.text.includes(nickname), `${testId}: author is visible`);
  assert.ok(card.text.includes('Oku'), `${testId}: Oku action is visible`);
  assert.equal(card.imageAlt, title, `${testId}: cover has accessible alt text`);
  assert.ok(card.imageSrc?.includes('/api/writer-covers/forest.png'), `${testId}: expected cover source`);
  assert.ok(card.imageWidth > 0, `${testId}: cover image is loaded`);
  return card;
}

async function capture(path) {
  const result = await browserCall('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path, Buffer.from(result.data, 'base64'));
}

try {
  if (process.env.REPLIT_DEV_DOMAIN.includes('/')) throw new Error('Unexpected development domain format.');
  const target = (await (await fetch(browserUrl)).json()).find((item) => item.type === 'page');
  if (!target) throw new Error('No local Chromium page target at port 9250. Start headless Chromium and rerun.');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) return;
    const callback = pending.get(message.id);
    if (!callback) return;
    pending.delete(message.id);
    if (message.error) callback.reject(new Error(message.error.message));
    else callback.resolve(message.result);
  });
  await browserCall('Page.enable');
  await browserCall('Runtime.enable');
  await browserCall('Network.enable');
  await browserCall('Emulation.setDeviceMetricsOverride', {
    width: 1365, height: 900, deviceScaleFactor: 1, mobile: false,
  });

  user = await accounts.users.createUser({
    emailAddress: [`book-cards-${suffix}@example.com`],
    firstName: nickname,
    skipPasswordRequirement: true,
  });
  sessionId = (await accounts.sessions.createSession({ userId: user.id })).id;
  const token = (await accounts.sessions.getToken(sessionId)).jwt;
  async function api(path, method = 'GET', body) {
    const response = await fetch(apiBase + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    assert.ok(response.ok, `${method} ${path}: ${data?.error ?? response.status}`);
    return data;
  }

  const book = await api('/authored-books', 'POST', {
    localId: randomUUID(), title, body: 'Temporary browser card test chapter.',
  });
  bookId = book.id;
  await pool.query(
    'UPDATE authored_books SET publication=$2,published_at=now(),cover=$3 WHERE id=$1',
    [bookId, 'published', '/api/writer-covers/forest.png'],
  );
  const bulletin = await api('/bulletins', 'POST', {
    clientId: randomUUID(), body: `Bülten kartı doğrulaması ${suffix}`, photoIds: [], bookId,
  });
  bulletinId = bulletin.id;
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system)
    VALUES($1,$2,$3,$4,false)`, [sharedRoomId, user.id, `Kart QA ${suffix}`, 'Temporary browser verification room']);
  const chatMessage = await api('/community-chat/messages', 'POST', {
    clientId: randomUUID(), roomId: sharedRoomId, body: '', bookId,
  });
  chatMessageId = chatMessage.id;

  await browserCall('Network.setCookie', {
    name: 'afilli_session',
    value: sessionId,
    domain: process.env.REPLIT_DEV_DOMAIN,
    path: '/api',
    httpOnly: true,
    secure: true,
    sameSite: 'None',
  });
  await navigate('/bultenler');
  await waitFor(`document.body.innerText.includes(${JSON.stringify(`Bülten kartı doğrulaması ${suffix}`)})`);
  const bulletinCard = await verifyBookCard(`link-bulletin-book-${bookId}`, `/kitap/${bookId}`);
  await capture('/tmp/book-share-bulletin-card.png');
  await evaluate(`document.querySelector('[data-testid="link-bulletin-book-${bookId}"]').click()`);
  await waitFor(`location.pathname === '/kitap/${bookId}'`);
  await waitFor(`document.querySelector('[data-testid="text-book-title"]')?.textContent === ${JSON.stringify(title)}`);

  await navigate(`/sohbet?roomId=${sharedRoomId}`);
  const chatCard = await verifyBookCard(`link-shared-book-${bookId}`, `/kitap/${bookId}`);
  await capture('/tmp/book-share-chat-card.png');
  await evaluate(`document.querySelector('[data-testid="link-shared-book-${bookId}"]').click()`);
  await waitFor(`location.pathname === '/kitap/${bookId}'`);
  await waitFor(`document.querySelector('[data-testid="text-book-title"]')?.textContent === ${JSON.stringify(title)}`);
  console.log(JSON.stringify({
    result: 'PASS',
    bulletinCard,
    chatCard,
    screenshots: ['/tmp/book-share-bulletin-card.png', '/tmp/book-share-chat-card.png'],
  }));
} finally {
  if (chatMessageId) {
    await pool.query('DELETE FROM community_chat_messages WHERE id=$1', [chatMessageId]).catch(() => {});
  }
  await pool.query('DELETE FROM community_chat_rooms WHERE id=$1', [sharedRoomId]).catch(() => {});
  if (bulletinId) await pool.query('DELETE FROM bulletins WHERE id=$1', [bulletinId]).catch(() => {});
  if (bookId) await pool.query('DELETE FROM authored_books WHERE id=$1', [bookId]).catch(() => {});
  if (user) {
    await accounts.users.deleteUser(user.id).catch(() => {});
    await pool.query('DELETE FROM community_users WHERE id=$1', [user.id]).catch(() => {});
  }
  if (socket) await browserCall('Network.clearBrowserCookies').catch(() => {});
  await pool.end();
  socket?.close();
}

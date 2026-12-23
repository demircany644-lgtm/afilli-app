import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { hashPassword, verifyPassword } from '../src/lib/auth-crypto.ts';
import { assertAuthReleaseReady } from '../src/lib/auth-release.ts';
const require = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = require('pg'), pool = new Pool();
if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api';
const ids = [], books = [];
const email = `auth-check-${randomUUID()}@example.com`;
const password = 'Synthetic password 27';
let tests = 0;
const hash = value => createHash('sha256').update(value).digest('hex');
async function api(path, body, token, expected = 200, method = 'POST', extra = {}) {
  const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expected, `${path}: ${response.status} ${data?.error ?? ''}`);
  return { data, response };
}
try {
  const previousMode = process.env.NODE_ENV, previousVerification = process.env.AFILLI_AUTH_EMAIL_VERIFIED;
  try {
    process.env.NODE_ENV = 'production'; delete process.env.AFILLI_AUTH_EMAIL_VERIFIED;
    await assert.rejects(assertAuthReleaseReady, /verified password-email sender/); tests++;
  } finally {
    if (previousMode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousMode;
    if (previousVerification === undefined) delete process.env.AFILLI_AUTH_EMAIL_VERIFIED; else process.env.AFILLI_AUTH_EMAIL_VERIFIED = previousVerification;
  }
  const encoded = await hashPassword(password);
  assert.ok(await verifyPassword(password, encoded)); assert.equal(await verifyPassword('wrong', encoded), false);
  assert.equal(await verifyPassword(password, null), false); tests++;
  assert.equal((await api('/auth/session', undefined, null, 200, 'GET')).data.user, null); tests++;
  await api('/auth/register', { email, nickname: 'Okur', password, acceptedRules: false }, null, 400);
  await api('/auth/register', { email, nickname: 'AB', password, acceptedRules: true }, null, 400); tests++;
  const userId = `user_authcheck_${randomUUID().replaceAll('-', '')}`; ids.push(userId);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [userId, 'Denetim']);
  await pool.query('INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified) VALUES($1,$2,$3,true)',
    [userId, email, encoded]);
  const account = (await pool.query('SELECT password_hash,role FROM afilli_auth_accounts WHERE user_id=$1', [userId])).rows[0];
  assert.ok(account.password_hash.startsWith('scrypt1$')); assert.notEqual(account.password_hash, password); assert.equal(account.role, 'user');
  await api('/auth/login', { email, password: 'not-the-password' }, null, 401);
  const signedResult = await api('/auth/login', { email: email.toUpperCase(), password }, null);
  const signed = signedResult.data;
  const { user, token } = signed;
  assert.equal(user.id, userId);
  assert.match(signedResult.response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(signedResult.response.headers.get('set-cookie'), /Secure/);
  const saved = (await pool.query('SELECT token_hash FROM afilli_auth_sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [userId])).rows[0];
  assert.equal(saved.token_hash, hash(token)); assert.notEqual(saved.token_hash, token);
  assert.equal((await api('/auth/session', undefined, token, 200, 'GET')).data.user.id, userId); tests++;
  await api('/auth/web-handoff', {}, null, 403);
  await api('/auth/web-handoff', {}, token, 403, 'POST', { 'X-Afilli-Client': 'web' });
  const handoff = await api('/auth/web-handoff', {}, token, 201);
  assert.match(handoff.data.code, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(Date.parse(handoff.data.expiresAt) > Date.now());
  const exchanged = await api('/auth/web-handoff/exchange', { code: handoff.data.code }, null);
  assert.equal(exchanged.data.user.id, userId);
  assert.equal(exchanged.data.token, undefined);
  const browserCookie = exchanged.response.headers.get('set-cookie')?.split(';')[0];
  assert.match(exchanged.response.headers.get('set-cookie') ?? '', /HttpOnly/);
  const browserToken = browserCookie?.split('=')[1];
  assert.ok(browserToken);
  const handoffSource = (await pool.query(
    "SELECT source_session_hash FROM afilli_auth_codes WHERE purpose='web_session_handoff' AND code_hash=$1",
    [hash(handoff.data.code)],
  )).rows[0];
  assert.equal(handoffSource.source_session_hash, hash(token));
  const browserSessionRow = (await pool.query(
    'SELECT parent_session_hash FROM afilli_auth_sessions WHERE token_hash=$1', [hash(browserToken)],
  )).rows[0];
  assert.equal(browserSessionRow.parent_session_hash, hash(token));
  const browserSession = await fetch(`${base}/auth/session`, { headers: { Cookie: browserCookie ?? '' } });
  assert.equal(browserSession.status, 200);
  const browserUser = (await browserSession.json()).user;
  assert.equal(browserUser.id, userId);
  assert.equal(browserUser.nickname, user.nickname);
  assert.equal(browserUser.role, user.role);
  const otherDevice = (await api('/auth/login', { email, password }, null)).data;
  assert.notEqual(otherDevice.token, token);
  await api('/auth/logout', undefined, otherDevice.token, 204);
  const browserAfterOtherDeviceLogout = await fetch(`${base}/auth/session`, { headers: { Cookie: browserCookie ?? '' } });
  assert.equal((await browserAfterOtherDeviceLogout.json()).user.id, userId);
  tests++;
  await api('/auth/web-handoff/exchange', { code: handoff.data.code }, null, 401);
  const expiredHandoff = await api('/auth/web-handoff', {}, token, 201);
  await pool.query("UPDATE afilli_auth_codes SET expires_at=now()-interval '2 minutes' WHERE purpose='web_session_handoff' AND code_hash=$1", [hash(expiredHandoff.data.code)]);
  const expiredExchange = await api('/auth/web-handoff/exchange', { code: expiredHandoff.data.code }, null, 401);
  assert.equal(expiredExchange.response.headers.get('set-cookie'), null); tests++;
  const lostResponseHandoff = await api('/auth/web-handoff', {}, token, 201);
  const discardedExchangeResponse = await fetch(`${base}/auth/web-handoff/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'web' },
    body: JSON.stringify({ code: lostResponseHandoff.data.code }),
  });
  assert.equal(discardedExchangeResponse.status, 200);
  // The browser did not receive/store the one-time response cookie.
  const lostResponseRetry = await api('/auth/web-handoff/exchange', { code: lostResponseHandoff.data.code }, null, 401);
  assert.equal(lostResponseRetry.response.headers.get('set-cookie'), null);
  const replacementHandoff = await api('/auth/web-handoff', {}, token, 201);
  assert.match(replacementHandoff.data.code, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(replacementHandoff.data.code, lostResponseHandoff.data.code);
  const replacementExchange = await api('/auth/web-handoff/exchange', { code: replacementHandoff.data.code }, null, 200, 'POST', { 'X-Afilli-Client': 'web' });
  assert.equal(replacementExchange.data.user.id, userId);
  assert.equal(replacementExchange.data.token, undefined);
  const replacementCookie = replacementExchange.response.headers.get('set-cookie')?.split(';')[0];
  assert.match(replacementExchange.response.headers.get('set-cookie') ?? '', /HttpOnly/);
  const replacementSessionToken = replacementCookie?.split('=')[1];
  assert.ok(replacementSessionToken);
  const replacementCodeSource = (await pool.query(
    "SELECT source_session_hash FROM afilli_auth_codes WHERE purpose='web_session_handoff' AND code_hash=$1",
    [hash(replacementHandoff.data.code)],
  )).rows[0];
  assert.equal(replacementCodeSource.source_session_hash, hash(token));
  const replacementSessionRow = (await pool.query(
    'SELECT user_id,parent_session_hash FROM afilli_auth_sessions WHERE token_hash=$1',
    [hash(replacementSessionToken)],
  )).rows[0];
  assert.equal(replacementSessionRow.user_id, userId);
  assert.equal(replacementSessionRow.parent_session_hash, hash(token));
  const replacementSession = await fetch(`${base}/auth/session`, { headers: { Cookie: replacementCookie ?? '' } });
  assert.equal(replacementSession.status, 200);
  assert.equal((await replacementSession.json()).user.id, userId);
  await api('/auth/web-handoff/exchange', { code: lostResponseHandoff.data.code }, null, 401);
  tests++;
  const recoveredLogin = await api('/auth/login', { email, password }, null, 200, 'POST', { 'X-Afilli-Client': 'web' });
  assert.equal(recoveredLogin.data.token, undefined);
  const recoveredCookie = recoveredLogin.response.headers.get('set-cookie')?.split(';')[0];
  assert.match(recoveredLogin.response.headers.get('set-cookie') ?? '', /HttpOnly/);
  const recoveredSession = await fetch(`${base}/auth/session`, { headers: { Cookie: recoveredCookie ?? '' } });
  assert.equal((await recoveredSession.json()).user.id, userId);
  tests++;
  await api('/my-profile', undefined, token, 401, 'GET', { 'X-Afilli-Actor': 'different_account' });
  await api('/social-settings', { instagramUrl: 'https://www.instagram.com/afilli/' }, token, 403, 'PUT'); tests++;
  const waitingHandoff = await api('/auth/web-handoff', {}, signed.token, 201);
  await api('/auth/logout', undefined, signed.token, 204);
  assert.equal((await api('/auth/session', undefined, signed.token, 200, 'GET')).data.user, null); tests++;
  const browserAfterSourceLogout = await fetch(`${base}/auth/session`, { headers: { Cookie: browserCookie ?? '' } });
  assert.equal(browserAfterSourceLogout.status, 200);
  assert.equal((await browserAfterSourceLogout.json()).user, null);
  const revokedChild = (await pool.query('SELECT revoked_at FROM afilli_auth_sessions WHERE token_hash=$1', [hash(browserToken)])).rows[0];
  assert.ok(revokedChild.revoked_at);
  await api('/auth/web-handoff/exchange', { code: waitingHandoff.data.code }, null, 401);
  tests++;
  await api('/auth/login', { email, password }, null, 403, 'POST', { Origin: 'https://hostile.example.invalid' }); tests++;
  const exhausted = randomUUID();
  await pool.query("INSERT INTO afilli_auth_codes(id,user_id,code_hash,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')", [exhausted, user.id, hash(`${exhausted}:654321`)]);
  for (let n = 0; n < 5; n++) await api('/auth/reset-password', { challengeId: exhausted, code: '111111', password }, null, 400);
  await api('/auth/reset-password', { challengeId: exhausted, code: '654321', password }, null, 400);
  assert.equal((await pool.query('SELECT attempts FROM afilli_auth_codes WHERE id=$1', [exhausted])).rows[0].attempts, 5); tests++;
  const legacy = `user_authcheck_${randomUUID().replaceAll('-', '')}`, book = randomUUID();
  ids.push(legacy); books.push(book);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [legacy, 'Eski Okur']);
  await pool.query('INSERT INTO afilli_auth_accounts(user_id,email,email_verified,migrated) VALUES($1,$2,true,true)', [legacy, `legacy-${randomUUID()}@example.com`]);
  await pool.query("INSERT INTO authored_books(id,author_id,local_id,title,body) VALUES($1,$2,'retained','Korunan kitap','Silinmemeli')", [book, legacy]);
  const challenge = randomUUID();
  await pool.query("INSERT INTO afilli_auth_codes(id,user_id,code_hash,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')", [challenge, legacy, hash(`${challenge}:654321`)]);
  const restored = (await api('/auth/reset-password', { challengeId: challenge, code: '654321', password }, null)).data;
  assert.equal(restored.user.id, legacy);
  assert.equal((await pool.query('SELECT author_id,body FROM authored_books WHERE id=$1', [book])).rows[0].author_id, legacy);
  await api('/auth/reset-password', { challengeId: challenge, code: '654321', password }, null, 400); tests++;
  const nextChallenge = randomUUID();
  await pool.query("INSERT INTO afilli_auth_codes(id,user_id,code_hash,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')", [nextChallenge, legacy, hash(`${nextChallenge}:654321`)]);
  const newer = (await api('/auth/reset-password', { challengeId: nextChallenge, code: '654321', password }, null)).data;
  assert.equal((await api('/auth/session', undefined, restored.token, 200, 'GET')).data.user, null);
  assert.equal((await api('/auth/session', undefined, newer.token, 200, 'GET')).data.user.id, legacy); tests++;
  const expired = randomUUID();
  await pool.query("INSERT INTO afilli_auth_codes(id,user_id,code_hash,expires_at) VALUES($1,$2,$3,now()-interval '1 minute')", [expired, legacy, hash(`${expired}:654321`)]);
  await api('/auth/reset-password', { challengeId: expired, code: '654321', password }, null, 400); tests++;
  // No external email is sent by this suite.
  console.log(`${tests} authentication and ownership checks passed; no real emails were sent.`);
} finally {
  if (books.length) await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[])', [books]);
  if (ids.length) {
    for (const table of ['afilli_auth_codes', 'afilli_auth_sessions', 'afilli_auth_accounts']) await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`, [ids]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [ids]);
  }
  await pool.end();
}

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import { createAuthRouter } from '../src/routes/auth.ts';
import { authMiddleware } from '../src/lib/auth-session.ts';
import { digest, hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const require = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = require('pg');
const pool = new Pool();
const ids = [], limitKeys = new Set(), sent = [], failedEmails = new Set();
const ready = { value: true };
const tests = [];
const testIp = '198.51.100.22';
const emailFor = (label) => `${label}-${randomUUID()}@example.com`;
const trackLimit = (action, subject) => {
  limitKeys.add(digest(`${action}:email:${subject}`));
  limitKeys.add(digest(`${action}:ip:${testIp}`));
};
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use((req, _res, next) => { req.log = { error: () => {} }; next(); });
app.use(authMiddleware);
app.use('/api', createAuthRouter({
  isEmailReady: () => ready.value,
  sendVerificationCode: async (email, code) => {
    if (failedEmails.has(email)) throw new Error('Synthetic email delivery failure');
    sent.push({ email, code });
  },
}));

let server;
try {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}/api`;
  async function api(path, body, expected = 200, token = null, method = 'POST', limit = null, client = 'native') {
    if (limit) trackLimit(limit.action, limit.subject);
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': testIp, ...(client ? { 'X-Afilli-Client': client } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    assert.equal(response.status, expected, `${path}: ${response.status} ${data?.error ?? ''}`);
    return { data, response };
  }
  async function apiCookie(path, body, expected, cookie, limit = null) {
    if (limit) trackLimit(limit.action, limit.subject);
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': testIp, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    assert.equal(response.status, expected, `${path}: ${response.status} ${data?.error ?? ''}`);
    return { data, response };
  }
  async function rememberUser(email) {
    const found = await pool.query('SELECT user_id FROM afilli_auth_accounts WHERE email=$1', [email]);
    assert.ok(found.rows[0], 'test registration created an account');
    ids.push(found.rows[0].user_id);
    return found.rows[0].user_id;
  }
  async function createLegacyUnverifiedAccount(address, nickname) {
    const id = `af_${randomUUID().replaceAll('-', '')}`;
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, nickname]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
      VALUES($1,$2,$3,false)`, [id, address, await hashPassword(password)]);
    ids.push(id);
    return id;
  }

  const email = emailFor('verify');
  const password = 'Synthetic password 27';
  await api('/auth/register', { email, nickname: 'AB', password, acceptedRules: true }, 400);
  await api('/auth/register', { email, nickname: 'Deneme', password, acceptedRules: false }, 400);
  tests.push('server-side nickname and rules validation');

  const registration = await api('/auth/register', { email, nickname: 'Denetim', password, acceptedRules: true },
    201, null, 'POST', { action: 'register', subject: email });
  assert.equal(registration.data.user.nickname, 'Denetim');
  assert.match(registration.data.token ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.match(registration.response.headers.get('set-cookie') ?? '', /HttpOnly/);
  assert.match(registration.response.headers.get('set-cookie') ?? '', /Secure/);
  assert.equal(sent.length, 0, 'registration must not send an email verification code');
  const userId = await rememberUser(email);
  const pending = (await pool.query('SELECT email_verified,email_verification_skipped,password_hash FROM afilli_auth_accounts WHERE user_id=$1', [userId])).rows[0];
  assert.equal(pending.email_verified, false);
  assert.equal(pending.email_verification_skipped, true);
  assert.match(pending.password_hash, /^scrypt1\$/);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_auth_sessions WHERE user_id=$1', [userId])).rows[0].count, 1);
  assert.equal((await api('/auth/session', undefined, 200, registration.data.token, 'GET')).data.user.id, userId);
  assert.equal((await api('/auth/session', undefined, 200, registration.data.token, 'GET')).data.user.emailVerified, false);
  tests.push('code-free registration creates a durable native session without marking the email verified');

  await api('/auth/email-verification/request', undefined, 401, null);
  const requested = await api('/auth/email-verification/request', undefined, 202, registration.data.token, 'POST',
    { action: 'request-email-verification', subject: userId });
  assert.equal(requested.data.emailSent, true);
  assert.equal(sent.at(-1).email, email);
  const requestedChallenge = requested.data.challengeId;
  const requestCode = sent.at(-1).code;
  const wrongRequestCode = requestCode === '999999' ? '000000' : String(Number(requestCode) + 1).padStart(6, '0');
  await api('/auth/email-verification/verify', {
    challengeId: requestedChallenge, code: wrongRequestCode,
  }, 400, registration.data.token, 'POST', { action: 'verify-email', subject: requestedChallenge });
  assert.equal((await pool.query('SELECT email_verified FROM afilli_auth_accounts WHERE user_id=$1', [userId])).rows[0].email_verified, false,
    'a wrong code must not verify the account');
  const requestedAgain = await api('/auth/email-verification/resend', { challengeId: requestedChallenge }, 202, null, 'POST',
    { action: 'resend-email-verification', subject: requestedChallenge });
  assert.equal(requestedAgain.data.challengeId, requestedChallenge);
  const verifiedNew = await api('/auth/email-verification/verify', {
    challengeId: requestedChallenge, code: sent.at(-1).code,
  }, 200, registration.data.token, 'POST', { action: 'verify-email', subject: requestedChallenge });
  assert.equal(verifiedNew.data.user.id, userId);
  assert.equal(verifiedNew.data.user.emailVerified, true);
  assert.match(verifiedNew.data.token ?? '', /^[A-Za-z0-9_-]{43}$/);
  const newlyVerifiedAccount = (await pool.query(
    'SELECT email_verified,email_verification_skipped FROM afilli_auth_accounts WHERE user_id=$1', [userId],
  )).rows[0];
  assert.equal(newlyVerifiedAccount.email_verified, true);
  assert.equal(newlyVerifiedAccount.email_verification_skipped, false);
  assert.equal((await api('/auth/session', undefined, 200, registration.data.token, 'GET')).data.user, null,
    'verification rotates the old session');
  assert.equal((await api('/auth/session', undefined, 200, verifiedNew.data.token, 'GET')).data.user.emailVerified, true);
  tests.push('signed-in users can request, resend, and verify later; wrong codes do not verify and the new session is persisted');

  const rateLimitEmail = emailFor('verification-rate-limit');
  const rateLimitRegistration = await api('/auth/register', {
    email: rateLimitEmail, nickname: 'KodSiniri', password, acceptedRules: true,
  }, 201, null, 'POST', { action: 'register', subject: rateLimitEmail });
  const rateLimitUserId = await rememberUser(rateLimitEmail);
  for (let requestIndex = 0; requestIndex < 3; requestIndex++) {
    await api('/auth/email-verification/request', undefined, 202, rateLimitRegistration.data.token, 'POST',
      { action: 'request-email-verification', subject: rateLimitUserId });
  }
  const blockedRequest = await api('/auth/email-verification/request', undefined, 429, rateLimitRegistration.data.token, 'POST',
    { action: 'request-email-verification', subject: rateLimitUserId });
  assert.match(blockedRequest.data.error, /15 dakika/);
  tests.push('verification-code requests are rate-limited per signed-in account');

  const oldToken = randomBytes(32).toString('base64url');
  const legacyEmail = emailFor('legacy-unverified');
  const legacyId = await createLegacyUnverifiedAccount(legacyEmail, 'EskiDogrula');
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,now()+interval '1 hour')`, [digest(oldToken), legacyId]);
  assert.equal((await api('/auth/session', undefined, 200, oldToken, 'GET')).data.user, null);
  const blocked = await api('/my-profile', undefined, 403, oldToken, 'GET');
  assert.equal(blocked.data.code, 'email_verification_required');
  tests.push('legacy unverified accounts remain blocked from authenticated sessions');

  const sentBeforeCodeFreeLogin = sent.length;
  const codeFreeLogin = await api('/auth/login', { email, password }, 200, null, 'POST',
    { action: 'login', subject: email });
  assert.equal(codeFreeLogin.data.user.id, userId);
  assert.match(codeFreeLogin.data.token ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(sent.length, sentBeforeCodeFreeLogin, 'new code-free accounts must also sign in without an email code');
  await api('/auth/logout', undefined, 204, codeFreeLogin.data.token);
  assert.equal((await api('/auth/session', undefined, 200, codeFreeLogin.data.token, 'GET')).data.user, null);
  tests.push('new accounts can sign in again and logout revokes their persistent session');

  const browserEmail = emailFor('browser-signup');
  const browserRegistration = await api('/auth/register', {
    email: browserEmail, nickname: 'Tarayici', password, acceptedRules: true,
  }, 201, null, 'POST', { action: 'register', subject: browserEmail }, '');
  const browserUserId = await rememberUser(browserEmail);
  assert.equal(browserRegistration.data.user.id, browserUserId);
  assert.equal(browserRegistration.data.token, undefined, 'the browser receives an HttpOnly cookie, not a readable bearer token');
  const browserCookie = browserRegistration.response.headers.get('set-cookie')?.split(';')[0];
  assert.match(browserCookie ?? '', /^afilli_session=[A-Za-z0-9_-]{43}$/);
  const browserSessionResponse = await fetch(`${base}/auth/session`, { headers: { Cookie: browserCookie ?? '' } });
  assert.equal(browserSessionResponse.status, 200);
  assert.equal((await browserSessionResponse.json()).user.id, browserUserId);
  const browserChallenge = await apiCookie('/auth/email-verification/request', undefined, 202, browserCookie,
    { action: 'request-email-verification', subject: browserUserId });
  assert.equal(browserChallenge.data.emailSent, true);
  const browserVerified = await apiCookie('/auth/email-verification/verify', {
    challengeId: browserChallenge.data.challengeId, code: sent.at(-1).code,
  }, 200, browserCookie, { action: 'verify-email', subject: browserChallenge.data.challengeId });
  assert.equal(browserVerified.data.user.emailVerified, true);
  const verifiedBrowserCookie = browserVerified.response.headers.get('set-cookie')?.split(';')[0];
  assert.match(verifiedBrowserCookie ?? '', /^afilli_session=[A-Za-z0-9_-]{43}$/);
  const browserVerifiedSession = await fetch(`${base}/auth/session`, { headers: { Cookie: verifiedBrowserCookie ?? '' } });
  assert.equal((await browserVerifiedSession.json()).user.emailVerified, true);
  tests.push('Web registration persists its session in the HttpOnly cookie');

  const initialChallenge = await api('/auth/login', { email: legacyEmail, password }, 202, null, 'POST',
    { action: 'login', subject: legacyEmail });
  assert.equal(initialChallenge.data.emailSent, true);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_auth_sessions WHERE user_id=$1', [legacyId])).rows[0].count, 1,
    'only the deliberately planted legacy session exists before verification');
  const initialCode = sent.at(-1).code;
  const resent = await api('/auth/email-verification/resend', { challengeId: initialChallenge.data.challengeId }, 202, null, 'POST',
    { action: 'resend-email-verification', subject: initialChallenge.data.challengeId });
  assert.equal(resent.data.challengeId, initialChallenge.data.challengeId);
  assert.equal(resent.data.emailSent, true);
  const currentCode = sent.at(-1).code;
  assert.notEqual(currentCode, initialCode);
  await api('/auth/reset-password', {
    challengeId: resent.data.challengeId, code: currentCode, password,
  }, 400, null, 'POST', { action: 'reset-password', subject: resent.data.challengeId });
  await api('/auth/email-verification/verify', {
    challengeId: resent.data.challengeId, code: initialCode,
  }, 400, null, 'POST', { action: 'verify-email', subject: resent.data.challengeId });
  const verified = await api('/auth/email-verification/verify', {
    challengeId: resent.data.challengeId, code: currentCode,
  }, 200, null, 'POST', { action: 'verify-email', subject: resent.data.challengeId });
  assert.equal(verified.data.user.id, legacyId);
  assert.ok(verified.data.token);
  assert.equal((await pool.query('SELECT email_verified FROM afilli_auth_accounts WHERE user_id=$1', [legacyId])).rows[0].email_verified, true);
  assert.equal((await api('/auth/session', undefined, 200, verified.data.token, 'GET')).data.user.id, legacyId);
  assert.equal((await api('/auth/session', undefined, 200, oldToken, 'GET')).data.user, null);
  await api('/auth/email-verification/verify', {
    challengeId: resent.data.challengeId, code: currentCode,
  }, 400, null, 'POST', { action: 'verify-email', subject: resent.data.challengeId });
  tests.push('verification is single-use, purpose-bound, and revokes prior unverified sessions');

  const retryEmail = emailFor('retry');
  failedEmails.add(retryEmail);
  const retryId = await createLegacyUnverifiedAccount(retryEmail, 'TekrarDene');
  const deliveryFailure = await api('/auth/login', { email: retryEmail, password }, 202, null, 'POST',
    { action: 'login', subject: retryEmail });
  assert.equal(deliveryFailure.data.emailSent, false);
  failedEmails.delete(retryEmail);
  const deliveryRetry = await api('/auth/email-verification/resend', {
    challengeId: deliveryFailure.data.challengeId,
  }, 202, null, 'POST', { action: 'resend-email-verification', subject: deliveryFailure.data.challengeId });
  assert.equal(deliveryRetry.data.emailSent, true);
  const retryVerified = await api('/auth/email-verification/verify', {
    challengeId: deliveryRetry.data.challengeId, code: sent.at(-1).code,
  }, 200, null, 'POST', { action: 'verify-email', subject: deliveryRetry.data.challengeId });
  assert.equal(retryVerified.data.user.id, retryId);
  tests.push('failed delivery remains recoverable without authenticating the account');

  ready.value = false;
  const unavailableEmail = emailFor('mail-disabled');
  const sentBeforeUnavailableEmail = sent.length;
  const noMailRegistration = await api('/auth/register', {
    email: unavailableEmail, nickname: 'PostaYok', password, acceptedRules: true,
  }, 201, null, 'POST', { action: 'register', subject: unavailableEmail });
  const noMailUserId = await rememberUser(unavailableEmail);
  assert.equal(noMailRegistration.data.user.id, noMailUserId);
  assert.equal(sent.length, sentBeforeUnavailableEmail, 'code-free registration does not depend on the email service');
  ready.value = true;
  tests.push('registration remains available when email delivery is unconfigured');

  const duplicate = await api('/auth/register', { email, nickname: 'Tekrar', password, acceptedRules: true },
    409, null, 'POST', { action: 'register', subject: email });
  assert.match(duplicate.data.error, /Bu e-posta/);
  for (let attempt = 0; attempt < 4; attempt++) {
    await api('/auth/register', { email, nickname: 'Tekrar', password, acceptedRules: true },
      409, null, 'POST', { action: 'register', subject: email });
  }
  await api('/auth/register', { email, nickname: 'Tekrar', password, acceptedRules: true },
    429, null, 'POST', { action: 'register', subject: email });
  tests.push('duplicate ownership and registration rate limits remain enforced');

  console.log(`PASS email verification: ${tests.length} focused checks; no real emails sent.`);
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (ids.length) {
    await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [ids]);
  }
  if (limitKeys.size) await pool.query('DELETE FROM afilli_auth_limits WHERE key=ANY($1::text[])', [[...limitKeys]]);
  await pool.end();
}

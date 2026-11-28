import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import { createAuthRouter } from '../src/routes/auth.ts';
import { authMiddleware } from '../src/lib/auth-session.ts';
import { digest } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const require = createRequire(new URL('../../../lib/db/package.json', import.meta.url));
const { Pool } = require('pg');
const pool = new Pool();
const ids = [], limitKeys = new Set(), sent = [], failedEmails = new Set();
const ready = { value: true };
const tests = [];
const emailFor = (label) => `${label}-${randomUUID()}@example.com`;
const trackLimit = (action, subject) => limitKeys.add(digest(`${action}:email:${subject}`));
const app = express();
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
  async function api(path, body, expected = 200, token = null, method = 'POST', limit = null) {
    if (limit) trackLimit(limit.action, limit.subject);
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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

  const email = emailFor('verify');
  const password = 'Synthetic password 27';
  await api('/auth/register', { email, nickname: 'AB', password, acceptedRules: true }, 400);
  await api('/auth/register', { email, nickname: 'Deneme', password, acceptedRules: false }, 400);
  tests.push('server-side nickname and rules validation');

  const registration = await api('/auth/register', { email, nickname: 'Denetim', password, acceptedRules: true },
    202, null, 'POST', { action: 'register', subject: email });
  assert.equal(registration.data.emailSent, true);
  assert.equal(typeof registration.data.challengeId, 'string');
  assert.equal('user' in registration.data, false);
  assert.equal('token' in registration.data, false);
  assert.equal(registration.response.headers.get('set-cookie'), null);
  const userId = await rememberUser(email);
  const pending = (await pool.query('SELECT email_verified,password_hash FROM afilli_auth_accounts WHERE user_id=$1', [userId])).rows[0];
  assert.equal(pending.email_verified, false);
  assert.match(pending.password_hash, /^scrypt1\$/);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_auth_sessions WHERE user_id=$1', [userId])).rows[0].count, 0);
  assert.equal((await api('/auth/session', undefined, 200, null, 'GET')).data.user, null);
  tests.push('registration creates no authenticated session before verification');

  const oldToken = randomBytes(32).toString('base64url');
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,now()+interval '1 hour')`, [digest(oldToken), userId]);
  assert.equal((await api('/auth/session', undefined, 200, oldToken, 'GET')).data.user, null);
  const blocked = await api('/my-profile', undefined, 403, oldToken, 'GET');
  assert.equal(blocked.data.code, 'email_verification_required');
  tests.push('unverified saved sessions cannot appear authenticated');

  const initialCode = sent.at(-1).code;
  const resent = await api('/auth/email-verification/resend', { challengeId: registration.data.challengeId }, 202, null, 'POST',
    { action: 'resend-email-verification', subject: registration.data.challengeId });
  assert.equal(resent.data.challengeId, registration.data.challengeId);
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
  assert.equal(verified.data.user.id, userId);
  assert.ok(verified.data.token);
  assert.equal((await pool.query('SELECT email_verified FROM afilli_auth_accounts WHERE user_id=$1', [userId])).rows[0].email_verified, true);
  assert.equal((await api('/auth/session', undefined, 200, verified.data.token, 'GET')).data.user.id, userId);
  assert.equal((await api('/auth/session', undefined, 200, oldToken, 'GET')).data.user, null);
  await api('/auth/email-verification/verify', {
    challengeId: resent.data.challengeId, code: currentCode,
  }, 400, null, 'POST', { action: 'verify-email', subject: resent.data.challengeId });
  tests.push('verification is single-use, purpose-bound, and revokes prior unverified sessions');

  const loginEmail = emailFor('loginverify');
  const loginRegistration = await api('/auth/register', {
    email: loginEmail, nickname: 'GirisDeneme', password, acceptedRules: true,
  }, 202, null, 'POST', { action: 'register', subject: loginEmail });
  const loginUserId = await rememberUser(loginEmail);
  const loginChallenge = await api('/auth/login', { email: loginEmail, password }, 202, null, 'POST',
    { action: 'login', subject: loginEmail });
  assert.equal(loginChallenge.data.emailSent, true);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_auth_sessions WHERE user_id=$1', [loginUserId])).rows[0].count, 0);
  assert.equal(sent.at(-1).email, loginEmail);
  const loginVerified = await api('/auth/email-verification/verify', {
    challengeId: loginChallenge.data.challengeId, code: sent.at(-1).code,
  }, 200, null, 'POST', { action: 'verify-email', subject: loginChallenge.data.challengeId });
  assert.equal(loginVerified.data.user.id, loginUserId);
  assert.notEqual(loginRegistration.data.challengeId, loginChallenge.data.challengeId);
  tests.push('correct-password login requires email verification before creating a session');

  const retryEmail = emailFor('retry');
  failedEmails.add(retryEmail);
  const deliveryFailure = await api('/auth/register', {
    email: retryEmail, nickname: 'TekrarDene', password, acceptedRules: true,
  }, 202, null, 'POST', { action: 'register', subject: retryEmail });
  const retryId = await rememberUser(retryEmail);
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
  await api('/auth/register', { email: unavailableEmail, nickname: 'PostaYok', password, acceptedRules: true },
    503, null, 'POST', { action: 'register', subject: unavailableEmail });
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_auth_accounts WHERE email=$1', [unavailableEmail])).rows[0].count, 0);
  ready.value = true;
  tests.push('unconfigured email service does not leave an unusable account');

  const duplicate = await api('/auth/register', { email, nickname: 'Tekrar', password, acceptedRules: true },
    409, null, 'POST', { action: 'register', subject: email });
  assert.match(duplicate.data.error, /Bu e-posta/);
  tests.push('duplicate signup preserves existing account ownership');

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

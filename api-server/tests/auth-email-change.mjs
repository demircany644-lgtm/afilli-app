import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import { createAuthRouter } from '../src/routes/auth.ts';
import { authMiddleware } from '../src/lib/auth-session.ts';
import { digest } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Development tests only');
}
const require = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = require('pg');
const pool = new Pool();
const ids = [];
const limitKeys = new Set();
const sent = [];
const testIp = '198.51.100.73';
const password = 'Synthetic email change password 29';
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
  isEmailReady: () => true,
  sendVerificationCode: async () => {},
  sendEmailChangeCode: async (email, code) => { sent.push({ email, code }); },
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

  async function rawApi(path, body, token = null, limits = [], client = 'native', cookie = null) {
    for (const limit of limits) trackLimit(limit.action, limit.subject);
    const response = await fetch(base + path, {
      method: path === '/auth/session' ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': testIp,
        ...(client ? { 'X-Afilli-Client': client } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    return { response, data };
  }
  async function api(path, body, expected, token = null, limits = [], client = 'native') {
    const result = await rawApi(path, body, token, limits, client);
    assert.equal(result.response.status, expected, `${path}: ${result.response.status} ${result.data?.error ?? ''}`);
    return result;
  }
  async function apiCookie(path, body, expected, cookie, limits = []) {
    const result = await rawApi(path, body, null, limits, null, cookie);
    assert.equal(result.response.status, expected, `${path}: ${result.response.status} ${result.data?.error ?? ''}`);
    return result;
  }
  async function register(label) {
    const email = emailFor(label);
    const result = await api('/auth/register', {
      email, nickname: `Eposta${randomUUID().slice(0, 6)}`, password, acceptedRules: true,
    }, 201, null, [{ action: 'register', subject: email }]);
    const found = await pool.query('SELECT user_id FROM afilli_auth_accounts WHERE email=$1', [email]);
    assert.ok(found.rows[0]);
    ids.push(found.rows[0].user_id);
    return {
      id: found.rows[0].user_id,
      email,
      token: result.data.token,
      cookie: result.response.headers.get('set-cookie')?.split(';')[0] ?? null,
    };
  }
  const emailChangeLimits = (account, targetEmail) => [
    { action: 'request-email-change', subject: account.id },
    { action: 'request-email-change-target', subject: targetEmail },
  ];
  const verifyLimits = (challengeId) => [{ action: 'verify-email-change', subject: challengeId }];
  const resendLimits = (challengeId) => [{ action: 'resend-email-change', subject: challengeId }];
  const differentCode = (value) => value === '999999' ? '000000' : String(Number(value) + 1).padStart(6, '0');

  const user = await register('change-owner');
  const occupied = await register('change-occupied');
  const other = await register('change-other');
  const desired = emailFor('change-destination');
  const occupiedTarget = occupied.email;

  await api('/auth/email-change/request', {
    newEmail: desired, currentPassword: password,
  }, 401);
  await api('/auth/email-change/request', {
    newEmail: desired, currentPassword: 'wrong current password',
  }, 401, user.token, emailChangeLimits(user, desired));
  assert.equal((await pool.query('SELECT email FROM afilli_auth_accounts WHERE user_id=$1', [user.id])).rows[0].email, user.email,
    'wrong current password keeps the old email');
  await api('/auth/email-change/request', {
    newEmail: occupiedTarget, currentPassword: password,
  }, 409, user.token, emailChangeLimits(user, occupiedTarget));
  assert.equal(sent.length, 0, 'a duplicate address must not receive a code');

  const requested = await api('/auth/email-change/request', {
    newEmail: desired, currentPassword: password,
  }, 202, user.token, emailChangeLimits(user, desired));
  assert.equal(requested.data.emailSent, true);
  assert.equal(sent.at(-1).email, desired);
  const challengeId = requested.data.challengeId;
  const originalCode = sent.at(-1).code;
  const pendingRow = (await pool.query(
    'SELECT target_email,expires_at FROM afilli_auth_codes WHERE id=$1 AND purpose=$2', [challengeId, 'email_change'],
  )).rows[0];
  assert.equal(pendingRow.target_email, desired);
  assert.equal((await pool.query('SELECT email FROM afilli_auth_accounts WHERE user_id=$1', [user.id])).rows[0].email, user.email,
    'requesting a change never activates the new address');

  await api('/auth/email-change/verify', {
    challengeId, code: differentCode(originalCode),
  }, 400, user.token, verifyLimits(challengeId));
  assert.equal((await pool.query('SELECT email FROM afilli_auth_accounts WHERE user_id=$1', [user.id])).rows[0].email, user.email,
    'a wrong code keeps the old address');
  assert.equal((await api('/auth/session', undefined, 200, user.token)).data.user.email, user.email,
    'a failed verification does not revoke the current session');

  const resent = await api('/auth/email-change/resend', { challengeId }, 202, user.token, resendLimits(challengeId));
  assert.equal(resent.data.challengeId, challengeId);
  assert.notEqual(sent.at(-1).code, originalCode, 'resending replaces the previous code');
  const expiryAfterResend = (await pool.query('SELECT expires_at FROM afilli_auth_codes WHERE id=$1', [challengeId])).rows[0].expires_at;
  assert.equal(new Date(expiryAfterResend).getTime(), new Date(pendingRow.expires_at).getTime(),
    'resending does not extend the period since password verification');
  await api('/auth/email-change/verify', { challengeId, code: originalCode }, 400, user.token, verifyLimits(challengeId));

  const verified = await api('/auth/email-change/verify', {
    challengeId, code: sent.at(-1).code,
  }, 200, user.token, verifyLimits(challengeId));
  assert.equal(verified.data.user.email, desired);
  assert.equal(verified.data.user.emailVerified, true);
  assert.match(verified.data.token ?? '', /^[A-Za-z0-9_-]{43}$/);
  const updated = (await pool.query(
    'SELECT email,email_verified,email_verification_skipped FROM afilli_auth_accounts WHERE user_id=$1', [user.id],
  )).rows[0];
  assert.equal(updated.email, desired);
  assert.equal(updated.email_verified, true);
  assert.equal(updated.email_verification_skipped, false);
  assert.equal((await api('/auth/session', undefined, 200, user.token)).data.user, null,
    'successful email change revokes the old session');
  assert.equal((await api('/auth/session', undefined, 200, verified.data.token)).data.user.email, desired,
    'successful email change returns a fresh authenticated session');

  const browser = await register('change-browser');
  assert.ok(browser.cookie);
  const browserTarget = emailFor('browser-new-address');
  const browserRequest = await apiCookie('/auth/email-change/request', {
    newEmail: browserTarget, currentPassword: password,
  }, 202, browser.cookie, emailChangeLimits(browser, browserTarget));
  const browserChallenge = browserRequest.data.challengeId;
  const browserCode = sent.at(-1).code;
  await apiCookie('/auth/email-change/verify', {
    challengeId: browserChallenge, code: differentCode(browserCode),
  }, 400, browser.cookie, verifyLimits(browserChallenge));
  assert.equal((await pool.query('SELECT email FROM afilli_auth_accounts WHERE user_id=$1', [browser.id])).rows[0].email, browser.email);
  const browserVerified = await apiCookie('/auth/email-change/verify', {
    challengeId: browserChallenge, code: browserCode,
  }, 200, browser.cookie, verifyLimits(browserChallenge));
  assert.equal(browserVerified.data.user.email, browserTarget);
  assert.equal(browserVerified.data.token, undefined, 'Web uses an HttpOnly cookie, not a readable bearer token');
  const browserCookie = browserVerified.response.headers.get('set-cookie')?.split(';')[0];
  assert.ok(browserCookie);
  assert.equal((await apiCookie('/auth/session', undefined, 200, browserCookie)).data.user.email, browserTarget);
  assert.equal((await apiCookie('/auth/session', undefined, 200, browser.cookie)).data.user, null,
    'the old Web cookie is revoked after successful change');

  const left = await register('change-race-left');
  const right = await register('change-race-right');
  const sharedTarget = emailFor('change-race-target');
  const leftChallenge = (await api('/auth/email-change/request', {
    newEmail: sharedTarget, currentPassword: password,
  }, 202, left.token, emailChangeLimits(left, sharedTarget))).data.challengeId;
  const leftCode = sent.at(-1).code;
  const rightChallenge = (await api('/auth/email-change/request', {
    newEmail: sharedTarget, currentPassword: password,
  }, 202, right.token, emailChangeLimits(right, sharedTarget))).data.challengeId;
  const rightCode = sent.at(-1).code;
  await api('/auth/email-change/verify', {
    challengeId: leftChallenge, code: leftCode,
  }, 400, right.token, verifyLimits(leftChallenge));

  const race = await Promise.all([
    rawApi('/auth/email-change/verify', { challengeId: leftChallenge, code: leftCode }, left.token, verifyLimits(leftChallenge)),
    rawApi('/auth/email-change/verify', { challengeId: rightChallenge, code: rightCode }, right.token, verifyLimits(rightChallenge)),
  ]);
  assert.deepEqual(race.map((item) => item.response.status).sort(), [200, 409],
    'only one account can claim a concurrently requested address');
  const leftEmail = (await pool.query('SELECT email FROM afilli_auth_accounts WHERE user_id=$1', [left.id])).rows[0].email;
  const rightEmail = (await pool.query('SELECT email FROM afilli_auth_accounts WHERE user_id=$1', [right.id])).rows[0].email;
  assert.equal([leftEmail, rightEmail].filter((email) => email === sharedTarget).length, 1);
  assert.ok([left.email, sharedTarget].includes(leftEmail));
  assert.ok([right.email, sharedTarget].includes(rightEmail));
  const loser = race[0].response.status === 409 ? left : right;
  assert.equal((await api('/auth/session', undefined, 200, loser.token)).data.user.email, loser.email,
    'the losing concurrent request keeps its previous account access');

  console.log('PASS authenticated email change: password recheck, pending address, wrong-code safety, bounded resend, native session rotation, Web cookie rotation, ownership checks, and simultaneous email conflict. No real email sent.');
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

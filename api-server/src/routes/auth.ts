import { randomUUID } from 'node:crypto';
import { Router, type IRouter } from 'express';
import {
  RegisterAccountBody, LoginAccountBody, RequestPasswordCodeBody, ResetAccountPasswordBody,
  GetAccountSessionResponse, LoginAccountResponse, ResetAccountPasswordResponse,
  RequestPasswordCodeResponse, DeleteMyAccountBody, GetMyAccountDeletionResponse,
  GetAccountDeletionStatusBody, GetAccountDeletionStatusResponse,
  VerifyAccountEmailBody, VerifyAccountEmailResponse, ResendAccountEmailVerificationBody,
  ResendAccountEmailVerificationResponse,
  CreateAccountWebHandoffBody,
  ExchangeAccountWebHandoffBody,
} from '@workspace/api-zod';
import { pool } from '@workspace/db';
import { fail, parse, route, requirePerson, transaction } from '../lib/community';
import {
  accountUser, createEmailVerificationChallenge, limitAuth, login, normalizeEmail, passwordCode,
  register, resendEmailVerificationCode, resetPassword, verifyEmail,
} from '../lib/accounts';
import { authenticatedAccessMode, authenticatedRestriction, authenticatedUserId, clearSessionCookie, createSession, requestToken, setSessionCookie } from '../lib/auth-session';
import { getActiveBan } from '../lib/account-restrictions';
import { digest, sessionSecret } from '../lib/auth-crypto';
import { deletionScope } from '../lib/admin-account-delete';
import { removeOwnAccount } from '../lib/self-account';
import { authMailReady, sendEmailVerificationCode } from '../lib/auth-mail';
import { ensureConfiguredPlatformOwner } from '../lib/admin-bootstrap';

type EmailCodeSender = (email: string, code: string) => Promise<void>;
type AuthRouterDependencies = { isEmailReady?: () => boolean; sendVerificationCode?: EmailCodeSender };

export function createAuthRouter(dependencies: AuthRouterDependencies = {}): IRouter {
const emailReady = dependencies.isEmailReady ?? authMailReady;
const sendVerificationCode = dependencies.sendVerificationCode ?? sendEmailVerificationCode;
const router: IRouter = Router();
router.get('/auth/account/deletion', route(async (req, res) => {
  const actor = await requirePerson(req);
  res.json(GetMyAccountDeletionResponse.parse(await deletionScope(pool, actor.id)));
}));
router.delete('/auth/account', route(async (req, res) => {
  const input = parse(DeleteMyAccountBody, req.body);
  await removeOwnAccount(req, input.password, input.confirmation, input.requestId);
  clearSessionCookie(res);
  res.status(204).end();
}));
router.post('/auth/account/deletion-status', route(async (req, res) => {
  const { requestId } = parse(GetAccountDeletionStatusBody, req.body);
  await limitAuth(req, 'account-deletion-status', requestId, 30);
  // The random request ID is the receipt capability. Do not return account
  // identity/content, require a now-deleted session, or infer success from 401.
  const receipt = await pool.query("SELECT 1 FROM admin_audit WHERE action='account.self_delete' AND changes->>'requestId'=$1 LIMIT 1", [requestId]);
  res.json(GetAccountDeletionStatusResponse.parse({ deleted: !!receipt.rowCount }));
}));
router.get('/auth/session', route(async (req, res) => {
  const id = authenticatedUserId(req);
  res.json(GetAccountSessionResponse.parse({
    user: id ? await accountUser(id, authenticatedAccessMode(req) ?? 'normal') : null,
    restriction: authenticatedRestriction(req),
  }));
}));
router.post('/auth/web-handoff', route(async (req, res) => {
  parse(CreateAccountWebHandoffBody, req.body);
  if (req.header('X-Afilli-Client') !== 'native' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(req.header('Authorization') ?? '')) {
    return fail(403, 'Web oturumu yalnızca uygulamadaki güvenli oturumdan açılabilir.');
  }
  const actor = await requirePerson(req);
  await limitAuth(req, 'web-session-handoff-create', actor.id, 12);
  const code = sessionSecret();
  const expiresAt = new Date(Date.now() + 90_000);
  const sourceToken = requestToken(req);
  if (!sourceToken) return fail(401, 'Uygulama oturumu doğrulanamadı. Yeniden giriş yap.');
  await pool.query(`DELETE FROM afilli_auth_codes
    WHERE purpose='web_session_handoff'
      AND (expires_at<=now() OR used_at<now()-interval '10 minutes')`);
  await pool.query(`INSERT INTO afilli_auth_codes(id,user_id,purpose,source_session_hash,code_hash,attempts,expires_at)
    VALUES($1,$2,'web_session_handoff',$3,$4,0,$5)`,
  [randomUUID(), actor.id, digest(sourceToken), digest(code), expiresAt]);
  res.status(201).json({ code, expiresAt: expiresAt.toISOString() });
}));
router.post('/auth/web-handoff/exchange', route(async (req, res) => {
  const { code } = parse(ExchangeAccountWebHandoffBody, req.body);
  await limitAuth(req, 'web-session-handoff-exchange', digest(code), 20);
  const token = sessionSecret();
  const userId = await transaction(async client => {
    const handoff = (await client.query<{ id: string; user_id: string; source_session_hash: string | null }>(
      `SELECT id,user_id,source_session_hash FROM afilli_auth_codes
       WHERE purpose='web_session_handoff' AND code_hash=$1
         AND used_at IS NULL AND expires_at>now()
       FOR UPDATE`, [digest(code)],
    )).rows[0];
    if (!handoff) return fail(401, 'Bu bağlantı geçersiz veya süresi dolmuş. Uygulamadan yeniden aç.');
    if (!handoff.source_session_hash) return fail(401, 'Bu bağlantının uygulama oturumu sona erdi. Sohbeti uygulamadan yeniden aç.');
    const sourceSession = (await client.query<{ user_id: string }>(
      `SELECT user_id FROM afilli_auth_sessions
       WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now()
       FOR UPDATE`,
      [handoff.source_session_hash, handoff.user_id],
    )).rows[0];
    if (!sourceSession) return fail(401, 'Uygulama oturumu sona erdi. Sohbeti uygulamadan yeniden aç.');
    const account = (await client.query<{ disabled: boolean; email_verified: boolean; email_verification_skipped: boolean }>(
      `SELECT disabled,email_verified,email_verification_skipped FROM afilli_auth_accounts
       WHERE user_id=$1 FOR KEY SHARE`, [handoff.user_id],
    )).rows[0];
    if (!account || account.disabled || (!account.email_verified && !account.email_verification_skipped)) {
      return fail(401, 'Hesap web bağlantısı için uygun değil. Uygulamadan yeniden giriş yap.');
    }
    const ban = await getActiveBan(handoff.user_id, client);
    if (ban) return fail(403, 'Bu hesap şu anda sohbete katılamaz.');
    await client.query('UPDATE afilli_auth_codes SET used_at=now() WHERE id=$1', [handoff.id]);
    await client.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,access_mode,parent_session_hash,expires_at)
      VALUES($1,$2,'normal',$3,now()+interval '90 days')`,
    [digest(token), handoff.user_id, handoff.source_session_hash]);
    return handoff.user_id;
  });
  const user = await accountUser(userId);
  setSessionCookie(res, token);
  res.json(GetAccountSessionResponse.parse({ user, restriction: null }));
}));
router.post('/auth/register', route(async (req, res) => {
  const data = parse(RegisterAccountBody, req.body);
  const email = normalizeEmail(data.email), nickname = data.nickname.trim();
  if (nickname.length < 3 || nickname.length > 15) { res.status(400).json({ error: 'Takma ad 3–15 karakter olmalı.' }); return; }
  await limitAuth(req, 'register', email, 6);
  const token = sessionSecret();
  const user = await register(email, nickname, data.password, token);
  setSessionCookie(res, token);
  res.status(201).json(LoginAccountResponse.parse({
    user,
    ...(req.header('X-Afilli-Client') === 'native' ? { token } : {}),
  }));
}));
router.post('/auth/login', route(async (req, res) => {
  const data = parse(LoginAccountBody, req.body), identifier = data.email.trim();
  await limitAuth(req, 'login', normalizeEmail(identifier));
  const result = await login(identifier, data.password, sendVerificationCode, emailReady);
  if ('challengeId' in result) {
    res.status(202).json(ResendAccountEmailVerificationResponse.parse(result));
    return;
  }
  const user = result;
  const ban = await getActiveBan(user.id);
  if (ban) {
    res.status(403).json({
      error: ban.expiresAt ? 'Hesabın geçici olarak engellendi.' : 'Hesabın süresiz olarak engellendi.',
      code: 'account_banned', restriction: ban,
    });
    return;
  }
  const token = await createSession(user.id, req, res, user.accessMode);
  res.json(LoginAccountResponse.parse({ user, ...(token ? { token } : {}) }));
}));
router.post('/auth/email-verification/verify', route(async (req, res) => {
  const data = parse(VerifyAccountEmailBody, req.body);
  await limitAuth(req, 'verify-email', data.challengeId, 10);
  const verifiedUser = await verifyEmail(data.challengeId, data.code);
  await ensureConfiguredPlatformOwner(verifiedUser.id);
  const user = await accountUser(verifiedUser.id);
  const ban = await getActiveBan(user.id);
  if (ban) {
    res.status(403).json({
      error: ban.expiresAt ? 'Hesabın geçici olarak engellendi.' : 'Hesabın süresiz olarak engellendi.',
      code: 'account_banned', restriction: ban,
    });
    return;
  }
  const token = await createSession(user.id, req, res);
  res.json(VerifyAccountEmailResponse.parse({ user, ...(token ? { token } : {}) }));
}));
router.post('/auth/email-verification/resend', route(async (req, res) => {
  const { challengeId } = parse(ResendAccountEmailVerificationBody, req.body);
  await limitAuth(req, 'resend-email-verification', challengeId, 3);
  const challenge = await resendEmailVerificationCode(challengeId, sendVerificationCode, emailReady);
  res.status(202).json(ResendAccountEmailVerificationResponse.parse(challenge));
}));
router.post('/auth/logout', route(async (req, res) => {
  const token = requestToken(req);
  if (token) await pool.query(
    `UPDATE afilli_auth_sessions SET revoked_at=COALESCE(revoked_at,now())
     WHERE token_hash=$1 OR parent_session_hash=$1`, [digest(token)],
  );
  clearSessionCookie(res);
  res.status(204).end();
}));
router.post('/auth/password-code', route(async (req, res) => {
  const data = parse(RequestPasswordCodeBody, req.body), email = normalizeEmail(data.email);
  await limitAuth(req, 'password-code', email, 3);
  res.status(202).json(RequestPasswordCodeResponse.parse(await passwordCode(email)));
}));
router.post('/auth/reset-password', route(async (req, res) => {
  const data = parse(ResetAccountPasswordBody, req.body);
  await limitAuth(req, 'reset-password', data.challengeId);
  const user = await resetPassword(data.challengeId, data.code, data.password);
  const token = await createSession(user.id, req, res);
  res.json(ResetAccountPasswordResponse.parse({ user, ...(token ? { token } : {}) }));
}));
return router;
}

const router = createAuthRouter();
export default router;

import { Router, type IRouter } from 'express';
import {
  RegisterAccountBody, LoginAccountBody, RequestPasswordCodeBody, ResetAccountPasswordBody,
  GetAccountSessionResponse, RegisterAccountResponse, LoginAccountResponse, ResetAccountPasswordResponse,
  RequestPasswordCodeResponse, DeleteMyAccountBody, GetMyAccountDeletionResponse,
  GetAccountDeletionStatusBody, GetAccountDeletionStatusResponse,
  VerifyAccountEmailBody, VerifyAccountEmailResponse, ResendAccountEmailVerificationBody,
  ResendAccountEmailVerificationResponse,
} from '@workspace/api-zod';
import { pool } from '@workspace/db';
import { fail, parse, route, requirePerson } from '../lib/community';
import {
  accountUser, createEmailVerificationChallenge, limitAuth, login, normalizeEmail, passwordCode,
  register, resendEmailVerificationCode, resetPassword, verifyEmail,
} from '../lib/accounts';
import { authenticatedAccessMode, authenticatedRestriction, authenticatedUserId, clearSessionCookie, createSession, requestToken } from '../lib/auth-session';
import { getActiveBan } from '../lib/account-restrictions';
import { digest } from '../lib/auth-crypto';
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
router.post('/auth/register', route(async (req, res) => {
  const data = parse(RegisterAccountBody, req.body);
  const email = normalizeEmail(data.email), nickname = data.nickname.trim();
  if (nickname.length < 3 || nickname.length > 15) { res.status(400).json({ error: 'Takma ad 3–15 karakter olmalı.' }); return; }
  await limitAuth(req, 'register', email, 6);
  if (!emailReady()) fail(503, 'E-posta doğrulama hizmeti hazır değil. Kayıt oluşturulmadı; daha sonra yeniden dene.');
  const user = await register(email, nickname, data.password);
  const challenge = await createEmailVerificationChallenge(user.id, sendVerificationCode, emailReady);
  res.status(202).json(RegisterAccountResponse.parse(challenge));
}));
router.post('/auth/login', route(async (req, res) => {
  const data = parse(LoginAccountBody, req.body), email = normalizeEmail(data.email);
  await limitAuth(req, 'login', email);
  const result = await login(email, data.password, sendVerificationCode, emailReady);
  if ('challengeId' in result) {
    res.status(202).json(RegisterAccountResponse.parse(result));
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
  if (token) await pool.query('UPDATE afilli_auth_sessions SET revoked_at=now() WHERE token_hash=$1', [digest(token)]);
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

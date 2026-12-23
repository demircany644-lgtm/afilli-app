import type { Request, RequestHandler, Response } from 'express';
import { pool } from '@workspace/db';
import type { AccountRestrictionNotice } from '@workspace/api-zod';
import { digest, sessionSecret } from './auth-crypto';
import { PLATFORM_OWNER_IDENTIFIER_HASH } from './platform-owner';

type AccessMode = 'normal' | 'appeal' | 'contact';
type AuthRequest = Request & {
  afilliUserId?: string | null;
  afilliDisabledUserId?: string | null;
  afilliAccessMode?: AccessMode | null;
  afilliRestriction?: AccountRestrictionNotice | null;
};
export const authenticatedUserId = (req: Request) => (req as AuthRequest).afilliUserId ?? null;
export const authenticatedDisabledUserId = (req: Request) => (req as AuthRequest).afilliDisabledUserId ?? null;
export const authenticatedAccessMode = (req: Request) => (req as AuthRequest).afilliAccessMode ?? null;
export const authenticatedRestriction = (req: Request) => (req as AuthRequest).afilliRestriction ?? null;
const cookieName = 'afilli_session';
export function isAppealRouteAllowed(method: string, path: string) {
  if (method === 'GET' && ['/api/auth/session', '/api/account-appeals/config', '/api/account-appeals/me', '/api/book-notifications', '/api/push/config', '/api/push/preferences'].includes(path)) return true;
  if (method === 'PUT' && path === '/api/push/preferences') return true;
  if (method === 'POST' && path === '/api/push/subscriptions') return true;
  if (method === 'DELETE' && /^\/api\/push\/subscriptions\/[0-9a-f-]{36}$/i.test(path)) return true;
  if (method === 'POST' && ['/api/auth/logout', '/api/account-appeals/verify', '/api/account-appeals/free'].includes(path)) return true;
  if (method === 'PATCH' && path === '/api/book-notifications/read-all') return true;
  if (['PATCH', 'DELETE'].includes(method)) return /^\/api\/book-notifications\/[0-9a-f-]{36}$/i.test(path);
  return false;
}
export function isContactRouteAllowed(method: string, path: string) {
  if (method === 'GET' && ['/api/auth/session', '/api/prohibited-image-contact/me'].includes(path)) return true;
  return method === 'POST' && ['/api/auth/logout', '/api/prohibited-image-contact/messages'].includes(path);
}
export function isEmailVerificationRouteAllowed(method: string, path: string) {
  if (method === 'GET' && path === '/api/auth/session') return true;
  return method === 'POST' && [
    '/api/auth/register', '/api/auth/login', '/api/auth/logout',
    '/api/auth/email-verification/verify', '/api/auth/email-verification/resend',
    '/api/auth/password-code', '/api/auth/reset-password',
  ].includes(path);
}
export function allowedOrigin(origin: string) {
  const names = [process.env.REPLIT_DEV_DOMAIN, process.env.REPLIT_EXPO_DEV_DOMAIN,
    ...(process.env.REPLIT_DOMAINS ?? '').split(','), ...(process.env.AFILLI_WEB_ORIGINS ?? '').split(',')];
  return names.some((name) => {
    if (!name?.trim()) return false;
    try { return new URL(name.startsWith('https://') ? name : `https://${name.trim()}`).origin === origin; }
    catch { return false; }
  });
}
export function requestToken(req: Request) {
  const authorization = req.header('Authorization');
  if (authorization) return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization)?.[1] ?? null;
  return req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? null;
}
export function setSessionCookie(res: Response, token: string) {
  res.cookie(cookieName, token, { httpOnly: true, secure: true, sameSite: 'none', maxAge: 90 * 86400_000, path: '/api' });
}
export const authMiddleware: RequestHandler = async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const origin = req.header('Origin');
  if (origin && !allowedOrigin(origin) && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    res.status(403).json({ error: 'Bu adresten hesap işlemi yapılamaz.' }); return;
  }
  (req as AuthRequest).afilliUserId = null;
  (req as AuthRequest).afilliDisabledUserId = null;
  (req as AuthRequest).afilliAccessMode = null;
  (req as AuthRequest).afilliRestriction = null;
  const token = requestToken(req);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) { next(); return; }
  try {
    const found = await pool.query<{
      user_id: string; access_mode: AccessMode; disabled: boolean;
      email_verified: boolean; email_verification_skipped: boolean;
      banReason: string | null; banCreatedAt: Date | null; banExpiresAt: Date | null;
    }>(`SELECT s.user_id,s.access_mode,a.disabled,a.email_verified,a.email_verification_skipped,
        ban.reason AS "banReason",ban.created_at AS "banCreatedAt",ban.expires_at AS "banExpiresAt"
      FROM afilli_auth_sessions s
      JOIN afilli_auth_accounts a ON a.user_id=s.user_id
      LEFT JOIN LATERAL (
        SELECT reason,created_at,expires_at FROM afilli_account_restrictions r
        WHERE r.user_id=s.user_id AND r.restriction_type='ban' AND r.ended_at IS NULL
          AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
          AND NOT EXISTS(SELECT 1 FROM admin_bootstrap_grants owner
            WHERE owner.identifier_hash=$2 AND owner.user_id=s.user_id)
        ORDER BY r.created_at DESC,r.id DESC LIMIT 1
      ) ban ON true
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
        AND (s.parent_session_hash IS NULL OR EXISTS (
          SELECT 1 FROM afilli_auth_sessions parent
          WHERE parent.token_hash=s.parent_session_hash AND parent.user_id=s.user_id
            AND parent.revoked_at IS NULL AND parent.expires_at>now()
        ))
      `,
    [digest(token), PLATFORM_OWNER_IDENTIFIER_HASH]);
    const session = found.rows[0];
    if (session?.banReason) {
      const restriction: AccountRestrictionNotice = {
        type: 'ban',
        reason: session.banReason,
        createdAt: new Date(session.banCreatedAt!),
        expiresAt: session.banExpiresAt ? new Date(session.banExpiresAt) : null,
      };
      if (req.method === 'GET' && req.path === '/api/auth/session') {
        (req as AuthRequest).afilliRestriction = restriction;
        next();
        return;
      }
      if (req.method === 'POST' && req.path === '/api/auth/logout') { next(); return; }
      res.status(403).json({
        error: restriction.expiresAt
          ? 'Hesabın geçici olarak engellendi. Süre dolunca yeniden giriş yapabilirsin.'
          : 'Hesabın süresiz olarak engellendi.',
        code: 'account_banned',
        restriction,
      });
      return;
    }
    if (session?.disabled && session.access_mode === 'normal') {
      (req as AuthRequest).afilliDisabledUserId = session.user_id;
      next();
      return;
    }
    if (session?.access_mode === 'appeal' && !isAppealRouteAllowed(req.method, req.path)) {
      res.status(403).json({ error: 'Bu hesap şu anda yalnızca Afilli Kuralları ve engel itirazı ekranlarını kullanabilir.' });
      return;
    }
    if (session?.access_mode === 'contact' && !isContactRouteAllowed(req.method, req.path)) {
      res.status(403).json({
        error: 'Bu hesap şu anda yalnızca İletişim bölümünü kullanabilir.',
        code: 'session_access_changed',
      });
      return;
    }
    if (session && session.access_mode === 'normal' && !session.email_verified && !session.email_verification_skipped) {
      if (!isEmailVerificationRouteAllowed(req.method, req.path)) {
        res.status(403).json({
          error: 'E-posta adresini doğrulamadan bu işlemi yapamazsın.',
          code: 'email_verification_required',
        });
        return;
      }
      // Existing unverified sessions are not presented as signed in. The owner
      // can still verify by email or use the existing password recovery path.
      next();
      return;
    }
    (req as AuthRequest).afilliUserId = session?.user_id ?? null;
    (req as AuthRequest).afilliAccessMode = session?.access_mode ?? null;
    next();
  } catch { res.status(503).json({ error: 'Oturum kontrolü geçici olarak yapılamıyor. Kayıtların korunuyor; yeniden dene.' }); }
};
export async function createSession(userId: string, req: Request, res: Response, accessMode: AccessMode = 'normal') {
  const token = sessionSecret();
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,access_mode,expires_at)
    VALUES($1,$2,$3,now()+interval '90 days')`, [digest(token), userId, accessMode]);
  setSessionCookie(res, token);
  return req.header('X-Afilli-Client') === 'native' ? token : undefined;
}
export function clearSessionCookie(res: Response) {
  res.clearCookie(cookieName, { httpOnly: true, secure: true, sameSite: 'none', path: '/api' });
}

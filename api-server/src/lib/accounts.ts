import { randomInt, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { pool } from '@workspace/db';
import type { AccountUser } from '@workspace/api-zod';
import { fail, transaction } from './community';
import { digest, hashPassword, verifyPassword } from './auth-crypto';
import { authMailReady, sendEmailChangeCode, sendEmailVerificationCode, sendPasswordCode } from './auth-mail';
import { getActiveBan } from './account-restrictions';
import { defaultLanguageForCountry, isSupportedCountry } from '@workspace/reader-core';

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export type EmailVerificationChallenge = { challengeId: string; message: string; emailSent: boolean };
type EmailCodeSender = (email: string, code: string) => Promise<void>;

async function verificationResponse(challengeId: string, email: string, code: string, send: EmailCodeSender): Promise<EmailVerificationChallenge> {
  try {
    await send(email, code);
    return { challengeId, emailSent: true, message: `Doğrulama kodu ${email} adresine gönderildi. Gelen kutunu kontrol et; göremezsen spam klasörüne de bakabilirsin.` };
  } catch {
    return { challengeId, emailSent: false, message: 'Doğrulama e-postası gönderilemedi. Yeni kod göndererek tekrar dene.' };
  }
}

export async function createEmailVerificationChallenge(
  userId: string, send: EmailCodeSender = sendEmailVerificationCode, ready: () => boolean = authMailReady,
): Promise<EmailVerificationChallenge> {
  if (!ready()) fail(503, 'E-posta doğrulama hizmeti hazır değil. Kayıt oluşturulmadı; daha sonra yeniden dene.');
  const challengeId = randomUUID(), code = String(randomInt(100000, 1000000));
  const email = await transaction(async client => {
    const account = await client.query<{ email: string; email_verified: boolean; disabled: boolean }>(
      'SELECT email,email_verified,disabled FROM afilli_auth_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
    const row = account.rows[0];
    if (!row || row.disabled) fail(400, 'E-posta doğrulama isteği geçersiz.');
    if (row.email_verified) fail(409, 'Bu e-posta adresi zaten doğrulanmış.');
    await client.query(`UPDATE afilli_auth_codes SET used_at=now()
      WHERE user_id=$1 AND purpose='email_verification' AND used_at IS NULL`, [userId]);
    await client.query(`INSERT INTO afilli_auth_codes(id,user_id,purpose,code_hash,expires_at)
      VALUES($1,$2,'email_verification',$3,now()+interval '10 minutes')`,
    [challengeId, userId, digest(`${challengeId}:${code}`)]);
    return row.email;
  });
  return verificationResponse(challengeId, email, code, send);
}

export async function resendEmailVerificationCode(
  challengeId: string, send: EmailCodeSender = sendEmailVerificationCode, ready: () => boolean = authMailReady,
): Promise<EmailVerificationChallenge> {
  if (!ready()) fail(503, 'E-posta doğrulama hizmeti hazır değil. Daha sonra yeniden dene.');
  const code = String(randomInt(100000, 1000000));
  const email = await transaction(async client => {
    const found = await client.query<{ user_id: string; email: string; email_verified: boolean; disabled: boolean }>(
      `SELECT c.user_id,a.email,a.email_verified,a.disabled FROM afilli_auth_codes c
       JOIN afilli_auth_accounts a ON a.user_id=c.user_id
       WHERE c.id=$1 AND c.purpose='email_verification' FOR UPDATE OF c,a`, [challengeId]);
    const row = found.rows[0];
    if (!row || row.disabled || row.email_verified) fail(400, 'Doğrulama isteği geçersiz. Giriş ekranından yeniden dene.');
    await client.query(`UPDATE afilli_auth_codes SET used_at=now()
      WHERE user_id=$1 AND purpose='email_verification' AND id<>$2 AND used_at IS NULL`, [row.user_id, challengeId]);
    await client.query(`UPDATE afilli_auth_codes SET code_hash=$2,attempts=0,
      expires_at=now()+interval '10 minutes',used_at=NULL WHERE id=$1`, [challengeId, digest(`${challengeId}:${code}`)]);
    return row.email;
  });
  return verificationResponse(challengeId, email, code, send);
}

export async function verifyEmail(challengeId: string, code: string) {
  const owner = await transaction(async client => {
    const found = await client.query<{
      user_id: string; code_hash: string; attempts: number; valid: boolean; email_verified: boolean; disabled: boolean;
    }>(`SELECT c.user_id,c.code_hash,c.attempts,(c.used_at IS NULL AND c.expires_at>now()) AS valid,
        a.email_verified,a.disabled
      FROM afilli_auth_codes c JOIN afilli_auth_accounts a ON a.user_id=c.user_id
      WHERE c.id=$1 AND c.purpose='email_verification' FOR UPDATE OF c,a`, [challengeId]);
    const row = found.rows[0];
    if (!row || !row.valid || row.attempts >= 5 || row.email_verified || row.disabled) return null;
    await client.query('UPDATE afilli_auth_codes SET attempts=attempts+1 WHERE id=$1', [challengeId]);
    if (row.code_hash !== digest(`${challengeId}:${code}`)) return null;
    const account = await client.query(`UPDATE afilli_auth_accounts
      SET email_verified=true,email_verification_skipped=false
      WHERE user_id=$1 AND NOT disabled AND NOT email_verified RETURNING user_id`, [row.user_id]);
    if (!account.rowCount) return null;
    await client.query(`UPDATE afilli_auth_codes SET used_at=now()
      WHERE user_id=$1 AND purpose='email_verification' AND used_at IS NULL`, [row.user_id]);
    await client.query('UPDATE afilli_auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [row.user_id]);
    return row.user_id;
  });
  if (!owner) return fail(400, 'Doğrulama kodu geçersiz, süresi dolmuş veya deneme sınırına ulaşıldı. Yeni kod iste.');
  return accountUser(owner);
}

export async function requestEmailChange(
  userId: string, currentPassword: string, newEmail: string,
  send: EmailCodeSender = sendEmailChangeCode, ready: () => boolean = authMailReady,
): Promise<EmailVerificationChallenge> {
  if (!ready()) fail(503, 'E-posta hizmeti hazır değil. Daha sonra yeniden dene.');
  const targetEmail = normalizeEmail(newEmail);
  const challengeId = randomUUID(), code = String(randomInt(100000, 1000000));
  await transaction(async client => {
    const account = await client.query<{ email: string; password_hash: string | null; disabled: boolean }>(
      'SELECT email,password_hash,disabled FROM afilli_auth_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
    const row = account.rows[0];
    if (!row || row.disabled) fail(401, 'Oturumun sona erdi. Yeniden giriş yap.');
    if (!row.password_hash || !(await verifyPassword(currentPassword, row.password_hash))) {
      fail(401, 'Mevcut şifren doğru değil. E-posta değişikliği başlatılmadı.');
    }
    if (targetEmail === row.email) fail(400, 'Yeni e-posta adresin mevcut adresinden farklı olmalı.');
    const occupied = await client.query(
      'SELECT 1 FROM afilli_auth_accounts WHERE email=$1 AND user_id<>$2 LIMIT 1', [targetEmail, userId]);
    if (occupied.rowCount) fail(409, 'Bu e-posta başka bir hesapta kullanılıyor. Farklı bir adres seç.');
    await client.query(`UPDATE afilli_auth_codes SET used_at=now(),target_email=NULL
      WHERE user_id=$1 AND purpose='email_change' AND used_at IS NULL`, [userId]);
    await client.query(`INSERT INTO afilli_auth_codes(id,user_id,purpose,target_email,code_hash,expires_at)
      VALUES($1,$2,'email_change',$3,$4,now()+interval '10 minutes')`,
    [challengeId, userId, targetEmail, digest(`${challengeId}:${code}`)]);
  });
  try {
    await send(targetEmail, code);
    return {
      challengeId, emailSent: true,
      message: `E-posta değişikliğini onaylamak için 6 haneli kodu ${targetEmail} adresine gönderdik. Kod 10 dakika geçerlidir.`,
    };
  } catch {
    return {
      challengeId, emailSent: false,
      message: 'E-posta gönderilemedi. Eski adresin değişmedi; kodu yeniden göndermeyi dene.',
    };
  }
}

export async function resendEmailChangeCode(
  userId: string, challengeId: string, send: EmailCodeSender = sendEmailChangeCode,
  ready: () => boolean = authMailReady,
): Promise<EmailVerificationChallenge> {
  if (!ready()) fail(503, 'E-posta hizmeti hazır değil. Daha sonra yeniden dene.');
  const code = String(randomInt(100000, 1000000));
  const targetEmail = await transaction(async client => {
    const found = await client.query<{
      user_id: string; target_email: string | null; disabled: boolean; valid: boolean; attempts: number;
    }>(`SELECT c.user_id,c.target_email,a.disabled,
        (c.used_at IS NULL AND c.expires_at>now()) AS valid,c.attempts
       FROM afilli_auth_codes c
       JOIN afilli_auth_accounts a ON a.user_id=c.user_id
       WHERE c.id=$1 AND c.purpose='email_change'
       FOR UPDATE OF c,a`, [challengeId]);
    const row = found.rows[0];
    if (!row || row.user_id !== userId || row.disabled || !row.valid || row.attempts >= 5 || !row.target_email) {
      fail(400, 'E-posta değişikliği isteği geçersiz veya süresi dolmuş. Şifrenle yeni bir istek başlat.');
    }
    const occupied = await client.query(
      'SELECT 1 FROM afilli_auth_accounts WHERE email=$1 AND user_id<>$2 LIMIT 1', [row.target_email, userId]);
    if (occupied.rowCount) {
      await client.query('UPDATE afilli_auth_codes SET used_at=now(),target_email=NULL WHERE id=$1', [challengeId]);
      return null;
    }
    await client.query(`UPDATE afilli_auth_codes SET code_hash=$2,attempts=0
      WHERE id=$1 AND user_id=$3 AND used_at IS NULL`,
    [challengeId, digest(`${challengeId}:${code}`), userId]);
    return row.target_email;
  });
  if (targetEmail === null) return fail(409, 'Bu e-posta başka bir hesapta kullanılıyor. Şifrenle yeni bir adres seç.');
  try {
    await send(targetEmail, code);
    return {
      challengeId, emailSent: true,
      message: `Yeni doğrulama kodunu ${targetEmail} adresine gönderdik. Önceki kod artık kullanılamaz; kod ilk isteğin süresi dolana kadar geçerlidir.`,
    };
  } catch {
    return {
      challengeId, emailSent: false,
      message: 'E-posta gönderilemedi. Eski adresin değişmedi; bu isteğin süresi dolmadan yeniden göndermeyi dene.',
    };
  }
}

export async function verifyEmailChange(userId: string, challengeId: string, code: string) {
  let result: string | 'conflict' | null;
  try {
    result = await transaction(async client => {
      const found = await client.query<{
        user_id: string; target_email: string | null; code_hash: string; attempts: number;
        valid: boolean; disabled: boolean;
      }>(`SELECT c.user_id,c.target_email,c.code_hash,c.attempts,
          (c.used_at IS NULL AND c.expires_at>now()) AS valid,a.disabled
         FROM afilli_auth_codes c
         JOIN afilli_auth_accounts a ON a.user_id=c.user_id
         WHERE c.id=$1 AND c.purpose='email_change'
         FOR UPDATE OF c,a`, [challengeId]);
      const row = found.rows[0];
      if (!row || row.user_id !== userId || !row.valid || row.attempts >= 5 || row.disabled || !row.target_email) return null;
      await client.query('UPDATE afilli_auth_codes SET attempts=attempts+1 WHERE id=$1', [challengeId]);
      if (row.code_hash !== digest(`${challengeId}:${code}`)) return null;
      const occupied = await client.query(
        'SELECT 1 FROM afilli_auth_accounts WHERE email=$1 AND user_id<>$2 LIMIT 1', [row.target_email, userId]);
      if (occupied.rowCount) {
        await client.query('UPDATE afilli_auth_codes SET used_at=now(),target_email=NULL WHERE id=$1', [challengeId]);
        return 'conflict';
      }
      const updated = await client.query(`UPDATE afilli_auth_accounts
        SET email=$2,email_verified=true,email_verification_skipped=false
        WHERE user_id=$1 AND NOT disabled RETURNING user_id`, [userId, row.target_email]);
      if (!updated.rowCount) return null;
      await client.query(`UPDATE afilli_auth_codes SET used_at=now(),target_email=NULL
        WHERE user_id=$1 AND purpose='email_change' AND used_at IS NULL`, [userId]);
      await client.query(`UPDATE afilli_auth_codes SET used_at=now()
        WHERE user_id=$1 AND purpose='email_verification' AND used_at IS NULL`, [userId]);
      await client.query('UPDATE afilli_auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [userId]);
      return userId;
    });
  } catch (error) {
    const databaseError = error as { code?: string; constraint?: string };
    if (databaseError.code === '23505' && databaseError.constraint === 'afilli_auth_accounts_email_key') {
      await pool.query(`UPDATE afilli_auth_codes SET used_at=now(),target_email=NULL
        WHERE id=$1 AND user_id=$2 AND purpose='email_change' AND used_at IS NULL`, [challengeId, userId]);
      return fail(409, 'Bu e-posta başka bir hesapta kullanılıyor. Hesabındaki eski e-posta adresi değişmedi.');
    }
    throw error;
  }
  if (result === 'conflict') return fail(409, 'Bu e-posta başka bir hesapta kullanılıyor. Hesabındaki eski e-posta adresi değişmedi.');
  if (!result) return fail(400, 'Doğrulama kodu geçersiz, süresi dolmuş veya deneme sınırına ulaşıldı. Yeni bir istek başlat.');
  return accountUser(result);
}

export async function limitAuth(req: Request, action: string, email: string, max = 12) {
  // Durable counters work across server instances. Never store addresses or raw IPs.
  for (const subject of [`ip:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`, `email:${email}`]) {
    const key = digest(`${action}:${subject}`);
    const result = await pool.query<{ count: number }>(`INSERT INTO afilli_auth_limits(key,count,expires_at)
      VALUES($1,1,now()+interval '15 minutes') ON CONFLICT(key) DO UPDATE
      SET count=CASE WHEN afilli_auth_limits.expires_at<=now() THEN 1 ELSE afilli_auth_limits.count+1 END,
      expires_at=CASE WHEN afilli_auth_limits.expires_at<=now() THEN now()+interval '15 minutes' ELSE afilli_auth_limits.expires_at END
      RETURNING count`, [key]);
    if (result.rows[0].count > (subject.startsWith('ip:') ? 100 : max)) fail(429, 'Çok fazla deneme yapıldı. 15 dakika sonra yeniden dene.');
  }
}
export async function accountUser(id: string, accessMode: AccountUser['accessMode'] = 'normal'): Promise<AccountUser> {
  const found = await pool.query<Omit<AccountUser, 'accessMode'>>(`SELECT a.user_id AS id,a.email,a.email_verified AS "emailVerified",u.nickname,a.role,
      u.country_code AS "countryCode",u.preferred_language AS "preferredLanguage",u.translation_consent AS "translationConsent" FROM afilli_auth_accounts a
    JOIN community_users u ON u.id=a.user_id
    WHERE a.user_id=$1 AND (NOT a.disabled OR $2 IN ('appeal','contact'))`, [id, accessMode]);
  return found.rows[0] ? { ...found.rows[0], accessMode } : fail(401, 'Oturumun sona erdi. Yeniden giriş yap.');
}
export async function register(email: string, nickname: string, password: string, sessionToken: string, countryCode?: string) {
  const country = countryCode?.toUpperCase() ?? null;
  if (country && !isSupportedCountry(country)) fail(400, 'Ülke kodu desteklenmiyor.');
  const preferredLanguage = country ? defaultLanguageForCountry(country) : null;
  const passwordHash = await hashPassword(password);
  const id = `af_${randomUUID().replaceAll('-', '')}`;
  try {
    await transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('afilli-auth-migration'))");
      const gate = await client.query(`SELECT 1 FROM afilli_auth_migration WHERE id='legacy' AND complete=true`);
      const existing = await client.query('SELECT 1 FROM community_users LIMIT 1');
      if (!gate.rowCount && existing.rowCount) fail(503, 'Eski hesapların güvenli geçişi tamamlanıyor. Yeni kayıt geçici olarak kapalı; mevcut veriler korunuyor.');
      const nickTaken = await client.query(
        'SELECT 1 FROM community_users WHERE lower(trim(nickname)) = lower(trim($1)) LIMIT 1',
        [nickname],
      );
      if (nickTaken.rowCount) fail(409, 'Bu takma ad zaten kullanılıyor. Farklı bir takma ad seç.');
      await client.query(`INSERT INTO community_users(id,nickname,country_code,preferred_language)
        VALUES($1,$2,$3,$4)`, [id, nickname, country, preferredLanguage]);
      await client.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verification_skipped)
        VALUES($1,$2,$3,true)`, [id, email, passwordHash]);
      // The first registration in a genuinely empty database safely establishes the new store.
      if (!existing.rowCount) await client.query("INSERT INTO afilli_auth_migration(id,complete) VALUES('legacy',true) ON CONFLICT DO NOTHING");
      const ban = await getActiveBan(id, client);
      if (ban) fail(403, ban.expiresAt ? 'Hesabın geçici olarak engellendi.' : 'Hesabın süresiz olarak engellendi.', 'account_banned');
      await client.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,access_mode,expires_at)
        VALUES($1,$2,'normal',now()+interval '90 days')`, [digest(sessionToken), id]);
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') fail(409, 'Bu e-posta kullanılıyor. Giriş yap veya Şifremi unuttum seçeneğini kullan.');
    throw error;
  }
  return accountUser(id);
}
export async function login(
  identifier: string, password: string, send: EmailCodeSender = sendEmailVerificationCode, ready: () => boolean = authMailReady,
): Promise<AccountUser | EmailVerificationChallenge> {
  const trimmed = identifier.trim();
  const isEmail = trimmed.includes('@');
  type LoginRow = {
    user_id: string; password_hash: string | null; disabled: boolean;
    email_verified: boolean; email_verification_skipped: boolean;
  };
  const rows = isEmail
    ? (await pool.query<LoginRow>(
      'SELECT user_id,password_hash,disabled,email_verified,email_verification_skipped FROM afilli_auth_accounts WHERE email=$1',
      [normalizeEmail(trimmed)],
    )).rows
    : (await pool.query<LoginRow>(
      `SELECT a.user_id,a.password_hash,a.disabled,a.email_verified,a.email_verification_skipped
       FROM afilli_auth_accounts a
       JOIN community_users u ON u.id=a.user_id
       WHERE lower(trim(u.nickname))=lower($1)`,
      [trimmed],
    )).rows;
  let account: LoginRow | undefined;
  for (const candidate of rows) {
    if (await verifyPassword(password, candidate.password_hash ?? null)) {
      account = candidate;
      break;
    }
  }
  if (!account) {
    if (rows.length === 0) await verifyPassword(password, null);
    return fail(401, 'Takma ad, e-posta veya şifre yanlış. Eski hesabın için Şifremi unuttum ile şifre belirleyebilirsin.');
  }
  if (!account.disabled) {
    if (!account.email_verified && !account.email_verification_skipped) return createEmailVerificationChallenge(account.user_id, send, ready);
    return accountUser(account.user_id);
  }
  const moderation = await pool.query(
    `SELECT 1 FROM prohibited_image_attempts WHERE user_id=$1 AND status IN ('pending','confirmed') LIMIT 1`,
    [account.user_id],
  );
  return accountUser(account.user_id, moderation.rowCount ? 'contact' : 'appeal');
}
export async function passwordCode(email: string) {
  if (!authMailReady()) fail(503, 'Şifre e-postası gönderimi henüz yapılandırılmadı. Mevcut hesabın korunuyor.');
  const id = randomUUID(), code = String(randomInt(100000, 1000000));
  const account = await pool.query<{ user_id: string }>('SELECT user_id FROM afilli_auth_accounts WHERE email=$1 AND NOT disabled', [email]);
  const owner = account.rows[0]?.user_id;
  if (owner) {
    await transaction(async client => {
      await client.query('SELECT user_id FROM afilli_auth_accounts WHERE user_id=$1 FOR UPDATE', [owner]);
      await client.query(`UPDATE afilli_auth_codes SET used_at=now()
        WHERE user_id=$1 AND purpose='password_reset' AND used_at IS NULL`, [owner]);
      await client.query(`INSERT INTO afilli_auth_codes(id,user_id,purpose,code_hash,expires_at)
        VALUES($1,$2,'password_reset',$3,now()+interval '10 minutes')`, [id, owner, digest(`${id}:${code}`)]);
    });
    try { await sendPasswordCode(email, code); }
    catch {
      await pool.query('UPDATE afilli_auth_codes SET used_at=now() WHERE id=$1', [id]);
      fail(503, 'E-posta gönderilemedi. Biraz sonra yeniden dene; hesabın ve şifren değişmedi.');
    }
  }
  return { challengeId: id, message: 'Bu e-posta ile bir hesabın varsa şifre belirleme kodu gönderildi. Gelen kutunu ve spam klasörünü kontrol et.' };
}
export async function resetPassword(id: string, code: string, password: string) {
  const passwordHash = await hashPassword(password);
  // Failed attempts must COMMIT, not roll back when returning an error.
  const owner = await transaction(async client => {
    const identity = await client.query<{ user_id: string }>(
      "SELECT user_id FROM afilli_auth_codes WHERE id=$1 AND purpose='password_reset'", [id]);
    if (!identity.rows[0]) return null;
    await client.query('SELECT user_id FROM afilli_auth_accounts WHERE user_id=$1 FOR UPDATE', [identity.rows[0].user_id]);
    const found = await client.query<{ user_id: string; code_hash: string; attempts: number; valid: boolean }>(
      `SELECT user_id,code_hash,attempts,(used_at IS NULL AND expires_at>now()) AS valid
      FROM afilli_auth_codes WHERE id=$1 AND purpose='password_reset' FOR UPDATE`, [id]);
    const row = found.rows[0];
    if (!row || !row.valid || row.attempts >= 5) return null;
    await client.query('UPDATE afilli_auth_codes SET attempts=attempts+1 WHERE id=$1', [id]);
    if (row.code_hash !== digest(`${id}:${code}`)) return null;
    const account = await client.query(`UPDATE afilli_auth_accounts SET password_hash=$2,email_verified=true
      WHERE user_id=$1 AND NOT disabled RETURNING user_id`, [row.user_id, passwordHash]);
    if (!account.rowCount) return null;
    await client.query(`UPDATE afilli_auth_codes SET used_at=now()
      WHERE user_id=$1 AND purpose='password_reset' AND used_at IS NULL`, [row.user_id]);
    await client.query('UPDATE afilli_auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [row.user_id]);
    return row.user_id;
  });
  if (!owner) return fail(400, 'Kod geçersiz, süresi dolmuş veya deneme sınırına ulaşılmış. Yeni kod iste.');
  return accountUser(owner);
}

import { randomUUID } from 'node:crypto';
import { ReplitConnectors } from '@replit/connectors-sdk';
import { pool } from '@workspace/db';

const connectors = new ReplitConnectors();
type MailEnvironment = Record<string, string | undefined>;
type MailConfig = { provider: 'gmail' | 'resend'; from: string };
type MailResponse = { ok: boolean; json(): Promise<unknown> };
type MailProxy = (connector: string, path: string, options: {
  method: 'GET' | 'POST'; body?: Record<string, unknown>;
}) => Promise<MailResponse>;

export function authMailConfig(env: MailEnvironment = process.env): MailConfig | null {
  const from = (env.AFILLI_AUTH_EMAIL_FROM ?? '').trim().toLowerCase();
  const provider = env.AFILLI_AUTH_EMAIL_PROVIDER ?? 'resend';
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(from)
    || env.AFILLI_AUTH_EMAIL_VERIFIED !== 'true') return null;
  if (provider === 'gmail') return { provider, from };
  if (provider !== 'resend' || /@(gmail|googlemail|outlook|hotmail|yahoo|yandex)\./i.test(from)) return null;
  return { provider, from };
}

export function authMailReady() {
  return authMailConfig() !== null;
}

// Shared database counters, not process memory: enforce conservative test-volume
// limits across autoscale instances. Reserve attempts, including uncertain sends,
// so a timeout never causes an automatic duplicate or an unbounded retry.
export async function reserveGmailQuota() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, max, seconds] of [
      ['auth-mail:gmail:day', 100, 86400],
      ['auth-mail:gmail:hour', 20, 3600],
    ] as const) {
      const result = await client.query<{ count: number }>(`INSERT INTO afilli_auth_limits(key,count,expires_at)
        VALUES($1,1,now()+make_interval(secs=>$2)) ON CONFLICT(key) DO UPDATE SET
        count=CASE WHEN afilli_auth_limits.expires_at<=now() THEN 1 ELSE afilli_auth_limits.count+1 END,
        expires_at=CASE WHEN afilli_auth_limits.expires_at<=now() THEN now()+make_interval(secs=>$2)
          ELSE afilli_auth_limits.expires_at END RETURNING count`, [key, seconds]);
      if (result.rows[0].count > max) throw new Error('Password email sending limit reached');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function buildAuthEmailHtml(heading: string, intro: string, code: string, footerNote: string) {
  return `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#15090d;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f5ece8;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#15090d;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;background-color:#210f15;border:1px solid #3c1f29;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px;border-bottom:1px solid #351a23;text-align:left;">
              <span style="font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:26px;font-weight:700;color:#f7efe9;letter-spacing:-0.02em;">Afilli<span style="color:#d9a94e;">.</span></span>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px 32px;">
              <h1 style="margin:0 0 12px;font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:600;color:#f9f3ee;line-height:1.3;">${heading}</h1>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#d6c6c1;">${intro}</p>
              <div style="margin:0 0 24px;padding:18px 20px;background-color:#160a0e;border:1px solid rgba(217,169,78,0.45);border-radius:12px;text-align:center;">
                <div style="font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#d9a94e;margin-bottom:8px;">Doğrulama Kodu</div>
                <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:0.32em;color:#ffffff;padding-left:0.32em;">${code}</div>
              </div>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#c2b0ab;">Bu kod <strong style="color:#f5ece8;">10 dakika</strong> boyunca geçerlidir ve yalnızca bir kez kullanılabilir.</p>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#9b8883;">${footerNote}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px;background-color:#190b10;border-top:1px solid #351a23;font-size:12px;color:#8e7b76;">
              Afilli · Okuma ve paylaşım salonu
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function createAuthMailer(proxy: MailProxy, reserve: () => Promise<void>) {
  async function verifySender(config: MailConfig) {
    if (config.provider !== 'gmail') return;
    const response = await proxy('google-mail', '/gmail/v1/users/me/profile', { method: 'GET' });
    if (!response.ok) throw new Error('Gmail sender connection is unavailable');
    const profile = await response.json() as { emailAddress?: unknown };
    if (typeof profile?.emailAddress !== 'string' || profile.emailAddress.toLowerCase() !== config.from) {
      throw new Error('Connected Gmail account does not match the configured sender');
    }
  }
  async function sendCode(email: string, code: string, subject: string, text: string, html: string, env: MailEnvironment) {
    const config = authMailConfig(env);
    if (!config) throw new Error('Auth sender is not configured');
    // Strict, single-recipient headers prevent CRLF/header injection.
    if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
      || !/^\d{6}$/.test(code)) throw new Error('Invalid authentication email input');
    let response: MailResponse;
    const senderDomain = config.from.split('@')[1] || 'afilli.site';
    const messageId = `<${randomUUID()}@${senderDomain}>`;
    const replyTo = (env.AFILLI_AUTH_EMAIL_REPLY_TO ?? '').trim().toLowerCase();
    const validReplyTo = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(replyTo) ? replyTo : null;
    if (config.provider === 'gmail') {
      await verifySender(config);
      await reserve();
      const boundary = `afilli_alt_${Date.now().toString(36)}`;
      const encodeB64 = (value: string) => Buffer.from(value, 'utf8').toString('base64').match(/.{1,76}/g)!.join('\r\n');
      const raw = [
        `From: Afilli <${config.from}>`,
        `To: ${email}`,
        ...(validReplyTo ? [`Reply-To: ${validReplyTo}`] : []),
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: ${messageId}`,
        'Auto-Submitted: auto-generated',
        'X-Auto-Response-Suppress: OOF, AutoReply',
        'Content-Language: tr',
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeB64(text),
        `--${boundary}`,
        'Content-Type: text/html; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodeB64(html),
        `--${boundary}--`,
      ].join('\r\n');
      response = await proxy('google-mail', '/gmail/v1/users/me/messages/send', {
        method: 'POST', body: { raw: Buffer.from(raw).toString('base64url') },
      });
    } else {
      response = await proxy('resend', '/emails', {
        method: 'POST',
        body: {
          from: `Afilli <${config.from}>`,
          to: [email],
          ...(validReplyTo ? { reply_to: validReplyTo } : {}),
          subject,
          text,
          html,
          headers: {
            'Auto-Submitted': 'auto-generated',
            'X-Auto-Response-Suppress': 'OOF, AutoReply',
            'Content-Language': 'tr',
            'X-Entity-Ref-ID': randomUUID(),
          },
          tags: [{ name: 'category', value: 'account_verification' }],
        },
      });
    }
    if (!response.ok) throw new Error('Authentication email delivery failed');
    const receipt = await response.json() as { id?: unknown };
    if (typeof receipt?.id !== 'string' || !receipt.id) throw new Error('Authentication email receipt is missing');
  }
  return {
    async verify(env: MailEnvironment = process.env) {
      const config = authMailConfig(env);
      if (!config) throw new Error('Auth sender is not configured');
      await verifySender(config);
    },
    send: (email: string, code: string, env: MailEnvironment = process.env) =>
      sendCode(
        email,
        code,
        'Afilli şifre belirleme kodun',
        `Afilli şifre belirleme kodun: ${code}\n\nBu kod 10 dakika geçerlidir ve yalnızca bir kez kullanılabilir. Bu işlemi sen başlatmadıysan kodu kimseyle paylaşma ve bu e-postayı dikkate alma.`,
        buildAuthEmailHtml(
          'Şifreni yenile',
          'Afilli hesabın için yeni bir şifre belirlemek üzere aşağıdaki 6 haneli doğrulama kodunu kullanabilirsin.',
          code,
          'Bu işlemi sen başlatmadıysan kodu kimseyle paylaşma ve bu e-postayı dikkate alma.',
        ),
        env,
      ),
    sendEmailVerificationCode: (email: string, code: string, env: MailEnvironment = process.env) =>
      sendCode(
        email,
        code,
        'Afilli Hesap Doğrulama Kodu',
        `Afilli hesap doğrulama kodun: ${code}\n\nBu kod 10 dakika geçerlidir ve yalnızca bir kez kullanılabilir. Hesabını doğrulamak için kodu Afilli uygulamasındaki veya web sitesindeki doğrulama alanına gir.\n\nBu isteği sen başlatmadıysan kodu kimseyle paylaşma ve bu e-postayı dikkate alma.`,
        buildAuthEmailHtml(
          'Afilli Hesap Doğrulama Kodu',
          'Hesabını etkinleştirmek ve e-posta adresini doğrulamak için aşağıdaki 6 haneli kodu Afilli uygulamasındaki veya web sitesindeki doğrulama alanına gir.',
          code,
          'E-posta adresin doğrulanana kadar hesabın aktif hale gelmez. Bu isteği sen başlatmadıysan bu e-postayı dikkate alma.',
        ),
        env,
      ),
    sendEmailChangeCode: (email: string, code: string, env: MailEnvironment = process.env) =>
      sendCode(
        email,
        code,
        'Afilli e-posta değişikliği kodu',
        `Afilli hesabındaki e-posta adresini değiştirmek için doğrulama kodun: ${code}\n\nBu kod 10 dakika geçerlidir ve yalnızca bir kez kullanılabilir. Bu değişikliği sen başlatmadıysan kodu kimseyle paylaşma ve e-postayı dikkate alma. Eski e-posta adresin doğrulama tamamlanana kadar hesabında kalır.`,
        buildAuthEmailHtml(
          'E-posta adresi değişikliği',
          'Afilli hesabındaki e-posta adresini değiştirmek için aşağıdaki 6 haneli kodu doğrulama ekranına gir.',
          code,
          'Bu değişikliği sen başlatmadıysan kodu kimseyle paylaşma. Eski e-posta adresin doğrulama tamamlanana kadar hesabında kalır.',
        ),
        env,
      ),
  };
}

const mailer = createAuthMailer(
  (connector, path, options) => connectors.proxy(connector, path, options),
  reserveGmailQuota,
);
export const verifyAuthMailSender = () => mailer.verify();
export const sendPasswordCode = (email: string, code: string) => mailer.send(email, code);
export const sendEmailVerificationCode = (email: string, code: string) => mailer.sendEmailVerificationCode(email, code);
export const sendEmailChangeCode = (email: string, code: string) => mailer.sendEmailChangeCode(email, code);

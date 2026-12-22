import assert from 'node:assert/strict';
import { authMailConfig, createAuthMailer } from '../src/lib/auth-mail.ts';

const env = {
  AFILLI_AUTH_EMAIL_PROVIDER: 'gmail',
  AFILLI_AUTH_EMAIL_FROM: 'sender@gmail.com',
  AFILLI_AUTH_EMAIL_VERIFIED: 'true',
};
let calls = [], reservations = 0;
const ok = value => ({ ok: true, json: async () => value });
const mailer = createAuthMailer(async (connector, path, options) => {
  calls.push({ connector, path, options });
  return path.endsWith('/profile') ? ok({ emailAddress: env.AFILLI_AUTH_EMAIL_FROM }) : ok({ id: 'synthetic-receipt' });
}, async () => { reservations++; });

assert.equal(authMailConfig({}), null);
assert.equal(authMailConfig({ ...env, AFILLI_AUTH_EMAIL_VERIFIED: undefined }), null);
assert.equal(authMailConfig({ ...env, AFILLI_AUTH_EMAIL_PROVIDER: 'unknown' }), null);
assert.equal(authMailConfig({ ...env, AFILLI_AUTH_EMAIL_FROM: 'sender@gmail.com\r\nBcc: victim@example.com' }), null);
assert.equal(authMailConfig({ ...env, AFILLI_AUTH_EMAIL_PROVIDER: 'resend' }), null);
assert.equal(authMailConfig({ ...env, AFILLI_AUTH_EMAIL_PROVIDER: undefined, AFILLI_AUTH_EMAIL_FROM: 'sender@example.com' }).provider, 'resend');
await mailer.verify(env);
await mailer.send('recipient@example.com', '123456', env);
assert.equal(reservations, 1);
const sent = calls.at(-1);
assert.equal(sent.connector, 'google-mail');
assert.equal(sent.path, '/gmail/v1/users/me/messages/send');
assert.equal(sent.options.method, 'POST');
const mime = Buffer.from(sent.options.body.raw, 'base64url').toString();
assert.match(mime, /From: Afilli <sender@gmail.com>\r\nTo: recipient@example.com/);
assert.match(mime, /Auto-Submitted: auto-generated/);
assert.match(mime, /Message-ID: <[^@]+@gmail\.com>/);
assert.match(mime, /Content-Language: tr/);
const [headers, ...parts] = mime.split('\r\n\r\n');
const body = parts.join('\r\n\r\n');
assert.match(headers, /Content-Type: multipart\/alternative;/);
assert.equal(Buffer.from(headers.match(/Subject: =\?UTF-8\?B\?(.+)\?=/)[1], 'base64').toString(), 'Afilli şifre belirleme kodun');
const plainPart = body.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0];
assert.match(Buffer.from(plainPart.replace(/\r\n/g, ''), 'base64').toString(), /123456[\s\S]*10 dakika[\s\S]*yalnızca bir kez/);
await mailer.sendEmailVerificationCode('recipient@example.com', '654321', env);
assert.equal(reservations, 2);
const verificationMime = Buffer.from(calls.at(-1).options.body.raw, 'base64url').toString();
const [verificationHeaders, ...verificationParts] = verificationMime.split('\r\n\r\n');
const verificationBody = verificationParts.join('\r\n\r\n');
assert.equal(Buffer.from(verificationHeaders.match(/Subject: =\?UTF-8\?B\?(.+)\?=/)[1], 'base64').toString(), 'Afilli Hesap Doğrulama Kodu');
const verificationPlain = verificationBody.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0];
assert.match(Buffer.from(verificationPlain.replace(/\r\n/g, ''), 'base64').toString(), /hesap doğrulama kodun: 654321[\s\S]*10 dakika/);
await mailer.sendEmailChangeCode('new-recipient@example.com', '987654', env);
assert.equal(reservations, 3);
const changeMime = Buffer.from(calls.at(-1).options.body.raw, 'base64url').toString();
const [changeHeaders, ...changeParts] = changeMime.split('\r\n\r\n');
const changeBody = changeParts.join('\r\n\r\n');
assert.equal(Buffer.from(changeHeaders.match(/Subject: =\?UTF-8\?B\?(.+)\?=/)[1], 'base64').toString(), 'Afilli e-posta değişikliği kodu');
const changePlain = changeBody.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0];
assert.match(Buffer.from(changePlain.replace(/\r\n/g, ''), 'base64').toString(), /e-posta adresini değiştirmek için doğrulama kodun: 987654[\s\S]*10 dakika[\s\S]*Eski e-posta adresin/);
await assert.rejects(() => mailer.send('recipient@example.com\r\nBcc: other@example.com', '123456', env), /Invalid/);
await assert.rejects(() => mailer.send('recipient@example.com', 'bad-code', env), /Invalid/);

const mismatch = createAuthMailer(async () => ok({ emailAddress: 'different@gmail.com' }), async () => { throw new Error('Must not reserve'); });
await assert.rejects(() => mismatch.verify(env), /does not match/);
await assert.rejects(() => mismatch.send('recipient@example.com', '123456', env), /does not match/);
let failedCalls = 0;
const failed = createAuthMailer(async (_, path) => {
  failedCalls++;
  return path.endsWith('/profile') ? ok({ emailAddress: env.AFILLI_AUTH_EMAIL_FROM }) : { ok: false };
}, async () => {});
await assert.rejects(() => failed.send('recipient@example.com', '123456', env), /delivery failed/);
assert.equal(failedCalls, 2, 'No automatic retry after an uncertain or rejected send');
let quotaCalls = 0;
const capped = createAuthMailer(async () => { quotaCalls++; return ok({ emailAddress: env.AFILLI_AUTH_EMAIL_FROM }); },
  async () => { throw new Error('Password email sending limit reached'); });
await assert.rejects(() => capped.send('recipient@example.com', '123456', env), /limit reached/);
assert.equal(quotaCalls, 1, 'Quota must prevent the send request');
const invalidReceipt = createAuthMailer(async (_, path) => path.endsWith('/profile') ? ok({ emailAddress: env.AFILLI_AUTH_EMAIL_FROM }) : ok({}),
  async () => {});
await assert.rejects(() => invalidReceipt.send('recipient@example.com', '123456', env), /receipt is missing/);
calls = [];
await mailer.send('recipient@example.com', '123456', {
  ...env, AFILLI_AUTH_EMAIL_PROVIDER: 'resend', AFILLI_AUTH_EMAIL_FROM: 'sender@example.com',
});
assert.equal(calls.length, 1);
assert.equal(calls[0].connector, 'resend');
assert.deepEqual(calls[0].options.body.to, ['recipient@example.com']);
calls = [];
await mailer.sendEmailVerificationCode('recipient@example.com', '654321', {
  ...env, AFILLI_AUTH_EMAIL_PROVIDER: 'resend', AFILLI_AUTH_EMAIL_FROM: 'sender@example.com',
});
assert.equal(calls[0].options.body.subject, 'Afilli Hesap Doğrulama Kodu');
assert.equal(calls[0].options.body.headers['Auto-Submitted'], 'auto-generated');
assert.equal(calls[0].options.body.headers['Content-Language'], 'tr');
assert.ok(Array.isArray(calls[0].options.body.tags) && calls[0].options.body.tags[0].value === 'account_verification');
calls = [];
await mailer.sendEmailChangeCode('new-recipient@example.com', '987654', {
  ...env, AFILLI_AUTH_EMAIL_PROVIDER: 'resend', AFILLI_AUTH_EMAIL_FROM: 'sender@example.com',
});
assert.equal(calls[0].options.body.subject, 'Afilli e-posta değişikliği kodu');
assert.match(calls[0].options.body.text, /eski e-posta adresin doğrulama tamamlanana kadar hesabında kalır/i);
console.log('PASS authentication mail: config, Gmail identity, UTF-8 MIME, password and verification messages, validation, quotas, no retries, receipts and Resend compatibility. No real email sent.');

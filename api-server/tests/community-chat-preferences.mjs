import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

const base = process.env.AFILLI_API_BASE_URL?.replace(/\/+$/, '')
  ?? (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}/api` : null);
if (process.env.NODE_ENV === 'production' || !base) {
  throw new Error('Synthetic development sessions only');
}

const tag = randomUUID().replaceAll('-', '');
const users = [`af_cht_pref_${tag}_a`, `af_cht_pref_${tag}_b`, `af_cht_pref_${tag}_staff`];
const emails = [`cht-pref-a-${tag}@example.com`, `cht-pref-b-${tag}@example.com`, `cht-pref-staff-${tag}@example.com`];
const password = `Synthetic-${randomUUID()}`;
const colors = ['blue', 'purple', 'ice_blue', 'orange', 'burgundy'];
let checks = 0;
let guestUserId = null;
const preference = (roomColor, staffTextColor = null, staffBubbleColor = null, canCustomizeStaffStyle = false) => ({
  roomColor, staffTextColor, staffBubbleColor, canCustomizeStaffStyle,
});

async function api(path, token = null, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await response.clone().text();
  assert.equal(response.status, expected, `${method} ${path}: ${body}`);
  checks++;
  return expected === 204 ? null : JSON.parse(body);
}

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [
      users[index], `Room Color Test ${index + 1} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(
      'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role) VALUES($1,$2,$3,true,$4)',
      [users[index], emails[index], passwordHash, index === 2 ? 'vip' : 'user'],
    );
  }

  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  const [firstUser, secondUser, staffUser] = sessions.map(session => session.token);
  await api('/community-chat/preferences', null, 'GET', undefined, 401);

  const roomId = '00000000-0000-0000-0000-000000000000';
  assert.equal((await api(`/community-chat/state?roomId=${roomId}`, firstUser)).roomId, roomId);
  assert.ok((await api(`/community-chat/rooms`, firstUser)).rooms.some(room => room.id === roomId));
  assert.ok(Array.isArray((await api(`/community-chat/online?roomId=${roomId}`, firstUser)).items));
  assert.ok(Array.isArray((await api(`/community-chat/messages?roomId=${roomId}`, firstUser)).items));
  const writerRoomAvailable = await pool.query(`SELECT 1 FROM community_chat_rooms WHERE id=$1
    AND closed_at IS NULL AND archived_at IS NULL AND (expires_at IS NULL OR expires_at>now())`,
  ['1a000000-0000-4000-8000-000000000001']);
  if (writerRoomAvailable.rowCount) {
    const guest = await api('/community-chat/guest-session', null, 'POST', {}, 201);
    guestUserId = guest.userId;
    const abortStream = new AbortController();
    const streamResponse = await fetch(`${base}/community-chat-events`, {
      headers: { 'X-Afilli-Client': 'native', 'X-Afilli-Chat-Guest': guest.token },
      signal: abortStream.signal,
    });
    assert.equal(streamResponse.status, 200, 'a valid in-app guest session should open the community event stream');
    const streamReader = streamResponse.body.getReader();
    const firstEvent = await streamReader.read();
    assert.match(new TextDecoder().decode(firstEvent.value), /"kind":"ready"/);
    abortStream.abort();
    await streamReader.cancel().catch(() => {});
    checks++;
  }

  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null));
  assert.deepEqual(await api('/community-chat/preferences', secondUser), preference(null));
  assert.deepEqual(await api('/community-chat/preferences', staffUser), preference(null, null, null, true));

  for (const roomColor of colors) {
    const saved = await api('/community-chat/preferences', firstUser, 'PUT', { roomColor });
    assert.deepEqual(saved, preference(roomColor));
    assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(roomColor));
  }
  const firstUserSecondDevice = (await api('/auth/login', null, 'POST', { email: emails[0], password })).token;
  assert.deepEqual(await api('/community-chat/preferences', firstUserSecondDevice), preference('burgundy'),
    'A second session for the same account must load its saved personal color.');

  const forgedOwnerAttempt = await api('/community-chat/preferences', firstUser, 'PUT', {
    roomColor: 'orange',
    userId: users[1],
  });
  assert.deepEqual(forgedOwnerAttempt, preference('orange'));
  assert.deepEqual(await api('/community-chat/preferences', secondUser), preference(null),
    'A client-supplied user ID must not change another account preference.');

  await api('/community-chat/preferences', firstUser, 'PUT', { staffTextColor: 'black', staffBubbleColor: 'gold' }, 403);
  await api('/community-chat/preferences', firstUser, 'PUT', {
    roomColor: 'blue', staffTextColor: 'black', staffBubbleColor: 'gold', role: 'superadmin',
  }, 403);
  const staffSaved = await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: 'black', staffBubbleColor: 'gold',
  });
  assert.deepEqual(staffSaved, preference(null, 'black', 'gold', true));
  await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: 'white', staffBubbleColor: 'gold',
  }, 400);
  assert.deepEqual(await api('/community-chat/preferences', staffUser), preference(null, 'black', 'gold', true));
  assert.deepEqual(await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: null, staffBubbleColor: null,
  }), preference(null, null, null, true));

  await api('/community-chat/preferences', firstUser, 'PUT', { roomColor: 'green' }, 400);
  await api('/community-chat/preferences', firstUser, 'PUT', { roomColor: '#ffffff' }, 400);
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference('orange'),
    'Invalid color values must leave the saved preference unchanged.');
  assert.deepEqual(await api('/community-chat/preferences', firstUser, 'PUT', { roomColor: null }), preference(null),
    'Resetting the personal room color must clear the saved preference.');
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null),
    'A fresh preference read must return the shared default after reset.');
  assert.deepEqual(await api('/community-chat/preferences', firstUserSecondDevice), preference(null),
    'A second device session must observe the account-wide reset.');
  assert.deepEqual(await api('/community-chat/preferences', secondUser), preference(null),
    'Resetting one account must not affect another account.');

  console.log(`PASS ${checks} community-chat preference API checks: palette, account isolation, role enforcement, WCAG contrast, preference resets and invalid input rejection.`);
} finally {
  const cleanupErrors = [];
  try {
    if (guestUserId) await pool.query('DELETE FROM community_chat_guest_sessions WHERE user_id=$1', [guestUserId]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    if (guestUserId) await pool.query('DELETE FROM community_users WHERE id=$1', [guestUserId]);
  } catch (error) {
    cleanupErrors.push(error);
  } finally {
    await pool.end();
  }
  assert.equal(cleanupErrors.length, 0,
    `Synthetic preference cleanup failed: ${cleanupErrors.map(error => String(error)).join('; ')}`);
}

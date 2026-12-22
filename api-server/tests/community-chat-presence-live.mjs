import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic community-chat presence tests run only against the Replit development app.');
}

const roomId = '00000000-0000-0000-0000-000000000000';
const tag = randomUUID().replaceAll('-', '');
const users = ['first', 'second', 'third'].map(name => `af_presence_${tag}_${name}`);
const emails = ['first', 'second', 'third'].map(name => `presence-${name}-${tag}@example.com`);
const password = `Synthetic-${randomUUID()}`;
const base = process.env.AFFILLI_TEST_API_BASE ?? 'http://127.0.0.1:8080/api';
const streams = [];
let checks = 0;

async function api(path, token, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  assert.equal(response.status, expected, `${method} ${path}: ${await response.clone().text()}`);
  checks++;
  return expected === 204 ? null : response.json();
}

async function until(predicate, timeout = 8000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Timed out waiting for a community-chat presence event.');
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

async function openStream(token) {
  const controller = new AbortController();
  const events = [];
  const headerTimeout = setTimeout(() => controller.abort(), 8000);
  let response;
  try {
    response = await fetch(`${base}/community-chat-events?roomId=${roomId}`, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}` },
    });
  } finally {
    clearTimeout(headerTimeout);
  }
  assert.equal(response.status, 200, 'Synthetic room SSE should open successfully.');
  console.log('Connected to a synthetic room stream.');
  let reader;
  const task = (async () => {
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          const separator = /\r?\n\r?\n/.exec(buffer.slice(boundary));
          buffer = buffer.slice(boundary + (separator?.[0].length ?? 2));
          const line = frame.split(/\r?\n/).find(item => item.startsWith('data:'));
          if (line) events.push(JSON.parse(line.slice(5).trim()));
          boundary = buffer.search(/\r?\n\r?\n/);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      reader.releaseLock();
    }
  })();
  const stream = {
    events,
    get connectionId() { return events.find(event => event.kind === 'ready')?.connectionId ?? null; },
    close: async () => {
      controller.abort();
      await reader?.cancel().catch(() => undefined);
      await Promise.race([task, new Promise(resolve => setTimeout(resolve, 1500))]);
    },
  };
  streams.push(stream);
  await until(() => stream.connectionId);
  return stream;
}

async function online(token) {
  return api(`/community-chat/online?roomId=${roomId}`, token);
}

async function setTyping(token, connectionId, typing) {
  return api('/community-chat/typing', token, 'PUT', { roomId, connectionId, typing }, 204);
}

async function sendMessage(token, body) {
  return api('/community-chat/messages', token, 'POST', {
    roomId, clientId: randomUUID(), body,
  }, 201);
}

const countPresence = (stream, kind, userId) =>
  stream.events.filter(event => event.kind === kind && event.userId === userId).length;

async function closeAll() {
  await Promise.allSettled(streams.map(stream => stream.close()));
}

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname,online_visible,presence_active,last_seen) VALUES($1,$2,true,true,now())', [
      users[index], `Presence Test ${index + 1} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(
      'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role) VALUES($1,$2,$3,true,$4)',
      [users[index], emails[index], passwordHash, 'user'],
    );
    await pool.query(`INSERT INTO community_chat_memberships(user_id,tier,plan_name,source,features,starts_at,expires_at)
      VALUES($1,'vip','Synthetic presence test','admin','[]'::jsonb,now()-interval '1 minute',now()+interval '1 hour')`,
    [users[index]]);
  }

  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  const [firstToken, secondToken, thirdToken] = sessions.map(session => session.token);
  const third = await openStream(thirdToken);
  const second = await openStream(secondToken);
  await until(() => third.events.some(event => event.kind === 'member_joined' && event.userId === users[1]));
  const firstDevice = await openStream(firstToken);
  await until(() => second.events.some(event => event.kind === 'member_joined' && event.userId === users[0]));
  const firstJoinCount = () => countPresence(second, 'member_joined', users[0]);
  assert.equal(firstJoinCount(), 1, 'The first connection should produce one visible join.');
  assert.equal(countPresence(third, 'member_joined', users[0]), 1, 'Both other participants should see the same single join.');
  assert.equal(countPresence(third, 'member_joined', users[1]), 1, 'The first participant should see the second participant join once.');
  checks += 3;

  const secondDevice = await openStream(firstToken);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(firstJoinCount(), 1, 'A second device must not duplicate the account join.');
  checks++;
  await firstDevice.close();
  await new Promise(resolve => setTimeout(resolve, 3300));
  assert.equal(countPresence(second, 'member_left', users[0]), 0,
    'Closing one device must not emit leave while another device stays connected.');
  checks++;

  const refreshedDevice = await openStream(firstToken);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(firstJoinCount(), 1, 'A refresh during the grace window must not duplicate join.');
  checks++;
  const finalDisconnectAt = Date.now();
  await secondDevice.close();
  await refreshedDevice.close();
  await until(() => second.events.some(event => event.kind === 'member_left' && event.userId === users[0]));
  assert.ok(Date.now() - finalDisconnectAt >= 2800, 'The final disconnect must wait for the three-second reconnect grace.');
  checks++;
  assert.equal(countPresence(second, 'member_left', users[0]), 1, 'The second participant should receive exactly one leave.');
  assert.equal(countPresence(third, 'member_left', users[0]), 1, 'The third participant should receive exactly one leave.');
  checks += 2;

  const firstTypingDevice = await openStream(firstToken);
  const secondTypingDevice = await openStream(firstToken);
  await setTyping(firstToken, firstTypingDevice.connectionId, true);
  await setTyping(firstToken, secondTypingDevice.connectionId, true);
  await setTyping(secondToken, second.connectionId, true);
  await setTyping(thirdToken, third.connectionId, true);
  assert.equal((await online(secondToken)).typingUser?.id, users[0], 'The earliest active typist should be shown first.');
  checks++;
  await setTyping(firstToken, firstTypingDevice.connectionId, false);
  assert.equal((await online(secondToken)).typingUser?.id, users[0], 'Stopping one device must preserve typing on another device.');
  checks++;
  await setTyping(firstToken, secondTypingDevice.connectionId, false);
  assert.equal((await online(secondToken)).typingUser?.id, users[1], 'The next active typist should replace the first immediately.');
  checks++;
  await setTyping(secondToken, second.connectionId, false);
  assert.equal((await online(thirdToken)).typingUser?.id, users[2], 'The third participant should become visible after the second stops.');
  checks++;
  await setTyping(thirdToken, third.connectionId, false);
  assert.equal((await online(thirdToken)).typingUser, null, 'No typist should remain after all active writers stop.');
  checks++;

  await setTyping(firstToken, firstTypingDevice.connectionId, true);
  await setTyping(secondToken, second.connectionId, true);
  await setTyping(firstToken, firstTypingDevice.connectionId, false);
  const sentBody = `Presence message ${tag}`;
  const sentMessage = await sendMessage(firstToken, sentBody);
  assert.equal(sentMessage.body, sentBody, 'A normal message remains persisted.');
  assert.equal((await online(thirdToken)).typingUser?.id, users[1], 'Sending a message clears the sender and promotes the next typist.');
  checks += 2;
  await setTyping(secondToken, second.connectionId, false);
  const persistedPage = await api(`/community-chat/messages?roomId=${roomId}`, thirdToken);
  assert.ok(persistedPage.items.some(message => message.id === sentMessage.id && message.body === sentBody),
    'The presence flow must not change normal room-message history.');
  checks++;

  await setTyping(firstToken, firstTypingDevice.connectionId, true);
  await new Promise(resolve => setTimeout(resolve, 4200));
  assert.equal((await online(secondToken)).typingUser, null, 'An idle typing lease should expire automatically.');
  checks++;

  console.log(`Community chat presence live test passed (${checks} assertions).`);
} finally {
  await closeAll();
  await new Promise(resolve => setTimeout(resolve, 3200));
  await pool.query('DELETE FROM chat_room_presence WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM community_chat_memberships WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  await pool.end();
}

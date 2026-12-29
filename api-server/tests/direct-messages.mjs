import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) throw new Error('Synthetic development sessions only');
const tag = randomUUID().replaceAll('-', ''), base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const users = ['a', 'b', 'c'].map(x => `af_dm_${tag}_${x}`), password = `Synthetic ${randomUUID()}`;
const testBulletinId = randomUUID();
const streams = [];
let checks = 0;
async function api(path, token = null, method = 'GET', data, expected = 200, headers = {}) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
    ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: data === undefined ? undefined : JSON.stringify(data) });
  assert.equal(res.status, expected, `${method} ${path}: ${await res.clone().text()}`); checks++;
  return expected === 204 ? null : res.json();
}
async function stream(token) {
  const control = new AbortController(), events = [];
  const res = await fetch(base + '/message-events', { signal: control.signal, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const task = (async () => {
    const reader = res.body.getReader(), decoder = new TextDecoder(); let text = '';
    try {
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        text += decoder.decode(value, { stream: true });
        let end;
        while ((end = text.indexOf('\n\n')) >= 0) {
          const frame = text.slice(0, end); text = text.slice(end + 2);
          for (const line of frame.split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
        }
      }
    } catch (e) { if (!control.signal.aborted) throw e; }
  })();
  const result = { events, close: async () => { control.abort(); await task; } };
  streams.push(result);
  await until(() => events.some(e => e.kind === 'ready'));
  return result;
}
async function until(fn) {
  const end = Date.now() + 7000;
  while (!fn()) { if (Date.now() > end) throw new Error('Server event did not arrive through the preview proxy'); await new Promise(r => setTimeout(r, 25)); }
}
function reactionState(message) {
  return Object.fromEntries(message.reactions.map(reaction => [reaction.emoji, {
    count: reaction.count, selected: reaction.selected,
  }]));
}
async function blockedPeers(token) {
  return (await api('/direct-message-blocks', token)).map(block => block.peerId);
}
try {
  const hash = await hashPassword(password);
  for (const [i, id] of users.entries()) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `MesajDenetim${i}-${tag}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role)
      VALUES($1,$2,$3,true,$4)`, [id, `dm-${i}-${tag}@example.com`, hash, i === 1 ? 'admin' : 'user']);
  }
  const sessions = [];
  for (let i = 0; i < 3; i++) sessions.push(await api('/auth/login', null, 'POST', { email: `dm-${i}-${tag}@example.com`, password }));
  const [a, b, c] = sessions.map(s => s.token);
  await api('/direct-message-blocks', null, 'GET', undefined, 401);
  const thread = (await api('/conversations', a, 'POST', { peerId: users[1] })).id;
  await api(`/conversations/${thread}/push-mute`, a, 'PUT', { muted: true });
  assert.equal((await api('/conversations', a)).find(item => item.id === thread)?.pushMuted, true);
  assert.equal((await api('/conversations', b)).find(item => item.id === thread)?.pushMuted, false,
    'conversation push mute belongs only to the user who selected it');
  await api(`/conversations/${thread}/push-mute`, a, 'PUT', { muted: false });
  assert.equal((await api('/conversations', a)).find(item => item.id === thread)?.pushMuted, false);
  await api(`/direct-message-blocks/${users[0]}`, a, 'PUT', { blocked: true }, 400);
  const blockedPeer = await api(`/direct-message-blocks/${users[2]}`, a, 'PUT', { blocked: true });
  assert.deepEqual(blockedPeer, { peerId: users[2], blockedByMe: true, blockedMe: false }); checks++;
  assert.deepEqual(await blockedPeers(a), [users[2]]);
  assert.deepEqual(await blockedPeers(b), []);
  await api('/conversations', a, 'POST', { peerId: users[2] }, 403);
  const otherSideBlock = await api(`/direct-message-blocks/${users[0]}`, c, 'PUT', { blocked: true });
  assert.deepEqual(otherSideBlock, { peerId: users[0], blockedByMe: true, blockedMe: true }); checks++;
  assert.deepEqual(await blockedPeers(a), [users[2]]);
  assert.deepEqual(await blockedPeers(c), [users[0]]);
  await api('/conversations', a, 'POST', { peerId: users[2] }, 403);
  await api(`/direct-message-blocks/${users[2]}`, a, 'PUT', { blocked: false });
  assert.deepEqual(await blockedPeers(a), []);
  assert.deepEqual(await blockedPeers(c), [users[0]]);
  await api('/conversations', a, 'POST', { peerId: users[2] }, 403);
  await api(`/direct-message-blocks/${users[0]}`, c, 'PUT', { blocked: false });
  assert.deepEqual(await blockedPeers(a), []);
  assert.deepEqual(await blockedPeers(c), []);
  const other = (await api('/conversations', a, 'POST', { peerId: users[2] })).id;
  const [sa, sb, sc] = await Promise.all([stream(a), stream(b), stream(c)]);
  await api('/message-events', null, 'GET', undefined, 401);
  await api('/message-events', a, 'GET', undefined, 401, { 'X-Afilli-Actor': users[1] });
  const input = { clientId: randomUUID(), body: 'Kalıcı özel ilk mesaj' };
  const [first, duplicate] = await Promise.all([api(`/conversations/${thread}/messages`, a, 'POST', input, 201), api(`/conversations/${thread}/messages`, a, 'POST', input, 201)]);
  assert.equal(first.id, duplicate.id); assert.equal(first.clientId, input.clientId); assert.match(first.sequence, /^[1-9]\d*$/);
  assert.deepEqual(first.reactions, []); checks++;
  await Promise.all([until(() => sa.events.some(e => e.threadId === thread && e.kind === 'message')),
    until(() => sb.events.some(e => e.threadId === thread && e.kind === 'message'))]);
  assert.equal(sc.events.filter(e => e.threadId === thread).length, 0);
  assert.ok(!JSON.stringify(sb.events).includes(input.body)); // hints contain no private content
  const messageInbox = await api('/book-notifications', b);
  assert.equal(messageInbox.unreadCount, 1);
  assert.equal(messageInbox.items.find(item => item.kind === 'message')?.threadId, thread);
  assert.equal((await api('/conversations', b)).find(t => t.id === thread).unreadCount, 1);
  const historyBeforeBlockChanges = (await api(`/conversations/${thread}/messages`, a)).items.map(message => message.id);
  await api(`/profiles/${users[1]}/follow`, a, 'PUT', { following: true });
  assert.equal((await api(`/profiles/${users[1]}/connections?kind=followers`, b)).items[0].id, users[0]);
  const blockStreamOffsets = { a: sa.events.length, b: sb.events.length };
  await api(`/direct-message-blocks/${users[1]}`, a, 'PUT', { blocked: true });
  await api(`/direct-message-blocks/${users[0]}`, b, 'PUT', { blocked: true });
  await Promise.all([
    until(() => sa.events.slice(blockStreamOffsets.a).some(e => e.threadId === thread && e.kind === 'sync')),
    until(() => sb.events.slice(blockStreamOffsets.b).some(e => e.threadId === thread && e.kind === 'sync')),
  ]);
  assert.deepEqual(await blockedPeers(a), [users[1]]);
  assert.deepEqual(await blockedPeers(b), [users[0]]);
  assert.deepEqual(await blockedPeers(c), []);
  await api(`/conversations/${thread}`, a, 'GET', undefined, 403);
  await api(`/conversations/${thread}/messages`, a, 'GET', undefined, 403);
  await api(`/conversations/${thread}/sync?after=0`, b, 'GET', undefined, 403);
  await api(`/profiles/${users[1]}`, a, 'GET', undefined, 404);
  await api(`/profiles/${users[1]}/connections?kind=followers`, a, 'GET', undefined, 404);
  await api(`/profiles/${users[1]}/follow`, a, 'PUT', { following: false }, 403);
  assert.equal((await api(`/profiles?search=${encodeURIComponent(`MesajDenetim1-${tag}`)}`, a)).items.some(item => item.id === users[1]), false);
  const notificationsWhileBlocked = await api('/book-notifications', b);
  assert.equal(notificationsWhileBlocked.items.some(item => item.actor?.id === users[0]
    && (item.kind === 'message' || item.kind === 'follow')), false);
  await api(`/direct-message-blocks/${users[1]}`, a, 'PUT', { blocked: false });
  assert.deepEqual(await blockedPeers(a), []);
  assert.deepEqual(await blockedPeers(b), [users[0]]);
  await api(`/conversations/${thread}/messages`, a, 'POST', { clientId: randomUUID(), body: 'Reverse block stays active' }, 403);
  await api(`/conversations/${thread}/messages`, a, 'GET', undefined, 403);
  assert.equal((await api('/conversations', b)).some(t => t.id === thread), false);
  await api(`/direct-message-blocks/${users[0]}`, b, 'PUT', { blocked: false });
  assert.deepEqual(await blockedPeers(a), []);
  assert.deepEqual(await blockedPeers(b), []);
  assert.deepEqual((await api(`/conversations/${thread}/messages`, a)).items.map(message => message.id), historyBeforeBlockChanges);
  assert.equal((await api(`/profiles/${users[1]}`, a)).following, true);
  assert.equal((await api(`/profiles/${users[1]}/connections?kind=followers`, b)).items.some(item => item.id === users[0]), true);
  const notificationsAfterUnblock = await api('/book-notifications', b);
  assert.equal(notificationsAfterUnblock.items.some(item => item.actor?.id === users[0] && item.kind === 'message'), true);
  assert.equal(notificationsAfterUnblock.items.some(item => item.actor?.id === users[0] && item.kind === 'follow'), true);
  assert.deepEqual((await api(`/conversations/${thread}/messages`, a)).items.map(message => message.id), historyBeforeBlockChanges);
  assert.equal((await api('/conversations', b)).find(t => t.id === thread).unreadCount, 1);
  checks += 19;
  await api(`/conversations/${thread}/messages/${first.id}/reaction`, c, 'PUT', { emoji: '❤️' }, 404);
  const initialChangeSequence = first.changeSequence;
  const firstReaction = await api(`/conversations/${thread}/messages/${first.id}/reaction`, b, 'PUT', { emoji: '❤️' });
  assert.deepEqual(firstReaction.reactions, [{ emoji: '❤️', count: 1, selected: true }]);
  assert.ok(BigInt(firstReaction.changeSequence) > BigInt(initialChangeSequence));
  await sb.close();
  const secondReaction = await api(`/conversations/${thread}/messages/${first.id}/reaction`, a, 'PUT', { emoji: '❤️' });
  assert.deepEqual(secondReaction.reactions, [{ emoji: '❤️', count: 2, selected: true }]);
  const liveAfterAdd = await stream(b);
  const recoveredAdd = (await api(`/conversations/${thread}/changes?after=${firstReaction.changeSequence}`, b))
    .items.find(item => item.id === first.id);
  assert.deepEqual(recoveredAdd.reactions, [{ emoji: '❤️', count: 2, selected: true }]);
  assert.equal(recoveredAdd.changeSequence, secondReaction.changeSequence);
  await liveAfterAdd.close();
  const removedWhileOffline = await api(`/conversations/${thread}/messages/${first.id}/reaction`, a, 'PUT', { emoji: null });
  assert.deepEqual(removedWhileOffline.reactions, [{ emoji: '❤️', count: 1, selected: false }]);
  const liveAfterRemove = await stream(b);
  const recoveredRemove = (await api(`/conversations/${thread}/changes?after=${recoveredAdd.changeSequence}`, b))
    .items.find(item => item.id === first.id);
  assert.deepEqual(recoveredRemove.reactions, [{ emoji: '❤️', count: 1, selected: true }]);
  assert.equal(recoveredRemove.changeSequence, removedWhileOffline.changeSequence);
  const repeatedReaction = await api(`/conversations/${thread}/messages/${first.id}/reaction`, b, 'PUT', { emoji: '❤️' });
  assert.equal(repeatedReaction.changeSequence, removedWhileOffline.changeSequence);
  const changedReaction = await api(`/conversations/${thread}/messages/${first.id}/reaction`, b, 'PUT', { emoji: '👏' });
  const changedByEmoji = Object.fromEntries(changedReaction.reactions.map(item => [item.emoji, { count: item.count, selected: item.selected }]));
  assert.deepEqual(changedByEmoji, { '👏': { count: 1, selected: true } });
  const removedReaction = await api(`/conversations/${thread}/messages/${first.id}/reaction`, b, 'PUT', { emoji: null });
  assert.deepEqual(removedReaction.reactions, []);
  const latestForA = (await api(`/conversations/${thread}/messages`, a)).items.find(item => item.id === first.id);
  assert.deepEqual(latestForA.reactions, []);
  const reactionChanges = await api(`/conversations/${thread}/changes?after=${initialChangeSequence}`, b);
  assert.deepEqual(reactionChanges.items.find(item => item.id === first.id).reactions, []);
  await Promise.all([until(() => sa.events.some(e => e.threadId === thread && e.kind === 'sync')),
    until(() => liveAfterRemove.events.some(e => e.threadId === thread && e.kind === 'sync'))]);
  await api(`/conversations/${thread}/messages`, a, 'POST', { ...input, body: 'Changed payload' }, 409);
  await api(`/conversations/${thread}/sync?after=0`, c, 'GET', undefined, 404);
  await api(`/conversations/${thread}/messages`, c, 'POST', { clientId: randomUUID(), body: 'Unauthorized' }, 404);
  const quoted = await api(`/conversations/${thread}/messages`, b, 'POST', { clientId: randomUUID(), body: 'Alıntılı yanıt', replyToId: first.id }, 201);
  assert.equal(quoted.reply.id, first.id); assert.equal(quoted.reply.body, input.body); assert.equal(quoted.reply.sender.id, users[0]);
  await api(`/conversations/${other}/messages`, a, 'POST', { clientId: randomUUID(), body: 'Cross-thread quote', replyToId: first.id }, 422);
  await api(`/conversations/${thread}/messages`, a, 'POST', { clientId: randomUUID(), body: 'Missing quote', replyToId: randomUUID() }, 422);
  await api(`/conversations/${thread}/typing`, b, 'PUT', { typing: true }, 204);
  await until(() => sa.events.some(e => e.kind === 'typing' && e.threadId === thread));
  // Same sender/clientId in another thread is a different legitimate message.
  await api(`/conversations/${other}/messages`, a, 'POST', input, 201);
  await liveAfterRemove.close();
  await pool.query(`INSERT INTO direct_messages(thread_id,sender_id,client_id,body,created_at)
    SELECT $1,$2,gen_random_uuid(),'Kaçırılan mesaj '||n,now()-interval '1 hour' FROM generate_series(1,155) n`, [thread, users[0]]);
  const liveAgain = await stream(b); assert.ok(liveAgain.events.some(e => e.kind === 'ready'));
  let after = first.sequence, recovered = [];
  while (true) {
    const page = await api(`/conversations/${thread}/sync?after=${after}`, b);
    recovered.push(...page.items); after = page.nextAfter;
    if (!page.hasMore) break;
  }
  assert.equal(recovered.length, 156); assert.equal(new Set(recovered.map(m => m.id)).size, 156);
  for (let i = 1; i < recovered.length; i++) assert.ok(BigInt(recovered[i].sequence) > BigInt(recovered[i - 1].sequence));
  await api(`/conversations/${thread}/sync?after=9223372036854775808`, b, 'GET', undefined, 400);
  await api(`/conversations/${thread}/sync?after=-1`, b, 'GET', undefined, 400);
  let cursor = null, all = [];
  do {
    const page = await api(`/conversations/${thread}/messages${cursor ? '?cursor=' + encodeURIComponent(cursor) : ''}`, b);
    all.push(...page.items); cursor = page.nextCursor;
  } while (cursor);
  assert.equal(all.length, 157); assert.equal(new Set(all.map(m => m.id)).size, 157);
  await api(`/conversations/${thread}/read`, b, 'PUT', { throughSequence: first.sequence }, 204);
  assert.equal((await api('/conversations', b)).find(t => t.id === thread).unreadCount, 155);
  await until(() => sa.events.some(e => e.kind === 'read' && e.threadId === thread));
  await api(`/conversations/${thread}/read`, c, 'PUT', {}, 404);
  await api(`/conversations/${thread}/read`, b, 'PUT', { throughSequence: after }, 204);
  assert.equal((await api('/conversations', b)).find(t => t.id === thread).unreadCount, 0);
  assert.equal((await api('/book-notifications', b)).items.find(item => item.kind === 'message')?.read, true);
  // A deleted quote keeps only an unavailable marker, not a copy of deleted text.
  const concurrentTarget = await api(`/conversations/${thread}/messages`, a, 'POST', {
    clientId: randomUUID(), body: 'Concurrent reaction target',
  }, 201);
  await Promise.all([
    api(`/conversations/${thread}/messages/${concurrentTarget.id}/reaction`, a, 'PUT', { emoji: '❤️' }),
    api(`/conversations/${thread}/messages/${concurrentTarget.id}/reaction`, b, 'PUT', { emoji: '😂' }),
  ]);
  const [addedViewA, addedViewB] = await Promise.all([
    api(`/conversations/${thread}/messages`, a),
    api(`/conversations/${thread}/messages`, b),
  ]);
  const addedA = addedViewA.items.find(item => item.id === concurrentTarget.id);
  const addedB = addedViewB.items.find(item => item.id === concurrentTarget.id);
  assert.deepEqual(reactionState(addedA), {
    '❤️': { count: 1, selected: true }, '😂': { count: 1, selected: false },
  });
  assert.deepEqual(reactionState(addedB), {
    '❤️': { count: 1, selected: false }, '😂': { count: 1, selected: true },
  });
  checks += 2;
  const addedRows = await pool.query('SELECT user_id,emoji FROM direct_message_reactions WHERE message_id=$1 ORDER BY user_id', [concurrentTarget.id]);
  assert.deepEqual(addedRows.rows.map(row => [row.user_id, row.emoji]), [[users[0], '❤️'], [users[1], '😂']]);
  checks++;

  await Promise.all([
    api(`/conversations/${thread}/messages/${concurrentTarget.id}/reaction`, a, 'PUT', { emoji: '👏' }),
    api(`/conversations/${thread}/messages/${concurrentTarget.id}/reaction`, b, 'PUT', { emoji: '😍' }),
  ]);
  const [changedViewA, changedViewB] = await Promise.all([
    api(`/conversations/${thread}/messages`, a),
    api(`/conversations/${thread}/messages`, b),
  ]);
  const changedA = changedViewA.items.find(item => item.id === concurrentTarget.id);
  const changedB = changedViewB.items.find(item => item.id === concurrentTarget.id);
  assert.deepEqual(reactionState(changedA), {
    '👏': { count: 1, selected: true }, '😍': { count: 1, selected: false },
  });
  assert.deepEqual(reactionState(changedB), {
    '👏': { count: 1, selected: false }, '😍': { count: 1, selected: true },
  });
  assert.equal(changedA.changeSequence, changedB.changeSequence);
  checks += 3;
  const changedRows = await pool.query('SELECT user_id,emoji FROM direct_message_reactions WHERE message_id=$1 ORDER BY user_id', [concurrentTarget.id]);
  assert.deepEqual(changedRows.rows.map(row => [row.user_id, row.emoji]), [[users[0], '👏'], [users[1], '😍']]);
  checks++;
  const switchedA = (await api(`/conversations/${thread}/messages`, a)).items.find(item => item.id === concurrentTarget.id);
  const switchedB = (await api(`/conversations/${thread}/messages`, b)).items.find(item => item.id === concurrentTarget.id);
  const switchedBackA = (await api(`/conversations/${thread}/messages`, a)).items.find(item => item.id === concurrentTarget.id);
  assert.deepEqual(reactionState(switchedA), {
    '👏': { count: 1, selected: true }, '😍': { count: 1, selected: false },
  });
  assert.deepEqual(reactionState(switchedB), {
    '👏': { count: 1, selected: false }, '😍': { count: 1, selected: true },
  });
  assert.deepEqual(reactionState(switchedBackA), reactionState(switchedA));
  checks += 3;

  await pool.query('DELETE FROM direct_messages WHERE id=$1', [first.id]);
  const qrow = await pool.query('SELECT reply_to_id,has_reply FROM direct_messages WHERE id=$1', [quoted.id]);
  assert.equal(qrow.rows[0].reply_to_id, null); assert.equal(qrow.rows[0].has_reply, true);
  const retriedQuote = await api(`/conversations/${thread}/messages`, b, 'POST', { clientId: quoted.clientId, body: quoted.body, replyToId: first.id }, 201);
  assert.deepEqual(retriedQuote.reply, { id: null, available: false, sender: null, body: null, gif: null, photo: null, sharedVideo: null });
  await api(`/conversations/${thread}/messages`, b, 'POST', { clientId: randomUUID(), body: '' }, 400);
  const badGif = { provider: 'klipy', id: 'synthetic', title: 'No remote request', url: 'https://attacker.example/track.gif',
    width: 100, height: 100, sourceUrl: 'https://klipy.com/gifs/synthetic', attribution: 'Powered by KLIPY', license: null };
  await api(`/conversations/${thread}/messages`, b, 'POST', { clientId: randomUUID(), body: '', gif: badGif }, 400);
  // Serialization only; no provider API/media is fetched from this server test.
  const gif = { ...badGif, id: 'hello-hi-662', title: 'Hello',
    url: 'https://static.klipy.com/ii/935d7ab9d8c6202580a668421940ec81/14/af/y6iepZM7.gif?preserve=delivery',
    sourceUrl: 'https://klipy.com/gifs/hello-hi-662' };
  await api(`/conversations/${thread}/messages`, a, 'POST', { clientId: randomUUID(), body: '', gif }, 403);
  const gifInput = { clientId: randomUUID(), body: '', gif, replyToId: quoted.id };
  const gifSent = await api(`/conversations/${thread}/messages`, b, 'POST', gifInput, 201);
  assert.deepEqual(gifSent.gif, gif); assert.equal(gifSent.reply.id, quoted.id);
  assert.equal((await api(`/conversations/${thread}/messages`, b, 'POST', gifInput, 201)).id, gifSent.id);
  assert.equal((await api(`/conversations/${thread}/messages`, a)).items[0].gif.url, gif.url);
  const blockedConversation = await api(`/conversations/${thread}/block`, b, 'PUT', { blocked: true });
  assert.equal(blockedConversation.blockedByMe, true);
  assert.equal(blockedConversation.blockedMe, false);
  await api(`/conversations/${thread}/messages/${first.id}/reaction`, b, 'PUT', { emoji: '😂' }, 403);
  await api(`/conversations/${thread}`, a, 'GET', undefined, 403);
  await until(() => sa.events.some(e => e.threadId === thread && e.kind === 'sync'));
  await api(`/conversations/${thread}/messages`, a, 'POST', { clientId: randomUUID(), body: 'Blocked message' }, 403);
  await api('/conversations', a, 'POST', { peerId: users[1] }, 403);
  const unblockedConversation = await api(`/conversations/${thread}/block`, b, 'PUT', { blocked: false });
  assert.equal(unblockedConversation.blockedByMe, false);
  assert.equal((await api(`/conversations/${thread}`, a)).blockedMe, false);
  await api(`/conversations/${thread}/messages`, a, 'POST', { clientId: randomUUID(), body: 'Allowed after unblock' }, 201);
  const deletable = await api(`/conversations/${thread}/messages`, a, 'POST', { clientId: randomUUID(), body: 'Delete own message' }, 201);
  const deleteReaction = await api(`/conversations/${thread}/messages/${deletable.id}/reaction`, b, 'PUT', { emoji: '👏' });
  assert.deepEqual(deleteReaction.reactions, [{ emoji: '👏', count: 1, selected: true }]);
  await api(`/conversations/${thread}/messages/${deletable.id}`, b, 'DELETE', undefined, 403);
  const deletionActorStream = await stream(a), deletionPeerStream = await stream(b);
  const peerEventOffset = deletionPeerStream.events.length;
  const tombstone = await api(`/conversations/${thread}/messages/${deletable.id}`, a, 'DELETE');
  assert.equal(tombstone.body, ''); assert.deepEqual(tombstone.reactions, []);
  assert.ok(tombstone.deletedAt);
  assert.ok(BigInt(tombstone.changeSequence) > BigInt(deletable.changeSequence));
  await until(() => deletionActorStream.events.some(e => e.threadId === thread && e.kind === 'sync'));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(deletionPeerStream.events.slice(peerEventOffset).some(e => e.threadId === thread), false,
    'a personal-delete event is sent only to the account that hid the message');
  const otherView = (await api(`/conversations/${thread}/messages`, b)).items.find(item => item.id === deletable.id);
  assert.equal(otherView.body, 'Delete own message');
  assert.deepEqual(otherView.reactions, [{ emoji: '👏', count: 1, selected: true }]);
  const actorView = (await api(`/conversations/${thread}/messages`, a)).items.find(item => item.id === deletable.id);
  assert.equal(actorView.body, '');
  assert.ok(actorView.deletedAt);
  assert.deepEqual(actorView.reactions, []);
  const actorChanges = await api(`/conversations/${thread}/changes?after=${BigInt(tombstone.changeSequence) - 1n}`, a);
  assert.equal(actorChanges.items.find(item => item.id === deletable.id)?.deletedAt, tombstone.deletedAt);
  const peerChanges = await api(`/conversations/${thread}/changes?after=${BigInt(tombstone.changeSequence) - 1n}`, b);
  assert.equal(peerChanges.items.some(item => item.id === deletable.id), false);
  await api(`/conversations/${thread}/messages/${deletable.id}/reaction`, a, 'PUT', { emoji: '❤️' }, 409);
  const storedDeletion = await pool.query(`SELECT m.body,m.deleted_at,d.user_id,
    (SELECT count(*)::int FROM direct_message_reactions r WHERE r.message_id=m.id) AS reactions
    FROM direct_messages m LEFT JOIN direct_message_user_deletions d ON d.message_id=m.id WHERE m.id=$1`, [deletable.id]);
  assert.equal(storedDeletion.rows[0].body, 'Delete own message');
  assert.equal(storedDeletion.rows[0].deleted_at, null);
  assert.equal(storedDeletion.rows[0].user_id, users[0]);
  assert.equal(storedDeletion.rows[0].reactions, 1);
  await deletionActorStream.close();
  await deletionPeerStream.close();
  const peerReactionAfterPersonalDelete = await api(`/conversations/${thread}/messages/${deletable.id}/reaction`, b, 'PUT', { emoji: '😂' });
  assert.equal(peerReactionAfterPersonalDelete.body, 'Delete own message');
  assert.deepEqual(peerReactionAfterPersonalDelete.reactions, [{ emoji: '😂', count: 1, selected: true }]);
  await api(`/conversations/${thread}`, c, 'DELETE', undefined, 404);
  const preservedBeforeHide = await pool.query('SELECT count(*)::int AS count FROM direct_messages WHERE thread_id=$1', [thread]);
  await api(`/conversations/${thread}`, a, 'DELETE', undefined, 204);
  assert.equal((await api('/conversations', a)).some(item => item.id === thread), false);
  assert.equal((await api('/conversations', b)).some(item => item.id === thread), true);
  assert.equal((await api(`/conversations/${thread}/messages`, a)).items.length, 30);
  const preservedAfterHide = await pool.query('SELECT count(*)::int AS count FROM direct_messages WHERE thread_id=$1', [thread]);
  assert.equal(preservedAfterHide.rows[0].count, preservedBeforeHide.rows[0].count);
  await api(`/conversations/${thread}/messages`, b, 'POST', { clientId: randomUUID(), body: 'Visible again after a new message' }, 201);
  assert.equal((await api('/conversations', a)).some(item => item.id === thread), true);
  assert.equal((await api('/conversations', b)).some(item => item.id === thread), true);
  await pool.query(`INSERT INTO bulletins(id,author_id,client_id,body)
    VALUES($1,$2,$3,'Synthetic privacy interaction bulletin')`, [testBulletinId, users[2], randomUUID()]);
  await pool.query('INSERT INTO bulletin_likes(post_id,user_id) VALUES($1,$2),($1,$3)',
    [testBulletinId, users[1], users[2]]);
  await pool.query('INSERT INTO bulletin_comments(post_id,author_id,body) VALUES($1,$2,$3),($1,$4,$5)',
    [testBulletinId, users[1], 'Blocked comment', users[2], 'Visible comment']);
  await pool.query(`INSERT INTO bulletin_reactions(target_type,target_id,user_id,emoji)
    VALUES('post',$1,$2,'❤️'),('post',$1,$3,'👏')`, [testBulletinId, users[1], users[2]]);
  await api(`/direct-message-blocks/${users[1]}`, a, 'PUT', { blocked: true });
  const filteredBulletin = await api(`/bulletins/${testBulletinId}`, a);
  assert.equal(filteredBulletin.likeCount, 1);
  assert.equal(filteredBulletin.commentCount, 1);
  assert.deepEqual((await api(`/bulletins/${testBulletinId}/likes`, a)).map(person => person.id), [users[2]]);
  assert.deepEqual((await api(`/bulletins/${testBulletinId}/comments`, a)).map(comment => comment.body), ['Visible comment']);
  const filteredReactions = await api(`/bulletin-reactions?targetType=post&targetId=${testBulletinId}`, a);
  assert.deepEqual(filteredReactions.map(reaction => [reaction.person.id, reaction.emoji]), [[users[2], '👏']]);
  await api(`/direct-message-blocks/${users[1]}`, a, 'PUT', { blocked: false });
  await api('/auth/logout', b, 'POST', undefined, 204);
  await api(`/conversations/${thread}/messages`, b, 'GET', undefined, 401);
  console.log(`PASS ${checks} private-message API checks, concurrent sends, actual SSE through proxy, reconnect recovery, quote deletion and authorization.`);
} finally {
  await Promise.allSettled(streams.map(s => s.close()));
  await pool.query('DELETE FROM bulletin_reactions WHERE user_id=ANY($1) OR target_id=$2', [users, testBulletinId]);
  await pool.query('DELETE FROM bulletins WHERE id=$1', [testBulletinId]);
  await pool.query('DELETE FROM social_notifications WHERE actor_id=ANY($1) OR recipient_id=ANY($1)', [users]);
  await pool.query('DELETE FROM profile_follows WHERE follower_id=ANY($1) OR followed_id=ANY($1)', [users]);
  await pool.query('DELETE FROM conversations WHERE user_low=ANY($1) OR user_high=ANY($1)', [users]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1)', [users]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1)', [users]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1)', [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1)', [users]);
  await pool.end();
}

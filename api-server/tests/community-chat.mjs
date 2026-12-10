import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { communityChatObject } from '../src/lib/bulletin-storage.ts';
import { sweepCommunityChatMedia } from '../src/lib/community-chat-media.ts';
import { mergeCommunityChatChanges } from '../../lib/community-chat-changes.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development sessions only');
}

const tag = randomUUID().replaceAll('-', '');
const users = ['reader', 'peer', 'admin'].map((name) => `af_cht_${tag}_${name}`);
const emails = ['reader', 'peer', 'admin'].map((name) => `cht-${name}-${tag}@example.com`);
const password = `Synthetic-${randomUUID()}`;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const streams = [];
const uploads = [];
const skippedChecks = [];
let checks = 0;
let originalSettings = null;
let settingsTouched = false;
let adminForCleanup = null;
let privateThreadId = null;
let testBackgroundColor = '#3A5B7C';
let canSafelyMutateSharedRoom = false;

async function api(path, token = null, method = 'GET', data, expected = 200, extraHeaders = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  assert.equal(response.status, expected, `${method} ${path}: ${await response.clone().text()}`);
  checks++;
  return expected === 204 ? null : response.json();
}

async function until(predicate) {
  const deadline = Date.now() + 7000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Community chat SSE event did not arrive through the preview proxy');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function openStream(token, onEvent = () => {}) {
  const controller = new AbortController();
  const events = [];
  const response = await fetch(`${base}/community-chat-events`, {
    signal: controller.signal,
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const task = (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        let end = text.indexOf('\n\n');
        while (end >= 0) {
          const frame = text.slice(0, end);
          text = text.slice(end + 2);
          for (const line of frame.split('\n')) {
            if (line.startsWith('data: ')) {
              const event = JSON.parse(line.slice(6));
              events.push(event);
              onEvent(event);
            }
          }
          end = text.indexOf('\n\n');
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  })();
  const stream = { events, close: async () => { controller.abort(); await task; } };
  streams.push(stream);
  await until(() => events.some((event) => event.kind === 'ready'));
  return stream;
}

async function openLiveReader(token) {
  const initialPage = await api('/community-chat/messages', token);
  let currentPage = initialPage;
  const visibleMessages = new Map(initialPage.items.map((item) => [item.id, item]));
  const olderMessages = new Map();
  let historyCursor = null;
  let historyExhausted = false;
  let fullPageFetches = 1;
  let olderPageFetches = 0;
  let cursor = initialPage.changeCursor;
  let syncError = null;
  let syncTail = Promise.resolve();
  let stream = null;
  let cursorAtReady = null;
  const syncChanges = () => {
    syncTail = syncTail.then(async () => {
      let after = cursor;
      let hasMore = true;
      const changes = [];
      for (let batch = 0; batch < 10 && hasMore; batch++) {
        const result = await api(`/community-chat/changes?after=${encodeURIComponent(after)}`, token);
        changes.push(...result.items);
        after = result.nextAfter;
        hasMore = result.hasMore;
      }
      cursor = after;
      const updated = mergeCommunityChatChanges(
        currentPage.items,
        [...olderMessages.values()],
        changes,
        currentPage.nextCursor,
      );
      currentPage = { ...currentPage, items: updated.items, nextCursor: updated.nextCursor, changeCursor: after };
      visibleMessages.clear();
      for (const item of updated.items) visibleMessages.set(item.id, item);
      olderMessages.clear();
      for (const item of updated.olderRows) olderMessages.set(item.id, item);
    }).catch((error) => { syncError = error; });
    return syncTail;
  };
  const handleEvent = (event) => {
    if (event.kind === 'ready') cursorAtReady = cursor;
    if (event.kind === 'ready' || event.kind === 'sync') void syncChanges();
  };
  const reconnect = async () => {
    stream = await openStream(token, handleEvent);
    await syncTail;
    assert.equal(syncError, null, 'Synthetic open reader could not sync after connecting its event stream');
    return stream;
  };
  stream = await reconnect();
  await syncTail;
  assert.equal(syncError, null, 'Synthetic open reader could not sync its initial change cursor');
  return {
    disconnect: async () => { await stream.close(); },
    reconnect,
    get cursor() { return cursor; },
    get cursorAtReady() { return cursorAtReady; },
    get nextCursor() { return currentPage.nextCursor; },
    get historyCursor() { return historyCursor; },
    visibleMessages,
    olderMessages,
    get fullPageFetches() { return fullPageFetches; },
    get olderPageFetches() { return olderPageFetches; },
    loadOlder: async () => {
      if (historyExhausted) return null;
      const cursorToLoad = historyCursor ?? currentPage.nextCursor;
      if (!cursorToLoad) return null;
      const result = await api(`/community-chat/messages?cursor=${encodeURIComponent(cursorToLoad)}`, token);
      olderPageFetches++;
      for (const item of result.items) olderMessages.set(item.id, item);
      historyCursor = result.nextCursor;
      historyExhausted = !result.nextCursor;
      return result;
    },
    refetchLatest: async () => {
      fullPageFetches++;
      currentPage = await api('/community-chat/messages', token);
      visibleMessages.clear();
      for (const item of currentPage.items) visibleMessages.set(item.id, item);
      return currentPage;
    },
    waitForVisible: async (predicate) => {
      await until(() => {
        if (syncError) throw syncError;
        return predicate([...visibleMessages.values()]);
      });
      await syncTail;
      assert.equal(syncError, null, 'Synthetic open reader failed to apply a live chat change');
    },
    waitForOlderVisible: async (predicate) => {
      await until(() => {
        if (syncError) throw syncError;
        return predicate([...olderMessages.values()]);
      });
      await syncTail;
      assert.equal(syncError, null, 'Synthetic open reader failed to apply a loaded-history change');
    },
  };
}

function makeWav(seconds) {
  const sampleRate = 8000, channels = 1, bitsPerSample = 16;
  const dataSize = sampleRate * seconds * channels * (bitsPerSample / 8);
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + dataSize, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22); bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28);
  bytes.writeUInt16LE(channels * (bitsPerSample / 8), 32); bytes.writeUInt16LE(bitsPerSample, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(dataSize, 40);
  return bytes;
}

async function upload(token, kind, contentType, bytes, expectedComplete = 200) {
  const request = { clientId: randomUUID(), kind, contentType, size: bytes.length };
  const opened = await api('/community-chat/uploads', token, 'POST', request);
  uploads.push(opened.id);
  assert.equal(opened.ready, false);
  const retry = await api('/community-chat/uploads', token, 'POST', request);
  assert.equal(retry.id, opened.id, 'Retrying an upload request must reuse its upload identity');
  assert.equal(retry.ready, false); checks++;
  assert.ok(retry.uploadUrl);
  const stored = await fetch(retry.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: bytes,
  });
  assert.ok(stored.ok, `Synthetic ${kind} object upload failed (${stored.status})`);
  const ready = await api(`/community-chat/uploads/${opened.id}/complete`, token, 'POST', {}, expectedComplete);
  if (expectedComplete === 200) { assert.equal(ready.ready, true); checks++; }
  return opened.id;
}

const currentPageFixture = { id: 'synthetic-latest', sequence: '55', body: 'latest body', deletedAt: null, gif: { id: 'gif' }, mediaId: 'photo' };
const olderPageFixture = { id: 'synthetic-older', sequence: '5', body: 'older body', deletedAt: null, gif: null, mediaId: 'audio' };
const latestDeletionFixture = { ...currentPageFixture, body: '', deletedAt: new Date().toISOString(), gif: null, mediaId: null };
const olderDeletionFixture = { ...olderPageFixture, body: '', deletedAt: new Date().toISOString(), gif: null, mediaId: null };
const mergedDeletionFixture = mergeCommunityChatChanges(
  [currentPageFixture],
  [olderPageFixture],
  [latestDeletionFixture, olderDeletionFixture],
  'cursor-before-clear',
);
assert.equal(mergedDeletionFixture.items[0]?.deletedAt, latestDeletionFixture.deletedAt);
assert.equal(mergedDeletionFixture.olderRows[0]?.deletedAt, olderDeletionFixture.deletedAt);
assert.equal(mergedDeletionFixture.nextCursor, 'cursor-before-clear');
checks += 3;

const boundaryMessage = (sequence) => ({
  id: `synthetic-boundary-${sequence}`,
  sequence: String(sequence),
  body: `synthetic message ${sequence}`,
  deletedAt: null,
  gif: null,
  mediaId: null,
});
const boundaryMessages = Array.from({ length: 153 }, (_, index) => boundaryMessage(index + 1));
const fetchSyntheticHistoryPage = (cursor) => {
  const eligible = boundaryMessages
    .filter((item) => BigInt(item.sequence) < BigInt(cursor))
    .sort((a, b) => BigInt(a.sequence) > BigInt(b.sequence) ? -1 : 1);
  const items = eligible.slice(0, 50);
  return {
    items,
    nextCursor: eligible.length > items.length ? items.at(-1).sequence : null,
  };
};
const boundaryLatestBeforePosts = {
  items: boundaryMessages.filter((item) => BigInt(item.sequence) <= 151n).slice(-50).reverse(),
  nextCursor: '102',
};
const boundaryOlderPage = fetchSyntheticHistoryPage(boundaryLatestBeforePosts.nextCursor);
assert.equal(boundaryOlderPage.items.length, 50);
let historyCursorAfterLoadedPage = boundaryOlderPage.nextCursor;
const boundaryLatestAfterPosts = mergeCommunityChatChanges(
  boundaryLatestBeforePosts.items,
  boundaryOlderPage.items,
  [boundaryMessage(152), boundaryMessage(153)],
  boundaryLatestBeforePosts.nextCursor,
);
assert.equal(boundaryLatestAfterPosts.items.length, 50);
assert.equal(boundaryLatestAfterPosts.items[0]?.sequence, '153');
assert.equal(boundaryLatestAfterPosts.items.at(-1)?.sequence, '104');
assert.equal(boundaryLatestAfterPosts.olderRows.length, 52);
assert.equal(boundaryLatestAfterPosts.olderRows[0]?.sequence, '103');
assert.equal(boundaryLatestAfterPosts.olderRows.at(-1)?.sequence, '52');
assert.equal(boundaryLatestAfterPosts.nextCursor, '104');
let loadedBoundaryRows = new Map([
  ...boundaryLatestAfterPosts.items.map((item) => [item.id, item]),
  ...boundaryLatestAfterPosts.olderRows.map((item) => [item.id, item]),
]);
assert.equal(loadedBoundaryRows.size, 102);
for (let page = 0; page < 2 && historyCursorAfterLoadedPage; page++) {
  const olderPage = fetchSyntheticHistoryPage(historyCursorAfterLoadedPage);
  for (const item of olderPage.items) loadedBoundaryRows.set(item.id, item);
  historyCursorAfterLoadedPage = olderPage.nextCursor;
}
assert.equal(loadedBoundaryRows.size, 153);
assert.deepEqual(
  [...loadedBoundaryRows.values()].map((item) => Number(item.sequence)).sort((a, b) => a - b),
  Array.from({ length: 153 }, (_, index) => index + 1),
);
assert.equal(historyCursorAfterLoadedPage, null);
checks += 11;

try {
  const existingRoomRows = await pool.query('SELECT count(*)::int AS count FROM community_chat_messages');
  canSafelyMutateSharedRoom = existingRoomRows.rows[0].count === 0;
  checks++;
  originalSettings = (await pool.query(`SELECT background_color,background_upload_id,updated_by,updated_at
    FROM community_chat_settings WHERE id=true`)).rows[0];
  assert.ok(originalSettings, 'Community-chat settings row must exist');
  if (canSafelyMutateSharedRoom) {
    assert.equal(originalSettings.background_upload_id, null,
      'Refusing to replace a shared background upload during a synthetic regression test');
    checks++;
    testBackgroundColor = originalSettings.background_color.toLowerCase() === '#3a5b7c'
      ? '#3B5C7D'
      : '#3A5B7C';
  } else {
    skippedChecks.push('admin background persistence: the shared CHT room already contains messages');
    skippedChecks.push('room-clear authorization, private-message isolation, and SSE refresh: probing could affect non-test messages');
  }

  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [
      users[index], `CHT Test ${index + 1} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(
      'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role) VALUES($1,$2,$3,true,$4)',
      [users[index], emails[index], passwordHash, index === 2 ? 'superadmin' : 'user'],
    );
  }
  const sessions = await Promise.all(emails.map((email) => api('/auth/login', null, 'POST', { email, password })));
  const [reader, peer] = sessions.slice(0, 2).map((session) => session.token);
  let admin = sessions[2].token;
  adminForCleanup = admin;

  const room = await api('/community-chat/state', reader);
  const adminRoom = await api('/community-chat/state', admin);
  assert.equal(room.isAdmin, false); assert.equal(adminRoom.isAdmin, true); checks += 2;
  const settings = await api('/community-chat/settings', reader);
  assert.equal(settings.backgroundColor, originalSettings.background_color);
  assert.equal(settings.backgroundUploadId, originalSettings.background_upload_id); checks += 2;
  assert.equal(settings.radioStreamUrl, 'https://trkvz-radyolar.ercdn.net/radyoturkuvaz/playlist.m3u8'); checks++;
  await pool.query("UPDATE afilli_auth_accounts SET role='admin' WHERE user_id=$1", [users[1]]);
  await api('/admin/community-chat/settings', peer, 'PUT', {
    roomId: '1a000000-0000-4000-8000-000000000001',
    backgroundColor: '#3A5B7C', backgroundUploadId: null,
  }, 403);
  await api('/community-chat/uploads', peer, 'POST', {
    clientId: randomUUID(), kind: 'background', contentType: 'image/jpeg', size: 1,
  }, 403);
  assert.equal((await api('/community-chat/settings', reader)).backgroundColor, settings.backgroundColor); checks++;
  await pool.query("UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1", [users[1]]);
  await api('/community-chat/preferences', reader, 'PUT', { roomColor: 'purple' });
  assert.equal((await api('/community-chat/preferences', reader)).roomColor, 'purple'); checks++;
  await api('/community-chat/preferences', reader, 'PUT', { roomColor: 'pink' }, 400);

  await pool.query(
    'UPDATE community_users SET presence_active=true,online_visible=true,last_seen=now() WHERE id=$1',
    [users[0]],
  );
  const presenceStream = await openStream(reader);
  assert.ok((await api('/community-chat/online', reader)).items.some((user) => user.id === users[0]));
  await presenceStream.close();

  await api(`/admin/community-chat/mutes/${users[0]}`, reader, 'PUT', {
    mutedUntil: new Date(Date.now() + 60 * 60_000).toISOString(), reason: 'Synthetic access check',
  }, 403);
  await api(`/admin/community-chat/mutes/${users[0]}`, admin, 'PUT', {
    mutedUntil: new Date(Date.now() + 60 * 60_000).toISOString(), reason: 'Synthetic access check',
  }, 200);
  const activeMutes = await api('/admin/community-chat/mutes', admin);
  assert.ok(activeMutes.some((mute) => mute.userId === users[0])); checks++;
  await api('/community-chat/messages', reader, 'POST', { clientId: randomUUID(), body: 'Muted send must fail' }, 403);
  await api(`/admin/community-chat/mutes/${users[0]}`, admin, 'DELETE', undefined, 204);

  const eventStream = await openStream(reader);
  const liveReader = await openLiveReader(reader);
  await api('/community-chat-events', null, 'GET', undefined, 401);
  await api('/community-chat-events', reader, 'GET', undefined, 401, { 'X-Afilli-Actor': users[1] });

  const privateThread = await api('/conversations', reader, 'POST', { peerId: users[1] });
  privateThreadId = privateThread.id;
  const privateMessageText = `Synthetic private message survives CHT clear ${tag}`;
  const privateMessage = await api(`/conversations/${privateThread.id}/messages`, reader, 'POST', {
    clientId: randomUUID(), body: privateMessageText,
  }, 201);

  if (canSafelyMutateSharedRoom) {
    settingsTouched = true;
    await api('/admin/community-chat/settings', reader, 'PUT', {
      backgroundColor: testBackgroundColor, backgroundUploadId: null,
    }, 403);
    const unchangedSettings = await api('/community-chat/settings', reader);
    assert.equal(unchangedSettings.backgroundColor, originalSettings.background_color); checks++;

    const settingsEventCount = eventStream.events.filter((event) => event.kind === 'settings').length;
    settingsTouched = true;
    const changedSettings = await api('/admin/community-chat/settings', admin, 'PUT', {
      backgroundColor: testBackgroundColor, backgroundUploadId: null,
    });
    assert.equal(changedSettings.backgroundColor, testBackgroundColor);
    assert.equal(changedSettings.backgroundUploadId, null); checks += 2;
    await until(() => eventStream.events.filter((event) => event.kind === 'settings').length > settingsEventCount);
    const readerSettings = await api('/community-chat/settings', peer);
    assert.equal(readerSettings.backgroundColor, testBackgroundColor);
    assert.equal(readerSettings.backgroundUploadId, null); checks += 2;

    await api('/auth/logout', admin, 'POST', undefined, 204);
    admin = (await api('/auth/login', null, 'POST', { email: emails[2], password })).token;
    adminForCleanup = admin;
    const reopenedSettings = await api('/community-chat/settings', admin);
    assert.equal(reopenedSettings.backgroundColor, testBackgroundColor);
    assert.equal(reopenedSettings.backgroundUploadId, null); checks += 2;

    const restoreEventCount = eventStream.events.filter((event) => event.kind === 'settings').length;
    const restoredSettings = await api('/admin/community-chat/settings', admin, 'PUT', {
      backgroundColor: originalSettings.background_color, backgroundUploadId: null,
    });
    assert.equal(restoredSettings.backgroundColor, originalSettings.background_color);
    assert.equal(restoredSettings.backgroundUploadId, originalSettings.background_upload_id); checks += 2;
    await until(() => eventStream.events.filter((event) => event.kind === 'settings').length > restoreEventCount);
    const readerRestoredSettings = await api('/community-chat/settings', peer);
    assert.equal(readerRestoredSettings.backgroundColor, originalSettings.background_color);
    assert.equal(readerRestoredSettings.backgroundUploadId, originalSettings.background_upload_id); checks += 2;
    const metadataRestored = await pool.query(`UPDATE community_chat_settings
      SET updated_by=$1,updated_at=$2
      WHERE id=true AND background_color=$3 AND background_upload_id IS NULL AND updated_by=$4`,
    [originalSettings.updated_by, originalSettings.updated_at, originalSettings.background_color, users[2]]);
    assert.equal(metadataRestored.rowCount, 1); checks++;
    settingsTouched = false;

    const roomClearInput = Array.from({ length: 55 }, (_, index) => ({
      token: index % 2 ? peer : reader,
      body: `Synthetic paged CHT clear message ${index + 1} ${tag}`,
    }));
    const syncCountBeforeTestMessages = eventStream.events.filter((event) => event.kind === 'sync').length;
    const roomClearMessages = [];
    for (let start = 0; start < roomClearInput.length; start += 10) {
      const batch = roomClearInput.slice(start, start + 10);
      roomClearMessages.push(...await Promise.all(batch.map(({ token, body }) =>
        api('/community-chat/messages', token, 'POST', { clientId: randomUUID(), body }, 201))));
    }
    await until(() => eventStream.events.filter((event) => event.kind === 'sync').length >= syncCountBeforeTestMessages + roomClearMessages.length);
    const pageBeforeClear = await api('/community-chat/messages', reader);
    assert.equal(pageBeforeClear.items.length, 50);
    assert.ok(pageBeforeClear.nextCursor);
    assert.ok(pageBeforeClear.items.every((item) => roomClearMessages.some((message) => message.id === item.id))); checks += 3;
    const olderPageBeforeClear = await api(`/community-chat/messages?cursor=${encodeURIComponent(pageBeforeClear.nextCursor)}`, reader);
    assert.equal(olderPageBeforeClear.items.length, 5);
    assert.ok(olderPageBeforeClear.items.every((item) => roomClearMessages.some((message) => message.id === item.id))); checks += 2;
    const latestMessageIds = new Set(pageBeforeClear.items.map((item) => item.id));
    const olderMessageIds = new Set(olderPageBeforeClear.items.map((item) => item.id));
    assert.equal(latestMessageIds.size + olderMessageIds.size, roomClearMessages.length); checks++;

    await liveReader.waitForVisible((items) =>
      pageBeforeClear.items.every((message) => items.some((item) => item.id === message.id && !item.deletedAt)));
    const liveReaderOlderPage = await liveReader.loadOlder();
    assert.equal(liveReaderOlderPage?.items.length, 5);
    assert.equal(liveReader.olderPageFetches, 1);
    await liveReader.waitForOlderVisible((items) =>
      olderPageBeforeClear.items.every((message) => items.some((item) => item.id === message.id && !item.deletedAt)));
    checks += 2;

    const loadedHistoryReader = await openLiveReader(peer);
    const loadedHistoryOlderPage = await loadedHistoryReader.loadOlder();
    assert.equal(loadedHistoryOlderPage?.items.length, 5);
    await loadedHistoryReader.waitForVisible((items) =>
      pageBeforeClear.items.every((message) => items.some((item) => item.id === message.id && !item.deletedAt)));
    await loadedHistoryReader.waitForOlderVisible((items) =>
      olderPageBeforeClear.items.every((message) => items.some((item) => item.id === message.id && !item.deletedAt)));
    assert.equal(loadedHistoryReader.olderPageFetches, 1); checks += 2;

    const outsidersBeforeDeniedClear = await pool.query(
      `SELECT count(*)::text AS count FROM community_chat_messages
       WHERE deleted_at IS NULL AND NOT (sender_id=ANY($1::text[]))`, [users],
    );
    assert.equal(outsidersBeforeDeniedClear.rows[0]?.count, '0',
      'Refusing to probe room-wide clear while non-test messages are active');
    const activeBeforeDeniedClear = await pool.query(
      'SELECT count(*)::text AS count FROM community_chat_messages WHERE deleted_at IS NULL',
    );
    await api('/admin/community-chat/messages', reader, 'DELETE', undefined, 403);
    const activeAfterDeniedClear = await pool.query(
      'SELECT count(*)::text AS count FROM community_chat_messages WHERE deleted_at IS NULL',
    );
    assert.equal(activeAfterDeniedClear.rows[0]?.count, activeBeforeDeniedClear.rows[0]?.count);
    const stillPresent = await api('/community-chat/messages', peer);
    assert.equal(stillPresent.items.filter((item) => roomClearMessages.some((message) => message.id === item.id && !item.deletedAt)).length,
      50); checks += 2;

    const cursorBeforeDisconnect = liveReader.cursor;
    await liveReader.disconnect();
    const outsidersBeforeAdminClear = await pool.query(
      `SELECT count(*)::text AS count FROM community_chat_messages
       WHERE deleted_at IS NULL AND NOT (sender_id=ANY($1::text[]))`, [users],
    );
    assert.equal(outsidersBeforeAdminClear.rows[0]?.count, '0',
      'Refusing to clear the community chat while non-test messages are active');
    const syncCountBeforeClear = eventStream.events.filter((event) => event.kind === 'sync').length;
    const cleared = await api('/admin/community-chat/messages', admin, 'DELETE');
    assert.equal(cleared.clearedCount, roomClearMessages.length); checks++;
    await until(() => eventStream.events.filter((event) => event.kind === 'sync').length > syncCountBeforeClear);
    await loadedHistoryReader.waitForVisible((items) =>
      items.length === 1 && items[0].type === 'system' && items[0].body === 'Sohbet temizlendi');
    await loadedHistoryReader.waitForOlderVisible((items) => items.length === 0);
    assert.equal(loadedHistoryReader.fullPageFetches, 1,
      'A live clear event should replace both loaded pages without a full page refetch');
    checks++;
    await liveReader.reconnect();
    assert.ok(liveReader.cursorAtReady === cursorBeforeDisconnect,
      'Reconnected synthetic reader should start catch-up from its saved pre-disconnect cursor');
    await liveReader.waitForVisible((items) =>
      items.length === 1 && items[0].type === 'system' && items[0].body === 'Sohbet temizlendi');
    await liveReader.waitForOlderVisible((items) => items.length === 0);
    assert.ok(BigInt(liveReader.cursor) > BigInt(cursorBeforeDisconnect),
      'Reconnected synthetic reader should advance after applying the single clear event');
    assert.equal(liveReader.fullPageFetches, 1); checks += 2;
    const clearChanges = await api(`/community-chat/changes?after=${encodeURIComponent(pageBeforeClear.changeCursor)}`, reader);
    assert.equal(clearChanges.items.length, 1);
    assert.equal(clearChanges.items[0].type, 'system');
    assert.equal(clearChanges.items[0].body, 'Sohbet temizlendi'); checks += 3;
    const refreshedRoom = await loadedHistoryReader.refetchLatest();
    assert.equal(refreshedRoom.items.length, 1);
    assert.equal(refreshedRoom.items[0].type, 'system');
    assert.equal(refreshedRoom.items[0].body, 'Sohbet temizlendi');
    assert.equal(loadedHistoryReader.fullPageFetches, 2); checks += 3;

    const privateThreadAfterClear = await api(`/conversations/${privateThread.id}/messages`, reader);
    assert.ok(privateThreadAfterClear.items.some((item) => item.id === privateMessage.id && item.body === privateMessageText && !item.deletedAt));
    const privateMessageAfterClear = await pool.query(
      'SELECT body,deleted_at FROM direct_messages WHERE id=$1', [privateMessage.id],
    );
    assert.equal(privateMessageAfterClear.rows[0]?.body, privateMessageText);
    assert.equal(privateMessageAfterClear.rows[0]?.deleted_at, null); checks += 3;
  } else {
    skippedChecks.push('unauthorized room clear: probing could clear non-test messages if authorization regressed');
  }

  const textInput = { clientId: randomUUID(), body: `Synthetic room message ${tag}` };
  const [first, duplicate] = await Promise.all([
    api('/community-chat/messages', reader, 'POST', textInput, 201),
    api('/community-chat/messages', reader, 'POST', textInput, 201),
  ]);
  assert.equal(first.id, duplicate.id); assert.equal(first.clientId, textInput.clientId); checks += 2;
  await liveReader.waitForVisible((items) => items.some((item) => item.id === first.id && !item.deletedAt));
  assert.ok(!JSON.stringify(eventStream.events).includes(textInput.body)); checks++;
  const interactionCursor = (await api('/community-chat/messages', reader)).changeCursor;
  const likedByPeer = await api(`/community-chat/messages/${first.id}/like`, peer, 'PUT', { liked: true });
  assert.equal(likedByPeer.likeCount, 1); assert.equal(likedByPeer.likedByMe, true); checks += 2;
  const repeatedLike = await api(`/community-chat/messages/${first.id}/like`, peer, 'PUT', { liked: true });
  assert.equal(repeatedLike.likeCount, 1); checks++;
  const ownerViewAfterLike = await api('/community-chat/messages', reader);
  const ownerMessageAfterLike = ownerViewAfterLike.items.find((item) => item.id === first.id);
  assert.equal(ownerMessageAfterLike?.likeCount, 1); assert.equal(ownerMessageAfterLike?.likedByMe, false); checks += 2;
  const reactionAdded = await api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: '❤️' });
  assert.deepEqual(reactionAdded.reactions, [{ emoji: '❤️', count: 1, selected: true }]); checks++;
  const reactionChanged = await api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: '👏' });
  assert.deepEqual(reactionChanged.reactions, [{ emoji: '👏', count: 1, selected: true }]); checks++;
  const reactionRemoved = await api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: null });
  assert.deepEqual(reactionRemoved.reactions, []); checks++;
  await Promise.all([
    api(`/community-chat/messages/${first.id}/reaction`, reader, 'PUT', { emoji: '❤️' }),
    api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: '❤️' }),
    api(`/community-chat/messages/${first.id}/reaction`, reader, 'PUT', { emoji: '❤️' }),
    api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: '❤️' }),
  ]);
  const [readerAfterConcurrentAdds, peerAfterConcurrentAdds] = await Promise.all([
    api('/community-chat/messages', reader),
    api('/community-chat/messages', peer),
  ]);
  const readerReactionAfterReload = readerAfterConcurrentAdds.items.find((item) => item.id === first.id)?.reactions;
  const peerReactionAfterReload = peerAfterConcurrentAdds.items.find((item) => item.id === first.id)?.reactions;
  assert.deepEqual(readerReactionAfterReload, [{ emoji: '❤️', count: 2, selected: true }]);
  assert.deepEqual(peerReactionAfterReload, [{ emoji: '❤️', count: 2, selected: true }]);
  checks += 2;
  await liveReader.waitForVisible((items) => {
    const reactions = items.find((item) => item.id === first.id)?.reactions;
    return reactions?.length === 1 && reactions[0]?.emoji === '❤️' && reactions[0]?.count === 2
      && reactions[0]?.selected === true;
  });
  checks++;
  await Promise.all([
    api(`/community-chat/messages/${first.id}/reaction`, reader, 'PUT', { emoji: null }),
    api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: null }),
    api(`/community-chat/messages/${first.id}/reaction`, reader, 'PUT', { emoji: null }),
    api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: null }),
  ]);
  const [readerAfterConcurrentRemoves, peerAfterConcurrentRemoves] = await Promise.all([
    api('/community-chat/messages', reader),
    api('/community-chat/messages', peer),
  ]);
  assert.deepEqual(readerAfterConcurrentRemoves.items.find((item) => item.id === first.id)?.reactions, []);
  assert.deepEqual(peerAfterConcurrentRemoves.items.find((item) => item.id === first.id)?.reactions, []);
  checks += 2;
  await liveReader.waitForVisible((items) => items.find((item) => item.id === first.id)?.reactions.length === 0);
  checks++;
  const reply = await api('/community-chat/messages', peer, 'POST', {
    clientId: randomUUID(), body: `Synthetic reply ${tag}`, replyToId: first.id,
  }, 201);
  assert.equal(reply.replyTo?.id, first.id); assert.equal(reply.replyTo?.sender.id, users[0]);
  assert.equal(reply.replyTo?.sender.nickname, first.sender.nickname); checks += 3;
  const replyChanges = await api(`/community-chat/changes?after=${encodeURIComponent(interactionCursor)}`, reader);
  assert.ok(replyChanges.items.some((item) => item.id === first.id && item.replyCount === 1));
  assert.ok(replyChanges.items.some((item) => item.id === reply.id && item.replyTo?.id === first.id)); checks += 2;
  try {
    await liveReader.waitForVisible((items) =>
      items.some((item) => item.id === first.id && item.replyCount === 1)
        && items.some((item) => item.id === reply.id && item.replyTo?.id === first.id));
    checks++;
  } catch (error) {
    console.error('CHT interaction sync debug', JSON.stringify({
      cursor: liveReader.cursor,
      first: liveReader.visibleMessages.get(first.id) ?? null,
      reply: liveReader.visibleMessages.get(reply.id) ?? null,
      events: eventStream.events.slice(-8),
    }));
    throw error;
  }
  await api(`/community-chat/messages/${reply.id}`, peer, 'DELETE', undefined, 403);
  const deletedReply = await api(`/community-chat/messages/${reply.id}`, admin, 'DELETE', undefined, 200);
  assert.ok(deletedReply.deletedAt); assert.equal(deletedReply.body, ''); checks += 2;
  await liveReader.waitForVisible((items) =>
    items.some((item) => item.id === first.id && item.replyCount === 0)
      && items.some((item) => item.id === reply.id && !!item.deletedAt));
  checks++;
  await api('/community-chat/messages', peer, 'POST', {
    clientId: randomUUID(), body: 'Reply target is required to exist', replyToId: randomUUID(),
  }, 422);
  await api(`/community-chat/messages/${first.id}/reaction`, peer, 'PUT', { emoji: 'not-an-emoji' }, 400);
  await api(`/community-chat/messages/${randomUUID()}/like`, peer, 'PUT', { liked: true }, 404);
  await api('/community-chat/messages', reader, 'POST', { ...textInput, body: 'Changed payload' }, 409);
  await api('/community-chat/messages', reader, 'POST', { clientId: randomUUID(), body: '' }, 400);

  const badGif = {
    provider: 'klipy', id: 'synthetic', title: 'Invalid URL',
    url: 'https://attacker.example/track.gif', width: 100, height: 100,
    sourceUrl: 'https://klipy.com/gifs/synthetic', attribution: 'Powered by KLIPY', license: null,
  };
  await api('/community-chat/messages', reader, 'POST', { clientId: randomUUID(), body: '', gif: badGif }, 400);
  const gif = {
    ...badGif, id: 'hello-hi-662', title: 'Hello',
    url: 'https://static.klipy.com/ii/935d7ab9d8c6202580a668421940ec81/14/af/y6iepZM7.gif?preserve=delivery',
    sourceUrl: 'https://klipy.com/gifs/hello-hi-662',
  };
  const gifMessage = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), body: '', gif,
  }, 201);
  assert.deepEqual(gifMessage.gif, gif); checks++;

  const jpeg = await sharp({
    create: { width: 4, height: 3, channels: 3, background: { r: 80, g: 110, b: 140 } },
  }).jpeg().toBuffer();
  if (canSafelyMutateSharedRoom) {
    const globalSettingsEventCount = eventStream.events.filter((event) => event.kind === 'settings').length;
    const sharedBackgroundId = await upload(admin, 'background', 'image/jpeg', jpeg);
    settingsTouched = true;
    const firstBackgroundSave = await api('/admin/community-chat/settings', admin, 'PUT', {
      backgroundColor: testBackgroundColor, backgroundUploadId: sharedBackgroundId,
    });
    assert.equal(firstBackgroundSave.backgroundUploadId, sharedBackgroundId); checks++;
    await until(() => eventStream.events.filter((event) => event.kind === 'settings').length > globalSettingsEventCount);
    const backgroundResponse = await fetch(`${base}/community-chat/media/${sharedBackgroundId}`, {
      headers: { Authorization: `Bearer ${reader}` },
    });
    assert.equal(backgroundResponse.status, 200, 'Authenticated readers should be able to fetch the active shared background'); checks++;

    const promotedPeer = await pool.query(
      "UPDATE afilli_auth_accounts SET role='admin' WHERE user_id=$1 RETURNING user_id", [users[1]],
    );
    assert.equal(promotedPeer.rowCount, 1); checks++;
    await api('/community-chat/uploads', peer, 'POST', {
      clientId: randomUUID(), kind: 'background', contentType: 'image/jpeg', size: jpeg.length,
    }, 403);
    const secondBackgroundColor = testBackgroundColor === '#3A5B7C' ? '#3B5C7D' : '#3A5B7C';
    await api('/admin/community-chat/settings', peer, 'PUT', {
      backgroundColor: secondBackgroundColor, backgroundUploadId: sharedBackgroundId,
    }, 403);
    assert.equal((await api('/community-chat/settings', peer)).backgroundColor, testBackgroundColor); checks++;

    const restoredSettings = await api('/admin/community-chat/settings', admin, 'PUT', {
      backgroundColor: originalSettings.background_color, backgroundUploadId: originalSettings.background_upload_id,
    });
    assert.equal(restoredSettings.backgroundColor, originalSettings.background_color);
    assert.equal(restoredSettings.backgroundUploadId, originalSettings.background_upload_id); checks += 2;
    const metadataRestored = await pool.query(`UPDATE community_chat_settings SET updated_by=$1,updated_at=$2
      WHERE id=true AND background_color=$3 AND background_upload_id IS NOT DISTINCT FROM $4 AND updated_by=$5`,
    [originalSettings.updated_by, originalSettings.updated_at, originalSettings.background_color,
      originalSettings.background_upload_id, users[2]]);
    assert.equal(metadataRestored.rowCount, 1); checks++;
    await pool.query("UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1", [users[1]]);
    settingsTouched = false;
  } else {
    skippedChecks.push('shared background with a different administrator owner: existing room messages prevent safe global setting changes');
  }
  const photoId = await upload(reader, 'photo', 'image/jpeg', jpeg);
  const photoInput = { clientId: randomUUID(), body: '', uploadId: photoId };
  const photoMessage = await api('/community-chat/messages', reader, 'POST', photoInput, 201);
  const retriedPhotoMessage = await api('/community-chat/messages', reader, 'POST', photoInput, 201);
  assert.equal(retriedPhotoMessage.id, photoMessage.id, 'Retrying a photo send must not create a duplicate message'); checks++;
  assert.equal(photoMessage.type, 'photo');
  assert.ok(Math.abs(Date.parse(photoMessage.mediaExpiresAt) - (Date.now() + 30 * 24 * 60 * 60_000)) < 60_000);
  checks += 2;
  const photoResponse = await fetch(`${base}/community-chat/media/${photoId}`, {
    headers: { Authorization: `Bearer ${reader}`, 'X-Afilli-Client': 'native' },
  });
  assert.equal(photoResponse.status, 200); assert.ok((await photoResponse.arrayBuffer()).byteLength > 0); checks += 2;

  const tooShortAudioId = await upload(reader, 'audio', 'audio/wav', makeWav(.5), 400);
  const tooShortUploadRow = await pool.query('SELECT ready FROM community_chat_uploads WHERE id=$1', [tooShortAudioId]);
  assert.equal(tooShortUploadRow.rows[0].ready, false); checks++;
  const shortAudioId = await upload(reader, 'audio', 'audio/wav', makeWav(1));
  const shortVoiceMessage = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), body: '', uploadId: shortAudioId,
  }, 201);
  assert.equal(shortVoiceMessage.type, 'voice');
  assert.ok(shortVoiceMessage.durationMs >= 1_000 && shortVoiceMessage.durationMs <= 60_000); checks += 2;
  const shortUploadRow = await pool.query('SELECT ready FROM community_chat_uploads WHERE id=$1', [shortAudioId]);
  assert.equal(shortUploadRow.rows[0].ready, true); checks++;
  const longAudioId = await upload(reader, 'audio', 'audio/wav', makeWav(60.1), 400);
  const longUploadRow = await pool.query('SELECT ready FROM community_chat_uploads WHERE id=$1', [longAudioId]);
  assert.equal(longUploadRow.rows[0].ready, false); checks++;
  const audioId = await upload(reader, 'audio', 'audio/wav', makeWav(60));
  const voiceInput = { clientId: randomUUID(), body: '', uploadId: audioId };
  const voiceMessage = await api('/community-chat/messages', reader, 'POST', voiceInput, 201);
  const retriedVoiceMessage = await api('/community-chat/messages', reader, 'POST', voiceInput, 201);
  assert.equal(retriedVoiceMessage.id, voiceMessage.id, 'Retrying a voice send must not create a duplicate message'); checks++;
  assert.equal(voiceMessage.type, 'voice'); assert.equal(voiceMessage.durationMs, 60_000); checks += 2;
  const voiceResponse = await fetch(`${base}/community-chat/media/${audioId}`, {
    headers: { Authorization: `Bearer ${reader}`, 'X-Afilli-Client': 'native' },
  });
  assert.equal(voiceResponse.status, 200); assert.ok((await voiceResponse.arrayBuffer()).byteLength > 44); checks += 2;
  const unrelatedBackgroundId = await upload(admin, 'background', 'image/jpeg', jpeg);
  const unrelatedRoomMessagesBefore = await pool.query(`SELECT count(*)::int AS count
    FROM community_chat_messages WHERE deleted_at IS NULL AND NOT (sender_id=ANY($1::text[]))`, [users]);
  let clearedByRoom = false;
  if (canSafelyMutateSharedRoom && unrelatedRoomMessagesBefore.rows[0].count === 0) {
    const testMessagesBeforeClear = await pool.query(
      'SELECT count(*)::int AS count FROM community_chat_messages WHERE deleted_at IS NULL AND sender_id=ANY($1::text[])',
      [users],
    );
    const clearResult = await api('/admin/community-chat/messages', admin, 'DELETE');
    assert.equal(clearResult.clearedCount, testMessagesBeforeClear.rows[0].count); checks++;
    const clearedMediaMessages = await pool.query(`SELECT id,deleted_at,media_id FROM community_chat_messages
      WHERE id=ANY($1::uuid[])`, [[photoMessage.id, voiceMessage.id]]);
    assert.equal(clearedMediaMessages.rows.length, 2);
    assert.ok(clearedMediaMessages.rows.every((row) => row.deleted_at && row.media_id === null)); checks += 2;
    clearedByRoom = true;
  } else {
    skippedChecks.push('admin room clear with media: existing shared messages prevent safe room-wide deletion');
  }
  if (!clearedByRoom) {
    const deletedPhoto = await api(`/community-chat/messages/${photoMessage.id}`, admin, 'DELETE', undefined, 200);
    const deletedVoice = await api(`/community-chat/messages/${voiceMessage.id}`, admin, 'DELETE', undefined, 200);
    assert.ok(deletedPhoto.deletedAt && deletedVoice.deletedAt);
    assert.equal(deletedPhoto.mediaId, null); assert.equal(deletedVoice.mediaId, null); checks += 2;
  }
  const pendingCleanup = await pool.query(`SELECT id,source_put_until,delete_requested_at,purged_at
    FROM community_chat_uploads WHERE id=ANY($1::uuid[]) ORDER BY id`, [[photoId, audioId]]);
  assert.equal(pendingCleanup.rows.length, 2);
  assert.ok(pendingCleanup.rows.every((row) => row.delete_requested_at && !row.purged_at &&
    new Date(row.source_put_until).getTime() > Date.now()), 'Deletion must wait for outstanding upload URLs to expire');
  checks += 2;
  const unrelatedMessagesAfter = await pool.query(`SELECT count(*)::int AS count
    FROM community_chat_messages WHERE deleted_at IS NULL AND NOT (sender_id=ANY($1::text[]))`, [users]);
  assert.equal(unrelatedMessagesAfter.rows[0].count, unrelatedRoomMessagesBefore.rows[0].count); checks++;

  await api(`/community-chat/media/${photoId}`, reader, 'GET', undefined, 404);
  await api(`/community-chat/media/${audioId}`, reader, 'GET', undefined, 404);
  await pool.query(`UPDATE community_chat_uploads SET source_put_until=now()-interval '1 second'
    WHERE id=ANY($1::uuid[]) AND owner_id=ANY($2::text[])`, [[photoId, audioId], users]);
  const mediaSweep = await sweepCommunityChatMedia(undefined, [photoId, audioId]);
  assert.equal(mediaSweep.removed, 2); assert.equal(mediaSweep.retryNeeded, false); checks += 2;
  const purgedRows = await pool.query(`SELECT id,source_deleted_at,purged_at
    FROM community_chat_uploads WHERE id=ANY($1::uuid[])`, [[photoId, audioId]]);
  assert.equal(purgedRows.rows.length, 2);
  assert.ok(purgedRows.rows.every((row) => row.source_deleted_at && row.purged_at)); checks += 2;
  const [photoSourceExists] = await communityChatObject(`${photoId}/source`).exists();
  const [photoImageExists] = await communityChatObject(`${photoId}/image`).exists();
  const [audioSourceExists] = await communityChatObject(`${audioId}/source`).exists();
  assert.equal(photoSourceExists, false); assert.equal(photoImageExists, false); assert.equal(audioSourceExists, false); checks += 3;
  const [backgroundSourceExists] = await communityChatObject(`${unrelatedBackgroundId}/source`).exists();
  const [backgroundImageExists] = await communityChatObject(`${unrelatedBackgroundId}/image`).exists();
  const unrelatedBackgroundRow = await pool.query(`SELECT delete_requested_at,purged_at
    FROM community_chat_uploads WHERE id=$1`, [unrelatedBackgroundId]);
  assert.equal(backgroundSourceExists, true); assert.equal(backgroundImageExists, true);
  assert.equal(unrelatedBackgroundRow.rows[0]?.delete_requested_at, null);
  assert.equal(unrelatedBackgroundRow.rows[0]?.purged_at, null); checks += 4;
  await api(`/community-chat/media/${photoId}`, reader, 'GET', undefined, 404);
  await api(`/community-chat/media/${audioId}`, reader, 'GET', undefined, 404);

  await api(`/community-chat/messages/${first.id}`, peer, 'DELETE', undefined, 403);
  await api(`/community-chat/messages/${first.id}`, reader, 'DELETE', undefined, 403);
  const deleted = await api(`/community-chat/messages/${first.id}`, admin, 'DELETE', undefined, 200);
  assert.ok(deleted.deletedAt); assert.equal(deleted.body, ''); checks += 2;
  await liveReader.waitForVisible((items) =>
    items.some((item) => item.id === first.id && item.deletedAt && item.body === ''));
  checks++;
  const adminDeleted = await api(`/community-chat/messages/${gifMessage.id}`, admin, 'DELETE', undefined, 200);
  assert.ok(adminDeleted.deletedAt); checks++;

  await pool.query(`INSERT INTO community_chat_messages(sender_id,client_id,payload_hash,body)
    SELECT $1,gen_random_uuid(),'synthetic-pagination','CHT synthetic pagination '||n
    FROM generate_series(1,151) n`, [users[0]]);
  const firstPage = await api('/community-chat/messages', peer);
  assert.equal(firstPage.items.length, 50); assert.ok(firstPage.nextCursor); checks += 2;
  assert.ok(firstPage.items.every((message) => message.sender.id === users[0] && message.body.startsWith('CHT synthetic pagination'))); checks++;
  const secondPage = await api(`/community-chat/messages?cursor=${encodeURIComponent(firstPage.nextCursor)}`, peer);
  assert.equal(secondPage.items.length, 50); assert.ok(secondPage.items.every((message) => message.sender.id === users[0] && message.body.startsWith('CHT synthetic pagination'))); checks += 2;
  assert.equal(new Set([...firstPage.items, ...secondPage.items].map((message) => message.id)).size, 100); checks++;
  const thirdPage = await api(`/community-chat/messages?cursor=${encodeURIComponent(secondPage.nextCursor)}`, peer);
  assert.equal(thirdPage.items.length, 50);
  assert.ok(thirdPage.items.every((message) => message.sender.id === users[0] && message.body.startsWith('CHT synthetic pagination')));
  checks += 2;

  const boundaryReader = await openLiveReader(peer);
  assert.deepEqual(
    [...boundaryReader.visibleMessages.keys()],
    firstPage.items.map((item) => item.id),
  );
  const loadedSecondPage = await boundaryReader.loadOlder();
  assert.deepEqual(loadedSecondPage.items.map((item) => item.id), secondPage.items.map((item) => item.id));
  assert.equal(boundaryReader.historyCursor, secondPage.nextCursor);
  checks += 3;
  const postsDuringHistory = await Promise.all([
    api('/community-chat/messages', admin, 'POST', { clientId: randomUUID(), body: `Synthetic boundary post A ${tag}` }, 201),
    api('/community-chat/messages', peer, 'POST', { clientId: randomUUID(), body: `Synthetic boundary post B ${tag}` }, 201),
  ]);
  await boundaryReader.waitForVisible((items) =>
    postsDuringHistory.every((post) => items.some((item) => item.id === post.id)));
  const combinedAfterPosts = [
    ...boundaryReader.visibleMessages.values(),
    ...boundaryReader.olderMessages.values(),
  ];
  const expectedAfterPosts = new Set([
    ...firstPage.items.map((item) => item.id),
    ...secondPage.items.map((item) => item.id),
    ...postsDuringHistory.map((item) => item.id),
  ]);
  assert.equal(combinedAfterPosts.length, expectedAfterPosts.size);
  assert.deepEqual(new Set(combinedAfterPosts.map((item) => item.id)), expectedAfterPosts);
  assert.equal(boundaryReader.nextCursor, [...boundaryReader.visibleMessages.values()].sort((a, b) =>
    BigInt(a.sequence) > BigInt(b.sequence) ? -1 : 1).at(-1).sequence);
  assert.equal(boundaryReader.historyCursor, secondPage.nextCursor);
  checks += 4;
  const loadedThirdPage = await boundaryReader.loadOlder();
  assert.deepEqual(loadedThirdPage.items.map((item) => item.id), thirdPage.items.map((item) => item.id));
  assert.equal(boundaryReader.historyCursor, thirdPage.nextCursor);
  const combinedThroughThirdPage = [
    ...boundaryReader.visibleMessages.values(),
    ...boundaryReader.olderMessages.values(),
  ];
  const expectedThroughThirdPage = new Set([
    ...firstPage.items.map((item) => item.id),
    ...secondPage.items.map((item) => item.id),
    ...thirdPage.items.map((item) => item.id),
    ...postsDuringHistory.map((item) => item.id),
  ]);
  assert.equal(combinedThroughThirdPage.length, expectedThroughThirdPage.size);
  assert.deepEqual(new Set(combinedThroughThirdPage.map((item) => item.id)), expectedThroughThirdPage);
  checks += 4;
  await api('/community-chat/changes?after=-1', peer, 'GET', undefined, 400);
  await api('/community-chat/changes?after=9223372036854775808', peer, 'GET', undefined, 400);

  console.log(`PASS ${checks} community-chat API checks: idempotency, likes, emoji reactions, replies and live sync, moderation, admin settings and safe room clear, cursor pages, KLIPY validation, media retention, voice limits, and authorization.`);
  for (const skipped of skippedChecks) console.log(`SKIP ${skipped}`);
} finally {
  await Promise.allSettled(streams.map((stream) => stream.close()));
  const cleanupErrors = [];
  try {
    if (settingsTouched && originalSettings) {
      const currentSettings = (await pool.query(`SELECT background_color,background_upload_id,updated_by
        FROM community_chat_settings WHERE id=true`)).rows[0];
      const isSyntheticSettings = !!currentSettings && users.includes(currentSettings.updated_by) &&
        (uploads.includes(currentSettings.background_upload_id) ||
          (currentSettings.background_upload_id === null && currentSettings.background_color === testBackgroundColor));
      if (isSyntheticSettings) {
        try {
          await api('/admin/community-chat/settings', adminForCleanup, 'PUT', {
            backgroundColor: originalSettings.background_color,
            backgroundUploadId: originalSettings.background_upload_id,
          });
        } catch {
          await pool.query(`UPDATE community_chat_settings SET background_color=$1,background_upload_id=$2,
            updated_by=$3,updated_at=$4
            WHERE id=true AND background_color=$5 AND background_upload_id IS NOT DISTINCT FROM $6
              AND updated_by=$7`,
          [originalSettings.background_color, originalSettings.background_upload_id,
            originalSettings.updated_by, originalSettings.updated_at, currentSettings.background_color,
            currentSettings.background_upload_id, currentSettings.updated_by]);
        }
        await pool.query(`UPDATE community_chat_settings SET updated_by=$1,updated_at=$2
          WHERE id=true AND background_color=$3 AND background_upload_id IS NOT DISTINCT FROM $4
            AND updated_by=ANY($5::text[])`,
        [originalSettings.updated_by, originalSettings.updated_at, originalSettings.background_color,
          originalSettings.background_upload_id, users]);
      } else if (currentSettings?.background_color === originalSettings.background_color &&
        currentSettings?.background_upload_id === originalSettings.background_upload_id) {
        await pool.query(`UPDATE community_chat_settings SET updated_by=$1,updated_at=$2
          WHERE id=true AND updated_by=ANY($3::text[]) AND background_color=$4
            AND background_upload_id IS NOT DISTINCT FROM $5`,
        [originalSettings.updated_by, originalSettings.updated_at, users,
          originalSettings.background_color, originalSettings.background_upload_id]);
      } else {
        throw new Error('Community-chat background changed concurrently; test left the newer setting untouched');
      }
    }
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await pool.query('DELETE FROM community_chat_messages WHERE sender_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_mutes WHERE user_id=ANY($1::text[]) OR muted_by=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM conversations WHERE user_low=ANY($1::text[]) OR user_high=ANY($1::text[])', [users]);
    let storageCleanupFailed = false;
    for (const id of uploads) {
      try {
        await Promise.all([
          communityChatObject(`${id}/source`).delete({ ignoreNotFound: true }),
          communityChatObject(`${id}/image`).delete({ ignoreNotFound: true }),
        ]);
      } catch {
        storageCleanupFailed = true;
        await pool.query(`UPDATE community_chat_uploads SET delete_requested_at=now(),source_put_until=now()
          WHERE id=$1`, [id]);
      }
    }
    if (uploads.length && !storageCleanupFailed) await pool.query('DELETE FROM community_chat_uploads WHERE id=ANY($1::uuid[])', [uploads]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    assert.equal(storageCleanupFailed, false, 'Synthetic community-chat uploads could not be removed from object storage');
  } catch (error) {
    cleanupErrors.push(error);
  } finally {
    await pool.end();
  }
  assert.equal(cleanupErrors.length, 0,
    `Synthetic community-chat cleanup failed: ${cleanupErrors.map((error) => error instanceof Error ? error.message : String(error)).join('; ')}`);
}

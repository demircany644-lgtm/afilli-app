import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { RoomLifecycleAttempts, isRoomLifecycleAction } from '../lib/room-lifecycle-attempts.ts';

test('an uncertain room operation retains its ID for every retry', () => {
  let n = 0; const attempts = new RoomLifecycleAttempts(() => String(++n));
  const first = attempts.get('a', 'room', 'close');
  assert.equal(attempts.get('a', 'room', 'close'), first);
  assert.equal(attempts.get('a', 'room', 'close').clientId, '1');
  attempts.complete(first);
  assert.equal(attempts.get('a', 'room', 'close').clientId, '2');
});
test('account, room, action and reason distinguish independent requests', () => {
  let n = 0; const attempts = new RoomLifecycleAttempts(() => String(++n));
  const first = attempts.get('a', 'room', 'close', ' reason ');
  assert.equal(attempts.get('a', 'room', 'close', 'reason'), first);
  for (const args of [['b','room','close'], ['a','other','close'], ['a','room','reopen'], ['a','room','close','new reason']])
    assert.notEqual(attempts.get(...args).clientId, first.clientId);
});
test('late success cannot clear a newer intent', () => {
  let n = 0; const attempts = new RoomLifecycleAttempts(() => String(++n));
  const old = attempts.get('a','room','close','old');
  const newer = attempts.get('a','room','close','new');
  attempts.complete(old);
  assert.equal(attempts.get('a','room','close','new'), newer);
  attempts.reset('a','room','close');
  assert.notEqual(attempts.get('a','room','close','new').clientId, newer.clientId);
});
test('only lifecycle commands receive lifecycle request keys', () => {
  for (const action of ['close','reopen','archive']) assert.equal(isRoomLifecycleAction(action), true);
  for (const action of ['mute','unmute','ban','unban']) assert.equal(isRoomLifecycleAction(action), false);
});
test('both UI entry points send stable IDs and complete them only after success', async () => {
  const main = await readFile(new URL('../app/community-chat.tsx', import.meta.url),'utf8');
  const workspace = await readFile(new URL('../components/ChatRoomWorkspace.tsx', import.meta.url),'utf8');
  assert.match(main, /lifecycleAttempts\.current\.get\(owner, roomToClose\.id, 'close'\)/);
  assert.match(main, /lifecycleAttempts\.current\.get\(owner, room\.id, 'reopen'\)/);
  assert.equal((main.match(/data: \{ clientId: attempt\.clientId \}/g) ?? []).length, 2);
  assert.match(workspace, /clientId: attempt\.clientId/);
  assert.match(workspace, /submitting\.current \|\| action\.isPending/);
  assert.match(workspace, /if \(attempt\) attempts\.current\.complete\(attempt\)/);
  assert.match(main, /const latest = await adminRooms\.refetch\(\)/);
  assert.match(main, /selectedRoomIdRef\.current === closedRoomId && \(!current \|\| current\.closedAt \|\| current\.archivedAt\)/);
  assert.match(main, /lifecycleOwner\.current !== attempt\.owner/);
});

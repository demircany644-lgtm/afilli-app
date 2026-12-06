import assert from 'node:assert/strict';
import { canKickCommunityChatUser } from '../src/lib/community-chat-moderation.ts';

const roomOwner = (targetRole, rest = {}) => canKickCommunityChatUser({
  actorRole: 'user', targetRole, isRoomOwner: true, isSelf: false, isPlatformOwner: false, ...rest,
});
const admin = (actorRole, targetRole, rest = {}) => canKickCommunityChatUser({
  actorRole, targetRole, isRoomOwner: false, isSelf: false, isPlatformOwner: false, ...rest,
});

assert.equal(roomOwner('user'), true);
assert.equal(roomOwner('vip'), true);
assert.equal(roomOwner('operator'), true);
assert.equal(roomOwner('admin'), false);
assert.equal(roomOwner('management'), false);
assert.equal(roomOwner('superadmin'), false);
assert.equal(roomOwner(null), false);
assert.equal(admin('admin', 'operator'), true);
assert.equal(admin('admin', 'management'), false);
assert.equal(admin('management', 'admin'), true);
assert.equal(admin('superadmin', 'superadmin'), true);
assert.equal(roomOwner('user', { isSelf: true }), false);
assert.equal(admin('superadmin', 'user', { isPlatformOwner: true }), false);
console.log('PASS room kicks respect operator scope, role hierarchy, and owner protection');

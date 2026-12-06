import assert from 'node:assert/strict';
import { isWriterChatGuestRouteAllowed } from '../src/lib/writer-chat-guest-auth.ts';

const thread = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const message = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const allowed = [
  ['GET', '/community-chat/messages'],
  ['GET', '/community-chat-events'],
  ['PUT', '/community-chat/preferences'],
  ['POST', '/community-chat/messages'],
  ['POST', '/community-chat/uploads'],
  ['POST', `/community-chat/uploads/${thread}/complete`],
  ['GET', `/community-chat/media/${thread}`],
  ['GET', '/conversations'],
  ['POST', '/conversations'],
  ['GET', `/conversations/${thread}`],
  ['DELETE', `/conversations/${thread}`],
  ['PUT', `/conversations/${thread}/block`],
  ['GET', `/conversations/${thread}/messages`],
  ['GET', `/conversations/${thread}/changes`],
  ['GET', `/conversations/${thread}/sync`],
  ['POST', `/conversations/${thread}/messages`],
  ['DELETE', `/conversations/${thread}/messages/${message}`],
  ['PUT', `/conversations/${thread}/read`],
  ['PUT', `/conversations/${thread}/typing`],
];
for (const [method, path] of allowed) {
  assert.equal(isWriterChatGuestRouteAllowed({ method, path }), true, `${method} ${path} should be available to an active guest`);
}

const denied = [
  ['GET', '/message-events'],
  ['GET', '/social-notifications'],
  ['POST', `/conversations/${thread}/photo-uploads`],
  ['POST', '/admin/accounts'],
  ['PUT', `/conversations/${thread}/role`],
  ['GET', '/community-chat/admin/mutes'],
  ['GET', '/community-chat/media/not-a-uuid'],
];
for (const [method, path] of denied) {
  assert.equal(isWriterChatGuestRouteAllowed({ method, path }), false, `${method} ${path} must remain account-only`);
}
console.log('PASS guest-token access stays limited to writer-room and direct-message routes');

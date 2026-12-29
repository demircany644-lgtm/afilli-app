import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isFullscreenChatPath } from '../lib/fullscreen-chat.ts';
import * as privacy from '../lib/writer-chat-privacy.ts';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('Afilli writer room explains the automatic guest nickname and shared-room visibility', () => {
  const copy = [privacy.WRITER_CHAT_PRIVACY_SUMMARY,
    ...privacy.WRITER_CHAT_PRIVACY_SECTIONS.map(section => section.text)].join(' ');
  assert.match(copy, /Afilli’nin kendi ortak odası/);
  assert.match(copy, /otomatik bir lakap/);
  assert.match(copy, /diğer katılımcılar/);
  assert.match(copy, /kayıt gerekmez/);
  assert.match(copy, /Android cihaz/);
});

test('writer-chat entry opens the canonical Afilli main room', () => {
  const messages = read('app/messages.tsx');
  assert.match(messages, /testID="messages-choice-private"/);
  assert.match(messages, /go\('\/messages-inbox'\)/);
  assert.match(messages, /testID="messages-choice-writer-chat"/);
  assert.match(messages, /go\('\/android-web-chat\?from=messages'\)/);
  assert.match(read('app/messages-inbox.tsx'), /MessagesInboxScreen as default/);
  const route = read('app/writer-chat.tsx');
  assert.match(route, /CommunityChatScreen writerOnly guestSession=\{guest\}/);
  assert.match(route, /getWriterChatGuestSession/);
  assert.match(route, /Platform\.OS !== 'android'/);
  const chat = read('app/community-chat.tsx');
  assert.match(chat, /const initialRoomId = writerOnly \|\| requestedRoomId === WRITER_CHAT_ROOM_ID\s*\? SHARED_ROOM_ID/);
  assert.match(chat, /writerOnly \|\| selectedRoomId === SHARED_ROOM_ID && selectedRoomAvailable \? 'Afilli – Ana Sohbet 1'/);
  assert.match(chat, /\.filter\(room => room\.id !== WRITER_CHAT_ROOM_ID\)/);
  assert.doesNotMatch(route, /Minnit|organizations\.minnit|WriterChatFrame/);
  assert.equal(isFullscreenChatPath('/writer-chat'), true);
  assert.equal(isFullscreenChatPath('/community-chat'), true);
  assert.equal(isFullscreenChatPath('/messages'), false);
});

test('guest sessions stay on-device and use the Afilli API rather than an external chat provider', () => {
  const guest = read('lib/writer-chat-guest.ts');
  assert.match(guest, /SecureStore/);
  assert.match(guest, /\/api\/community-chat\/guest-session/);
  assert.match(guest, /X-Afilli-Chat-Guest/);
  assert.doesNotMatch(guest, /minnit|https?:\/\//i);
  const chat = read('app/community-chat.tsx');
  assert.match(chat, /WRITER_CHAT_ROOM_ID/);
  assert.match(chat, /guestMode/);
  assert.match(chat, /writer-chat-register/);
});

test('writer guests can use private text messages without leaving the room', () => {
  const chat = read('app/community-chat.tsx');
  const messages = read('components/profile/WriterGuestMessages.tsx');
  assert.match(chat, /WriterGuestMessages visible=\{guestMessagesOpen\}/);
  assert.match(chat, /testID="writer-chat-guest-inbox"/);
  assert.match(chat, /<WriterGuestMessages visible=\{guestMessagesOpen\}[\s\S]*initialConversationId=\{guestConversationId\}/);
  assert.match(chat, /writer-chat-guest-inbox/);
  assert.match(messages, /sendConversationMessage/);
  assert.match(messages, /setDirectMessagePeerBlock/);
  assert.match(messages, /karşılıklı özel mesaj erişimi kapanacak/);
  assert.match(messages, /hideConversationFromInbox/);
  const auth = read('../api-server/src/lib/writer-chat-guest-auth.ts');
  assert.match(auth, /community-chat\/uploads/);
  assert.match(auth, /conversations/);
  assert.doesNotMatch(auth, /message-events/);
});

test('the writer room allows photo, GIF, and voice but keeps book sharing and replies disabled', () => {
  const chat = read('app/community-chat.tsx');
  const routes = read('../api-server/src/routes/community-chat.ts');
  assert.match(chat, /\{attachOpen \?/);
  assert.match(chat, /community-photo-pick/);
  assert.match(chat, /community-voice-start/);
  assert.match(chat, /community-gif-open/);
  assert.match(chat, /\{!writerOnly \? <Pressable testID="community-book-pick"/);
  assert.match(routes, /if \(roomId === COMMUNITY_CHAT_WRITER_ROOM_ID && \(input\.bookId \|\| input\.replyToId\)\)/);
  assert.doesNotMatch(routes, /Yazar Sohbeti odasında yalnızca yazılı mesaj gönderilebilir/);
});

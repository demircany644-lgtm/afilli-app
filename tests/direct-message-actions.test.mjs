import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const messages = readFileSync(new URL('../app/messages.tsx', import.meta.url), 'utf8');
const chat = readFileSync(new URL('../app/chat/[id].tsx', import.meta.url), 'utf8');
const thread = readFileSync(new URL('../lib/useDirectThread.ts', import.meta.url), 'utf8');
const directMessages = readFileSync(new URL('../context/DirectMessagesContext.tsx', import.meta.url), 'utf8');
const community = readFileSync(new URL('../context/CommunityContext.tsx', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../context/AuthContext.tsx', import.meta.url), 'utf8');
const profileHooks = readFileSync(new URL('../components/profile/hooks.ts', import.meta.url), 'utf8');
const profileSettings = readFileSync(new URL('../app/profile-settings.tsx', import.meta.url), 'utf8');
const webAccountSettings = readFileSync(new URL('../afilli-web/src/pages/account-settings.tsx', import.meta.url), 'utf8');

test('the inbox shows real conversations without sample conversation cards', () => {
  assert.doesNotMatch(messages, /SampleConversations|messages-sample|Örnek sohbetler/);
  assert.match(messages, /<FlatList data=\{items\} keyExtractor=\{\(c\) => c\.id\}/);
});

test('only the private-message inbox reveals its own-list delete action on long press', () => {
  assert.match(messages, /delayLongPress=\{450\} onLongPress=\{\(\) => \{[^}]*setActionsVisible\(true\)/);
  assert.match(messages, /testID=\{`conversation-delete-open-\$\{c\.id\}`\}/);
  assert.match(messages, /testID=\{`conversation-delete-confirm-\$\{c\.id\}`\}/);
  assert.match(messages, /Yalnızca senin listenden kaldırılır\./);
  assert.match(messages, /hideConversationFromInbox\(id, actorRequest\(userId\)\)/);
  assert.doesNotMatch(chat, /conversation-delete-open|hideConversationFromInbox/);
});

test('each direct-message bubble has a three-dot menu with sender-safe actions', () => {
  assert.match(chat, /testID=\{'chat-message-options-' \+ m\.id\}/);
  assert.match(chat, /<Feather name="more-horizontal"/);
  assert.match(chat, /testID=\{'chat-action-delete-' \+ m\.id\}/);
  assert.match(chat, /Mesajı sil/);
  assert.match(chat, /testID=\{'chat-action-block-' \+ m\.id\}/);
  assert.match(chat, /Mesajlaşmayı engelle/);
  assert.match(chat, /Diğer kişi mesajı ve tepkileri görmeye devam edecek/);
  assert.match(chat, /Birbirinizin profillerini, sohbet geçmişini ve etkileşim kayıtlarını/);
  assert.match(chat, /t\.deleteMessage\(m\)/);
});

test('direct messages expose a reaction picker and persist account-owned emoji choices', () => {
  assert.match(chat, /testID=\{'chat-message-react-open-' \+ m\.id\}/);
  assert.match(chat, /testID=\{'chat-message-reactions-' \+ m\.id\}/);
  assert.match(chat, /testID=\{`chat-message-react-\$\{m\.id\}-\$\{emoji\}`\}/);
  assert.match(chat, /t\.reactToMessage\(m, selected \? null : emoji\)/);
  assert.match(thread, /setConversationMessageReaction\(id, message\.id, \{ emoji \}/);
  assert.match(thread, /merge\(\[updated\]\)/);
});

test('switching accounts clears private-message caches and remounts identity-bound state', () => {
  assert.match(auth, /queryClient\.clear\(\); setUser\(result\.user\)/);
  assert.match(auth, /token\.current = null; queryClient\.clear\(\); setUser\(null\)/);
  assert.match(community, /if \(previous\.current !== undefined && previous\.current !== userId\) \{\s*queryClient\.clear\(\)/);
  assert.match(community, /<React\.Fragment key=\{userId \?\? 'guest'\}>/);
  assert.match(directMessages, /const owner = ready && accessMode === 'normal' \? userId : null/);
  assert.match(directMessages, /<AccountMessages key=\{ready \? owner \?\? 'guest' : 'pending'\} owner=\{owner\}>/);
  assert.match(profileHooks, /return \(ready \? userId \?\? 'guest' : 'pending'\) \+ \(extra \? ':' \+ extra : ''\)/);
  assert.match(chat, /const key = useIdentityKey\(id\);[\s\S]*return <Chat key=\{key\} id=\{id\} \/>;/);
  assert.match(thread, /const alive = useOwnerGuard\(owner\)/);
  assert.match(thread, /if \(!alive\(\)\) return false;/);
});

test('blocked peers are removed from the transcript and handled through person-scoped controls', () => {
  assert.match(chat, /const conversationBlocked = !!conv\.data\?\.blockedByMe \|\| !!conv\.data\?\.blockedMe/);
  assert.match(thread, /setDirectMessagePeerBlock\(conversation\.peer\.id, \{ blocked \}/);
  assert.match(thread, /denied\.current = true;[\s\S]*setMessages\(\[\]\);[\s\S]*setPending\(\[\]\)/);
  assert.match(thread, /setError\(\{ status: 403 \}\)/);
  assert.match(chat, /Engeli Ayarlar'dan kaldırabilirsin/);
  assert.doesNotMatch(chat, /Mesajı her iki taraftan silinecek/);
});

test('mobile and web account settings list only the current account’s blocks and remove one direction', () => {
  for (const settings of [profileSettings, webAccountSettings]) {
    assert.match(settings, /useGetDirectMessageBlocks/);
    assert.match(settings, /getGetDirectMessageBlocksQueryKey/);
    assert.match(settings, /useSetDirectMessagePeerBlock/);
    assert.match(settings, /data: \{ blocked: false \}/);
    assert.match(settings, /Sohbet geçmişi/);
    assert.match(settings, /invalidateQueries\(\{ queryKey: blocksKey \}\)/);
    assert.match(settings, /invalidateQueries\(\{ queryKey: conversationsKey \}\)/);
  }
  assert.match(profileSettings, /scoped\(getGetDirectMessageBlocksQueryKey\(\), userId\)/);
  assert.match(webAccountSettings, /\{ as: userId \}/);
  assert.match(profileSettings, /settings-direct-message-blocks-search/);
  assert.match(webAccountSettings, /input-direct-message-blocks-search/);
});

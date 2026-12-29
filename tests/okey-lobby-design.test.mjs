import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const lobby = readFileSync(new URL('../app/okey.tsx', import.meta.url), 'utf8');
const vipExpiry = readFileSync(new URL('../lib/okey-vip-expiry.ts', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
const table = readFileSync(new URL('../app/okey/[id].tsx', import.meta.url), 'utf8');
const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
const messages = readFileSync(new URL('../app/messages.tsx', import.meta.url), 'utf8');

test('Okey lobby exposes the screenshot game-mode and table-visibility choices', () => {
  assert.match(lobby, /button-mode-single/);
  assert.match(lobby, /button-mode-pairs/);
  assert.match(lobby, /button-visibility-public/);
  assert.match(lobby, /button-visibility-invite/);
  assert.match(lobby, /data: \{ mode, visibility \}/);
  assert.match(lobby, /visibility === 'invite' \? \{ inviteToken: result\.inviteToken \}/);
});

test('Okey browser sessions authenticate Socket.IO with the existing session cookie', () => {
  for (const screen of [lobby, table]) {
    assert.match(screen, /!token && Platform\.OS !== 'web'/);
    assert.match(screen, /auth: token \? \{ token \} : \{\}/);
    assert.match(screen, /withCredentials: true/);
  }
});

test('Okey lobby renders the real open-table and score tabs', () => {
  assert.match(lobby, /tab-open-tables/);
  assert.match(lobby, /tab-okey-scores/);
  assert.match(lobby, /useGetOkeyScores/);
  assert.match(lobby, /panel-okey-scores/);
  assert.match(lobby, /button-retry-okey-scores/);
});

test('Okey lobby warns accessibly only for an active VIP expiring within three days', () => {
  assert.match(lobby, /useGetOkeyAccess/);
  assert.match(lobby, /getGetOkeyAccessQueryKey/);
  assert.match(lobby, /okeyAccessQuery\.data\?\.isVip \?\? false/);
  assert.match(lobby, /okeyAccessQuery\.data\?\.vipExpiresAt \?\? null/);
  assert.match(vipExpiry, /remainingMs <= 0 \|\| remainingMs > THREE_DAYS_MS/);
  assert.match(lobby, /notice-okey-vip-expiring/);
  assert.match(lobby, /accessibilityRole="alert"/);
  assert.match(lobby, /accessibilityLiveRegion="polite"/);
});

test('Okey lobby keeps the native bottom navigation while active tables remain immersive', () => {
  assert.match(layout, /const okeyLobby = pathname === '\/okey'/);
  assert.ok(layout.includes('const immersiveOkeyTable = /^\\/okey\\/[^/]+$/.test(pathname);'));
  assert.match(layout, /!immersiveOkeyTable \? <BottomNavigation \/>/);
  assert.match(layout, /okeyLobby \? OKEY_LOBBY_PALETTE\.background/);
});

test('invite-only tables retain a shareable app link for the seated owner', () => {
  assert.match(table, /Linking\.createURL\(`\/okey\/\$\{encodeURIComponent\(id\)\}\?inviteToken=/);
  assert.match(table, /Share\.share\(\{ message:/);
  assert.match(table, /table\.visibility === 'invite' && inviteToken/);
  assert.match(table, /button-share-okey-invite/);
});

test('Okey game table matches the lounge layout and keeps opponent tiles concealed', () => {
  assert.match(table, /okey-room-background\.jpg/);
  assert.match(table, /okey-table-background-mobile\.jpg/);
  assert.match(table, /resizeMode="cover"/);
  assert.match(table, /getOkeyBackgroundVariant\(width, height\)/);
  assert.match(table, /region-okey-two-row-hand/);
  assert.match(table, /handRows\.map/);
  assert.match(table, /tileBack/);
  assert.match(table, /taşları kapalı/);
  assert.match(table, /region-okey-online-roster/);
  assert.match(table, /player\.isOnline \? 'Çevrimiçi' : 'Çevrimdışı'/);
  assert.match(table, /button-open-okey-roster/);
  assert.match(table, /button-open-okey-room-menu/);
  assert.match(table, /button-draw-discard/);
  assert.match(table, /button-open-okey-roster-toolbar/);
  assert.match(table, /status-okey-waiting-players/);
});

test('seated waiting players get chat, roster, invite, and exit instead of disabled moves', () => {
  assert.match(table, /const canChat = table\?\.status === 'waiting' \|\| table\?\.status === 'playing'/);
  assert.match(table, /\{canChat && myPlayer \? <Pressable testID="button-open-okey-chat"/);
  assert.match(table, /onPress=\{\(\) => \{ setChatError\(''\); setChatOpen\(true\); \}\}/);
  assert.match(table, /table\.status === 'playing' && myPlayer \? <>[\s\S]*button-draw-wall[\s\S]*button-draw-discard[\s\S]*button-discard-okey-tile/);
  assert.match(table, /button-request-leave-okey/);
  assert.match(table, /\{myPlayer && table\.status === 'waiting' && inviteToken/);
});

test('Okey was moved from the home shortcut row below Writer Chat in Messages', () => {
  assert.doesNotMatch(home, /key: 'okey'|pill-okey/);
  const writerChoice = messages.indexOf('testID="messages-choice-writer-chat"');
  const okeyChoice = messages.indexOf('testID="messages-choice-okey"');
  assert.ok(writerChoice >= 0 && okeyChoice > writerChoice);
  assert.match(messages, /onPress=\{\(\) => go\('\/okey'\)\}/);
  assert.match(messages, /ScrollView style=\{\{ flex: 1 \}\} contentContainerStyle=\{st\.centerScroll\}/);
});

test('Okey table chat displays system presence updates without clearing them', () => {
  assert.match(table, /kind === 'system' \? 'system' : 'user'/);
  assert.match(table, /message\.kind === 'system'/);
  assert.match(table, /filter\(\(message\) => message\.kind === 'system'\)/);
  assert.match(table, /okey:presence:changed/);
  assert.match(table, /okey:chat:send/);
});

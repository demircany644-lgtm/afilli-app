import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getCommunityChatScrollIntent } from '../lib/community-chat-scroll.ts';
import { mergeCommunityChatChanges } from '../lib/community-chat-changes.ts';

const source = readFileSync(new URL('../app/community-chat.tsx', import.meta.url), 'utf8');
const contrastSource = readFileSync(new URL('../lib/community-chat-contrast.ts', import.meta.url), 'utf8');
const homeSource = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
const restrictionsSource = readFileSync(new URL('../components/profile/AdminAccountRestrictions.tsx', import.meta.url), 'utf8');
const communityChatApiSource = readFileSync(new URL('../../api-server/src/routes/community-chat.ts', import.meta.url), 'utf8');
const communityChatEventsSource = readFileSync(new URL('../../api-server/src/lib/community-chat-events.ts', import.meta.url), 'utf8');
const adminPanelSource = readFileSync(new URL('../app/admin.tsx', import.meta.url), 'utf8');

test('community messages use chronological order and a normal non-inverted list', () => {
  assert.match(source, /const left = BigInt\(a\.sequence\), right = BigInt\(b\.sequence\);[\s\S]*left > right \? 1 : -1/);
  assert.match(source, /<FlatList testID="community-messages" data=\{rows\} ref=\{messagesListRef\}/);
  assert.doesNotMatch(source, /<FlatList testID="community-messages"[^>]*\binverted\b/);
  assert.match(source, /messagesListRef\.current\?\.scrollToEnd/);
  assert.match(source, /onContentSizeChange=\{\(\) => \{[\s\S]*messagesAtBottom\.current/);
  assert.match(source, /onScroll=\{\(\{ nativeEvent \}\) => \{[\s\S]*messagesAtBottom\.current = contentSize\.height - layoutMeasurement\.height - contentOffset\.y <= 48/);
});

test('the home quick-action row omits the Messages shortcut', () => {
  assert.doesNotMatch(homeSource, /\{ key: 'cht', label: 'Mesajlar', href: '\/messages' \}/);
  assert.doesNotMatch(homeSource, /router\.navigate\('\/messages'\)|p\.key === 'cht'/);
  assert.match(homeSource, /const PILLS = \[/);
  assert.doesNotMatch(homeSource, /key: 'okey'|pill-okey/);
  assert.match(source, /const COMMUNITY_CHAT_CONTENT_VISIBLE = true;/);
  assert.match(homeSource, /testID=\{'pill-' \+ p\.key\}/);
  assert.match(source, /if \(!COMMUNITY_CHAT_CONTENT_VISIBLE\) \{\s*return <View style=\{\{ flex: 1, backgroundColor: magazine\.background \}\} \/>;/);
});

test('community controls sit beside Afilli as icon-only buttons', () => {
  assert.match(source, /writerOnly \|\| selectedRoomId === SHARED_ROOM_ID && selectedRoomAvailable \? 'Afilli – Ana Sohbet 1'/);
  assert.match(source, /testID="community-online-open"[\s\S]*<Feather name="users"/);
  assert.match(source, /testID="community-radio"[\s\S]*<Feather name=\{radioStatus\.playing \? 'volume-2' : 'radio'\}/);
  assert.match(source, /testID="community-admin"[\s\S]*<Feather name="settings"/);
  assert.match(source, /testID="community-menu"[\s\S]*<Feather name="more-horizontal"/);
  assert.doesNotMatch(source, />\s*(?:\d+\s*)?çevrimiçi|>Radyo<|>Yönetim<|>Menü</);
  assert.doesNotMatch(source, /styles\.roomActions|styles\.roomActionText/);
  assert.match(source, /<View style=\{\[styles\.menuCard, \{ top: topSafeHeight \+ 55,/);
});

test('admin background selection previews locally and saves the selected shared settings', () => {
  assert.match(source, /const bubbleColor = selectedRoomColorOption\?\.color \?\? roomBackground;/);
  assert.match(source, /<SharedBackground id=\{selectedRoomColorOption \? null : roomBackgroundUpload\} owner=\{owner\} refreshKey=\{settings\.dataUpdatedAt\} \/>/);
  assert.match(source, /updateSettings\.mutateAsync\(\{ data: \{ backgroundColor: bgColor, backgroundUploadId: bgUpload \} \}\)/);
  assert.match(source, /queryClient\.setQueryData\(settingsKey, saved\)/);
  assert.match(source, /testID=\{`community-background-\$\{color\}`\}/);
});

test('authorized Android chat users have an in-app route to the existing protected admin panel', () => {
  assert.match(source, /testID="community-open-admin-panel"/);
  assert.match(source, /\['operator', 'admin', 'management', 'superadmin'\]\.includes\(auth\.role\)/);
  assert.match(source, /router\.push\('\/admin'\)/);
  assert.match(adminPanelSource, /Bu sayfa yöneticilere özel/);
  assert.match(adminPanelSource, /!\['operator', 'admin', 'management', 'superadmin'\]\.includes\(o\.role\)/);
});

test('every signed-in CHT user can save an account-only named room color', () => {
  const palette = source.match(/const ROOM_COLOR_OPTIONS = \[([\s\S]*?)\] as const/)?.[1] ?? '';
  for (const [key, label] of [
    ['blue', 'Gri'], ['purple', 'Açık mor'], ['ice_blue', 'Açık mavi'], ['orange', 'Krem'], ['burgundy', 'Siyah'],
  ]) {
    assert.match(palette, new RegExp(`key: '${key}', label: '${label}'`));
  }
  assert.match(source, /const preferencesKey = useMemo\(\(\) => scoped\(getGetCommunityChatPreferencesQueryKey\(\), owner\), \[owner\]\)/);
  assert.match(source, /useGetCommunityChatPreferences\([\s\S]*request: actorRequest\(owner\)/);
  assert.match(source, /useSetCommunityChatPreferences\(\{ request: actorRequest\(owner\) \}\)/);
  assert.match(source, /roomColor: roomColorDraft/);
  assert.match(source, /testID=\{`community-personal-color-\$\{option\.key\}`\}/);
  assert.match(source, /accessibilityLabel=\{`\$\{option\.label\} oda rengi`\}/);
  assert.match(source, /const bubbleColor = selectedRoomColorOption\?\.color \?\? roomBackground/);
  assert.match(source, /testID="community-admin" accessibilityRole="button" accessibilityLabel="Oda ayarları"/);
});

test('personal CHT colors persist across room changes and reset to that room background', () => {
  assert.match(source, /const preferencesKey = useMemo\(\(\) => scoped\(getGetCommunityChatPreferencesQueryKey\(\), owner\), \[owner\]\)/);
  assert.match(source, /useGetCommunityChatPreferences\(\{ query: \{ queryKey: preferencesKey, staleTime: 60000 \}, request: actorRequest\(owner\) \}\)/);
  assert.match(source, /const selectedRoomColor = roomColorDraft \?\? resolvedPersonalRoomColor\(preferences\.data\?\.roomColor\)/);
  assert.match(source, /const roomBackground = backgroundDraftRoom === selectedRoomId \? bgColor : settings\.data\?\.backgroundColor \?\? P\.background/);
  assert.match(source, /const bubbleColor = selectedRoomColorOption\?\.color \?\? roomBackground/);
  assert.match(source, /<SharedBackground id=\{selectedRoomColorOption \? null : roomBackgroundUpload\} owner=\{owner\} refreshKey=\{settings\.dataUpdatedAt\} \/>/);
  assert.match(source, /updatePreferences\.mutateAsync\(\{ data: \{ roomColor: null \} \}\)/);
  assert.match(source, /testID="community-personal-color-reset"/);
});

test('native chat settings expose server-saved membership personalization and a safe close target', () => {
  for (const preference of ['bubbleTheme', 'textColor', 'font', 'effect', 'avatarFrame']) {
    assert.match(source, new RegExp(`key: '${preference}'`));
  }
  assert.match(source, /useUpdateCommunityChatMembershipPreferences\(\{ request: actorRequest\(owner\) \}\)/);
  assert.match(source, /selectedRoomId === SHARED_ROOM_ID \? <>[\s\S]*?CHAT_MEMBERSHIP_APPEARANCE_OPTIONS/);
  assert.match(source, /canUseChatMembershipFeature\(option\.featureKey\)/);
  assert.match(source, /requiresPremiumPalette && !canUseMembershipPalette/);
  assert.match(source, /updateChatMembershipAppearance\.isPending/);
  assert.match(source, /queryClient\.setQueryData\(membershipKey,[\s\S]*?preferences: saved/);
  assert.match(source, /queryClient\.invalidateQueries\(\{ queryKey: membershipKey \}\)/);
  assert.match(source, /testID="community-settings-close" accessibilityRole="button" accessibilityLabel="Sohbet ayarlarını kapat" hitSlop/);
  assert.match(source, /paddingBottom: Math\.max\([\s\S]*?insets\.bottom/);
});

test('native chat reloads shared photos after reconnect and hides a previous upload ID', () => {
  assert.match(source, /if \(event\.kind === 'ready'\) \{[\s\S]*?invalidateQueries\(\{ queryKey: settingsKey \}\)/);
  assert.match(source, /function SharedBackground\(\{ id, owner, refreshKey \}/);
  assert.match(source, /setBackground\(null\);[\s\S]*?getCommunityChatMedia\(id,[\s\S]*?await file\.write\([\s\S]*?setBackground\(\{ id, uri: objectUrl \}\)/);
  assert.match(source, /}, \[id, owner, refreshKey\]\)/);
  assert.match(source, /background\?\.id === id \? <Image source=\{\{ uri: background\.uri \}\}/);
  assert.match(source, /<SharedBackground id=\{selectedRoomColorOption \? null : roomBackgroundUpload\} owner=\{owner\} refreshKey=\{settings\.dataUpdatedAt\} \/>/);
});

test('administrators can close and reopen user rooms while owners get private durable notices', () => {
  assert.match(source, /useGetAdminCommunityChatRooms\(adminRoomsParams, \{\s*query: \{ enabled: !!state\.data\?\.isSuperAdmin/);
  assert.match(source, /useCloseAdminCommunityChatRoom\(\{ request: actorRequest\(owner\) \}\)/);
  assert.match(source, /useReopenAdminCommunityChatRoom\(\{ request: actorRequest\(owner\) \}\)/);
  assert.match(source, /useReadCommunityChatRoomNotices\(\{ request: actorRequest\(owner\) \}\)/);
  assert.match(source, /roomNotices \?\? \[\]\)\.map\(notice =>/);
  assert.match(source, /community-room-notices-read/);
  assert.match(source, /\{isSuperAdmin \? <>[\s\S]*TÜM SOHBET ODALARI[\s\S]*community-room-close-/);
  assert.match(source, /closeAdminRoom\.mutate\(\{ roomId: roomToClose\.id, data: \{ clientId: attempt\.clientId \} \}/);
  assert.match(source, /community-room-reopen-\$\{room\.id\}/);
  assert.match(source, /reopenAdminRoom\.mutate\(\{ roomId: room\.id, data: \{ clientId: attempt\.clientId \} \}/);
  assert.match(source, /testID="community-room-close-confirmation"/);
  assert.match(source, /Oda isteği ve eski mesajlar silinmez\./);
  assert.match(source, /queryClient\.invalidateQueries\(\{ queryKey: adminRoomsKey \}\)/);
});

test('eligible chat moderators can open audited account bans and mutes without exposing higher roles', () => {
  assert.match(source, /function canManageChatAccount\(actorRole: string \| null \| undefined, targetRole: string \| null \| undefined\)/);
  assert.match(source, /isAdmin && item\.id !== owner && \(isGuest \|\| canManageChatAccount\(auth\.role, item\.staff\?\.role\)\)/);
  assert.match(source, /<AdminAccountRestrictions userId=\{owner\} targetId=\{moderate\.id\} \/>/);
  assert.match(source, /moderateScope === 'global' && moderate\?\.canManageAccount/);
  assert.match(source, /community-chat-moderation-/);
  assert.match(restrictionsSource, /admin-account-moderation-/);
});

test('room operators and eligible administrators can eject a user without a rejoin restriction', () => {
  assert.match(source, /useKickCommunityChatRoomUser/);
  assert.match(source, /const canKickTarget = !item\.isBot && item\.id !== owner && \(isAdmin/);
  assert.match(source, /testID="community-kick-confirmation"/);
  assert.match(source, /Yeniden hemen katılabilir; mesajları silinmez/);
  assert.match(source, /kick:\(\[0-9a-f\]/);
  assert.match(communityChatApiSource, /router\.post\('\/community-chat\/rooms\/:roomId\/kicks\/:userId'/);
  assert.match(communityChatApiSource, /canKickCommunityChatUser\(/);
  assert.match(communityChatApiSource, /community_chat\.room_user_kick/);
  assert.match(communityChatEventsSource, /subscribers\.get\(event\.targetUserId\)/);
});

test('room requests stay free and only superadmins can manage them', () => {
  assert.match(source, /useGetAdminCommunityChatRoomRequests\(\{\s*query: \{ enabled: !!state\.data\?\.isSuperAdmin/);
  assert.match(source, /\{isSuperAdmin \? <>[\s\S]*ÜCRETSİZ ODA İSTEKLERİ/);
  assert.match(source, /testID="community-room-request-submit"[\s\S]*Yöneticiye gönder/);
  assert.match(source, /İstek ücretsizdir\. Yönetici açıkça onaylamadan oda oluşturulmaz\./);
  assert.match(source, /useCancelAdminCommunityChatRoomRequest/);
  assert.doesNotMatch(source, /useGetCommunityChatRoomPaymentSettings|paymentInDraft|ODA ÜCRETİ VE ÖDEME BİLGİLERİ/);
});

test('selected-room clearing uses a visible confirmation and refreshes the open chat', () => {
  assert.match(source, /const showClear = \(\) => \{ setPanelError\(null\); setClearConfirmOpen\(true\); \};/);
  assert.match(source, /testID="community-clear-confirmation"/);
  assert.match(source, /testID="community-clear-confirm"/);
  assert.match(source, /Odadaki tüm aktif mesajlar herkesten kaldırılır\. Bu işlem geri alınamaz\./);
  assert.match(source, /clearRoom\.mutate\(\{ data: \{ clientId: randomUUID\(\) \}, params: \{ roomId: selectedRoomId \} \}, \{\s*onSuccess: async \(\) => \{\s*await syncChanges\(\);/);
  assert.match(source, /queryClient\.invalidateQueries\(\{ queryKey: messagesKey \}\)/);
  assert.doesNotMatch(source, /Alert\.alert\('Sohbeti temizle'/);
});

test('one room-clear event hides the old pages but preserves new messages and individual tombstones', () => {
  assert.match(source, /if \(item\.type === 'system'\) return <View testID=\{`community-clear-event-\$\{item\.id\}`\}/);
  assert.match(source, /systemNoticeText,[\s\S]*\{item\.body\}/);
  assert.match(source, /clearRoom\.mutate\(\{ data: \{ clientId: randomUUID\(\) \}, params: \{ roomId: selectedRoomId \} \}/);
  const oldLatest = Array.from({ length: 50 }, (_, index) => ({
    id: `old-${index + 51}`, sequence: String(100 - index), type: 'text', body: 'old',
  }));
  const oldHistory = Array.from({ length: 50 }, (_, index) => ({
    id: `older-${index}`, sequence: String(50 - index), type: 'text', body: 'old',
  }));
  const clear = { id: 'clear', sequence: '101', changeSequence: '301', type: 'system', body: 'Sohbet temizlendi' };
  const newest = { id: 'newest', sequence: '103', changeSequence: '303', type: 'text', body: 'yeni mesaj' };
  const deleted = { id: 'deleted', sequence: '102', changeSequence: '302', type: 'text', body: '', deletedAt: '2026-12-01T00:00:00Z' };
  const result = mergeCommunityChatChanges(oldLatest, oldHistory, [clear, newest, deleted], '51');
  assert.deepEqual(result.items.map((item) => item.id), ['newest', 'deleted', 'clear']);
  assert.equal(result.nextCursor, null);
  assert.deepEqual(result.olderRows, []);
  assert.ok(result.items.some((item) => item.id === 'deleted' && item.deletedAt),
    'An individual message tombstone newer than the room clear must remain visible.');
});

test('new messages preserve an older reading position while own sends follow the latest', () => {
  assert.match(source, /getCommunityChatScrollIntent\(/);
  assert.match(source, /if \(scrollIntent !== 'stay'\)/);
  let scrollOffset = 320;
  const remotePostIntent = getCommunityChatScrollIntent('150', '151', false, 'synthetic-peer', 'synthetic-reader');
  if (remotePostIntent !== 'stay') scrollOffset = 0;
  assert.equal(remotePostIntent, 'stay');
  assert.equal(scrollOffset, 320, 'A remote post must not move a reader who is viewing older messages');
  assert.equal(
    getCommunityChatScrollIntent('151', '152', false, 'synthetic-reader', 'synthetic-reader'),
    'follow-latest',
  );
  assert.equal(getCommunityChatScrollIntent('152', '153', true, 'synthetic-peer', 'synthetic-reader'), 'follow-latest');
  assert.equal(getCommunityChatScrollIntent('153', '153', true, 'synthetic-peer', 'synthetic-reader'), 'stay');
  assert.equal(getCommunityChatScrollIntent(null, '150', false, 'synthetic-peer', 'synthetic-reader'), 'initial');
});

test('the chat composer expands, caps its height, and scrolls longer drafts internally', () => {
  assert.match(source, /const MIN_COMPOSER_HEIGHT = 40;/);
  assert.match(source, /const MAX_COMPOSER_HEIGHT = 160;/);
  assert.match(source, /onLayout=\{\(\{ nativeEvent \}\) => setChatViewportHeight/);
  assert.match(source, /const composerMaxHeight = Math\.max\([\s\S]*chatViewportHeight - fixedChatHeight/);
  assert.match(source, /onContentSizeChange=\{\(\{ nativeEvent \}\) => setComposerInputHeight\(Math\.max\(MIN_COMPOSER_HEIGHT, Math\.min\(composerMaxHeight, Math\.ceil\(nativeEvent\.contentSize\.height\)\)\)\)\}/);
  assert.match(source, /scrollEnabled=\{visibleComposerInputHeight >= composerMaxHeight\}/);
  assert.match(source, /height: visibleComposerInputHeight/);
  assert.match(source, /inputFrame: \{ flex: 1/);
  assert.match(source, /textAlignVertical="top"/);
});

test('the transcript uses the available screen without enlarging chat text', () => {
  assert.match(source, /transcriptContent: \{ flexGrow: 1, justifyContent: 'flex-end',[^}]*paddingVertical: 4/);
  assert.doesNotMatch(source, /styles\.guideline/);
  assert.doesNotMatch(source, /<FlatList horizontal data=\{online\.data\?\.items/);
  assert.match(source, /testID="community-online-open"/);
  assert.match(source, /sender: \{[^}]*fontSize: 12/);
  assert.match(source, /body: \{[^}]*fontSize: 14/);
  assert.match(source, /time: \{[^}]*fontSize: 9/);
  assert.ok(source.indexOf('<FlatList testID="community-messages"') < source.indexOf('<View style={[styles.composer'));
});

test('radio playback errors are visible and downloaded voice files finish writing first', () => {
  assert.match(source, /radioStatus\.error \? 'Yayın bağlantısı kurulamadı\. İnternetini kontrol edip tekrar dene\.'/);
  assert.match(source, /https:\/\/trkvz-radyolar\.ercdn\.net\/radyoturkuvaz\/playlist\.m3u8/);
  assert.match(source, /const radioPlayer = useAudioPlayer\(RADIO_URL\)/);
  assert.match(source, /const toggleRadio = \(\) => \{\s*if \(radio\) \{\s*radioPlayer\.pause\(\);\s*setRadio\(false\);\s*return;\s*\}\s*setRadio\(true\);\s*radioPlayer\.play\(\);\s*\};/);
  assert.match(source, /Radyo Turkuvaz · canlı yayın/);
  assert.doesNotMatch(source, /useEffect\(\(\) => \{\s*if \(radio\) radioPlayer\.play\(\)/);
  assert.match(source, /recorder\.record\(\{ forDuration: MAX_COMMUNITY_VOICE_MS \/ 1000 \}\)/);
  assert.match(source, /recordStopTimer\.current = setTimeout\(\(\) => stopRecordingRef\.current\(\), MAX_COMMUNITY_VOICE_MS\)/);
  assert.match(source, /await file\.write\(new Uint8Array\(await blob\.arrayBuffer\(\)\)\);/);
  assert.match(source, /if \(status\.error\) return <Pressable accessibilityRole="button" accessibilityLabel="Ses çalınamadı, tekrar dene"/);
  assert.match(source, /Mikrofon izni verilmedi\. Tekrar deneyebilir veya telefon ayarlarından açabilirsin\./);
  assert.match(source, /Mikrofon izni kapalı\. Telefon ayarlarından uygulama için mikrofon erişimini aç\./);
});

test('community message text and names render in normal left-to-right order', () => {
  assert.match(source, /sender: \{[^}]*writingDirection: 'ltr', textAlign: 'left'/);
  assert.match(source, /body: \{[^}]*writingDirection: 'ltr', textAlign: 'left'/);
  assert.match(source, /input: \{[^}]*writingDirection: 'ltr', textAlign: 'left'/);
  assert.doesNotMatch(source, /column-reverse|scaleY\(-1\)|rotate\(-180deg\)/);
});

test('all CHT messages show the sender and the three-dot interaction menu', () => {
  assert.match(source, /StyledNickname numberOfLines=\{1\}\s+nicknameColorOverride=\{senderColor\}\s+style=\{\[styles\.sender,[\s\S]*item\.sender\.nickname/);
  assert.match(source, /staff=\{item\.sender\.staff\}/);
  assert.match(source, /testID=\{`community-message-options-\$\{item\.id\}`\}/);
  assert.match(source, /testID=\{`community-message-react-open-\$\{item\.id\}`\}/);
  assert.match(source, /testID="community-message-like"/);
  assert.match(source, /testID=\{`community-message-react-\$\{emoji\}`\}/);
  assert.match(source, /testID="community-message-reply"/);
  assert.match(source, /replyTarget\?\.id \?\? null/);
  assert.match(source, /item\.replyCount > 0/);
});

test('message names and legacy staff colors receive readable contrast fallbacks', () => {
  assert.match(contrastSource, /export function readableForeground\(/);
  assert.match(source, /readableForeground\(item\.sender\.staff\?\.color \?\? item\.sender\.staffStyle\?\.nameColor \?\? item\.sender\.usernameColor/);
  assert.match(source, /readableForeground\(item\.sender\.staffStyle\?\.textColor, messageBubbleColor, messageDefaultTextColor\)/);
  assert.match(source, /nicknameColorOverride=\{senderColor\}/);
  assert.match(source, /nicknameColorOverride=\{readableForeground\(item\.replyTo\.sender\.staff\?\.color/);
});

test('native community chat queues overlapping syncs and keeps latest messages visible above keyboard', () => {
  assert.match(source, /const syncPending = useRef\(false\);/);
  assert.match(source, /if \(syncingChanges\.current\) \{[\s\S]*?syncPending\.current = true;/);
  assert.match(source, /if \(syncPending\.current\) \{[\s\S]*?syncPending\.current = false;[\s\S]*?syncChangesRef\.current\(\)/);
  assert.match(source, /Keyboard\.addListener\('keyboardDidShow'/);
});

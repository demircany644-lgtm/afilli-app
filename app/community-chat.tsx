import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Image, Keyboard, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Feather } from '@expo/vector-icons';
import { Redirect, router, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { ChatRoomWorkspace } from '@/components/ChatRoomWorkspace';
import { RoomLifecycleAttempts } from '@/lib/room-lifecycle-attempts';
import { fetch as expoFetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { randomUUID } from 'expo-crypto';
import { useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { getCommunityChatChanges, getCommunityChatEvents, getCommunityChatMedia, getCommunityChatMessages, getCommunityChatRoomRequestReceipt, getGetCommunityChatChangesQueryKey, getGetCommunityChatMessagesQueryKey, getGetCommunityChatOnlineQueryKey, getGetCommunityChatSettingsQueryKey, getGetCommunityChatPreferencesQueryKey, getGetCommunityChatStateQueryKey, getGetAdminCommunityChatMutesQueryKey, getGetCommunityChatRoomsQueryKey, getGetCommunityChatRoomMutesQueryKey, getGetAdminCommunityChatRoomRequestsQueryKey, getGetAdminCommunityChatRoomsQueryKey, getGetCommunityChatMembershipQueryKey, useGetCommunityChatMembership, useGetAfilliBotDailyQuota, getGetAfilliBotDailyQuotaQueryKey, useSetCommunityChatTyping, useGetCommunityChatMessages, useGetCommunityChatOnline, useGetCommunityChatSettings, useGetCommunityChatPreferences, useSetCommunityChatPreferences, useGetCommunityChatState, useGetCommunityChatRooms, useRequestCommunityChatRoom, useSendCommunityChatMessage, useRequestCommunityChatUpload, useCompleteCommunityChatUpload, useUpdateCommunityChatSettings, useDeleteCommunityChatMessage, useEditCommunityChatMessage, useClearCommunityChat, useGetAdminCommunityChatMutes, useGetAdminCommunityChatRoomRequests, useGetAdminCommunityChatRooms, useActChatRoomWorkspace, useCancelAdminCommunityChatRoomRequest, useCloseAdminCommunityChatRoom, useReopenAdminCommunityChatRoom, useCreateAdminCommunityChatRoom, useUpdateAdminCommunityChatRoom, useDeleteAdminCommunityChatRoom, useReadCommunityChatRoomNotices, useDecideAdminCommunityChatRoomRequest, useGetCommunityChatRoomMutes, useMuteCommunityChatRoomUser, useUnmuteCommunityChatRoomUser, useMuteCommunityChatUser, useUnmuteCommunityChatUser, useStartConversation, useSetCommunityChatMessageStylePermission, useSetCommunityChatMessageLike, useSetCommunityChatMessageReaction, useUpdateCommunityChatMembershipPreferences, type CommunityChatChangePage, type CommunityChatMessage, type CommunityChatMessagePage, type CommunityChatMessageReactionInputEmoji, type CommunityChatPreferencesInputRoomColor, type CommunityChatMembershipPreferencesInput, type StaffMessageTextColor, type CommunityChatRoom, type CommunityChatRoomColor, type MessageGif } from '@workspace/api-client-react';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { useCommunity } from '@/context/CommunityContext';
import { useAuth } from '@/context/AuthContext';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { GifPicker } from '@/components/profile/GifPicker';
import { GifMessage } from '@/components/profile/GifMessage';
import { BookPicker } from '@/components/bulletins/BookPicker';
import { WriterGuestMessages } from '@/components/profile/WriterGuestMessages';
import { AdminAccountRestrictions } from '@/components/profile/AdminAccountRestrictions';
import { useKickCommunityChatRoomUser } from '@workspace/api-client-react';
import { StyledNickname } from '@/components/profile/StyledNickname';
import { WriterCover } from '@/components/writer/parts';
import { useImageViewer } from '@/components/ui/FullScreenImageViewer';
import { ReplySwipe } from '@/components/profile/ReplySwipe';
import { F } from '@/components/ui';
import { useTheme } from '@/hooks/useTheme';
import { mediaUrl } from '@/components/bulletins/common';
import { mergeCommunityChatChanges } from '@/lib/community-chat-changes';
import { contrastRatio, readableForeground } from '@/lib/community-chat-contrast';
import { getCommunityChatScrollIntent } from '@/lib/community-chat-scroll';
import type { WriterChatGuestSession } from '@/lib/writer-chat-guest';
import type { StaffMessageBubbleColor } from '@workspace/api-client-react';

const RADIO_URL = 'https://trkvz-radyolar.ercdn.net/radyoturkuvaz/playlist.m3u8';
const PALETTE = [
  { label: 'Gri', color: '#808080' },
  { label: 'Açık mor', color: '#E6DDF2' },
  { label: 'Açık mavi', color: '#D8EAF5' },
  { label: 'Krem', color: '#F2E9D8' },
  { label: 'Siyah', color: '#17151A' },
];
const ROOM_COLOR_OPTIONS = [
  { key: 'blue', label: 'Gri', color: '#808080' },
  { key: 'purple', label: 'Açık mor', color: '#E6DDF2' },
  { key: 'ice_blue', label: 'Açık mavi', color: '#D8EAF5' },
  { key: 'orange', label: 'Krem', color: '#F2E9D8' },
  { key: 'burgundy', label: 'Siyah', color: '#17151A' },
] as const satisfies ReadonlyArray<{ key: CommunityChatRoomColor; label: string; color: string }>;
type ChatMembershipPreferenceKey = keyof CommunityChatMembershipPreferencesInput;
const CHAT_MEMBERSHIP_APPEARANCE_OPTIONS = [
  { key: 'bubbleTheme', label: 'Mesaj balonu', featureKey: 'bubble', values: [['default', 'Klasik'], ['gradient', 'Geçişli'], ['glass', 'Cam'], ['gold', 'Altın'], ['rose', 'Gül'], ['midnight', 'Gece']] },
  { key: 'textColor', label: 'Metin rengi', featureKey: 'text_color', values: [['default', 'Varsayılan'], ['white', 'Beyaz'], ['gold', 'Altın'], ['rose', 'Gül'], ['violet', 'Menekşe']] },
  { key: 'font', label: 'Yazı tipi', featureKey: 'font', values: [['system', 'Sade'], ['serif', 'Kitap'], ['rounded', 'Yuvarlak']] },
  { key: 'effect', label: 'Mesaj efekti', featureKey: 'send_effect', values: [['none', 'Kapalı'], ['glow', 'Işıltı'], ['celebration', 'Kutlama']] },
  { key: 'avatarFrame', label: 'Avatar çerçevesi', featureKey: 'avatar_frame', values: [['none', 'Yok'], ['gold', 'Altın'], ['rose', 'Gül'], ['violet', 'Menekşe']] },
] as const satisfies ReadonlyArray<{
  key: ChatMembershipPreferenceKey;
  label: string;
  featureKey: string;
  values: ReadonlyArray<readonly [string, string]>;
}>;
const CHAT_MEMBERSHIP_PALETTE_VALUES: Partial<Record<ChatMembershipPreferenceKey, readonly string[]>> = {
  bubbleTheme: ['glass', 'gold', 'midnight'],
  textColor: ['violet'],
  effect: ['celebration'],
  avatarFrame: ['violet'],
};
const LEGACY_ROOM_COLOR_MAP: Record<string, Exclude<CommunityChatPreferencesInputRoomColor, null>> = {
  green: 'blue', pink: 'purple', lilac: 'purple', violet: 'purple', aqua: 'ice_blue', light_burgundy: 'purple',
};
function resolvedPersonalRoomColor(value: CommunityChatRoomColor | null | undefined): Exclude<CommunityChatPreferencesInputRoomColor, null> | null {
  if (!value) return null;
  return ROOM_COLOR_OPTIONS.find((option) => option.key === value)?.key ?? LEGACY_ROOM_COLOR_MAP[value] ?? null;
}
const STAFF_BUBBLE_OPTIONS = [
  { key: 'gold', label: 'Altın', color: '#FFC94A' },
  { key: 'purple', label: 'Mor', color: '#7937C6' },
  { key: 'lilac', label: 'Lila', color: '#C4A3FF' },
  { key: 'burgundy', label: 'Bordo', color: '#80223D' },
  { key: 'pink', label: 'Pembe', color: '#F06FAF' },
  { key: 'blue', label: 'Mavi', color: '#4F90FF' },
  { key: 'aqua_blue', label: 'Turkuaz', color: '#55D8CF' },
  { key: 'ice_blue', label: 'Buz mavisi', color: '#B6E5FF' },
  { key: 'dark_purple', label: 'Koyu mor', color: '#30124F' },
  { key: 'black', label: 'Siyah', color: '#16151A' },
] as const satisfies ReadonlyArray<{ key: StaffMessageBubbleColor; label: string; color: string }>;
const STAFF_TEXT_OPTIONS = [
  ...STAFF_BUBBLE_OPTIONS,
  { key: 'white', label: 'Beyaz', color: '#FFFFFF' },
] as const satisfies ReadonlyArray<{ key: StaffMessageTextColor; label: string; color: string }>;
function isAccessibleStaffStylePreview(text: StaffMessageTextColor | null, bubble: StaffMessageBubbleColor | null, name: StaffMessageTextColor | null = text) {
  if (text === null && bubble === null && name === null) return true;
  if (!text || !bubble) return false;
  const textColor = STAFF_TEXT_OPTIONS.find(option => option.key === text)?.color;
  const nameColor = STAFF_TEXT_OPTIONS.find(option => option.key === (name ?? text))?.color;
  const bubbleColor = STAFF_BUBBLE_OPTIONS.find(option => option.key === bubble)?.color;
  return !!textColor && !!nameColor && !!bubbleColor
    && contrastRatio(textColor, bubbleColor) >= 4.5 && contrastRatio(nameColor, bubbleColor) >= 4.5;
}
function chatErrorDetails(error: unknown) {
  if (!error || typeof error !== 'object') return { message: String(error ?? 'Unknown error') };
  const value = error as { status?: unknown; message?: unknown };
  const message = typeof value.message === 'string'
    ? value.message.replace(/[A-Za-z0-9_-]{43,}/g, '[redacted]').slice(0, 300)
    : 'Unknown API error';
  return { ...(typeof value.status === 'number' ? { status: value.status } : {}), message };
}
function isArchivedChatError(error: unknown) {
  return !!error && typeof error === 'object' && 'status' in error && (error as { status?: unknown }).status === 410;
}
const MIN_COMPOSER_HEIGHT = 40;
const MAX_COMPOSER_HEIGHT = 160;
const MAX_COMMUNITY_VOICE_MS = 60_000;
type RoomPresenceNotice = { kind: 'member_joined' | 'member_left'; eventId: string; userId: string; nickname: string };
const MIN_COMMUNITY_VOICE_MS = 1_000;
const CHAT_REACTIONS = ['❤️', '😍', '😂', '😮', '😢', '👏', '📖', '👍'] as const;
const MODERATION_ROLE_RANK: Record<string, number> = {
  user: 1, vip: 2, master: 3, operator: 4, admin: 5, management: 6, superadmin: 7,
};

function canManageChatAccount(actorRole: string | null | undefined, targetRole: string | null | undefined) {
  if (!actorRole) return false;
  return actorRole === 'superadmin' || MODERATION_ROLE_RANK[actorRole] > MODERATION_ROLE_RANK[targetRole ?? 'user'];
}

const SHARED_ROOM_ID = '00000000-0000-0000-0000-000000000000';
const WRITER_CHAT_ROOM_ID = '1a000000-0000-4000-8000-000000000001';

function stamp(date: string) {
  return new Date(date).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}
function clock(seconds: number) {
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

function InitialAvatar({ name, size = 42, uri, onPress }: { name: string; size?: number; uri?: string | null; onPress?: () => void }) {
  const t = useTheme();
  const initials = name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toLocaleUpperCase('tr-TR');
  const imageOrInitial = uri ? <Image source={{ uri: mediaUrl(uri) }} style={{ width: size, height: size, borderRadius: size / 2 }} /> : <Text style={[styles.avatarLetters, { color: t.magazine.text, fontSize: Math.max(12, size * .31) }]}>{initials || 'A'}</Text>;
  const avatarStyle = [styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: t.social.foilMid, borderColor: t.magazine.border }];
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={`${name} профili`} onPress={onPress} style={avatarStyle}>{imageOrInitial}</Pressable>
    : <View style={avatarStyle}>{imageOrInitial}</View>;
}

function MediaVoice({ id, durationMs, expired, expiresAt, owner }: { id: string; durationMs: number | null; expired: boolean; expiresAt: string | null; owner: string }) {
  const P = useTheme().magazine;
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expiredNow, setExpiredNow] = useState(expired || !!expiresAt && Date.parse(expiresAt) <= Date.now());
  const player = useAudioPlayer(uri);
  const status = useAudioPlayerStatus(player);
  useEffect(() => {
    setExpiredNow(expired || !!expiresAt && Date.parse(expiresAt) <= Date.now());
    if (!expiresAt) return;
    const remaining = Date.parse(expiresAt) - Date.now();
    if (remaining <= 0) { setExpiredNow(true); return; }
    const timer = setTimeout(() => setExpiredNow(true), Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [expired, expiresAt]);
  useEffect(() => {
    if (expiredNow) return;
    let alive = true, objectUrl: string | null = null;
    const ac = new AbortController();
    getCommunityChatMedia(id, { ...actorRequest(owner), signal: ac.signal, responseType: 'blob', fetcher: expoFetch as typeof globalThis.fetch })
      .then(async (blob) => {
        if (!alive) return;
        if (Platform.OS === 'web') objectUrl = URL.createObjectURL(blob);
        else {
          const file = new File(Paths.cache, `community-voice-${id}.m4a`);
          await file.write(new Uint8Array(await blob.arrayBuffer()));
          objectUrl = file.uri;
        }
        if (alive) setUri(objectUrl);
      }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; ac.abort(); if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl); };
  }, [id, expiredNow, attempt, owner]);
  if (expiredNow) return <Text style={[styles.mediaNotice, { color: P.muted }]}>Bu ses kaydının süresi doldu</Text>;
  if (error) return <Pressable onPress={() => { setError(false); setAttempt((n) => n + 1); }} style={styles.voiceButton}><Feather name="refresh-cw" size={16} color={P.danger} /><Text style={[styles.mediaNotice, { color: P.danger }]}>Ses alınamadı · tekrar dene</Text></Pressable>;
  if (!uri) return <View style={styles.voiceButton}><ActivityIndicator size="small" color={P.muted} /><Text style={[styles.mediaNotice, { color: P.muted }]}>Ses yükleniyor</Text></View>;
  if (status.error) return <Pressable accessibilityRole="button" accessibilityLabel="Ses çalınamadı, tekrar dene" onPress={() => { player.replace(uri); player.play(); }} style={styles.voiceButton}><Feather name="refresh-cw" size={16} color={P.danger} /><Text style={[styles.mediaNotice, { color: P.danger }]}>Ses çalınamadı · tekrar dene</Text></Pressable>;
  return <Pressable accessibilityRole="button" accessibilityLabel={status.playing ? 'Ses kaydını duraklat' : 'Ses kaydını oynat'} onPress={() => status.playing ? player.pause() : player.play()} style={styles.voiceButton}>
    <Feather name={status.playing ? 'pause' : 'play'} size={18} color={P.text} /><View style={styles.waveLine}><View style={[styles.waveFill, { backgroundColor: P.text }]} /></View><Text style={[styles.mediaNotice, { color: P.text }]}>{clock(Math.round((durationMs ?? 0) / 1000))}</Text>
  </Pressable>;
}

function MessageRow({ item, mine, owner, guestMode = false, onOptions, onProfile, onReply }: { item: CommunityChatMessage; mine: boolean; owner: string; guestMode?: boolean; onOptions: (item: CommunityChatMessage) => void; onProfile: (id: string) => void; onReply: (item: CommunityChatMessage) => void }) {
  const t = useTheme();
  const P = t.magazine;
  if (item.type === 'system') return <View testID={`community-clear-event-${item.id}`} accessibilityRole="text" style={[styles.systemNotice, { backgroundColor: P.card, borderColor: P.border }]}>
    <Feather name="trash-2" size={13} color={P.muted} />
    <Text style={[styles.systemNoticeText, { color: P.muted }]}>{item.body}</Text>
  </View>;
  if (item.deletedAt) return <View style={[styles.deleted, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="slash" size={13} color={P.muted} /><Text style={[styles.deletedText, { color: P.muted }]}>Bu mesaj silindi</Text></View>;
  const messageBubbleColor = item.sender.staffStyle?.bubbleColor;
  const messageDefaultTextColor = mine ? t.social.bubbleMineText : P.text;
  const messageTextColor = messageBubbleColor
    ? readableForeground(item.sender.staffStyle?.textColor, messageBubbleColor, messageDefaultTextColor)
    : messageDefaultTextColor;
  const senderColor = readableForeground(item.sender.staff?.color ?? item.sender.staffStyle?.nameColor ?? item.sender.usernameColor
    ?? (item.sender.isRoomOperator ? t.social.foilDeep : P.text), P.card, P.text);
  return <View style={[styles.messageRow, mine && styles.messageMine]}>
    {!mine ? <InitialAvatar name={item.sender.nickname} uri={item.sender.avatar} size={38} onPress={() => onProfile(item.sender.id)} /> : null}
    <View style={[styles.messageColumn, mine && { alignItems: 'flex-end' }]}>
      <View style={[styles.metaLine, { backgroundColor: P.card, borderColor: P.border }]}>
        {<Pressable onPress={() => onProfile(item.sender.id)}><StyledNickname numberOfLines={1} nicknameColorOverride={senderColor}
            style={[styles.sender, { color: senderColor }]} staff={item.sender.staff}
            usernameColor={item.sender.usernameColor}>{item.sender.nickname}</StyledNickname></Pressable>}
        <Text style={[styles.time, { color: P.muted }]}>{stamp(item.createdAt)}</Text>
        {!guestMode ? <>
          <Pressable testID={`community-message-react-open-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.sender.nickname} mesajına tepki ver`} onPress={() => onOptions(item)} hitSlop={8}><Feather name="smile" size={16} color={t.social.foilDeep} /></Pressable>
          <Pressable testID={`community-message-options-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.sender.nickname} mesaj seçenekleri`} onPress={() => onOptions(item)} hitSlop={8}><Feather name="more-horizontal" size={17} color={P.muted} /></Pressable>
        </> : null}
      </View>
      {item.replyTo ? <View style={[styles.replyPreview, { backgroundColor: P.card, borderLeftColor: t.social.foilDeep }]}>
        <Text numberOfLines={1} style={[styles.replyPreviewName, { color: P.text }]}>
          <StyledNickname nicknameColorOverride={readableForeground(item.replyTo.sender.staff?.color ?? item.replyTo.sender.usernameColor
            ?? (item.replyTo.sender.isRoomOperator ? t.social.foilDeep : P.muted), P.card, P.text)}
            staff={item.replyTo.sender.staff} usernameColor={item.replyTo.sender.usernameColor}>{item.replyTo.sender.nickname}</StyledNickname> kişisine yanıt
        </Text>
        <Text numberOfLines={1} style={[styles.replyPreviewBody, { color: P.muted }]}>{item.replyTo.body || 'Paylaşım'}</Text>
      </View> : null}
      <View style={[styles.bubble, { backgroundColor: messageBubbleColor ?? (mine ? t.social.bubbleMine : P.card), borderColor: P.border }]}>
        {item.type === 'photo' ? item.mediaExpired || !item.mediaId ? <Text style={[styles.mediaNotice, { color: P.muted }]}>Bu fotoğrafın süresi doldu</Text> :
          <ProtectedPhoto id={item.mediaId} expiresAt={item.mediaExpiresAt} owner={owner} /> : null}
        {item.type === 'gif' && item.gif ? <GifMessage gif={item.gif} /> : null}
        {item.type === 'voice' ? item.mediaExpired || !item.mediaId ? <Text style={[styles.mediaNotice, { color: P.muted }]}>Bu ses kaydının süresi doldu</Text> :
          <MediaVoice id={item.mediaId} durationMs={item.durationMs} expired={item.mediaExpired} expiresAt={item.mediaExpiresAt} owner={owner} /> : null}
        {item.type === 'book' ? item.sharedBook ? (
          <Pressable testID={`community-book-${item.sharedBook.id}`} accessibilityRole="link"
            accessibilityLabel={`${item.sharedBook.title}, ${item.sharedBook.author.nickname} tarafından yazıldı. Kitabı görüntüle`}
            onPress={() => router.push((`/authored-book/${item.sharedBook!.id}`) as Href)}
            style={[styles.sharedBook, { borderColor: P.border }]}>
            <WriterCover uri={item.sharedBook.coverUrl ? mediaUrl(item.sharedBook.coverUrl) : null} title={item.sharedBook.title} author={item.sharedBook.author.nickname} w={52} />
            <View style={styles.sharedBookCopy}>
              <Text numberOfLines={2} style={[styles.sharedBookTitle, { color: P.text }]}>{item.sharedBook.title}</Text>
              <Text numberOfLines={1} style={[styles.sharedBookAuthor, { color: P.muted }]}>{item.sharedBook.author.nickname}</Text>
              <Text style={[styles.sharedBookLink, { color: t.social.foilDeep }]}>Kitabı görüntüle</Text>
            </View>
            <Feather name="chevron-right" size={18} color={P.muted} />
          </Pressable>
        ) : <Text style={[styles.mediaNotice, { color: P.muted }]}>Bu kitap artık görüntülenemiyor.</Text> : null}
        {item.body ? <ReplySwipe testID={`gesture-reply-public-${item.id}`} disabled={guestMode} onReply={() => onReply(item)}><Text style={[styles.body, { color: messageTextColor }]}>{item.body}</Text></ReplySwipe> : null}
      </View>
      {item.likeCount > 0 || item.reactions.length > 0 || item.replyCount > 0 ? <View style={styles.interactionSummary}>
        {item.likeCount > 0 ? <View testID={`community-message-like-count-${item.id}`} style={[styles.interactionChip, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="heart" size={12} color={item.likedByMe ? P.danger : P.muted} /><Text style={[styles.interactionCount, { color: P.text }]}>{item.likeCount}</Text></View> : null}
        {item.reactions.map(reaction => <View key={reaction.emoji} testID={`community-message-reaction-${item.id}-${reaction.emoji}`}
          accessible accessibilityRole="text" accessibilityLabel={`${reaction.emoji} tepkisi, toplam ${reaction.count}`}
          accessibilityState={{ selected: reaction.selected }}
          style={[styles.interactionChip, { backgroundColor: P.card, borderColor: reaction.selected ? t.social.foilDeep : P.border }]}>
          <Text style={styles.reactionEmoji}>{reaction.emoji}</Text><Text style={[styles.interactionCount, { color: P.text }]}>{reaction.count}</Text>
        </View>)}
        {item.replyCount > 0 ? <Text testID={`community-message-reply-count-${item.id}`} style={[styles.replyCount, { color: P.muted }]}>{item.replyCount} yanıt</Text> : null}
      </View> : null}
    </View>
  </View>;
}

function ProtectedPhoto({ id, expiresAt, owner }: { id: string; expiresAt: string | null; owner: string }) {
  const t = useTheme();
  const { openImage, closeImage } = useImageViewer();
  const viewerKey = `community-photo:${owner}:${id}`;
  const [uri, setUri] = useState<string | null>(null), [error, setError] = useState(false), [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(!!expiresAt && Date.parse(expiresAt) <= Date.now());
  useEffect(() => {
    setExpired(!!expiresAt && Date.parse(expiresAt) <= Date.now());
    if (!expiresAt) return;
    const remaining = Date.parse(expiresAt) - Date.now();
    if (remaining <= 0) { setExpired(true); return; }
    const timer = setTimeout(() => setExpired(true), Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  useEffect(() => {
    if (expired) return;
    let live = true, objectUrl: string | null = null;
    const ac = new AbortController();
    getCommunityChatMedia(id, { ...actorRequest(owner), signal: ac.signal, responseType: 'blob', fetcher: expoFetch as typeof globalThis.fetch })
      .then(async (blob) => {
        if (!live) return;
        if (Platform.OS === 'web') objectUrl = URL.createObjectURL(blob);
        else {
          const file = new File(Paths.cache, `community-photo-${id}.jpg`);
          file.write(new Uint8Array(await blob.arrayBuffer()));
          objectUrl = file.uri;
        }
        setUri(objectUrl);
      })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; ac.abort(); if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl); };
  }, [id, expired, attempt, owner]);
  useEffect(() => {
    if (expired) closeImage(viewerKey);
    return () => closeImage(viewerKey);
  }, [closeImage, expired, viewerKey]);
  if (expired) return <Text style={[styles.mediaNotice, { color: t.magazine.muted }]}>Bu fotoğrafın süresi doldu</Text>;
  if (error) return <Pressable onPress={() => { setError(false); setAttempt((n) => n + 1); }}><Text style={{ color: t.magazine.danger }}>Fotoğraf alınamadı · tekrar dene</Text></Pressable>;
  return uri ? <Pressable
    testID={`community-photo-fullscreen-${id}`}
    accessibilityRole="button"
    accessibilityLabel="Sohbette paylaşılan fotoğrafı tam ekran aç"
    onPress={() => openImage(uri, 'Sohbette paylaşılan fotoğraf', viewerKey)}
  ><Image source={{ uri }} resizeMode="cover" style={styles.messagePhoto} /></Pressable> : <View style={styles.photoSkeleton}><ActivityIndicator color={t.magazine.muted} /></View>;
}

function SharedBackground({ id, owner, refreshKey }: { id: string | null; owner: string; refreshKey: number }) {
  const [background, setBackground] = useState<{ id: string; uri: string } | null>(null);
  useEffect(() => {
    setBackground(null);
    if (!id) return;
    let live = true, objectUrl: string | null = null;
    const ac = new AbortController();
    getCommunityChatMedia(id, { ...actorRequest(owner), signal: ac.signal, responseType: 'blob', fetcher: expoFetch as typeof globalThis.fetch })
      .then(async (blob) => {
        if (!live) return;
        if (Platform.OS === 'web') objectUrl = URL.createObjectURL(blob);
        else {
          const file = new File(Paths.cache, `community-background-${id}.jpg`);
          await file.write(new Uint8Array(await blob.arrayBuffer()));
          if (!live) return;
          objectUrl = file.uri;
        }
        if (live && objectUrl) setBackground({ id, uri: objectUrl });
      }).catch(() => { if (live) setBackground(null); });
    return () => { live = false; ac.abort(); if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl); };
  }, [id, owner, refreshKey]);
  return background?.id === id ? <Image source={{ uri: background.uri }} resizeMode="cover" style={StyleSheet.absoluteFill} /> : null;
}

const COMMUNITY_CHAT_CONTENT_VISIBLE = true;

export default function CommunityChatRoute() {
  const { magazine } = useTheme();
  if (!COMMUNITY_CHAT_CONTENT_VISIBLE) {
    return <View style={{ flex: 1, backgroundColor: magazine.background }} />;
  }
  return <CommunityChatScreen />;
}

export function CommunityChatScreen({ writerOnly = false, guestSession = null }: {
  writerOnly?: boolean; guestSession?: WriterChatGuestSession | null;
}) {
  return <CommunityChatScreenContent writerOnly={writerOnly} guestSession={guestSession} />;
}

function CommunityChatScreenContent({ writerOnly = false, guestSession = null }: {
  writerOnly?: boolean; guestSession?: WriterChatGuestSession | null;
}) {
  const auth = useAuth();
  const { ready, userId } = useCommunity();
  const owner = userId ?? (writerOnly ? guestSession?.userId ?? null : null);
  if (!auth.isLoaded || !ready) return <View style={styles.centerLoading}><ActivityIndicator /></View>;
  if (!owner) return <Redirect href="/sign-in" />;
  return <Room owner={owner} key={owner} writerOnly={writerOnly} guestMode={!userId && !!guestSession} />;
}

function Room({ owner, writerOnly = false, guestMode = false }: { owner: string; writerOnly?: boolean; guestMode?: boolean }) {
  const auth = useAuth();
  const { conversations } = useDirectMessages();
  const t = useTheme(), P = t.magazine, S = t.social;
  const insets = useSafeAreaInsets();
  const [chatViewportHeight, setChatViewportHeight] = useState(0);
  const queryClient = useQueryClient();
  const entry = useLocalSearchParams<{ roomId?: string; settings?: string }>();
  const requestedRoomId = typeof entry.roomId === 'string' && /^[0-9a-f-]{36}$/i.test(entry.roomId)
    ? entry.roomId : null;
  const initialRoomId = writerOnly || requestedRoomId === WRITER_CHAT_ROOM_ID
    ? SHARED_ROOM_ID : requestedRoomId ?? SHARED_ROOM_ID;
  const [selectedRoomId, setSelectedRoomId] = useState(initialRoomId);
  const [archivedRoomId, setArchivedRoomId] = useState<string | null>(null);
  const [deletedRoomId, setDeletedRoomId] = useState<string | null>(null);
  const [closedRoomId, setClosedRoomId] = useState<string | null>(null);
  const archivedRoom = archivedRoomId === selectedRoomId;
  const directUnreadCount = conversations.reduce((sum, conversation) => sum + conversation.unreadCount, 0);
  const [roomToolsOpen, setRoomToolsOpen] = useState(false), [roomToolsTarget, setRoomToolsTarget] = useState<string | undefined>();
  const [chatFocused, setChatFocused] = useState(true), [chatActive, setChatActive] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const [chatConnectionId, setChatConnectionId] = useState<string | null>(null);
  const [presenceNotices, setPresenceNotices] = useState<RoomPresenceNotice[]>([]);
  const seenPresenceEvents = useRef(new Set<string>());
  const presenceTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActive = useRef(false);
  const lastTypingSentAt = useRef(0);
  useFocusEffect(useCallback(() => { setChatFocused(true); return () => setChatFocused(false); }, []));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => setChatActive(next === 'active'));
    return () => subscription.remove();
  }, []);
  const selectedRoomIdRef = useRef(selectedRoomId);
  selectedRoomIdRef.current = selectedRoomId;
  const [roomRequestOpen, setRoomRequestOpen] = useState(false);
  const [roomRequestNotice, setRoomRequestNotice] = useState('');
  const [receiptViewRequestId, setReceiptViewRequestId] = useState<string | null>(null);
  const [receiptViewUri, setReceiptViewUri] = useState<string | null>(null);
  const [receiptViewError, setReceiptViewError] = useState(false);
  const [roomTitle, setRoomTitle] = useState('');
  const [roomDescription, setRoomDescription] = useState('');
  const [newRoomTitle, setNewRoomTitle] = useState('');
  const [newRoomDescription, setNewRoomDescription] = useState('');
  const roomCreateClientId = useRef<string | null>(null);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [editingRoomTitle, setEditingRoomTitle] = useState('');
  const [editingRoomDescription, setEditingRoomDescription] = useState('');
  const roomDeleteClientIds = useRef(new Map<string, string>());
  const [moderateScope, setModerateScope] = useState<'global' | 'room'>('global');
  const messagesKey = useMemo(() => scoped(getGetCommunityChatMessagesQueryKey({ roomId: selectedRoomId }), owner), [owner, selectedRoomId]);
  const stateKey = useMemo(() => scoped(getGetCommunityChatStateQueryKey({ roomId: selectedRoomId }), owner), [owner, selectedRoomId]);
  const onlineKey = useMemo(() => scoped(getGetCommunityChatOnlineQueryKey({ roomId: selectedRoomId }), owner), [owner, selectedRoomId]);
  const settingsKey = useMemo(() => scoped(getGetCommunityChatSettingsQueryKey({ roomId: selectedRoomId }), owner), [owner, selectedRoomId]);
  const preferencesKey = useMemo(() => scoped(getGetCommunityChatPreferencesQueryKey(), owner), [owner]);
  const membershipKey = useMemo(() => scoped(getGetCommunityChatMembershipQueryKey(), owner), [owner]);
  const botQuotaKey = useMemo(() => scoped(getGetAfilliBotDailyQuotaQueryKey(), owner), [owner]);
  const roomsKey = useMemo(() => scoped(getGetCommunityChatRoomsQueryKey(), owner), [owner]);
  const adminRoomRequestsKey = useMemo(() => scoped(getGetAdminCommunityChatRoomRequestsQueryKey(), owner), [owner]);
  const adminRoomsParams = useMemo(() => ({ includeAll: true }), []);
  const adminRoomsKey = useMemo(() => scoped(getGetAdminCommunityChatRoomsQueryKey(adminRoomsParams), owner), [adminRoomsParams, owner]);
  const rooms = useGetCommunityChatRooms({ query: { queryKey: roomsKey, staleTime: 20000, refetchInterval: 30000 }, request: actorRequest(owner) });
  const selectedRoomAvailable = !!rooms.data?.rooms.some(room => room.id === selectedRoomId && !room.archivedAt && !room.closedAt);
  const state = useGetCommunityChatState({ roomId: selectedRoomId }, { query: { enabled: !archivedRoom, queryKey: stateKey, staleTime: 20000, refetchInterval: 30000, retry: false }, request: actorRequest(owner) });
  const settings = useGetCommunityChatSettings({ roomId: selectedRoomId }, { query: { enabled: !archivedRoom, queryKey: settingsKey, staleTime: 60000, retry: false }, request: actorRequest(owner) });
  const preferences = useGetCommunityChatPreferences({ query: { queryKey: preferencesKey, staleTime: 60000 }, request: actorRequest(owner) });
  const chatMembership = useGetCommunityChatMembership({ query: { enabled: !!owner, queryKey: membershipKey, refetchInterval: 30000, retry: false }, request: actorRequest(owner) });
  const botQuota = useGetAfilliBotDailyQuota({ query: {
    enabled: !!owner && !guestMode, queryKey: botQuotaKey, refetchInterval: 30000, retry: false,
  }, request: actorRequest(owner) });
  const online = useGetCommunityChatOnline({ roomId: selectedRoomId }, { query: { enabled: !archivedRoom && selectedRoomAvailable, queryKey: onlineKey, refetchInterval: 20000, retry: false }, request: actorRequest(owner) });
  const page = useGetCommunityChatMessages({ roomId: selectedRoomId }, {
    query: { enabled: !archivedRoom && selectedRoomAvailable, queryKey: messagesKey, refetchInterval: guestMode ? 5000 : 45000, staleTime: 0, retry: false },
    request: actorRequest(owner),
  });
  const sendMessage = useSendCommunityChatMessage({ request: actorRequest(owner) });
  const setCommunityTyping = useSetCommunityChatTyping({ request: actorRequest(owner) });
  const setCommunityTypingRef = useRef(setCommunityTyping.mutate);
  setCommunityTypingRef.current = setCommunityTyping.mutate;
  const requestRoom = useRequestCommunityChatRoom({ request: actorRequest(owner) });
  const requestUpload = useRequestCommunityChatUpload({ request: actorRequest(owner) });
  const completeUpload = useCompleteCommunityChatUpload({ request: actorRequest(owner) });
  const updateSettings = useUpdateCommunityChatSettings({ request: actorRequest(owner) });
  const updatePreferences = useSetCommunityChatPreferences({ request: actorRequest(owner) });
  const updateChatMembershipAppearance = useUpdateCommunityChatMembershipPreferences({ request: actorRequest(owner) });
  const deleteMessage = useDeleteCommunityChatMessage({ request: actorRequest(owner) });
  const editMessage = useEditCommunityChatMessage({ request: actorRequest(owner) });
  const setMessageLike = useSetCommunityChatMessageLike({ request: actorRequest(owner) });
  const setMessageReaction = useSetCommunityChatMessageReaction({ request: actorRequest(owner) });
  const clearRoom = useClearCommunityChat({ request: actorRequest(owner) });
  const muteUser = useMuteCommunityChatUser({ request: actorRequest(owner) });
  const unmuteUser = useUnmuteCommunityChatUser({ request: actorRequest(owner) });
  const roomMutes = useGetCommunityChatRoomMutes(selectedRoomId, {
    query: {
      queryKey: scoped(getGetCommunityChatRoomMutesQueryKey(selectedRoomId), owner),
      enabled: !!state.data?.isRoomOperator,
      refetchInterval: 30000,
    },
    request: actorRequest(owner),
  });
  const muteRoomUser = useMuteCommunityChatRoomUser({ request: actorRequest(owner) });
  const unmuteRoomUser = useUnmuteCommunityChatRoomUser({ request: actorRequest(owner) });
  const mutes = useGetAdminCommunityChatMutes({ query: { enabled: !!state.data?.isAdmin, queryKey: scoped(getGetAdminCommunityChatMutesQueryKey(), owner) }, request: actorRequest(owner) });
  const adminRoomRequests = useGetAdminCommunityChatRoomRequests({
    query: { enabled: !!state.data?.isSuperAdmin, queryKey: adminRoomRequestsKey, refetchInterval: 30000 },
    request: actorRequest(owner),
  });
  const adminRooms = useGetAdminCommunityChatRooms(adminRoomsParams, {
    query: { enabled: !!state.data?.isSuperAdmin, queryKey: adminRoomsKey, refetchInterval: 30000 },
    request: actorRequest(owner),
  });
  useEffect(() => {
    if (!__DEV__) return;
    for (const [endpoint, error] of [
      ['/community-chat/state', state.error],
      ['/community-chat/settings', settings.error],
      ['/community-chat/rooms', rooms.error],
      ['/community-chat/online', online.error],
      ['/community-chat/messages', page.error],
    ] as const) {
      if (error) console.error(`[Afilli chat] ${endpoint} failed`, chatErrorDetails(error));
    }
  }, [state.error, settings.error, rooms.error, online.error, page.error]);
  const closeAdminRoom = useCloseAdminCommunityChatRoom({ request: actorRequest(owner) });
  const archiveRoomWorkspace = useActChatRoomWorkspace({ request: actorRequest(owner) });
  const cancelRoomRequest = useCancelAdminCommunityChatRoomRequest({ request: actorRequest(owner) });
  const reopenAdminRoom = useReopenAdminCommunityChatRoom({ request: actorRequest(owner) });
  const createAdminRoom = useCreateAdminCommunityChatRoom({ request: actorRequest(owner) });
  const updateAdminRoom = useUpdateAdminCommunityChatRoom({ request: actorRequest(owner) });
  const deleteAdminRoom = useDeleteAdminCommunityChatRoom({ request: actorRequest(owner) });
  const lifecycleAttempts = useRef(new RoomLifecycleAttempts(randomUUID));
  const lifecycleOwner = useRef(owner);
  lifecycleOwner.current = owner;
  const readRoomNotices = useReadCommunityChatRoomNotices({ request: actorRequest(owner) });
  const decideRoomRequest = useDecideAdminCommunityChatRoomRequest({ request: actorRequest(owner) });
  const startDM = useStartConversation({ request: actorRequest(owner) });
  const setMessageStylePermission = useSetCommunityChatMessageStylePermission({ request: actorRequest(owner) });
  const kickRoomUser = useKickCommunityChatRoomUser({ request: actorRequest(owner) });
  const [draft, setDraft] = useState(''), [gifPanel, setGifPanel] = useState(false);
  const [composerInputHeight, setComposerInputHeight] = useState(MIN_COMPOSER_HEIGHT);
  const [menu, setMenu] = useState(false), [peopleOpen, setPeopleOpen] = useState(false), [radio, setRadio] = useState(false);
  const [guestMessagesOpen, setGuestMessagesOpen] = useState(false), [guestConversationId, setGuestConversationId] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [activeMessage, setActiveMessage] = useState<CommunityChatMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<CommunityChatMessage | null>(null);
  const [editMessageDraft, setEditMessageDraft] = useState('');
  const editClientId = useRef<{ key: string; id: string } | null>(null);
  const [replyTarget, setReplyTarget] = useState<CommunityChatMessage | null>(null);
  const [bookPickerOpen, setBookPickerOpen] = useState(false);
  const [adminPanel, setAdminPanel] = useState(entry.settings === '1'), [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [roomToClose, setRoomToClose] = useState<CommunityChatRoom | null>(null);
  const [kickTarget, setKickTarget] = useState<{ id: string; nickname: string; roomId: string } | null>(null);
  const [kickError, setKickError] = useState<string | null>(null);
  const [kickedFromRoomId, setKickedFromRoomId] = useState<string | null>(null);
  const [moderate, setModerate] = useState<{ id: string; nickname: string; isGuest?: boolean; canManageAccount?: boolean } | null>(null);
  const [muteReason, setMuteReason] = useState('Sohbet kurallarına aykırı davranış'), [muteHours, setMuteHours] = useState('1');
  const [pendingGif, setPendingGif] = useState<MessageGif | null>(null);
  const [busy, setBusy] = useState(false), [sendError, setSendError] = useState<string | null>(null);
  const [retryPayload, setRetryPayload] = useState<{ clientId: string; body: string; gif?: MessageGif | null; uploadId?: string | null; bookId?: string | null; replyToId?: string | null; roomId: string } | null>(null);
  const [olderRows, setOlderRows] = useState<CommunityChatMessage[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyExhausted, setHistoryExhausted] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false), [historyError, setHistoryError] = useState(false);
  const [recording, setRecording] = useState(false), [recordSeconds, setRecordSeconds] = useState(0), [clipUri, setClipUri] = useState<string | null>(null), [clipMs, setClipMs] = useState(0);
  const [clipError, setClipError] = useState<string | null>(null);
  const [micPermissionAction, setMicPermissionAction] = useState<'request' | 'settings' | null>(null);
  const [bgColor, setBgColor] = useState('#808080'), [bgUpload, setBgUpload] = useState<string | null>(null), [panelError, setPanelError] = useState<string | null>(null);
  const [backgroundDraftRoom, setBackgroundDraftRoom] = useState(selectedRoomId);
  const [panelSaved, setPanelSaved] = useState(false);
  const [roomColorDraft, setRoomColorDraft] = useState<Exclude<CommunityChatPreferencesInputRoomColor, null> | null>(null);
  const [roomColorSaved, setRoomColorSaved] = useState(false), [roomColorError, setRoomColorError] = useState<string | null>(null);
  const [staffTextDraft, setStaffTextDraft] = useState<StaffMessageTextColor | null>(null);
  const [staffBubbleDraft, setStaffBubbleDraft] = useState<StaffMessageBubbleColor | null>(null);
  const [staffNameDraft, setStaffNameDraft] = useState<StaffMessageTextColor | null>(null);
  const [staffStyleDirty, setStaffStyleDirty] = useState(false);
  const [staffStyleSaved, setStaffStyleSaved] = useState(false), [staffStyleError, setStaffStyleError] = useState<string | null>(null);
  const [membershipAppearanceNotice, setMembershipAppearanceNotice] = useState<string | null>(null);
  const started = useRef(0), recTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingLive = useRef(false);
  const stopRecordingRef = useRef<() => void>(() => undefined);
  const messagesListRef = useRef<FlatList<CommunityChatMessage>>(null);
  const messagesAtBottom = useRef(true);
  const latestSequenceSeen = useRef<string | null>(null);
  const changeCursor = useRef<string | null>(null);
  const syncingChanges = useRef(false);
  const syncPending = useRef(false);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderLive = useRef(recorder);
  recordingLive.current = recording;
  recorderLive.current = recorder;
  const previewPlayer = useAudioPlayer(clipUri);
  const previewStatus = useAudioPlayerStatus(previewPlayer);
  const radioPlayer = useAudioPlayer(RADIO_URL);
  const radioStatus = useAudioPlayerStatus(radioPlayer);
  const isAdmin = !!state.data?.isAdmin;
  const isSuperAdmin = !!state.data?.isSuperAdmin;
  const mutedUntil = state.data?.mutedUntil ? Date.parse(state.data.mutedUntil) : 0;
  const muted = mutedUntil > Date.now();
  const currentMembership = chatMembership.data?.membership;
  const canUseChatMembershipFeature = (featureKey: string) => {
    const feature = chatMembership.data?.features.find(item => item.key === featureKey);
    return !!currentMembership && !!feature?.enabled
      && (currentMembership.tier === 'premium' || feature.minimumTier === 'vip');
  };
  const canUseMembershipPalette = currentMembership?.tier === 'premium'
    && !!chatMembership.data?.features.find(item => item.key === 'palette')?.enabled;
  const typingFeature = chatMembership.data?.features.find(feature => feature.key === 'typing');
  const canUseVipTyping = !!currentMembership && !!typingFeature?.enabled
    && (currentMembership.tier === 'premium' || typingFeature.minimumTier === 'vip');
  const stopTypingIndicator = useCallback(() => {
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = null;
    if (!typingActive.current) return;
    typingActive.current = false;
    lastTypingSentAt.current = 0;
    if (chatConnectionId) {
      setCommunityTypingRef.current({ data: { roomId: selectedRoomId, typing: false, connectionId: chatConnectionId } });
    }
  }, [chatConnectionId, selectedRoomId]);
  const updateTypingIndicator = useCallback((value: string) => {
    if (!value || selectedRoomId !== SHARED_ROOM_ID || !canUseVipTyping || !chatConnectionId) {
      stopTypingIndicator();
      return;
    }
    const now = Date.now();
    if (!typingActive.current || now - lastTypingSentAt.current >= 2000) {
      typingActive.current = true;
      lastTypingSentAt.current = now;
      setCommunityTypingRef.current({ data: { roomId: selectedRoomId, typing: true, connectionId: chatConnectionId } });
    }
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(stopTypingIndicator, 3000);
  }, [canUseVipTyping, chatConnectionId, selectedRoomId, stopTypingIndicator]);
  useEffect(() => {
    if (chatConnectionId && draft.trim() && chatFocused && chatActive) updateTypingIndicator(draft);
  }, [chatConnectionId, chatFocused, chatActive, canUseVipTyping]);
  useEffect(() => () => stopTypingIndicator(), [stopTypingIndicator]);
  const kickedFromCurrentRoom = kickedFromRoomId?.toLowerCase() === selectedRoomId.toLowerCase();
  const rows = useMemo(() => {
    const byId = new Map<string, CommunityChatMessage>();
    for (const item of [...(page.data?.items ?? []), ...olderRows]) byId.set(item.id, item);
    return [...byId.values()].sort((a, b) => {
      const left = BigInt(a.sequence), right = BigInt(b.sequence);
      return left === right ? 0 : left > right ? 1 : -1;
    });
  }, [page.data?.items, olderRows]);
  const newestMessage = rows[rows.length - 1];
  const selectedRoom = rooms.data?.rooms.find(room => room.id === selectedRoomId);
  const roomAccessVerified = state.isSuccess && !state.isFetching
    && selectedRoomAvailable;
  const orderedRooms = useMemo(() => [...(rooms.data?.rooms ?? [])]
    .filter(room => room.id !== WRITER_CHAT_ROOM_ID)
    .sort((a, b) => {
    const priority = (id: string) => id === SHARED_ROOM_ID ? 0 : id === WRITER_CHAT_ROOM_ID ? 1 : 2;
    return priority(a.id) - priority(b.id) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  }), [rooms.data?.rooms]);
  useEffect(() => {
    if (!rooms.isSuccess || archivedRoom || kickedFromCurrentRoom || selectedRoomAvailable) return;
    const nextRoom = rooms.data?.rooms[0];
    if (!nextRoom) return;
    setDeletedRoomId(null);
    setClosedRoomId(null);
    setSelectedRoomId(nextRoom.id);
    setPanelError(null);
  }, [archivedRoom, kickedFromCurrentRoom, rooms.data?.rooms, rooms.isSuccess, selectedRoomAvailable]);
  const myRoomRequest = rooms.data?.myRequest;
  const requestRoomDisabled = requestRoom.isPending || myRoomRequest?.status === 'pending';

  useEffect(() => {
    if (!newestMessage) return;
    const previousSequence = latestSequenceSeen.current;
    latestSequenceSeen.current = newestMessage.sequence;
    const scrollIntent = getCommunityChatScrollIntent(
      previousSequence,
      newestMessage.sequence,
      messagesAtBottom.current,
      newestMessage.sender.id,
      owner,
    );
    if (scrollIntent !== 'stay') {
      messagesAtBottom.current = true;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        messagesListRef.current?.scrollToEnd({ animated: !!previousSequence });
      }));
    }
  }, [newestMessage?.sequence, newestMessage?.sender.id, owner]);

  useEffect(() => {
    const subscription = Keyboard.addListener('keyboardDidShow', () => {
      if (messagesAtBottom.current) {
        requestAnimationFrame(() => messagesListRef.current?.scrollToEnd({ animated: false }));
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!page.data?.changeCursor) return;
    if (changeCursor.current === null || BigInt(page.data.changeCursor) > BigInt(changeCursor.current)) {
      changeCursor.current = page.data.changeCursor;
    }
  }, [page.data?.changeCursor]);

  useEffect(() => {
    changeCursor.current = null;
    latestSequenceSeen.current = null;
    setOlderRows([]);
    setHistoryCursor(null);
    setHistoryExhausted(false);
    setHistoryError(false);
    messagesAtBottom.current = true;
    setReplyTarget(null);
    setActiveMessage(null);
  }, [selectedRoomId]);
  useEffect(() => {
    if (![state.error, settings.error, online.error, page.error].some(isArchivedChatError)) return;
    setArchivedRoomId(selectedRoomId);
    setOlderRows([]);
    setHistoryCursor(null);
    setReplyTarget(null);
    setPendingGif(null);
    setDraft('');
    setRetryPayload(null);
    setAttachOpen(false);
    setRoomToolsOpen(false);
    setPeopleOpen(false);
    setAdminPanel(false);
    void queryClient.removeQueries({ queryKey: messagesKey });
    void queryClient.removeQueries({ queryKey: stateKey });
    void queryClient.removeQueries({ queryKey: settingsKey });
    void queryClient.removeQueries({ queryKey: onlineKey });
  }, [messagesKey, online.error, onlineKey, page.error, queryClient, selectedRoomId, settings.error, settingsKey, state.error, stateKey]);

  const syncChanges = useCallback(async () => {
    if (syncingChanges.current) {
      syncPending.current = true;
      return;
    }
    syncingChanges.current = true;
    try {
      const initialCursor = changeCursor.current ?? page.data?.changeCursor;
      if (initialCursor === undefined || initialCursor === null) {
        void queryClient.invalidateQueries({ queryKey: messagesKey });
        return;
      }
      let after: string = initialCursor;
      let lastCursor: string = initialCursor;
      let hasMore = true;
      const changes: CommunityChatMessage[] = [];
      for (let batch = 0; batch < 10 && hasMore; batch++) {
        const result = await queryClient.fetchQuery<CommunityChatChangePage, Error>({
          queryKey: scoped(getGetCommunityChatChangesQueryKey({ after, roomId: selectedRoomId }), owner),
          queryFn: ({ signal }) => getCommunityChatChanges({ after, roomId: selectedRoomId }, { ...actorRequest(owner), signal }),
          staleTime: 0,
        });
        changes.push(...result.items);
        after = result.nextAfter;
        lastCursor = result.nextAfter;
        hasMore = result.hasMore;
      }
      changeCursor.current = lastCursor;
      if (!changes.length) return;
      const currentPage = queryClient.getQueryData<CommunityChatMessagePage>(messagesKey);
      const mergedPage = currentPage
        ? mergeCommunityChatChanges(currentPage.items, [], changes, currentPage.nextCursor)
        : null;
      if (currentPage && mergedPage) queryClient.setQueryData<CommunityChatMessagePage>(messagesKey, {
        ...currentPage,
        items: mergedPage.items,
        nextCursor: mergedPage.nextCursor,
        changeCursor: lastCursor,
      });
      setOlderRows((current) => mergeCommunityChatChanges(
        page.data?.items ?? [],
        current,
        changes,
        page.data?.nextCursor ?? null,
      ).olderRows);
      const clearEvent = changes.filter((item) => item.type === 'system')
        .sort((a, b) => {
          const left = BigInt(a.sequence), right = BigInt(b.sequence);
          return left === right ? 0 : left > right ? -1 : 1;
        })[0];
      if (clearEvent) {
        setHistoryCursor(mergedPage?.nextCursor ?? null);
        setHistoryExhausted(!mergedPage?.nextCursor);
        setHistoryError(false);
      }
    } catch {
      // A later SSE notification or the latest-page poll retries missed changes.
    } finally {
      syncingChanges.current = false;
      if (syncPending.current) {
        syncPending.current = false;
        void syncChangesRef.current();
      }
    }
  }, [messagesKey, owner, page.data?.changeCursor, queryClient, selectedRoomId]);

  const syncChangesRef = useRef(syncChanges);
  syncChangesRef.current = syncChanges;

  const loadOlder = async () => {
    if (historyExhausted) return;
    const cursor = historyCursor ?? page.data?.nextCursor;
    if (!cursor || historyBusy) return;
    setHistoryBusy(true); setHistoryError(false);
    try {
      const result = await queryClient.fetchQuery<CommunityChatMessagePage, Error>({
        queryKey: scoped(getGetCommunityChatMessagesQueryKey({ cursor, roomId: selectedRoomId }), owner),
        queryFn: ({ signal }) => getCommunityChatMessages({ cursor, roomId: selectedRoomId }, { ...actorRequest(owner), signal }),
        staleTime: 60_000,
      });
      setOlderRows((current) => {
        const byId = new Map(current.map((item) => [item.id, item]));
        for (const item of result.items) byId.set(item.id, item);
        return [...byId.values()];
      });
      setHistoryCursor(result.nextCursor);
      setHistoryExhausted(!result.nextCursor);
    } catch {
      setHistoryError(true);
    } finally {
      setHistoryBusy(false);
    }
  };

  useEffect(() => {
    if (settings.data) { setBgColor(settings.data.backgroundColor); setBgUpload(settings.data.backgroundUploadId); setBackgroundDraftRoom(selectedRoomId); }
  }, [settings.data?.backgroundColor, settings.data?.backgroundUploadId, selectedRoomId]);
  useEffect(() => {
    if (!receiptViewRequestId) { setReceiptViewUri(null); setReceiptViewError(false); return; }
    let alive = true, objectUrl: string | null = null, cacheFile: File | null = null;
    const controller = new AbortController();
    setReceiptViewUri(null);
    setReceiptViewError(false);
    getCommunityChatRoomRequestReceipt(receiptViewRequestId, {
      ...actorRequest(owner), signal: controller.signal, responseType: 'blob',
      fetcher: expoFetch as typeof globalThis.fetch,
    }).then(async blob => {
      if (!alive) return;
      if (Platform.OS === 'web') objectUrl = URL.createObjectURL(blob);
      else {
        cacheFile = new File(Paths.cache, `community-room-proof-${receiptViewRequestId}.jpg`);
        await cacheFile.write(new Uint8Array(await blob.arrayBuffer()));
        objectUrl = cacheFile.uri;
      }
      if (alive) setReceiptViewUri(objectUrl);
    }).catch(() => { if (alive) setReceiptViewError(true); });
    return () => {
      alive = false;
      controller.abort();
      if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl);
      if (cacheFile?.exists) cacheFile.delete();
    };
  }, [owner, receiptViewRequestId]);
  const selectedRoomColor = roomColorDraft ?? resolvedPersonalRoomColor(preferences.data?.roomColor);
  const selectedRoomColorOption = selectedRoomColor
    ? ROOM_COLOR_OPTIONS.find(option => option.key === selectedRoomColor)
    : undefined;
  const savedStaffText = preferences.data?.staffTextColor ?? null;
  const savedStaffBubble = preferences.data?.staffBubbleColor ?? null;
  const savedStaffName = preferences.data?.staffNameColor ?? null;
  const selectedStaffText = staffStyleDirty ? staffTextDraft : savedStaffText;
  const selectedStaffBubble = staffStyleDirty ? staffBubbleDraft : savedStaffBubble;
  const selectedStaffName = staffStyleDirty ? staffNameDraft : (savedStaffName ?? savedStaffText);
  const contrastBubbleKey = selectedStaffBubble ?? 'dark_purple';
  const contrastBubble = STAFF_BUBBLE_OPTIONS.find(option => option.key === contrastBubbleKey)?.color ?? '#30124F';
  const accessibleTextOptions = STAFF_TEXT_OPTIONS.filter(option => contrastRatio(option.color, contrastBubble) >= 4.5);
  const previewBubbleColor = selectedStaffBubble
    ? STAFF_BUBBLE_OPTIONS.find(option => option.key === selectedStaffBubble)?.color ?? P.card
    : P.card;
  const previewTextColor = selectedStaffText
    ? STAFF_TEXT_OPTIONS.find(option => option.key === selectedStaffText)?.color ?? P.text
    : P.text;
  const previewNameColor = selectedStaffName
    ? STAFF_TEXT_OPTIONS.find(option => option.key === selectedStaffName)?.color ?? previewTextColor
    : previewTextColor;
  const toggleRadio = () => {
    if (radio) {
      radioPlayer.pause();
      setRadio(false);
      return;
    }
    setRadio(true);
    radioPlayer.play();
  };

  useEffect(() => {
    if (!chatFocused || !chatActive) {
      setChatConnectionId(null);
      return;
    }
    setChatConnectionId(null);
    setPresenceNotices([]);
    let disposed = false, controller: AbortController | null = null, retry: ReturnType<typeof setTimeout> | undefined, attempts = 0;
    const connect = async () => {
      if (disposed) return;
      controller = new AbortController();
      try {
        const response = await getCommunityChatEvents({ roomId: selectedRoomId }, { ...actorRequest(owner), signal: controller.signal, headers: { ...actorRequest(owner).headers, Accept: 'text/event-stream' }, cache: 'no-store', fetcher: expoFetch as typeof globalThis.fetch, responseType: 'response' }) as unknown as Response;
        if (!response.body) throw Error('Akış başlatılamadı');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const handle = (frame: string) => {
          const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
          if (!data) return;
          try {
            const event = JSON.parse(data) as { kind?: string; connectionId?: string; eventId?: string; userId?: string; nickname?: string };
            if ((event.kind === 'member_joined' || event.kind === 'member_left')
              && typeof event.eventId === 'string' && /^[0-9a-f-]{36}$/i.test(event.eventId)
              && typeof event.userId === 'string' && typeof event.nickname === 'string' && event.nickname.trim()) {
              if (!seenPresenceEvents.current.has(event.eventId)) {
                seenPresenceEvents.current.add(event.eventId);
                if (seenPresenceEvents.current.size > 500) {
                  const oldest = seenPresenceEvents.current.values().next().value;
                  if (oldest) seenPresenceEvents.current.delete(oldest);
                }
                const notice: RoomPresenceNotice = {
                  kind: event.kind, eventId: event.eventId, userId: event.userId, nickname: event.nickname.slice(0, 80),
                };
                setPresenceNotices(current => [...current, notice]);
                presenceTimers.current.set(notice.eventId, setTimeout(() => {
                  presenceTimers.current.delete(notice.eventId);
                  setPresenceNotices(current => current.filter(item => item.eventId !== notice.eventId));
                }, 3000));
              }
              return;
            }
            const kick = typeof event.kind === 'string'
              ? /^kick:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(event.kind)
              : null;
            if (kick) {
              const roomId = kick[1].toLowerCase();
              if (roomId === selectedRoomIdRef.current.toLowerCase()) {
                setKickedFromRoomId(roomId);
                setAttachOpen(false);
                setGifPanel(false);
                setPendingGif(null);
                setBookPickerOpen(false);
                setReplyTarget(null);
                if (recordingLive.current) stopRecordingRef.current();
                if (Platform.OS === 'web' && typeof window !== 'undefined') {
                  window.alert('Bu odadaki oturumun sonlandırıldı. Diğer odaları kullanabilirsin; yeniden giriş, oda iznine bağlıdır.');
                  router.back();
                } else {
                  Alert.alert('Odadan çıkarıldın', 'Diğer odaları kullanabilirsin; yeniden giriş, oda iznine bağlıdır.', [
                    { text: 'Tamam', onPress: () => router.back() },
                  ], { cancelable: false });
                }
              }
              return;
            }
            if (event.kind === `room_closed:${selectedRoomId}`) {
              setClosedRoomId(selectedRoomId);
              setRoomToolsOpen(false);
              setPeopleOpen(false);
              setAttachOpen(false);
              setReplyTarget(null);
              setPendingGif(null);
              setDraft('');
              void queryClient.invalidateQueries({ queryKey: roomsKey });
              return;
            }
            if (event.kind === `room_deleted:${selectedRoomId}`) {
              if (recordingLive.current) stopRecordingRef.current();
              discardClip();
              setDeletedRoomId(selectedRoomId);
              setClosedRoomId(null);
              setOlderRows([]);
              setHistoryCursor(null);
              setReplyTarget(null);
              setPendingGif(null);
              setDraft('');
              setRetryPayload(null);
              setAttachOpen(false);
              setRoomToolsOpen(false);
              setPeopleOpen(false);
              void queryClient.removeQueries({ queryKey: messagesKey });
              void queryClient.removeQueries({ queryKey: stateKey });
              void queryClient.removeQueries({ queryKey: settingsKey });
              void queryClient.removeQueries({ queryKey: onlineKey });
              void queryClient.invalidateQueries({ queryKey: roomsKey });
              void queryClient.invalidateQueries({ queryKey: adminRoomsKey });
              return;
            }
            if (event.kind === `room_archived:${selectedRoomId}`) {
              if (recordingLive.current) stopRecordingRef.current();
              discardClip();
              setArchivedRoomId(selectedRoomId);
              setClosedRoomId(null);
              setOlderRows([]);
              setHistoryCursor(null);
              setReplyTarget(null);
              setPendingGif(null);
              setDraft('');
              setRetryPayload(null);
              setAttachOpen(false);
              setRoomToolsOpen(false);
              setPeopleOpen(false);
              setAdminPanel(false);
              void queryClient.removeQueries({ queryKey: messagesKey });
              void queryClient.removeQueries({ queryKey: stateKey });
              void queryClient.removeQueries({ queryKey: settingsKey });
              void queryClient.removeQueries({ queryKey: onlineKey });
              void queryClient.invalidateQueries({ queryKey: roomsKey });
              return;
            }
            if (event.kind === 'presence' || event.kind === 'private' || event.kind === 'state') {
              void queryClient.invalidateQueries({ predicate: query => query.queryKey.some(key => typeof key === 'string' && key.includes(`/rooms/${selectedRoomId}/`)) });
              void queryClient.invalidateQueries({ queryKey: onlineKey });
            }
            if (event.kind === 'ready' || event.kind === 'sync') {
              if (event.kind === 'ready') {
                setChatConnectionId(typeof event.connectionId === 'string' && /^[0-9a-f-]{36}$/i.test(event.connectionId)
                  ? event.connectionId : null);
              }
              void syncChangesRef.current();
              void queryClient.invalidateQueries({ queryKey: onlineKey });
              if (event.kind === 'ready') {
                void queryClient.invalidateQueries({ queryKey: settingsKey });
                void queryClient.invalidateQueries({ queryKey: stateKey });
                void queryClient.invalidateQueries({ queryKey: roomsKey });
                void queryClient.invalidateQueries({ predicate: query => query.queryKey.some(key => typeof key === 'string' && key.includes(`/rooms/${selectedRoomId}/`)) });
              }
            } else if (event.kind === 'rooms') {
              void queryClient.invalidateQueries({ queryKey: roomsKey });
              void queryClient.invalidateQueries({ queryKey: adminRoomsKey });
            } else if (event.kind === 'settings') {
              void queryClient.invalidateQueries({ queryKey: settingsKey });
            } else if (event.kind === 'state') {
              void queryClient.invalidateQueries({ queryKey: stateKey });
              if (isAdmin) void queryClient.invalidateQueries({ queryKey: scoped(getGetAdminCommunityChatMutesQueryKey(), owner) });
            } else if (event.kind === 'appearance') {
              void queryClient.invalidateQueries({ queryKey: messagesKey });
              void queryClient.invalidateQueries({ queryKey: onlineKey });
              void queryClient.invalidateQueries({ queryKey: stateKey });
              void queryClient.invalidateQueries({ queryKey: roomsKey });
            }
          } catch { /* Ignore malformed event frames; the next event can recover state. */ }
        };
        try {
          while (!disposed && !controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value?.byteLength) {
              attempts = 0;
              buffer += decoder.decode(value, { stream: true });
              let boundary = buffer.search(/\r?\n\r?\n/);
              while (boundary >= 0) {
                const separator = /\r?\n\r?\n/.exec(buffer.slice(boundary));
                const separatorLength = separator?.[0].length ?? 2;
                handle(buffer.slice(0, boundary));
                buffer = buffer.slice(boundary + separatorLength);
                boundary = buffer.search(/\r?\n\r?\n/);
              }
            }
          }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      } catch { /* reconnect below; state remains readable from the JSON query */ }
      if (!disposed) retry = setTimeout(() => { attempts++; void connect(); }, Math.min(12000, 800 * 2 ** Math.min(attempts, 4)));
    };
    void connect();
    return () => {
      disposed = true;
      controller?.abort();
      if (retry) clearTimeout(retry);
      for (const timer of presenceTimers.current.values()) clearTimeout(timer);
      presenceTimers.current.clear();
      setPresenceNotices([]);
      setChatConnectionId(null);
    };
  }, [owner, messagesKey, onlineKey, roomsKey, settingsKey, stateKey, adminRoomsKey, queryClient, isAdmin, guestMode, selectedRoomId, selectedRoomAvailable, chatFocused, chatActive]);

  useEffect(() => () => {
    if (recTimer.current) clearInterval(recTimer.current);
    if (recordStopTimer.current) clearTimeout(recordStopTimer.current);
    if (recordingLive.current) void recorderLive.current.stop().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!mutedUntil) return;
    const remaining = mutedUntil - Date.now();
    const timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: stateKey }), Math.max(0, Math.min(remaining + 100, 2147483647)));
    return () => clearTimeout(timer);
  }, [mutedUntil, queryClient, stateKey]);

  const refreshMessages = () => { void page.refetch(); };
  const send = async (body: string, gif?: MessageGif | null, uploadId?: string | null, alreadyUploading = false, clientId = randomUUID(), bookId?: string | null, replyToId = replyTarget?.id ?? null, targetRoomId = selectedRoomId) => {
    stopTypingIndicator();
    if (archivedRoom || (busy && !alreadyUploading) || (muted && targetRoomId === selectedRoomId)
      || kickedFromRoomId?.toLowerCase() === targetRoomId.toLowerCase()) return false;
    const value = body.trim();
    if (!value && !gif && !uploadId && !bookId) return false;
    setBusy(true); setSendError(null);
    try {
      await sendMessage.mutateAsync({ data: { clientId, roomId: targetRoomId, body: value, gif: gif ?? null, uploadId: uploadId ?? null, bookId: bookId ?? null, replyToId } });
      if (!bookId) {
        setDraft('');
        if (gif) setPendingGif(null);
      }
      setReplyTarget(null);
      Keyboard.dismiss();
      await syncChanges();
      setRetryPayload(null);
      return true;
    } catch (error) {
      const responseData = error && typeof error === 'object' && 'data' in error
        ? (error as { data?: unknown }).data : null;
      const responseCode = responseData && typeof responseData === 'object' && 'code' in responseData
        ? String((responseData as { code?: unknown }).code ?? '') : '';
      if (responseCode === 'COMMUNITY_CHAT_BANNED_TERM' || responseCode === 'COMMUNITY_CHAT_AUTO_MUTED') {
        setRetryPayload(null);
        setSendError(error instanceof Error ? error.message : 'Mesajın yasaklı bir ifade içeriyor.');
        void queryClient.invalidateQueries({ queryKey: stateKey });
      } else {
        setRetryPayload({ clientId, body: value, gif, uploadId, bookId, replyToId, roomId: targetRoomId });
        setSendError('Mesaj gönderilemedi. İçeriğin duruyor; tekrar deneyebilirsin.');
      }
      return false;
    }
    finally { setBusy(false); }
  };
  const chooseGif = (gif: MessageGif) => { setPendingGif(gif); setGifPanel(false); };
  const uploadBytes = async (uri: string, kind: 'photo' | 'audio' | 'background', contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'audio/mp4' | 'audio/m4a' | 'audio/wav', duration?: number) => {
    const fileBlob = await (await expoFetch(uri)).blob();
    if (!fileBlob.size || fileBlob.size > 16 * 1024 * 1024) throw Error('Dosya boyutu 16 MB sınırını aşıyor.');
    const clientId = randomUUID();
    const signed = await requestUpload.mutateAsync({ data: { clientId, kind, contentType, size: fileBlob.size } });
    if (!signed.ready) {
      if (!signed.uploadUrl) throw Error('Yükleme bağlantısı oluşturulamadı.');
      const res = await expoFetch(signed.uploadUrl, { method: 'PUT', credentials: 'omit', headers: { 'Content-Type': contentType }, body: fileBlob });
      if (!res.ok) throw Error('Dosya yüklenemedi. Tekrar deneyebilirsin.');
      const completed = await completeUpload.mutateAsync({ id: signed.id });
      if (!completed.ready) throw Error('Dosya hazırlanamadı. Tekrar deneyebilirsin.');
    }
    return { id: signed.id, duration };
  };
  const pickPhoto = async () => {
    const targetRoomId = selectedRoomId;
    setAttachOpen(false);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: .88, allowsEditing: false });
      const asset = result.assets?.[0];
      if (result.canceled || !asset) return;
      setBusy(true);
      const normalized = await manipulateAsync(asset.uri, [{ resize: asset.width >= asset.height ? { width: Math.min(1500, asset.width) } : { height: Math.min(1500, asset.height) } }], { compress: .78, format: SaveFormat.JPEG });
      const { id } = await uploadBytes(normalized.uri, 'photo', 'image/jpeg');
      await send('', null, id, true, randomUUID(), null, null, targetRoomId);
    } catch (error) { setSendError(error instanceof Error ? error.message : 'Fotoğraf gönderilemedi.'); }
    finally { setBusy(false); }
  };
  const startRecording = async () => {
    setAttachOpen(false);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setClipError(permission.canAskAgain
          ? 'Mikrofon izni verilmedi. Tekrar deneyebilir veya telefon ayarlarından açabilirsin.'
          : 'Mikrofon izni kapalı. Telefon ayarlarından uygulama için mikrofon erişimini aç.');
        setMicPermissionAction(permission.canAskAgain ? 'request' : 'settings');
        return;
      }
      setMicPermissionAction(null);
      setClipError(null);
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync(); recorder.record({ forDuration: MAX_COMMUNITY_VOICE_MS / 1000 });
      started.current = Date.now(); recordingLive.current = true; setRecording(true); setRecordSeconds(0); setClipError(null);
      recTimer.current = setInterval(() => {
        const seconds = Math.min(60, Math.floor((Date.now() - started.current) / 1000));
        setRecordSeconds((current) => current === seconds ? current : seconds);
      }, 300);
      recordStopTimer.current = setTimeout(() => stopRecordingRef.current(), MAX_COMMUNITY_VOICE_MS);
    } catch {
      setMicPermissionAction(null);
      setClipError('Kayıt başlatılamadı. Telefon ayarlarından uygulamanın mikrofon iznini kontrol et.');
    }
  };
  const stopRecording = async () => {
    if (!recordingLive.current) return;
    recordingLive.current = false;
    if (recTimer.current) clearInterval(recTimer.current);
    if (recordStopTimer.current) clearTimeout(recordStopTimer.current);
    const elapsed = Math.min(Date.now() - started.current, MAX_COMMUNITY_VOICE_MS);
    try {
      await recorder.stop(); await setAudioModeAsync({ allowsRecording: false });
      const uri = recorder.uri;
      setRecording(false);
      if (!uri) throw Error('Kayıt dosyası bulunamadı.');
      if (elapsed < MIN_COMMUNITY_VOICE_MS) { try { new File(uri).delete(); } catch { /* temporary recording cleanup */ } setClipError('Sesli mesaj en az 1 saniye olmalı. Kaydı silip yeniden al.'); setClipUri(null); return; }
      const file = new File(uri);
      if (file.size > 16 * 1024 * 1024) throw Error('Kayıt 16 MB sınırını aşıyor.');
      setClipUri(uri); setClipMs(elapsed); setRecordSeconds(Math.floor(elapsed / 1000)); setClipError(null);
    } catch (error) { setRecording(false); setMicPermissionAction(null); setClipError(error instanceof Error ? error.message : 'Kayıt tamamlanamadı.'); }
  };
  stopRecordingRef.current = () => { void stopRecording(); };
  const discardClip = () => { if (clipUri) { try { new File(clipUri).delete(); } catch { /* temporary recording cleanup */ } } setClipUri(null); setClipMs(0); setClipError(null); setMicPermissionAction(null); };
  const sendClip = async () => {
    if (!clipUri || clipMs < MIN_COMMUNITY_VOICE_MS || clipMs > MAX_COMMUNITY_VOICE_MS) return;
    const targetRoomId = selectedRoomId;
    setBusy(true); setClipError(null);
    try {
      const file = new File(clipUri);
      const type = /\.wav$/i.test(clipUri) ? 'audio/wav' : 'audio/m4a';
      const { id } = await uploadBytes(clipUri, 'audio', type, clipMs);
      const sent = await send('', null, id, true, randomUUID(), null, null, targetRoomId);
      if (sent) discardClip();
      else setClipError('Ses gönderilemedi. Kaydın duruyor; tekrar dene.');
    } catch (error) { setClipError(error instanceof Error ? error.message : 'Ses gönderilemedi.'); }
    finally { setBusy(false); }
  };
  const showDelete = (id: string) => Alert.alert('Mesajı sil', 'Bu mesaj tüm topluluktan kaldırılacak.', [
    { text: 'Vazgeç', style: 'cancel' },
    { text: 'Sil', style: 'destructive', onPress: () => deleteMessage.mutate({ id }, { onSuccess: () => { void syncChanges(); }, onError: () => setSendError('Mesaj silinemedi. Tekrar dene.') }) },
  ]);
  const beginMessageEdit = (item: CommunityChatMessage) => {
    setActiveMessage(null);
    setEditingMessage(item);
    setEditMessageDraft(item.body);
  };
  const saveMessageEdit = async () => {
    if (!editingMessage || !editMessageDraft.trim() || editMessage.isPending) return;
    try {
      const body = editMessageDraft.trim();
      const key = `${editingMessage.id}:${body}`;
      const clientId = editClientId.current?.key === key ? editClientId.current.id : randomUUID();
      editClientId.current = { key, id: clientId };
      await editMessage.mutateAsync({ id: editingMessage.id, data: { clientId, body } });
      editClientId.current = null;
      setEditingMessage(null);
      setEditMessageDraft('');
      await syncChanges();
    } catch {
      Alert.alert('Düzenleme başarısız', 'Mesaj kaydedilemedi. Bağlantını kontrol edip tekrar dene.');
    }
  };
  const changeLike = async (item: CommunityChatMessage, liked: boolean) => {
    setActiveMessage(null);
    try {
      await setMessageLike.mutateAsync({ id: item.id, data: { liked } });
      await syncChanges();
    } catch {
      Alert.alert('Beğeni kaydedilemedi', 'Bağlantını kontrol edip tekrar dene.');
    }
  };
  const changeReaction = async (item: CommunityChatMessage, emoji: CommunityChatMessageReactionInputEmoji) => {
    setActiveMessage(null);
    try {
      await setMessageReaction.mutateAsync({ id: item.id, data: { emoji } });
      await syncChanges();
    } catch {
      Alert.alert('Tepki kaydedilemedi', 'Bağlantını kontrol edip tekrar dene.');
    }
  };
  const beginReply = (item: CommunityChatMessage) => {
    setReplyTarget(item);
    setActiveMessage(null);
  };
  const showClear = () => { setPanelError(null); setClearConfirmOpen(true); };
  const confirmClear = () => {
    if (clearRoom.isPending) return;
    setPanelError(null);
    clearRoom.mutate({ data: { clientId: randomUUID() }, params: { roomId: selectedRoomId } }, {
      onSuccess: async () => {
        await syncChanges();
        setOlderRows([]);
        setHistoryCursor(null);
        setHistoryExhausted(false);
        queryClient.setQueryData<CommunityChatMessagePage>(messagesKey, (current) => current
          ? { ...current, items: [], nextCursor: null }
          : current);
        await queryClient.invalidateQueries({ queryKey: messagesKey });
        setClearConfirmOpen(false);
        setAdminPanel(false);
      },
      onError: () => setPanelError('Sohbet temizlenemedi. Tekrar dene.'),
    });
  };
  const saveBackground = async () => {
    setPanelError(null); setPanelSaved(false);
    try {
      const saved = await updateSettings.mutateAsync({ data: { backgroundColor: bgColor, backgroundUploadId: bgUpload } });
      queryClient.setQueryData(settingsKey, saved);
      await queryClient.invalidateQueries({ queryKey: settingsKey });
      setPanelSaved(true);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setPanelError(detail || 'Arka plan kaydedilemedi. Bağlantını kontrol edip tekrar dene.');
    }
  };
  const savePersonalRoomColor = async () => {
    setRoomColorError(null);
    setRoomColorSaved(false);
    try {
      const saved = await updatePreferences.mutateAsync({ data: { roomColor: roomColorDraft } });
      queryClient.setQueryData(preferencesKey, saved);
      setRoomColorDraft(null);
      setRoomColorSaved(true);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setRoomColorError(detail || 'Oda rengi kaydedilemedi. Bağlantını kontrol edip tekrar dene.');
    }
  };
  const saveChatMembershipAppearance = async <K extends ChatMembershipPreferenceKey,>(
    key: K,
    value: CommunityChatMembershipPreferencesInput[K],
  ) => {
    const current = chatMembership.data?.preferences;
    const option = CHAT_MEMBERSHIP_APPEARANCE_OPTIONS.find(item => item.key === key);
    if (!current || !option || !canUseChatMembershipFeature(option.featureKey)
      || CHAT_MEMBERSHIP_PALETTE_VALUES[key]?.includes(value) && !canUseMembershipPalette
      || updateChatMembershipAppearance.isPending) return;
    setMembershipAppearanceNotice(null);
    const next: CommunityChatMembershipPreferencesInput = {
      bubbleTheme: current.bubbleTheme,
      textColor: current.textColor,
      font: current.font,
      effect: current.effect,
      avatarFrame: current.avatarFrame,
    };
    next[key] = value;
    try {
      const saved = await updateChatMembershipAppearance.mutateAsync({ data: next });
      queryClient.setQueryData(membershipKey, existing => existing
        ? { ...existing, preferences: saved }
        : existing);
      await queryClient.invalidateQueries({ queryKey: membershipKey });
      setMembershipAppearanceNotice('Sohbet görünümün kaydedildi.');
    } catch {
      setMembershipAppearanceNotice('Kişiselleştirme kaydedilemedi. Bağlantını kontrol edip tekrar dene.');
    }
  };
  const resetPersonalRoomColor = async () => {
    setRoomColorError(null);
    setRoomColorSaved(false);
    try {
      const saved = await updatePreferences.mutateAsync({ data: { roomColor: null } });
      queryClient.setQueryData(preferencesKey, saved);
      setRoomColorDraft(null);
      setRoomColorSaved(true);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setRoomColorError(detail || 'Varsayılan arka plana dönülemedi. Bağlantını kontrol edip tekrar dene.');
    }
  };
  const saveStaffMessageStyle = async () => {
    if (!preferences.data?.canCustomizeStaffStyle || !staffStyleDirty) return;
    if (!isAccessibleStaffStylePreview(selectedStaffText, selectedStaffBubble, selectedStaffName)) {
      setStaffStyleError('İsim, metin ve balon renkleri arasında yeterli kontrast seç.');
      return;
    }
    setStaffStyleError(null);
    setStaffStyleSaved(false);
    try {
      const saved = await updatePreferences.mutateAsync({
        data: { staffTextColor: selectedStaffText, staffBubbleColor: selectedStaffBubble,
          staffNameColor: selectedStaffText === null && selectedStaffBubble === null ? null : selectedStaffName ?? selectedStaffText },
      });
      queryClient.setQueryData(preferencesKey, saved);
      setStaffStyleDirty(false);
      setStaffStyleSaved(true);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setStaffStyleError(detail || 'Staff mesaj görünümü kaydedilemedi. Tekrar dene.');
    }
  };
  const toggleMessageStylePermission = async (person: NonNullable<typeof online.data>['items'][number]) => {
    try {
      await setMessageStylePermission.mutateAsync({
        userId: person.id,
        data: { enabled: !person.canCustomizeStaffStyle },
      });
      await queryClient.invalidateQueries({ queryKey: onlineKey });
    } catch (error) {
      Alert.alert('İşlem tamamlanamadı', error instanceof Error ? error.message : 'Mesaj görünümü izni güncellenemedi.');
    }
  };
  const chooseBackground = async () => {
    setPanelSaved(false); setPanelError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: .85, allowsEditing: true, aspect: [3, 4] });
      const asset = result.assets?.[0];
      if (!result.canceled && asset) {
        const normalized = await manipulateAsync(asset.uri, [{ resize: asset.width >= asset.height ? { width: Math.min(1500, asset.width) } : { height: Math.min(1500, asset.height) } }], { compress: .8, format: SaveFormat.JPEG });
        const { id } = await uploadBytes(normalized.uri, 'background', 'image/jpeg');
        setBgUpload(id);
      }
    } catch (error) { setPanelError(error instanceof Error ? error.message : 'Arka plan fotoğrafı seçilemedi.'); }
  };
  const openProfile = (id: string) => {
    if (online.data?.items.some(item => item.id === id && item.isBot)) {
      router.push(('/people/' + id) as Href);
      return;
    }
    setRoomToolsTarget(id); setRoomToolsOpen(true);
  };
  const startPrivateMessage = async (id: string) => {
    setPeopleOpen(false);
    openProfile(id);
  };
  const performMute = () => {
    if (!moderate) return;
    const hours = Math.max(1, Math.min(168, Number(muteHours) || 1));
    const data = { mutedUntil: new Date(Date.now() + hours * 3600000).toISOString(), reason: muteReason.trim().slice(0, 300) || 'Sohbet kurallarına aykırı davranış' };
    const onSuccess = () => {
      void queryClient.invalidateQueries({ queryKey: stateKey });
      if (moderateScope === 'room') void queryClient.invalidateQueries({ queryKey: scoped(getGetCommunityChatRoomMutesQueryKey(selectedRoomId), owner) });
      else void queryClient.invalidateQueries({ queryKey: scoped(getGetAdminCommunityChatMutesQueryKey(), owner) });
      setModerate(null);
    };
    const onError = () => setPanelError('Sessize alma uygulanamadı. Tekrar dene.');
    if (moderateScope === 'room') {
      muteRoomUser.mutate({ roomId: selectedRoomId, userId: moderate.id, data }, { onSuccess, onError });
    } else {
      muteUser.mutate({ userId: moderate.id, data }, { onSuccess, onError });
    }
  };
  const performKick = () => {
    if (!kickTarget || kickRoomUser.isPending) return;
    setKickError(null);
    kickRoomUser.mutate({ roomId: kickTarget.roomId, userId: kickTarget.id }, {
      onSuccess: () => {
        setKickTarget(null);
        void queryClient.invalidateQueries({ queryKey: onlineKey });
      },
      onError: () => setKickError('Kullanıcı odadan çıkarılamadı. Yetkiyi ve bağlantıyı kontrol edip tekrar dene.'),
    });
  };
  const submitRoomRequest = async () => {
    const title = roomTitle.trim();
    if (!title) { setPanelError('Oda adını yaz.'); return; }
    setPanelError(null);
    setRoomRequestNotice('');
    try {
      const created = await requestRoom.mutateAsync({ data: { title, description: roomDescription.trim() } });
      setRoomTitle('');
      setRoomDescription('');
      setRoomRequestOpen(false);
      await queryClient.invalidateQueries({ queryKey: roomsKey });
      setRoomRequestNotice(`“${created.title}” ücretsiz oda isteğin yönetici onayına gönderildi.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setPanelError(detail || 'Oda isteği gönderilemedi. Tekrar dene.');
    }
  };
  const openRoomRequestFlow = () => {
    setPanelError(null);
    if (myRoomRequest?.status === 'pending') return;
    setRoomRequestOpen(true);
  };
  const decideRoom = (id: string, decision: 'approve' | 'reject') => {
    decideRoomRequest.mutate({ id, data: { decision, reason: decision === 'approve' ? 'Yönetici oda isteğini onayladı.' : 'Yönetici oda isteğini reddetti.' } }, {
      onSuccess: async () => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: adminRoomRequestsKey }),
          queryClient.invalidateQueries({ queryKey: roomsKey }),
          queryClient.invalidateQueries({ queryKey: stateKey }),
        ]);
      },
      onError: () => setPanelError('Oda isteği sonuçlandırılamadı. Tekrar dene.'),
    });
  };
  const cancelApprovedRoomRequest = (id: string, roomId: string | null, title: string) => {
    if (!isSuperAdmin || !roomId || cancelRoomRequest.isPending) return;
    const reason = 'Superadmin onayı iptal etti ve odayı arşivledi.';
    Alert.alert('Oda onayı iptal edilsin mi?', `“${title}” arşivlenecek. Eski bağlantılardan erişim kesilir; mesajlar silinmez.`, [
      { text: 'Vazgeç', style: 'cancel' },
      { text: 'İptal et ve arşivle', style: 'destructive', onPress: () => {
        const attempt = lifecycleAttempts.current.get(owner, id, 'archive', reason);
        cancelRoomRequest.mutate({ id, data: { clientId: attempt.clientId, reason } }, {
          onSuccess: async () => {
            lifecycleAttempts.current.complete(attempt);
            if (selectedRoomIdRef.current === roomId) {
              setArchivedRoomId(roomId);
              setOlderRows([]);
              setHistoryCursor(null);
            }
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: adminRoomRequestsKey }),
              queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
              queryClient.invalidateQueries({ queryKey: roomsKey }),
            ]);
          },
          onError: () => setPanelError('Oda isteği iptal edilemedi. Tekrar dene.'),
        });
      } },
    ]);
  };
  const archiveAdminRoom = (room: CommunityChatRoom) => {
    if (!isSuperAdmin || archiveRoomWorkspace.isPending) return;
    const reason = 'Superadmin odayı arşivledi.';
    Alert.alert('Oda arşivlensin mi?', `“${room.title}” için eski bağlantılardan erişim kesilecek. Mesajlar silinmez.`, [
      { text: 'Vazgeç', style: 'cancel' },
      { text: 'Arşivle', style: 'destructive', onPress: () => {
        const attempt = lifecycleAttempts.current.get(owner, room.id, 'archive', reason);
        archiveRoomWorkspace.mutate({ roomId: room.id, data: { action: 'archive', clientId: attempt.clientId, reason } }, {
          onSuccess: async () => {
            lifecycleAttempts.current.complete(attempt);
            if (selectedRoomIdRef.current === room.id) {
              setArchivedRoomId(room.id);
              setOlderRows([]);
              setHistoryCursor(null);
            }
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
              queryClient.invalidateQueries({ queryKey: roomsKey }),
            ]);
          },
          onError: () => setPanelError('Oda arşivlenemedi. Tekrar dene.'),
        });
      } },
    ]);
  };
  const confirmCloseRoom = () => {
    if (!roomToClose || closeAdminRoom.isPending) return;
    const attempt = lifecycleAttempts.current.get(owner, roomToClose.id, 'close');
    closeAdminRoom.mutate({ roomId: roomToClose.id, data: { clientId: attempt.clientId } }, {
      onSuccess: async () => {
        lifecycleAttempts.current.complete(attempt);
        if (lifecycleOwner.current !== attempt.owner) return;
        const closedRoomId = roomToClose.id;
        setRoomToClose(null);
        setPanelError(null);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
          queryClient.invalidateQueries({ queryKey: roomsKey }),
          queryClient.invalidateQueries({ queryKey: stateKey }),
          queryClient.invalidateQueries({ queryKey: messagesKey }),
        ]);
        // A replay acknowledges the original close, not necessarily the room's current state.
        const latest = await adminRooms.refetch();
        const current = latest.data?.find(room => room.id === closedRoomId);
        if (lifecycleOwner.current === attempt.owner && !latest.isError && latest.data
          && selectedRoomIdRef.current === closedRoomId && (!current || current.closedAt || current.archivedAt))
          setSelectedRoomId(SHARED_ROOM_ID);
      },
      onError: () => { if (lifecycleOwner.current === attempt.owner) setPanelError('Oda kapatılamadı. Aynı isteği tekrar deneyebilirsin.'); },
    });
  };
  const reopenRoom = (room: CommunityChatRoom) => {
    if (reopenAdminRoom.isPending) return;
    const attempt = lifecycleAttempts.current.get(owner, room.id, 'reopen');
    reopenAdminRoom.mutate({ roomId: room.id, data: { clientId: attempt.clientId } }, {
      onSuccess: async () => {
        lifecycleAttempts.current.complete(attempt);
        if (lifecycleOwner.current !== attempt.owner) return;
        setPanelError(null);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
          queryClient.invalidateQueries({ queryKey: roomsKey }),
          queryClient.invalidateQueries({ queryKey: stateKey }),
        ]);
      },
      onError: () => { if (lifecycleOwner.current === attempt.owner) setPanelError('Oda yeniden açılamadı. Aynı isteği tekrar deneyebilirsin.'); },
    });
  };
  const createRoom = async () => {
    const title = newRoomTitle.trim();
    if (!isSuperAdmin || !title || createAdminRoom.isPending) {
      if (!title) setPanelError('Oda adı boş olamaz.');
      return;
    }
    const clientId = roomCreateClientId.current ??= randomUUID();
    setPanelError(null);
    try {
      await createAdminRoom.mutateAsync({ data: {
        clientId, title, description: newRoomDescription.trim(),
      } });
      roomCreateClientId.current = null;
      setNewRoomTitle('');
      setNewRoomDescription('');
      setPanelSaved(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
        queryClient.invalidateQueries({ queryKey: roomsKey }),
      ]);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setPanelError(detail || 'Oda oluşturulamadı. Aynı isteği tekrar deneyebilirsin.');
    }
  };
  const beginRoomEdit = (room: CommunityChatRoom) => {
    setEditingRoomId(room.id);
    setEditingRoomTitle(room.title);
    setEditingRoomDescription(room.description);
    setPanelError(null);
  };
  const saveRoomEdit = async () => {
    if (!isSuperAdmin || !editingRoomId || updateAdminRoom.isPending) return;
    const title = editingRoomTitle.trim();
    if (!title) { setPanelError('Oda adı boş olamaz.'); return; }
    setPanelError(null);
    try {
      await updateAdminRoom.mutateAsync({
        roomId: editingRoomId,
        data: { title, description: editingRoomDescription.trim() },
      });
      setEditingRoomId(null);
      setPanelSaved(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
        queryClient.invalidateQueries({ queryKey: roomsKey }),
      ]);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
      setPanelError(detail || 'Oda bilgileri güncellenemedi.');
    }
  };
  const deleteRoomPermanently = (room: CommunityChatRoom) => {
    if (!isSuperAdmin || deleteAdminRoom.isPending) return;
    const deleteNow = async () => {
      const clientId = roomDeleteClientIds.current.get(room.id) ?? randomUUID();
      roomDeleteClientIds.current.set(room.id, clientId);
      setPanelError(null);
      try {
        await deleteAdminRoom.mutateAsync({ roomId: room.id, data: { clientId } });
        roomDeleteClientIds.current.delete(room.id);
        if (lifecycleOwner.current !== owner) return;
        setDeletedRoomId(room.id);
        setPanelSaved(true);
        if (selectedRoomIdRef.current === room.id) {
          discardClip();
          setOlderRows([]);
          setHistoryCursor(null);
          setReplyTarget(null);
          setPendingGif(null);
          setDraft('');
          setRetryPayload(null);
          setAttachOpen(false);
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: adminRoomsKey }),
          queryClient.invalidateQueries({ queryKey: roomsKey }),
        ]);
      } catch (error) {
        const detail = error instanceof Error ? error.message.replace(/^HTTP \d+(?: [^:]+)?:\s*/, '') : '';
        setPanelError(detail || 'Oda silinemedi. Aynı isteği tekrar deneyebilirsin.');
      }
    };
    const title = 'Oda kalıcı olarak silinsin mi?';
    const message = `“${room.title}” odası, mesajları, oda içi özel mesajları ve ilişkili kayıtlar kalıcı olarak silinecek. Bu işlem geri alınamaz.`;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (window.confirm(`${title}\n\n${message}\n\nDevam edilsin mi?`)) void deleteNow();
      return;
    }
    Alert.alert(title, message, [
      { text: 'Vazgeç', style: 'cancel' },
      { text: 'Kalıcı sil', style: 'destructive', onPress: () => void deleteNow() },
    ]);
  };
  const messagesLoading = page.isLoading || state.isLoading || settings.isLoading;
  const topSafeHeight = Platform.OS === 'web' ? 67 : insets.top;
  const bottomSafeHeight = Platform.OS === 'web' ? 34 : Math.max(10, insets.bottom);
  const visibleHistoryButton = !historyExhausted && !!(historyCursor ?? page.data?.nextCursor);
  const fixedChatHeight = topSafeHeight + 56 + 42 + (radio ? 45 : 0) + (muted ? 45 : 0)
    + (state.isError ? 46 : 0) + (online.isError ? 40 : 0) + (page.isError ? 120 : messagesLoading ? 80 : 0)
    + 64 + bottomSafeHeight + 210 + (replyTarget ? 44 : 0) + (attachOpen ? 175 : 0) + (pendingGif ? 55 : 0)
    + (clipError ? 45 : 0) + (recording || clipUri ? 52 : 0);
  const composerMaxHeight = Math.max(
    MIN_COMPOSER_HEIGHT,
    Math.min(MAX_COMPOSER_HEIGHT, chatViewportHeight > 0 ? chatViewportHeight - fixedChatHeight : MIN_COMPOSER_HEIGHT),
  );
  const visibleComposerInputHeight = Math.max(
    MIN_COMPOSER_HEIGHT,
    Math.min(composerInputHeight, composerMaxHeight),
  );
  const roomBackground = backgroundDraftRoom === selectedRoomId ? bgColor : settings.data?.backgroundColor ?? P.background;
  const roomBackgroundUpload = backgroundDraftRoom === selectedRoomId ? bgUpload : settings.data?.backgroundUploadId ?? null;
  const bubbleColor = selectedRoomColorOption?.color ?? roomBackground;

  return <KeyboardAvoidingView style={[styles.screen, { backgroundColor: P.background }]} behavior="padding" keyboardVerticalOffset={0}>
    <View
      onLayout={({ nativeEvent }) => setChatViewportHeight((height) => height === nativeEvent.layout.height ? height : nativeEvent.layout.height)}
      style={[styles.backdrop, { backgroundColor: bubbleColor }]}
    >
      <SharedBackground id={selectedRoomColorOption ? null : roomBackgroundUpload} owner={owner} refreshKey={settings.dataUpdatedAt} />
      <View style={[styles.backdropWash, { backgroundColor: bubbleColor, opacity: selectedRoomColorOption ? 1 : roomBackgroundUpload ? .45 : .78 }]} />
      <View style={[styles.topSafe, { height: Platform.OS === 'web' ? 67 : insets.top }]} />
      <View style={[styles.header, { borderBottomColor: P.border }]}>
        <Pressable testID="community-back" accessibilityRole="button" accessibilityLabel="Geri" onPress={() => router.back()} style={styles.iconButton}><Feather name="chevron-left" size={26} color={P.text} /></Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: P.text }]}>{writerOnly || selectedRoomId === SHARED_ROOM_ID && selectedRoomAvailable ? 'Afilli – Ana Sohbet 1' : selectedRoom?.title ?? 'Sohbet odası yok'}</Text>
        {writerOnly ? <>
          <Pressable testID="community-online-open" accessibilityRole="button" accessibilityLabel={`${online.data?.count ?? 0} okur çevrimiçi`}
            onPress={() => setPeopleOpen(true)} style={styles.headerAction}><Feather name="users" size={17} color={S.foilDeep} /></Pressable>
          <Pressable testID="community-radio" accessibilityRole="button" accessibilityLabel={radio ? 'Radyo Turkuvaz yayınını kapat' : 'Radyo Turkuvaz yayınını başlat'}
            onPress={toggleRadio} style={[styles.headerAction, radio && { backgroundColor: S.foilMid }]}><Feather name={radioStatus.playing ? 'volume-2' : 'radio'} size={17} color={S.foilDeep} /></Pressable>
          <Pressable testID="community-private-inbox" accessibilityRole="button"
            accessibilityLabel={directUnreadCount ? `Özel mesajlar, ${directUnreadCount} okunmamış` : 'Özel mesajlar'}
            onPress={() => router.push('/messages-inbox')} style={[styles.headerAction, { position: 'relative' }]}>
            <Feather name="message-circle" size={17} color={S.foilDeep} />
            {directUnreadCount > 0 ? <View pointerEvents="none" style={{ position: 'absolute', top: -3, right: -3, minWidth: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2, backgroundColor: P.danger }}>
              <Text style={{ color: '#FFFFFF', fontFamily: F.semi, fontSize: 8, lineHeight: 10 }}>{directUnreadCount > 99 ? '99+' : directUnreadCount}</Text>
            </View> : null}
          </Pressable>
          <Pressable testID="community-admin" accessibilityRole="button" accessibilityLabel="Sohbet ayarları"
            onPress={() => { setAdminPanel(true); setMenu(false); }} style={styles.headerAction}><Feather name="settings" size={17} color={S.foilDeep} /></Pressable>
          {guestMode ? <Pressable testID="writer-chat-register" accessibilityRole="button" accessibilityLabel="Hesap oluştur"
            onPress={() => router.push('/sign-up')} style={styles.headerAction}><Feather name="user-plus" size={17} color={S.foilDeep} /></Pressable> : null}
        </> : <>
          <Pressable testID="community-online-open" accessibilityRole="button" accessibilityLabel={`${online.data?.count ?? 0} okur çevrimiçi`}
            onPress={() => setPeopleOpen(true)} style={styles.headerAction}><Feather name="users" size={17} color={S.foilDeep} /></Pressable>
          <Pressable testID="community-radio" accessibilityRole="button" accessibilityLabel={radio ? 'Radyo Turkuvaz yayınını kapat' : 'Radyo Turkuvaz yayınını başlat'}
            onPress={toggleRadio} style={[styles.headerAction, radio && { backgroundColor: S.foilMid }]}><Feather name={radioStatus.playing ? 'volume-2' : 'radio'} size={17} color={S.foilDeep} /></Pressable>
          <Pressable testID="community-private-inbox" accessibilityRole="button"
            accessibilityLabel={directUnreadCount ? `Özel mesajlar, ${directUnreadCount} okunmamış` : 'Özel mesajlar'}
            onPress={() => router.push('/messages-inbox')} style={[styles.headerAction, { position: 'relative' }]}>
            <Feather name="message-circle" size={17} color={S.foilDeep} />
            {directUnreadCount > 0 ? <View pointerEvents="none" style={{ position: 'absolute', top: -3, right: -3, minWidth: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2, backgroundColor: P.danger }}>
              <Text style={{ color: '#FFFFFF', fontFamily: F.semi, fontSize: 8, lineHeight: 10 }}>{directUnreadCount > 99 ? '99+' : directUnreadCount}</Text>
            </View> : null}
          </Pressable>
          <Pressable testID="community-admin" accessibilityRole="button" accessibilityLabel="Oda ayarları"
            onPress={() => { setAdminPanel(true); setMenu(false); }} style={styles.headerAction}><Feather name="settings" size={17} color={S.foilDeep} /></Pressable>
          <Pressable testID="community-menu" accessibilityRole="button" accessibilityLabel="Sohbet seçenekleri"
            accessibilityState={{ expanded: menu }} onPress={() => setMenu((v) => !v)} style={styles.headerAction}><Feather name="more-horizontal" size={18} color={S.foilDeep} /></Pressable>
        </>}
      </View>
      {!writerOnly ? <View style={[styles.roomRail, { borderBottomColor: P.border }]}>
        <ScrollView horizontal style={{ flex: 1 }} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.roomRailContent}>
          {orderedRooms.map(room => <Pressable key={room.id} testID={`community-room-${room.id}`}
            accessibilityRole="button" accessibilityState={{ selected: selectedRoomId === room.id }}
             onPress={() => { setMenu(false); setDeletedRoomId(null); setClosedRoomId(null); setSelectedRoomId(room.id); setPanelError(null); }}
            style={[styles.roomChip, { backgroundColor: selectedRoomId === room.id ? S.bubbleMine : P.card, borderColor: selectedRoomId === room.id ? S.foilDeep : P.border }]}>
             <Text numberOfLines={1} style={[styles.roomChipText, { color: selectedRoomId === room.id ? S.bubbleMineText : P.text }]}>
                {room.id === SHARED_ROOM_ID ? 'Afilli – Ana Sohbet 1' : room.id === WRITER_CHAT_ROOM_ID ? 'Yazar Sohbeti' : room.title}
             </Text>
          </Pressable>)}
        </ScrollView>
        <Pressable testID="community-room-request-open" accessibilityRole="button"
          accessibilityLabel={myRoomRequest?.status === 'pending' ? 'Oda isteği yönetici onayını bekliyor' : 'Ücretsiz oda isteği gönder'}
          accessibilityState={{ disabled: requestRoomDisabled, busy: requestRoom.isPending }}
          disabled={requestRoomDisabled} onPress={openRoomRequestFlow}
          style={[styles.roomRequestHit, { opacity: requestRoomDisabled ? .65 : 1 }]}>
          <View style={[styles.roomRequestPill, { backgroundColor: P.card, borderColor: S.foilDeep }]}>
            <Feather name={myRoomRequest?.status === 'pending' ? 'clock' : 'plus'} size={11} color={S.foilDeep} />
            <Text style={[styles.roomRequestText, { color: P.text }]}>{myRoomRequest?.status === 'pending' ? 'Beklemede' : 'Oda iste'}</Text>
          </View>
        </Pressable>
      </View> : null}
      {!writerOnly && roomRequestNotice ? <View testID="community-room-request-notice" style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="check-circle" size={15} color={S.foilDeep} /><Text style={[styles.infoText, { color: P.text }]}>{roomRequestNotice}</Text>
      </View> : null}
      {!writerOnly && myRoomRequest?.status === 'pending' ? <View testID="community-room-request-pending" style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="clock" size={15} color={S.foilDeep} /><Text style={[styles.infoText, { color: P.text }]}>Ücretsiz oda isteğin yönetici onayını bekliyor.</Text>
      </View> : null}
      {!writerOnly && myRoomRequest?.status === 'rejected' ? <View testID="community-room-request-rejected" style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="info" size={15} color={S.foilDeep} /><Text style={[styles.infoText, { color: P.text }]}>{myRoomRequest.decisionReason || 'Oda isteğin reddedildi.'}</Text>
      </View> : null}
      {!writerOnly && myRoomRequest?.status === 'approved' && myRoomRequest.roomId ? <View testID="community-room-request-approved" style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="check-circle" size={15} color={S.foilDeep} /><Text style={[styles.infoText, { color: P.text }]}>Oda isteğin onaylandı. Süre: {myRoomRequest.durationDays} gün.</Text>
      </View> : null}
      {!writerOnly && selectedRoom?.expiresAt ? <View testID={`community-room-expiry-${selectedRoom.id}`} style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="clock" size={14} color={S.foilDeep} /><Text style={[styles.infoText, { color: P.text }]}>Bu odanın süresi {new Date(selectedRoom.expiresAt).toLocaleDateString('tr-TR')} tarihinde sona erer.</Text>
      </View> : null}
      {!writerOnly ? (rooms.data?.roomNotices ?? []).map(notice => <View key={notice.id} testID={`community-room-notice-${notice.id}`}
        style={[styles.infoBanner, { backgroundColor: P.card, borderColor: S.foilDeep }]}>
        <Feather name="bell" size={15} color={S.foilDeep} />
        <Text style={[styles.infoText, { color: P.text, flex: 1 }]}>{notice.message}</Text>
        <Pressable testID="community-room-notices-read" accessibilityRole="button" disabled={readRoomNotices.isPending}
          onPress={() => readRoomNotices.mutate(undefined, {
            onSuccess: () => { void queryClient.invalidateQueries({ queryKey: roomsKey }); },
            onError: () => setPanelError('Oda bildirimi okunmuş olarak işaretlenemedi.'),
          })}>
          <Text style={{ color: S.foilDeep, fontFamily: F.semi, fontSize: 12 }}>Gördüm</Text>
        </Pressable>
      </View>) : null}
      {!writerOnly && rooms.isError ? <Pressable onPress={() => void rooms.refetch()} style={[styles.onlineError, { backgroundColor: P.card }]}><Text style={{ color: P.danger, fontFamily: F.body }}>Odalar yüklenemedi · yeniden dene</Text></Pressable> : null}
      {radio ? <View style={[styles.radioBanner, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="radio" size={15} color={radioStatus.error ? P.danger : S.foilDeep} /><Text style={[styles.radioText, { color: P.text }]}>Radyo Turkuvaz · canlı yayın</Text><Text accessibilityLiveRegion="polite" style={[styles.radioStatus, { color: radioStatus.error ? P.danger : P.muted }]}>{radioStatus.error ? 'Yayın bağlantısı kurulamadı. İnternetini kontrol edip tekrar dene.' : radioStatus.playing ? 'Şimdi çalıyor' : radioStatus.isBuffering ? 'Yayın yükleniyor…' : 'Bağlanıyor…'}</Text><Pressable accessibilityRole="button" accessibilityLabel="Radyoyu kapat" onPress={() => { radioPlayer.pause(); setRadio(false); }}><Feather name="x" size={16} color={P.muted} /></Pressable></View> : null}
      {muted ? <View style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="volume-x" size={15} color={P.danger} /><Text style={[styles.infoText, { color: P.text }]}>{state.data?.mutedScope === 'room' ? 'Bu odada' : 'Sohbette'} {new Date(mutedUntil).toLocaleString('tr-TR')} tarihine kadar sessizdesin.</Text></View> : null}
      {menu ? <View style={[styles.menuCard, { top: topSafeHeight + 55, backgroundColor: P.card, borderColor: P.border }]}><Text style={[styles.menuTitle, { color: P.text }]}>Topluluk alanı</Text><Text style={[styles.menuCopy, { color: P.muted }]}>Saygılı bir sohbet için topluluk kurallarına uyalım.</Text>
        <Pressable onPress={() => { setMenu(false); router.push('/afilli-rules'); }} style={styles.menuItem}><Feather name="book" size={16} color={S.foilDeep} /><Text style={[styles.menuLabel, { color: P.text }]}>Sohbet kuralları</Text></Pressable>
        <Pressable onPress={() => { setMenu(false); setAdminPanel(true); }} style={styles.menuItem}><Feather name="sliders" size={16} color={S.foilDeep} /><Text style={[styles.menuLabel, { color: P.text }]}>{isAdmin ? 'Oda yönetimi ve istekler' : state.data?.isRoomOperator ? 'Kendi odanı yönet' : 'Sohbet ayarları'}</Text></Pressable>
         {auth.role && ['operator', 'admin', 'management', 'superadmin'].includes(auth.role) ? <Pressable testID="community-open-admin-panel" accessibilityRole="button" accessibilityLabel="Yönetici panelini aç"
           onPress={() => { setMenu(false); router.push('/admin'); }} style={styles.menuItem}>
           <Feather name="shield" size={16} color={S.foilDeep} /><Text style={[styles.menuLabel, { color: P.text }]}>Yönetici paneli</Text>
         </Pressable> : null}
        <Pressable onPress={() => setMenu(false)} style={styles.menuDismiss}><Text style={{ color: P.muted, fontFamily: F.semi }}>Kapat</Text></Pressable>
      </View> : null}
      {state.isError ? <Pressable accessibilityRole="button" onPress={() => void state.refetch()} style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="refresh-cw" size={14} color={P.danger} /><Text style={[styles.infoText, { color: P.danger }]}>Oda bilgisi alınamadı · tekrar dene</Text></Pressable> : null}
      {online.isError ? <Pressable onPress={() => void online.refetch()} style={[styles.onlineError, { backgroundColor: P.card }]}><Text style={{ color: P.danger, fontFamily: F.body }}>Çevrimiçi üyeler yüklenemedi · yeniden dene</Text></Pressable> : null}
      {archivedRoom ? <View testID="community-room-archived" accessibilityRole="text" style={[styles.archivedRoomNotice, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="archive" size={20} color={S.foilDeep} />
        <Text style={[styles.failureTitle, { color: P.text }]}>Bu oda arşivlendi</Text>
        <Pressable testID="community-room-archived-main" accessibilityRole="button" onPress={() => { setArchivedRoomId(null); setSelectedRoomId(SHARED_ROOM_ID); setPanelError(null); }}
          style={[styles.roomDecisionButton, { backgroundColor: S.bubbleMine, borderColor: S.bubbleMine }]}>
          <Text style={{ color: S.bubbleMineText, fontFamily: F.semi, fontSize: 12 }}>Ana sohbete geç</Text>
        </Pressable>
      </View> : !selectedRoomAvailable ? <View testID="community-no-active-room" style={[styles.failure, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="message-circle" size={23} color={S.foilDeep} />
        <Text style={[styles.failureTitle, { color: P.text }]}>{deletedRoomId === selectedRoomId ? 'Bu sohbet odası kalıcı olarak silindi.' : closedRoomId === selectedRoomId ? 'Bu sohbet odası geçici olarak kapatıldı.' : 'Şu anda açık sohbet odası yok.'}</Text>
        <Text style={[styles.infoText, { color: P.muted, textAlign: 'center' }]}>{isSuperAdmin ? 'Sohbet yönetiminden yeni bir oda oluşturabilir veya kapalı odayı yeniden açabilirsin.' : 'Yeni bir oda açıldığında burada görünecek.'}</Text>
      </View> : page.isError ? <View style={[styles.failure, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="wifi-off" size={23} color={P.muted} /><Text style={[styles.failureTitle, { color: P.text }]}>Sohbet yüklenemedi</Text><Pressable onPress={() => void page.refetch()} style={styles.retryButton}><Text style={{ color: S.foilDeep, fontFamily: F.semi }}>Tekrar dene</Text></Pressable></View> :
        messagesLoading ? <View style={styles.skeletonWrap}>{[0, 1, 2, 3].map(i => <View key={i} style={[styles.skeletonRow, i % 2 === 0 && { alignSelf: 'flex-end' }]}><View style={[styles.skeletonAvatar, { backgroundColor: P.border }]} /><View style={[styles.skeletonBubble, { backgroundColor: P.card }]} /></View>)}</View> :
          !roomAccessVerified ? <View style={[styles.failure, { backgroundColor: P.card, borderColor: P.border }]}><Text style={[styles.failureTitle, { color: P.text }]}>Bu oda şu anda kullanılamıyor.</Text></View> :
          rows.length === 0 ? <View style={styles.empty}><View style={[styles.emptyMark, { backgroundColor: P.card }]}><Feather name="book-open" size={26} color={S.foilDeep} /></View><Text style={[styles.emptyTitle, { color: P.text }]}>İlk satırı sen aç</Text><Text style={[styles.emptyText, { color: P.muted }]}>Şu an oda sessiz. Okuduğun bir şeyi sor ya da yeni bir kitap öner.</Text></View> :
            <FlatList testID="community-messages" data={rows} ref={messagesListRef} keyExtractor={(item) => item.id} renderItem={({ item }) => <MessageRow item={item} mine={item.sender.id === owner} owner={owner} guestMode={writerOnly} onOptions={setActiveMessage} onProfile={openProfile} onReply={beginReply} />}
              style={styles.transcript} contentContainerStyle={styles.transcriptContent} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
              ListHeaderComponent={visibleHistoryButton ? <Pressable testID="community-load-older" accessibilityRole="button" onPress={() => void loadOlder()} disabled={historyBusy} style={[styles.historyButton, { backgroundColor: P.card, borderColor: P.border }]}>{historyBusy ? <ActivityIndicator size="small" color={S.foilDeep} /> : <Feather name="arrow-up" size={14} color={S.foilDeep} />}<Text style={[styles.historyText, { color: historyError ? P.danger : P.muted }]}>{historyBusy ? 'Eski mesajlar yükleniyor…' : historyError ? 'Yüklenemedi · tekrar dene' : 'Önceki 50 mesajı yükle'}</Text></Pressable> : undefined}
              onContentSizeChange={() => {
                if (messagesAtBottom.current) requestAnimationFrame(() => messagesListRef.current?.scrollToEnd({ animated: false }));
              }}
              onScroll={({ nativeEvent }) => {
                const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
                messagesAtBottom.current = contentSize.height - layoutMeasurement.height - contentOffset.y <= 48;
              }}
              scrollEventThrottle={16} onRefresh={refreshMessages} refreshing={page.isRefetching} />}
      {presenceNotices.map(notice => <View key={notice.eventId} testID={`community-presence-${notice.eventId}`}
        accessibilityRole="text" style={{ flexDirection: 'row', justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 7, borderTopWidth: StyleSheet.hairlineWidth, borderColor: P.border, backgroundColor: P.card }}>
        <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 12 }}>
          {notice.nickname} {notice.kind === 'member_joined' ? 'sohbete katıldı' : 'sohbetten ayrıldı'}
        </Text>
      </View>)}
      {selectedRoomId === SHARED_ROOM_ID && online.data?.typingUser ? <View testID="community-first-typist"
        accessibilityRole="text" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: P.border, backgroundColor: P.card }}>
        <Feather name="edit-3" size={13} color={S.foilDeep} />
        <Text style={{ color: S.foilDeep, fontFamily: F.semi, fontSize: 12 }}>{online.data.typingUser.nickname} yazıyor</Text>
      </View> : null}
      {attachOpen ? <View style={[styles.attachMenu, { backgroundColor: P.card, borderColor: P.border }]}>
        <Pressable testID="community-photo-pick" disabled={kickedFromCurrentRoom} onPress={() => void pickPhoto()} style={styles.attachOption}><Feather name="image" size={20} color={S.foilDeep} /><View><Text style={[styles.attachOptionTitle, { color: P.text }]}>Fotoğraf paylaş</Text><Text style={[styles.attachOptionHint, { color: P.muted }]}>Galerinden seç</Text></View></Pressable>
        <Pressable testID="community-voice-start" disabled={kickedFromCurrentRoom} onPress={() => void startRecording()} style={styles.attachOption}><Feather name="mic" size={20} color={S.foilDeep} /><View><Text style={[styles.attachOptionTitle, { color: P.text }]}>Ses kaydı</Text><Text style={[styles.attachOptionHint, { color: P.muted }]}>En fazla 60 saniye</Text></View></Pressable>
        {!writerOnly ? <Pressable testID="community-book-pick" disabled={kickedFromCurrentRoom} onPress={() => { setAttachOpen(false); setBookPickerOpen(true); }} style={[styles.attachOption, { borderBottomWidth: 0 }]}><Feather name="book-open" size={20} color={S.foilDeep} /><View><Text style={[styles.attachOptionTitle, { color: P.text }]}>Kitap paylaş</Text><Text style={[styles.attachOptionHint, { color: P.muted }]}>Yayındaki kitabını gönder</Text></View></Pressable> : null}
      </View> : null}
      {pendingGif ? <View style={[styles.attachPreview, { backgroundColor: P.card, borderColor: P.border }]}><GifMessage gif={pendingGif} compact /><Text style={{ flex: 1, color: P.muted, fontFamily: F.body }}>GIF hazır</Text><Pressable onPress={() => setPendingGif(null)}><Feather name="x" size={18} color={P.muted} /></Pressable></View> : null}
      {gifPanel ? <GifPicker includeLibrary onPick={chooseGif} onClose={() => setGifPanel(false)} /> : null}
      {clipError ? <View style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="alert-circle" size={15} color={P.danger} />
        <Text style={[styles.infoText, { color: P.danger }]}>{clipError}</Text>
        {micPermissionAction === 'request' ? <Pressable testID="community-mic-retry" accessibilityRole="button" accessibilityLabel="Mikrofon iznini yeniden iste" onPress={() => void startRecording()} style={[styles.clipErrorAction, { borderColor: P.border }]}><Text style={[styles.clipErrorActionText, { color: S.foilDeep }]}>Tekrar dene</Text></Pressable> : null}
        {micPermissionAction === 'settings' && Platform.OS !== 'web' ? <Pressable testID="community-mic-settings" accessibilityRole="button" accessibilityLabel="Mikrofon izni için telefon ayarlarını aç" onPress={() => Linking.openSettings().catch(() => setClipError('Ayarlar açılamadı. Telefon ayarlarından uygulamanın mikrofon iznini aç.'))} style={[styles.clipErrorAction, { borderColor: P.border }]}><Text style={[styles.clipErrorActionText, { color: S.foilDeep }]}>Ayarlar</Text></Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Uyarıyı kapat" onPress={() => { setClipError(null); setMicPermissionAction(null); }} style={styles.clipErrorDismiss}><Feather name="x" size={16} color={P.muted} /></Pressable>
      </View> : null}
      {(recording || clipUri) ? <View style={[styles.recordPanel, { backgroundColor: P.card, borderColor: P.border }]}>
        <View style={[styles.recordDot, recording && styles.recordDotLive]} /><Text style={[styles.recordTitle, { color: P.text }]}>{recording ? 'Ses kaydı sürüyor' : 'Kayıt önizlemesi'}</Text><Text style={[styles.recordTimer, { color: P.muted }]}>{clock(recording ? recordSeconds : Math.floor(clipMs / 1000))}</Text>
        {clipUri ? <><Pressable accessibilityLabel={previewStatus.playing ? 'Önizlemeyi duraklat' : 'Kaydı dinle'} onPress={() => { previewStatus.playing ? previewPlayer.pause() : previewPlayer.play(); }} style={styles.smallAction}><Feather name={previewStatus.playing ? 'pause' : 'play'} size={17} color={P.text} /></Pressable><Pressable accessibilityLabel="Kaydı sil ve yeniden kaydet" onPress={discardClip} style={styles.smallAction}><Feather name="trash-2" size={17} color={P.danger} /></Pressable><Pressable accessibilityRole="button" disabled={clipMs < MIN_COMMUNITY_VOICE_MS || clipMs > MAX_COMMUNITY_VOICE_MS || busy || kickedFromCurrentRoom} onPress={() => void sendClip()} style={[styles.sendVoice, { backgroundColor: S.bubbleMine, opacity: clipMs >= MIN_COMMUNITY_VOICE_MS && clipMs <= MAX_COMMUNITY_VOICE_MS && !busy && !kickedFromCurrentRoom ? 1 : .42 }]}><Feather name="send" size={16} color={S.bubbleMineText} /></Pressable></> :
          <Pressable accessibilityLabel="Kaydı durdur ve önizle" onPress={() => void stopRecording()} style={styles.smallAction}><Feather name="square" size={15} color={P.text} /></Pressable>}
        {recording && recordSeconds < 1 ? <Text style={[styles.minimumNote, { color: P.muted }]}>Göndermek için en az 1 saniye</Text> : null}
      </View> : null}
      {!writerOnly && replyTarget ? <View testID="community-reply-preview" style={[styles.replyComposerPreview, { backgroundColor: P.card, borderTopColor: P.border }]}>
        <View style={[styles.replyComposerAccent, { backgroundColor: S.foilDeep }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.replyComposerTitle, { color: P.text }]}>{replyTarget.sender.nickname} kişisine yanıt</Text>
          <Text numberOfLines={1} style={[styles.replyComposerBody, { color: P.muted }]}>{replyTarget.body || (replyTarget.type === 'photo' ? 'Fotoğraf' : replyTarget.type === 'voice' ? 'Sesli mesaj' : replyTarget.type === 'gif' ? 'GIF' : 'Paylaşım')}</Text>
        </View>
        <Pressable testID="community-reply-cancel" accessibilityRole="button" accessibilityLabel="Yanıtı iptal et" onPress={() => setReplyTarget(null)} hitSlop={8}><Feather name="x" size={18} color={P.muted} /></Pressable>
      </View> : null}
      {kickedFromCurrentRoom ? <View testID="community-kicked-banner" style={[styles.infoBanner, { backgroundColor: P.card, borderColor: P.border }]}>
        <Feather name="user-minus" size={15} color={P.danger} />
        <Text style={[styles.infoText, { color: P.text }]}>Bu odadan çıkarıldın. Hemen yeniden katılabilirsin.</Text>
        <Pressable accessibilityRole="button" onPress={() => router.back()}><Text style={{ color: S.foilDeep, fontFamily: F.semi }}>Çık</Text></Pressable>
      </View> : null}
      {archivedRoom ? <View testID="community-room-archived-composer" style={[styles.archivedComposer, { backgroundColor: P.card, borderTopColor: P.border, paddingBottom: Platform.OS === 'web' ? 34 : Math.max(10, insets.bottom) }]}>
        <Text style={[styles.infoText, { color: P.text, flex: 1 }]}>Bu oda arşivlendi</Text>
        <Pressable accessibilityRole="button" onPress={() => { setArchivedRoomId(null); setSelectedRoomId(SHARED_ROOM_ID); setPanelError(null); }}
          style={[styles.roomDecisionButton, { backgroundColor: S.bubbleMine, borderColor: S.bubbleMine }]}>
          <Text style={{ color: S.bubbleMineText, fontFamily: F.semi, fontSize: 11 }}>Ana sohbete geç</Text>
        </Pressable>
      </View> : !selectedRoomAvailable ? <View testID="community-no-active-room-composer" style={[styles.archivedComposer, { backgroundColor: P.background, borderTopColor: P.border, paddingBottom: Platform.OS === 'web' ? 34 : Math.max(10, insets.bottom) }]}>
        <Text style={[styles.infoText, { color: P.muted }]}>Mesaj göndermek için açık bir oda yok.</Text>
      </View> : <View style={[styles.composer, { backgroundColor: P.background, borderTopColor: P.border, paddingBottom: Platform.OS === 'web' ? 34 : Math.max(10, insets.bottom) }]}>
        <Pressable testID="community-attach-menu" accessibilityRole="button" accessibilityLabel={attachOpen ? 'Paylaşım seçeneklerini kapat' : 'Paylaşım seçeneklerini aç'} onPress={() => setAttachOpen((v) => !v)} disabled={muted || busy || kickedFromCurrentRoom} style={[styles.plusButton, { backgroundColor: S.bubbleMine, transform: [{ rotate: attachOpen ? '45deg' : '0deg' }] }]}><Feather name="plus" size={23} color={S.bubbleMineText} /></Pressable>
        <View style={[styles.inputFrame, { backgroundColor: P.card, borderColor: P.border }]}>
          <TextInput testID="community-input" value={draft} onChangeText={(value) => { setDraft(value); updateTypingIndicator(value); if (!value) setComposerInputHeight(MIN_COMPOSER_HEIGHT); }} onContentSizeChange={({ nativeEvent }) => setComposerInputHeight(Math.max(MIN_COMPOSER_HEIGHT, Math.min(composerMaxHeight, Math.ceil(nativeEvent.contentSize.height))))} scrollEnabled={visibleComposerInputHeight >= composerMaxHeight} textAlignVertical="top" editable={!muted && !busy && !kickedFromCurrentRoom} placeholder={kickedFromCurrentRoom ? 'Bu odadan çıkarıldın' : muted ? 'Sessiz durumdasın' : 'Mesajını yaz...'} placeholderTextColor={P.muted} multiline maxLength={4000} style={[styles.input, { color: P.text, height: visibleComposerInputHeight }]} accessibilityLabel="Topluluk mesajı" />
          <Pressable testID="community-gif-open" accessibilityRole="button" accessibilityLabel="GIF seç" disabled={muted || busy || kickedFromCurrentRoom} onPress={() => setGifPanel((v) => !v)} style={styles.gifShortcut}><Text style={[styles.gifTag, { borderColor: S.foilDeep, color: S.foilDeep, opacity: muted || busy || kickedFromCurrentRoom ? .45 : 1 }]}>GIF</Text></Pressable>
        </View>
        <Pressable testID="community-send" accessibilityRole="button" accessibilityLabel="Mesaj gönder" disabled={(!draft.trim() && !pendingGif) || busy || muted || kickedFromCurrentRoom} onPress={() => void send(draft, pendingGif)} style={[styles.sendButton, { backgroundColor: S.bubbleMine, opacity: (!draft.trim() && !pendingGif) || busy || muted || kickedFromCurrentRoom ? .45 : 1 }]}>{busy ? <ActivityIndicator size="small" color={S.bubbleMineText} /> : <Feather name="send" size={19} color={S.bubbleMineText} />}</Pressable>
      </View>}
      {botQuota.data && !guestMode && <Text testID="community-bot-quota" accessibilityLiveRegion="polite"
        style={{ color: P.muted, fontFamily: F.body, fontSize: 11, textAlign: 'center', paddingHorizontal: 16, paddingBottom: 4 }}>
        Afilli Bot bugün: {botQuota.data.remainingWords} / {botQuota.data.dailyLimit} kelime kaldı · Yenilenme {new Date(botQuota.data.resetAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}
      </Text>}
      {sendError && (retryPayload || clipUri) ? <Pressable testID="community-retry-send" accessibilityRole="button" onPress={() => {
        setSendError(null);
        if (retryPayload) void send(retryPayload.body, retryPayload.gif, retryPayload.uploadId, false, retryPayload.clientId, retryPayload.bookId, retryPayload.replyToId, retryPayload.roomId).then((sent) => { if (sent && clipUri) discardClip(); });
        else if (clipUri) void sendClip();
        else void pickPhoto();
      }} style={[styles.retryStrip, { backgroundColor: P.card }]}><Text style={{ color: P.danger, fontFamily: F.semi }}>{sendError} · Tekrar gönder</Text></Pressable> : null}
      {sendError && !retryPayload && !clipUri ? <View testID="community-send-error" accessibilityRole="alert"
        style={[styles.retryStrip, { backgroundColor: P.card }]}><Text style={{ color: P.danger, fontFamily: F.semi }}>{sendError}</Text></View> : null}

      <Modal visible={!!activeMessage} transparent animationType="slide" onRequestClose={() => setActiveMessage(null)}>
        <Pressable style={styles.scrim} onPress={() => setActiveMessage(null)}><View style={[styles.sheet, { backgroundColor: P.background }]} onStartShouldSetResponder={() => true}>
          <View style={[styles.sheetHandle, { backgroundColor: P.border }]} />
          <View style={styles.sheetHeading}>
            <View><Text style={[styles.sheetTitle, { color: P.text }]}>{activeMessage?.sender.nickname}</Text><Text style={[styles.sheetSubtitle, { color: P.muted }]}>Mesaj seçenekleri</Text></View>
            <Pressable accessibilityRole="button" accessibilityLabel="Mesaj seçeneklerini kapat" onPress={() => setActiveMessage(null)} style={styles.iconButton}><Feather name="x" size={21} color={P.text} /></Pressable>
          </View>
          {activeMessage ? <>
            <Pressable testID="community-message-like" accessibilityRole="button" disabled={muted || setMessageLike.isPending} onPress={() => void changeLike(activeMessage, !activeMessage.likedByMe)} style={styles.messageAction}>
              <Feather name="heart" size={18} color={activeMessage.likedByMe ? P.danger : S.foilDeep} />
              <Text style={[styles.messageActionText, { color: P.text }]}>{activeMessage.likedByMe ? 'Beğeniyi kaldır' : 'Beğen'}{activeMessage.likeCount ? ` · ${activeMessage.likeCount}` : ''}</Text>
            </Pressable>
            <Text style={[styles.sectionLabel, { color: P.muted, marginTop: 8 }]}>TEPKİ EKLE</Text>
            <View style={styles.reactionChoices}>
              {CHAT_REACTIONS.map(emoji => {
                const selected = activeMessage.reactions.some(reaction => reaction.emoji === emoji && reaction.selected);
                return <Pressable key={emoji} testID={`community-message-react-${emoji}`} accessibilityRole="button" accessibilityLabel={`${emoji} tepkisi`} accessibilityState={{ selected }}
                  disabled={muted || setMessageReaction.isPending} onPress={() => void changeReaction(activeMessage, selected ? null : emoji)}
                  style={[styles.reactionChoice, { borderColor: selected ? S.foilDeep : P.border, backgroundColor: selected ? P.card : 'transparent' }]}><Text style={styles.reactionEmoji}>{emoji}</Text></Pressable>;
              })}
            </View>
            <Pressable testID="community-message-reply" accessibilityRole="button" disabled={muted} onPress={() => beginReply(activeMessage)} style={styles.messageAction}>
              <Feather name="corner-up-left" size={18} color={S.foilDeep} /><Text style={[styles.messageActionText, { color: P.text }]}>Yanıt yaz{activeMessage.replyCount ? ` · ${activeMessage.replyCount}` : ''}</Text>
            </Pressable>
            {activeMessage.sender.id === owner && activeMessage.type !== 'system' && !activeMessage.deletedAt ? <Pressable testID="community-message-edit" accessibilityRole="button" onPress={() => beginMessageEdit(activeMessage)} style={styles.messageAction}>
              <Feather name="edit-3" size={18} color={S.foilDeep} /><Text style={[styles.messageActionText, { color: P.text }]}>Mesajı düzenle</Text>
            </Pressable> : null}
            {isAdmin ? <Pressable testID="community-message-delete" accessibilityRole="button" onPress={() => { const id = activeMessage.id; setActiveMessage(null); showDelete(id); }} style={styles.messageAction}>
              <Feather name="trash-2" size={18} color={P.danger} /><Text style={[styles.messageActionText, { color: P.danger }]}>Mesajı sil</Text>
            </Pressable> : null}
          </> : null}
        </View></Pressable>
      </Modal>
      <Modal visible={!!editingMessage} transparent animationType="slide" onRequestClose={() => setEditingMessage(null)}>
        <Pressable style={styles.scrim} onPress={() => setEditingMessage(null)}><View style={[styles.sheet, { backgroundColor: P.background }]} onStartShouldSetResponder={() => true}>
          <View style={[styles.sheetHandle, { backgroundColor: P.border }]} />
          <View style={styles.sheetHeading}>
            <View><Text style={[styles.sheetTitle, { color: P.text }]}>Mesajı düzenle</Text><Text style={[styles.sheetSubtitle, { color: P.muted }]}>Kendi mesajının metnini değiştir; paylaşım ve medya korunur.</Text></View>
            <Pressable accessibilityRole="button" accessibilityLabel="Düzenlemeyi kapat" onPress={() => setEditingMessage(null)} style={styles.iconButton}><Feather name="x" size={21} color={P.text} /></Pressable>
          </View>
          <TextInput testID="community-message-edit-input" value={editMessageDraft} onChangeText={setEditMessageDraft}
            multiline maxLength={4000} textAlignVertical="top" placeholder="Mesajını düzenle"
            placeholderTextColor={P.muted} style={[styles.messageEditInput, { color: P.text, backgroundColor: P.card, borderColor: P.border }]} />
          <View style={styles.messageEditActions}>
            <Pressable accessibilityRole="button" onPress={() => setEditingMessage(null)} style={[styles.roomDecisionButton, { borderColor: P.border }]}>
              <Text style={{ color: P.text, fontFamily: F.semi }}>Vazgeç</Text>
            </Pressable>
            <Pressable testID="community-message-edit-save" accessibilityRole="button"
              disabled={editMessage.isPending || (!editMessageDraft.trim() && editingMessage?.type === 'text')}
              onPress={() => void saveMessageEdit()}
              style={[styles.roomDecisionButton, { borderColor: S.foilDeep, backgroundColor: S.bubbleMine,
                opacity: editMessage.isPending || (!editMessageDraft.trim() && editingMessage?.type === 'text') ? .55 : 1 }]}>
              {editMessage.isPending ? <ActivityIndicator size="small" color={S.bubbleMineText} /> :
                <Text style={{ color: S.bubbleMineText, fontFamily: F.semi }}>Kaydet</Text>}
            </Pressable>
          </View>
        </View></Pressable>
      </Modal>
      <Modal visible={peopleOpen} transparent animationType="fade" statusBarTranslucent onRequestClose={() => setPeopleOpen(false)}>
        <View style={styles.onlineOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPeopleOpen(false)} />
          <View style={[styles.onlineDropdown, { top: topSafeHeight + 54, backgroundColor: P.background, borderColor: P.border }]} onStartShouldSetResponder={() => true}>
            <View style={styles.sheetHeading}><View><Text style={[styles.sheetTitle, { color: P.text }]}>Şu an burada</Text><Text style={[styles.sheetSubtitle, { color: P.muted }]}>{online.data?.count ?? 0} okur çevrimiçi</Text></View><Pressable onPress={() => setPeopleOpen(false)} style={styles.iconButton}><Feather name="x" size={21} color={P.text} /></Pressable></View>
            {<Pressable testID="community-room-inbox" accessibilityRole="button" onPress={() => { setPeopleOpen(false); setRoomToolsTarget(undefined); setRoomToolsOpen(true); }}
              style={[styles.personRow, { borderBottomColor: P.border }]}><View style={[styles.personAction, { borderColor: P.border }]}><Feather name="mail" size={16} color={S.foilDeep} /></View><View style={{ flex: 1 }}><Text style={[styles.personName, { color: P.text }]}>Bu odaya özel mesajlarım</Text><Text style={[styles.personSub, { color: P.muted }]}>Oda katılımcıları, yazışmalar ve yetkiler</Text></View><Feather name="chevron-right" size={17} color={P.muted} /></Pressable>}
            {guestMode ? <Pressable testID="writer-chat-guest-inbox" accessibilityRole="button"
              onPress={() => { setPeopleOpen(false); setGuestConversationId(null); setGuestMessagesOpen(true); }} style={{ padding: 14 }}>
              <Text style={{ color: P.text, fontFamily: F.body }}>Eski genel özel mesaj geçmişim</Text>
            </Pressable> : null}
            {online.isLoading ? <ActivityIndicator color={S.foilDeep} /> : <FlatList
              data={online.data?.items ?? []}
              keyExtractor={(item) => item.id}
              ListEmptyComponent={<Text style={{ color: P.muted, paddingVertical: 24, textAlign: 'center' }}>Şimdilik kimse görünmüyor.</Text>}
              renderItem={({ item }) => {
                const isGuest = item.isGuest;
                const itemNameColor = readableForeground(item.staff?.color ?? item.staffStyle?.nameColor ?? item.usernameColor
                  ?? (item.isRoomOperator ? S.foilDeep : P.text), P.card, P.text);
                const canOpenProfile = true;
                const canKickTarget = !item.isBot && item.id !== owner && (isAdmin
                  ? canManageChatAccount(auth.role, item.staff?.role)
                  : !!state.data?.isRoomOperator && item.canKickByRoomOperator);
                return (
                  <View style={[styles.personRow, { borderBottomColor: P.border }]}>
                    <InitialAvatar name={item.nickname} uri={item.avatar}
                      onPress={canOpenProfile ? () => { setPeopleOpen(false); openProfile(item.id); } : undefined} />
                    {canOpenProfile ? <Pressable onPress={() => { setPeopleOpen(false); openProfile(item.id); }} style={{ flex: 1 }}>
                      <StyledNickname style={[styles.personName, { color: itemNameColor }]} nicknameColorOverride={itemNameColor} staff={item.staff}
                        usernameColor={item.usernameColor}>{item.nickname}</StyledNickname>
                      <Text style={[styles.personSub, { color: P.muted }]}>{item.isRoomOperator ? 'Oda operatörü' : 'Profilini gör'}</Text>
                    </Pressable> : <View style={{ flex: 1 }}>
                      <StyledNickname style={[styles.personName, { color: itemNameColor }]} nicknameColorOverride={itemNameColor} staff={item.staff}
                        usernameColor={item.usernameColor}>{item.nickname}</StyledNickname>
                      <Text style={[styles.personSub, { color: P.muted }]}>Afilli misafiri</Text>
                    </View>}
                    {!item.isBot && item.id !== owner ? <Pressable accessibilityLabel={`${item.nickname} kişisine bu odada özel mesaj gönder`}
                      onPress={() => void startPrivateMessage(item.id)} style={[styles.personAction, { borderColor: P.border }]}>
                      <Feather name="mail" size={16} color={S.foilDeep} />
                    </Pressable> : null}
                    {!item.isBot && item.canKickByRoomOperator && state.data?.isRoomOperator && item.id !== owner ? <Pressable accessibilityLabel={`${item.nickname} kişisini yalnızca bu odada sessize al`}
                      onPress={() => { setPeopleOpen(false); setModerateScope('room'); setModerate({ id: item.id, nickname: item.nickname, isGuest }); }}
                      style={styles.personAction}><Feather name="volume-x" size={17} color={P.danger} /></Pressable> : null}
                    {!item.isBot && isAdmin && item.id !== owner && (isGuest || canManageChatAccount(auth.role, item.staff?.role)) ? <Pressable accessibilityLabel={`${item.nickname} sohbet kısıtlamalarını yönet`}
                      onPress={() => { setPeopleOpen(false); openProfile(item.id); }}
                      style={styles.personAction}><Feather name="shield" size={17} color={P.danger} /></Pressable> : null}
                    {!item.isBot && !isGuest && isAdmin && item.id !== owner && canManageChatAccount(auth.role, item.staff?.role) ? <Pressable
                      testID={`community-message-style-permission-${item.id}`} accessibilityRole="button"
                      accessibilityLabel={`${item.canCustomizeStaffStyle ? 'Mesaj görünümü iznini kaldır' : 'Mesaj görünümü izni ver'}: ${item.nickname}`}
                      disabled={setMessageStylePermission.isPending}
                      onPress={() => void toggleMessageStylePermission(item)}
                      style={[styles.personAction, { opacity: setMessageStylePermission.isPending ? .45 : 1 }]}><Feather name="sliders" size={17} color={S.foilDeep} /></Pressable> : null}
                    {canKickTarget ? <Pressable accessibilityLabel={`${item.nickname} kişisini bu odadan çıkar`}
                      onPress={() => { setPeopleOpen(false); setKickError(null); setKickTarget({ id: item.id, nickname: item.nickname, roomId: selectedRoomId }); }}
                      style={styles.personAction}><Feather name="user-minus" size={17} color={P.danger} /></Pressable> : null}
                  </View>
                );
              }} />}
          </View>
        </View>
      </Modal>
      {guestMode && owner ? <WriterGuestMessages visible={guestMessagesOpen} owner={owner}
        initialConversationId={guestConversationId} onClose={() => { setGuestMessagesOpen(false); setGuestConversationId(null); }} /> : null}
      <Modal visible={adminPanel} transparent animationType="slide" onRequestClose={() => setAdminPanel(false)}>
        <Pressable style={styles.scrim} onPress={() => setAdminPanel(false)}><View style={[styles.sheet, { backgroundColor: P.background, paddingBottom: Math.max(Platform.OS === 'web' ? 34 : 12, insets.bottom + 14) }]} onStartShouldSetResponder={() => true}>
          <View style={[styles.sheetHandle, { backgroundColor: P.border }]} /><View style={styles.sheetHeading}><View style={{ flex: 1, minWidth: 0 }}><Text style={[styles.sheetTitle, { color: P.text }]}>{isAdmin ? 'Oda yönetimi' : 'Sohbet ayarları'}</Text><Text style={[styles.sheetSubtitle, { color: P.muted }]}>{isAdmin ? 'Yönetici araçları' : state.data?.isRoomOperator ? 'Kendi odan' : 'Kişisel görünüm'}</Text></View><Pressable testID="community-settings-close" accessibilityRole="button" accessibilityLabel="Sohbet ayarlarını kapat" hitSlop={4} onPress={() => setAdminPanel(false)} style={[styles.sheetCloseButton, { backgroundColor: P.card, borderColor: P.border }]}><Feather name="x" size={21} color={P.text} /></Pressable></View>
          <Pressable accessibilityRole="button" onPress={() => { setAdminPanel(false); setRoomToolsTarget(undefined); setRoomToolsOpen(true); }} style={{ padding: 14 }}>
            <Text style={{ color: P.text, fontFamily: F.semi }}>Katılımcılar, odaya özel mesajlar ve oda yetkileri</Text>
          </Pressable>
          <ScrollView showsVerticalScrollIndicator={false} style={styles.adminPanelScroll}>
          <Text style={[styles.sectionLabel, { color: P.muted }]}>KİŞİSEL ARKA PLAN RENGİ</Text>
          <Text style={[styles.personSub, { color: P.muted, marginBottom: 8 }]}>Bu renk tüm odalarda yalnızca hesabında görünür.</Text>
          <View style={styles.roomColorGrid}>
            {ROOM_COLOR_OPTIONS.map(option => <Pressable key={option.key} testID={`community-personal-color-${option.key}`}
              accessibilityRole="radio" accessibilityState={{ selected: selectedRoomColor === option.key, disabled: updatePreferences.isPending }}
              accessibilityLabel={`${option.label} oda rengi`} disabled={updatePreferences.isPending}
              onPress={() => { setRoomColorDraft(option.key); setRoomColorSaved(false); setRoomColorError(null); }}
              style={styles.roomColorChoice}>
              <View style={[styles.roomColorSwatch, { backgroundColor: option.color, borderColor: selectedRoomColor === option.key ? S.foilDeep : P.border }]}>
                {selectedRoomColor === option.key ? <Feather name="check" size={17} color={P.text} /> : null}
              </View>
              <Text style={[styles.roomColorLabel, { color: P.text }]}>{option.label}</Text>
            </Pressable>)}
          </View>
          {preferences.isError && !preferences.data ? <Pressable accessibilityRole="button" onPress={() => void preferences.refetch()}><Text style={{ color: P.danger, fontFamily: F.body, paddingVertical: 8 }}>Kişisel renk tercihi yüklenemedi · tekrar yükle</Text></Pressable> : null}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable testID="community-personal-color-reset" accessibilityRole="button"
              accessibilityState={{ busy: updatePreferences.isPending, disabled: updatePreferences.isPending || preferences.isLoading }}
              disabled={updatePreferences.isPending || preferences.isLoading}
              onPress={() => void resetPersonalRoomColor()}
              style={[styles.secondaryAction, { borderColor: P.border, opacity: updatePreferences.isPending || preferences.isLoading ? .55 : 1 }]}>
              <Text style={[styles.secondaryActionText, { color: P.text }]}>Ortak varsayılana dön</Text>
            </Pressable>
            <Pressable testID="community-personal-color-save" accessibilityRole="button"
              accessibilityState={{ busy: updatePreferences.isPending, disabled: !roomColorDraft || updatePreferences.isPending || preferences.isLoading }}
              disabled={!roomColorDraft || updatePreferences.isPending || preferences.isLoading}
              onPress={() => void savePersonalRoomColor()}
              style={[styles.primaryAction, { flex: 1, backgroundColor: S.bubbleMine, opacity: !roomColorDraft || updatePreferences.isPending || preferences.isLoading ? .55 : 1 }]}>
              <Text style={[styles.primaryActionText, { color: S.bubbleMineText }]}>{updatePreferences.isPending ? 'Kaydediliyor…' : 'Kişisel rengi kaydet'}</Text>
            </Pressable>
          </View>
          {roomColorSaved ? <Text accessibilityLiveRegion="polite" style={{ color: S.foilDeep, fontFamily: F.semi, paddingTop: 8 }}>Kişisel renk kaydedildi.</Text> : null}
          {roomColorError ? <Pressable onPress={() => setRoomColorError(null)}><Text style={{ color: P.danger, fontFamily: F.body, paddingVertical: 8 }}>{roomColorError}</Text></Pressable> : null}
          {selectedRoomId === SHARED_ROOM_ID ? <>
            <Text style={[styles.sectionLabel, { color: P.muted, marginTop: 20 }]}>SOHBET KİŞİSELLEŞTİRMESİ</Text>
            <Text style={[styles.personSub, { color: P.muted, marginBottom: 8 }]}>Mesaj balonu, yazı tipi ve diğer tercihler üyeliğine göre açılır; seçimin sunucuya kaydedilir.</Text>
            {chatMembership.isLoading && !chatMembership.data ? <View style={styles.loadingLine}><ActivityIndicator size="small" color={S.foilDeep} /><Text style={[styles.personSub, { color: P.muted, marginTop: 6 }]}>Kişiselleştirme seçenekleri yükleniyor…</Text></View> : null}
            {chatMembership.isError && !chatMembership.data ? <Pressable testID="community-chat-personalization-retry" accessibilityRole="button" onPress={() => void chatMembership.refetch()}>
              <Text style={{ color: P.danger, fontFamily: F.body, paddingVertical: 8 }}>Kişiselleştirme yüklenemedi · tekrar dene</Text>
            </Pressable> : null}
            {chatMembership.data ? <>
              {!chatMembership.data.preferences.canCustomize ? <Text testID="community-chat-personalization-membership-gate" style={[styles.personSub, { color: P.muted, marginBottom: 8 }]}>Bu ayarlar VIP veya Premium sohbet üyeliğiyle açılır.</Text> : null}
              <View testID="community-chat-personalization-options" style={styles.membershipPreferenceList}>
                {CHAT_MEMBERSHIP_APPEARANCE_OPTIONS.map(option => {
                  const featureAllowed = canUseChatMembershipFeature(option.featureKey);
                  return <View key={option.key} style={[styles.membershipOptionCard, { backgroundColor: P.card, borderColor: P.border }]}>
                    <Text style={[styles.personName, { color: P.text, marginBottom: 9 }]}>{option.label}</Text>
                    <View style={styles.membershipOptionGrid}>
                      {option.values.map(([value, label]) => {
                        const requiresPremiumPalette = CHAT_MEMBERSHIP_PALETTE_VALUES[option.key]?.includes(value) ?? false;
                        const selected = chatMembership.data?.preferences[option.key] === value;
                        const disabled = !featureAllowed || requiresPremiumPalette && !canUseMembershipPalette
                          || updateChatMembershipAppearance.isPending;
                        return <Pressable key={value}
                          testID={`community-chat-personalization-${option.key}-${value}`}
                          accessibilityRole="radio"
                          accessibilityLabel={`${option.label}: ${label}${requiresPremiumPalette ? ' · Premium renk paleti' : ''}`}
                          accessibilityState={{ selected, disabled, busy: updateChatMembershipAppearance.isPending }}
                          disabled={disabled}
                          onPress={() => void saveChatMembershipAppearance(
                            option.key, value as CommunityChatMembershipPreferencesInput[typeof option.key],
                          )}
                          style={[styles.membershipOptionChoice, { backgroundColor: selected ? S.bubbleMine : P.background,
                            borderColor: selected ? S.foilDeep : P.border, opacity: disabled ? .55 : 1 }]}>
                          <Text style={[styles.membershipOptionText, { color: selected ? S.bubbleMineText : P.text }]}>{label}</Text>
                        </Pressable>;
                      })}
                    </View>
                  </View>;
                })}
              </View>
              {membershipAppearanceNotice ? <Text testID="community-chat-personalization-status" accessibilityLiveRegion="polite"
                style={{ color: membershipAppearanceNotice.includes('kaydedildi') ? S.foilDeep : P.danger, fontFamily: F.semi, paddingTop: 8 }}>
                {membershipAppearanceNotice}
              </Text> : null}
            </> : null}
          </> : null}
          <Text style={[styles.sectionLabel, { color: P.muted, marginTop: 20 }]}>MESAJ GÖRÜNÜMÜ</Text>
          <Text style={[styles.personSub, { color: P.muted, marginBottom: 8 }]}>
            Yalnızca yönetici izni verilen hesaplar seçebilir. Seçimler tüm cihazlarında saklanır.
          </Text>
          <View testID="community-staff-style-preview" style={[styles.staffStylePreview, { backgroundColor: previewBubbleColor }]}>
            <Text style={{ color: previewNameColor, fontFamily: F.semi, fontSize: 13 }}>@Örnek Kullanıcı</Text>
            <Text style={{ color: previewTextColor, fontFamily: F.body, fontSize: 13 }}>Metin ve balon rengi burada görünür.</Text>
          </View>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 10 }]}>Mesaj balonu</Text>
          <View style={styles.roomColorGrid}>
            {STAFF_BUBBLE_OPTIONS.map(option => <Pressable key={option.key} testID={`community-staff-bubble-${option.key}`}
              accessibilityRole="radio" accessibilityState={{ selected: selectedStaffBubble === option.key,
                disabled: !preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending }}
              accessibilityLabel={`${option.label} mesaj balonu`} disabled={!preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending}
              onPress={() => {
                const compatible = STAFF_TEXT_OPTIONS.filter(text => contrastRatio(text.color, option.color) >= 4.5);
                const currentText = staffStyleDirty ? staffTextDraft : savedStaffText;
                const currentName = staffStyleDirty ? staffNameDraft : (savedStaffName ?? savedStaffText);
                setStaffBubbleDraft(option.key);
                if (!currentText || !compatible.some(text => text.key === currentText)) setStaffTextDraft(compatible[0]?.key ?? null);
                if (!currentName || !compatible.some(text => text.key === currentName)) setStaffNameDraft(compatible[0]?.key ?? null);
                setStaffStyleDirty(true); setStaffStyleSaved(false); setStaffStyleError(null);
              }} style={styles.roomColorChoice}>
              <View style={[styles.roomColorSwatch, { backgroundColor: option.color,
                borderColor: selectedStaffBubble === option.key ? S.foilDeep : P.border }]}>
                {selectedStaffBubble === option.key ? <Feather name="check" size={17} color={option.key === 'black' || option.key === 'dark_purple' || option.key === 'purple' || option.key === 'burgundy' ? '#FFFFFF' : '#16151A'} /> : null}
              </View>
              <Text style={[styles.roomColorLabel, { color: P.text }]}>{option.label}</Text>
            </Pressable>)}
          </View>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 8 }]}>Mesaj yazısı · yalnızca okunaklı renk eşleşmeleri</Text>
          <View style={styles.roomColorGrid}>
            {accessibleTextOptions.map(option => <Pressable key={option.key} testID={`community-staff-text-${option.key}`}
              accessibilityRole="radio" accessibilityState={{ selected: selectedStaffText === option.key,
                disabled: !preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending }}
              accessibilityLabel={`${option.label} mesaj yazısı`} disabled={!preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending}
              onPress={() => {
                const bubble = selectedStaffBubble ?? 'dark_purple';
                setStaffBubbleDraft(bubble); setStaffTextDraft(option.key);
                const currentNameColor = STAFF_TEXT_OPTIONS.find(name => name.key === selectedStaffName)?.color;
                const bubbleColor = STAFF_BUBBLE_OPTIONS.find(item => item.key === bubble)?.color;
                if (bubbleColor && currentNameColor && contrastRatio(currentNameColor, bubbleColor) < 4.5) setStaffNameDraft(option.key);
                setStaffStyleDirty(true); setStaffStyleSaved(false); setStaffStyleError(null);
              }} style={styles.roomColorChoice}>
              <View style={[styles.roomColorSwatch, { backgroundColor: option.color,
                borderColor: selectedStaffText === option.key ? S.foilDeep : P.border }]}>
                {selectedStaffText === option.key ? <Feather name="check" size={17} color={option.key === 'white' || option.key === 'ice_blue' || option.key === 'lilac' || option.key === 'gold' ? '#16151A' : '#FFFFFF'} /> : null}
              </View>
              <Text style={[styles.roomColorLabel, { color: P.text }]}>{option.label}</Text>
            </Pressable>)}
          </View>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 8 }]}>Ad rengi · okunaklı renk eşleşmeleri</Text>
          <View style={styles.roomColorGrid}>
            {accessibleTextOptions.map(option => <Pressable key={option.key} testID={`community-staff-name-${option.key}`}
              accessibilityRole="radio" accessibilityState={{ selected: selectedStaffName === option.key,
                disabled: !preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending }}
              accessibilityLabel={`${option.label} ad rengi`} disabled={!preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending}
              onPress={() => {
                const bubble = selectedStaffBubble ?? 'dark_purple';
                setStaffBubbleDraft(bubble); setStaffNameDraft(option.key);
                setStaffStyleDirty(true); setStaffStyleSaved(false); setStaffStyleError(null);
              }} style={styles.roomColorChoice}>
              <View style={[styles.roomColorSwatch, { backgroundColor: option.color,
                borderColor: selectedStaffName === option.key ? S.foilDeep : P.border }]}>
                {selectedStaffName === option.key ? <Feather name="check" size={17} color={option.key === 'white' || option.key === 'ice_blue' || option.key === 'lilac' || option.key === 'gold' ? '#16151A' : '#FFFFFF'} /> : null}
              </View>
              <Text style={[styles.roomColorLabel, { color: P.text }]}>{option.label}</Text>
            </Pressable>)}
          </View>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
            <Pressable testID="community-staff-style-reset" accessibilityRole="button"
              disabled={!preferences.data?.canCustomizeStaffStyle || updatePreferences.isPending}
              onPress={() => { setStaffTextDraft(null); setStaffBubbleDraft(null); setStaffNameDraft(null); setStaffStyleDirty(true); setStaffStyleSaved(false); setStaffStyleError(null); }}
              style={[styles.secondaryAction, { borderColor: P.border, opacity: preferences.data?.canCustomizeStaffStyle ? 1 : .5 }]}>
              <Text style={[styles.secondaryActionText, { color: P.text }]}>Varsayılana dön</Text>
            </Pressable>
            <Pressable testID="community-staff-style-save" accessibilityRole="button"
              accessibilityState={{ busy: updatePreferences.isPending,
                disabled: !preferences.data?.canCustomizeStaffStyle || !staffStyleDirty || updatePreferences.isPending }}
              disabled={!preferences.data?.canCustomizeStaffStyle || !staffStyleDirty || updatePreferences.isPending}
              onPress={() => void saveStaffMessageStyle()}
              style={[styles.primaryAction, { flex: 1, backgroundColor: S.bubbleMine,
                opacity: !preferences.data?.canCustomizeStaffStyle || !staffStyleDirty || updatePreferences.isPending ? .5 : 1 }]}>
              <Text style={[styles.primaryActionText, { color: S.bubbleMineText }]}>{updatePreferences.isPending ? 'Kaydediliyor…' : 'Mesaj görünümünü kaydet'}</Text>
            </Pressable>
          </View>
          {staffStyleSaved ? <Text accessibilityLiveRegion="polite" style={{ color: S.foilDeep, fontFamily: F.semi, paddingTop: 8 }}>Staff mesaj görünümü tüm cihazların için kaydedildi.</Text> : null}
          {staffStyleError ? <Text accessibilityLiveRegion="polite" style={{ color: P.danger, fontFamily: F.body, paddingTop: 8 }}>{staffStyleError}</Text> : null}
          {isSuperAdmin ? <>
          <Text style={[styles.sectionLabel, { color: P.muted }]}>ÜCRETSİZ ODA İSTEKLERİ</Text>
          {adminRoomRequests.isLoading ? <View style={styles.loadingLine}><ActivityIndicator size="small" color={S.foilDeep} /></View> :
            adminRoomRequests.isError ? <Pressable onPress={() => void adminRoomRequests.refetch()}><Text style={{ color: P.danger, fontFamily: F.body }}>İstekler yüklenemedi · tekrar dene</Text></Pressable> :
              (adminRoomRequests.data ?? []).length === 0 ? <Text style={[styles.personSub, { color: P.muted }]}>Bekleyen veya onaylı oda isteği yok.</Text> :
                (adminRoomRequests.data ?? []).map(request => <View key={request.id} style={[styles.roomRequestCard, { borderColor: P.border, backgroundColor: P.card }]}>
                  <Text style={[styles.personName, { color: P.text }]}>{request.title}</Text>
                  <Text style={[styles.personSub, { color: P.muted }]}>{request.status === 'approved' ? 'Onaylandı' : 'Beklemede'}</Text>
                  <Text style={[styles.personSub, { color: P.muted }]}>{request.requesterNickname} · {request.description || 'Açıklama yok'}</Text>
                  <Text style={[styles.personSub, { color: P.muted }]}>Ücretsiz · Süre: {request.durationDays} gün</Text>
                  {request.receiptReady ? <Pressable testID={`community-room-receipt-${request.id}`} accessibilityRole="button"
                    onPress={() => setReceiptViewRequestId(request.id)} style={{ paddingVertical: 7 }}>
                    <Text style={{ color: S.foilDeep, fontFamily: F.semi, fontSize: 12 }}>Eski ek dosyayı görüntüle</Text>
                  </Pressable> : null}
                  {request.status === 'pending' ? <View style={styles.roomDecisionActions}>
                    <Pressable testID={`community-room-request-reject-${request.id}`} accessibilityRole="button" disabled={decideRoomRequest.isPending} onPress={() => decideRoom(request.id, 'reject')} style={[styles.roomDecisionButton, { borderColor: P.danger }]}><Text style={{ color: P.danger, fontFamily: F.semi, fontSize: 11 }}>Reddet</Text></Pressable>
                    <Pressable testID={`community-room-request-approve-${request.id}`} accessibilityRole="button" disabled={decideRoomRequest.isPending} onPress={() => decideRoom(request.id, 'approve')} style={[styles.roomDecisionButton, { backgroundColor: S.bubbleMine, borderColor: S.bubbleMine }]}><Text style={{ color: S.bubbleMineText, fontFamily: F.semi, fontSize: 11 }}>Onayla</Text></Pressable>
                  </View> : request.status === 'approved' ? <Pressable testID={`community-room-request-cancel-${request.id}`} accessibilityRole="button"
                    disabled={cancelRoomRequest.isPending} onPress={() => cancelApprovedRoomRequest(request.id, request.roomId, request.title)}
                    style={[styles.roomDecisionButton, { borderColor: P.danger, alignSelf: 'flex-start', opacity: cancelRoomRequest.isPending ? .55 : 1 }]}>
                    <Text style={{ color: P.danger, fontFamily: F.semi, fontSize: 11 }}>Onayı iptal et ve arşivle</Text>
                  </Pressable> : null}
                </View>)}
          {isSuperAdmin ? <>
          <Text style={[styles.sectionLabel, { color: P.muted }]}>TÜM SOHBET ODALARI</Text>
          <TextInput testID="community-admin-room-create-title" value={newRoomTitle}
            onChangeText={value => { roomCreateClientId.current = null; setNewRoomTitle(value); setPanelSaved(false); }}
            maxLength={60} placeholder="Yeni oda adı" placeholderTextColor={P.muted}
            style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
          <TextInput testID="community-admin-room-create-description" value={newRoomDescription}
            onChangeText={value => { roomCreateClientId.current = null; setNewRoomDescription(value); setPanelSaved(false); }}
            maxLength={500} placeholder="Oda açıklaması" placeholderTextColor={P.muted}
            style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
          <Pressable testID="community-admin-room-create" accessibilityRole="button"
            accessibilityState={{ busy: createAdminRoom.isPending, disabled: !newRoomTitle.trim() || createAdminRoom.isPending }}
            disabled={!newRoomTitle.trim() || createAdminRoom.isPending} onPress={() => void createRoom()}
            style={[styles.primaryAction, { backgroundColor: S.bubbleMine, opacity: !newRoomTitle.trim() || createAdminRoom.isPending ? .55 : 1 }]}>
            {createAdminRoom.isPending ? <ActivityIndicator size="small" color={S.bubbleMineText} /> :
              <Text style={[styles.primaryActionText, { color: S.bubbleMineText }]}>Yeni oda oluştur</Text>}
          </Pressable>
          {adminRooms.isLoading ? <View style={styles.loadingLine}><ActivityIndicator size="small" color={S.foilDeep} /></View> :
            adminRooms.isError ? <Pressable onPress={() => void adminRooms.refetch()}><Text style={{ color: P.danger, fontFamily: F.body }}>Odalar yüklenemedi · tekrar dene</Text></Pressable> :
              (adminRooms.data ?? []).length === 0 ? <Text style={[styles.personSub, { color: P.muted }]}>Sohbet odası yok.</Text> :
                (adminRooms.data ?? []).map(room => {
                  const expired = !!room.expiresAt && Date.parse(room.expiresAt) <= Date.now();
                   const statusLabel = room.archivedAt ? 'Kalıcı arşiv'
                     : room.closedAt ? expired ? 'Süresi doldu' : 'Kapalı'
                       : room.isSystem ? 'Sistem odası' : 'Açık';
                  const editing = editingRoomId === room.id;
                  return <View key={room.id} testID={`community-admin-room-${room.id}`} style={[styles.roomRequestCard, { borderColor: P.border, backgroundColor: P.card }]}>
                    {editing ? <>
                      <TextInput testID={`community-admin-room-edit-title-${room.id}`} value={editingRoomTitle}
                        onChangeText={setEditingRoomTitle} maxLength={60} placeholder="Oda adı"
                        placeholderTextColor={P.muted} style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
                      <TextInput testID={`community-admin-room-edit-description-${room.id}`} value={editingRoomDescription}
                        onChangeText={setEditingRoomDescription} maxLength={500} placeholder="Oda açıklaması"
                        placeholderTextColor={P.muted} style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
                      <View style={styles.roomDecisionActions}>
                        <Pressable testID={`community-admin-room-edit-cancel-${room.id}`} accessibilityRole="button"
                          onPress={() => setEditingRoomId(null)} style={[styles.roomDecisionButton, { borderColor: P.border }]}>
                          <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 11 }}>Vazgeç</Text>
                        </Pressable>
                        <Pressable testID={`community-admin-room-edit-save-${room.id}`} accessibilityRole="button"
                          disabled={!editingRoomTitle.trim() || updateAdminRoom.isPending} onPress={() => void saveRoomEdit()}
                          style={[styles.roomDecisionButton, { borderColor: S.foilDeep, opacity: !editingRoomTitle.trim() || updateAdminRoom.isPending ? .55 : 1 }]}>
                          <Text style={{ color: S.foilDeep, fontFamily: F.semi, fontSize: 11 }}>{updateAdminRoom.isPending ? 'Kaydediliyor…' : 'Kaydet'}</Text>
                        </Pressable>
                      </View>
                    </> : <>
                      <Text style={[styles.personName, { color: P.text }]}>{room.title}</Text>
                      <Text style={[styles.personSub, { color: P.muted }]}>{room.operatorNickname ?? 'Oda sahibi yok'} · {room.description || 'Açıklama yok'} · {statusLabel}</Text>
                      <View style={styles.roomDecisionActions}>
                        <Pressable testID={`community-admin-room-edit-${room.id}`} accessibilityRole="button"
                          onPress={() => beginRoomEdit(room)} style={[styles.roomDecisionButton, { borderColor: P.border }]}>
                          <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 11 }}>Adı düzenle</Text>
                        </Pressable>
                        {!room.archivedAt && room.closedAt && !expired
                          ? <Pressable testID={`community-room-reopen-${room.id}`} accessibilityRole="button"
                            accessibilityLabel={`${room.title} odasını yeniden aç`} disabled={reopenAdminRoom.isPending}
                            onPress={() => reopenRoom(room)}
                            style={[styles.roomDecisionButton, { borderColor: S.foilDeep, opacity: reopenAdminRoom.isPending ? .55 : 1 }]}>
                            <Text style={{ color: S.foilDeep, fontFamily: F.semi, fontSize: 11 }}>Odayı yeniden aç</Text>
                          </Pressable> : null}
                        {!room.archivedAt && !room.closedAt
                          ? <Pressable testID={`community-room-close-${room.id}`} accessibilityRole="button"
                            accessibilityLabel={`${room.title} odasını kapat`} disabled={closeAdminRoom.isPending}
                            onPress={() => { lifecycleAttempts.current.reset(owner, room.id, 'close'); setPanelError(null); setRoomToClose(room); }}
                            style={[styles.roomDecisionButton, { borderColor: P.danger, opacity: closeAdminRoom.isPending ? .55 : 1 }]}>
                            <Text style={{ color: P.danger, fontFamily: F.semi, fontSize: 11 }}>Odayı kapat</Text>
                          </Pressable> : null}
                        {!room.archivedAt
                          ? <Pressable testID={`community-room-archive-${room.id}`} accessibilityRole="button"
                            accessibilityLabel={`${room.title} odasını arşivle`} disabled={archiveRoomWorkspace.isPending}
                            onPress={() => archiveAdminRoom(room)}
                            style={[styles.roomDecisionButton, { borderColor: P.danger, opacity: archiveRoomWorkspace.isPending ? .55 : 1 }]}>
                            <Text style={{ color: P.danger, fontFamily: F.semi, fontSize: 11 }}>Odayı arşivle</Text>
                          </Pressable> : null}
                        <Pressable testID={`community-admin-room-delete-${room.id}`} accessibilityRole="button"
                          accessibilityLabel={`${room.title} odasını ve tüm içeriğini kalıcı olarak sil`}
                          accessibilityState={{ busy: deleteAdminRoom.isPending, disabled: deleteAdminRoom.isPending }}
                          disabled={deleteAdminRoom.isPending} onPress={() => deleteRoomPermanently(room)}
                          style={[styles.roomDecisionButton, { borderColor: P.danger, opacity: deleteAdminRoom.isPending ? .55 : 1 }]}>
                          <Feather name="trash-2" size={14} color={P.danger} />
                          <Text style={{ color: P.danger, fontFamily: F.semi, fontSize: 11 }}>Kalıcı sil</Text>
                        </Pressable>
                      </View>
                    </>}
                  </View>;
                })}
          </> : null}
          {isSuperAdmin ? <>
          <Text style={[styles.sectionLabel, { color: P.muted }]}>TÜM SOHBET ODALARININ ARKA PLANI · SUPERADMIN</Text>
          <View style={styles.swatches}>{PALETTE.map(({ label, color }) => <Pressable key={color} testID={`community-background-${color}`} accessibilityRole="radio" accessibilityState={{ selected: bgColor === color && !bgUpload }} accessibilityLabel={`Arka plan ${label}`} onPress={() => { setBgColor(color); setBgUpload(null); setPanelSaved(false); setPanelError(null); }} style={[styles.swatch, { backgroundColor: color, borderColor: bgColor === color && !bgUpload ? S.foilDeep : P.border }]} />)}</View>
          <Pressable onPress={() => void chooseBackground()} style={[styles.settingButton, { borderColor: P.border }]}><Feather name="image" size={17} color={S.foilDeep} /><Text style={[styles.settingText, { color: P.text }]}>{bgUpload ? 'Arka plan fotoğrafını değiştir' : 'Ortak arka plan fotoğrafı seç'}</Text></Pressable>
          {bgUpload ? <Pressable onPress={() => { setBgUpload(null); setPanelSaved(false); setPanelError(null); }} style={styles.clearPhoto}><Feather name="x" size={14} color={P.muted} /><Text style={[styles.personSub, { color: P.muted }]}>Fotoğrafı kaldır, renk kullan</Text></Pressable> : null}
          {settings.isError && !settings.data ? <Pressable accessibilityRole="button" onPress={() => void settings.refetch()}><Text style={{ color: P.danger, fontFamily: F.body, paddingVertical: 8 }}>Arka plan bilgisi alınamadı · tekrar yükle</Text></Pressable> : null}
          <Pressable testID="community-background-save" accessibilityRole="button" accessibilityState={{ busy: updateSettings.isPending, disabled: updateSettings.isPending || settings.isLoading || !settings.data }} disabled={updateSettings.isPending || settings.isLoading || !settings.data} onPress={() => void saveBackground()} style={[styles.primaryAction, { backgroundColor: S.bubbleMine, opacity: updateSettings.isPending || settings.isLoading || !settings.data ? .7 : 1 }]}><Text style={[styles.primaryActionText, { color: S.bubbleMineText }]}>{updateSettings.isPending ? 'Kaydediliyor…' : settings.isLoading || !settings.data ? 'Arka plan yükleniyor…' : 'Arka planı kaydet'}</Text></Pressable>
          {panelSaved ? <Text accessibilityLiveRegion="polite" style={{ color: S.foilDeep, fontFamily: F.semi, paddingTop: 8 }}>Arka plan kaydedildi.</Text> : null}
          {panelError ? <Pressable onPress={() => setPanelError(null)}><Text style={{ color: P.danger, fontFamily: F.body, paddingVertical: 8 }}>{panelError}</Text></Pressable> : null}
          </> : null}
          </> : null}
          {state.data?.isRoomOperator ? <>
          <Text style={[styles.sectionLabel, { color: P.muted, marginTop: 18 }]}>BU ODADAKİ SESSİZLİKLER</Text>
          <Text style={[styles.personSub, { color: P.muted, marginBottom: 8 }]}>Bu kısıtlama yalnızca “{selectedRoom?.title ?? 'bu oda'}” için geçerlidir.</Text>
          {roomMutes.isLoading ? <View style={styles.loadingLine}><ActivityIndicator size="small" color={S.foilDeep} /></View> : roomMutes.isError ? <Pressable onPress={() => void roomMutes.refetch()}><Text style={{ color: P.danger, fontFamily: F.body }}>Liste yüklenemedi · tekrar dene</Text></Pressable> : (roomMutes.data ?? []).length === 0 ? <Text style={[styles.personSub, { color: P.muted }]}>Bu odada sessize alınan üye yok.</Text> :
            (roomMutes.data ?? []).map(m => <View key={m.userId} style={[styles.muteRow, { borderColor: P.border }]}><View style={{ flex: 1 }}><Text style={[styles.personName, { color: P.text }]}>{m.nickname}</Text><Text style={[styles.personSub, { color: P.muted }]}>{m.reason} · {new Date(m.mutedUntil).toLocaleString('tr-TR')}</Text></View><Pressable accessibilityLabel={`${m.nickname} kişisinin bu odadaki sessizliğini kaldır`} onPress={() => unmuteRoomUser.mutate({ roomId: selectedRoomId, userId: m.userId }, { onSuccess: () => { void queryClient.invalidateQueries({ queryKey: scoped(getGetCommunityChatRoomMutesQueryKey(selectedRoomId), owner) }); void queryClient.invalidateQueries({ queryKey: stateKey }); }, onError: () => setPanelError('Sessizlik kaldırılamadı.') })}><Text style={{ color: S.foilDeep, fontFamily: F.semi }}>Kaldır</Text></Pressable></View>)}
          </> : null}
          {isAdmin ? <>
          <Text style={[styles.sectionLabel, { color: P.muted, marginTop: 18 }]}>GENEL SESSİZLİKLER</Text>
          {mutes.isLoading ? <View style={styles.loadingLine}><ActivityIndicator size="small" color={S.foilDeep} /></View> : mutes.isError ? <Pressable onPress={() => void mutes.refetch()}><Text style={{ color: P.danger, fontFamily: F.body }}>Liste yüklenemedi · tekrar dene</Text></Pressable> : (mutes.data ?? []).length === 0 ? <Text style={[styles.personSub, { color: P.muted }]}>Aktif sessize alınan üye yok.</Text> :
            (mutes.data ?? []).map(m => <View key={m.userId} style={[styles.muteRow, { borderColor: P.border }]}><View style={{ flex: 1 }}><Text style={[styles.personName, { color: P.text }]}>{m.nickname}</Text><Text style={[styles.personSub, { color: P.muted }]}>{m.reason} · {new Date(m.mutedUntil).toLocaleString('tr-TR')}</Text></View><Pressable accessibilityLabel={`${m.nickname} sessizliğini kaldır`} onPress={() => unmuteUser.mutate({ userId: m.userId }, { onSuccess: () => { void queryClient.invalidateQueries({ queryKey: scoped(getGetAdminCommunityChatMutesQueryKey(), owner) }); void queryClient.invalidateQueries({ queryKey: stateKey }); }, onError: () => setPanelError('Sessizlik kaldırılamadı.') })}><Text style={{ color: S.foilDeep, fontFamily: F.semi }}>Kaldır</Text></Pressable></View>)}
          <Pressable testID="community-clear-open" accessibilityRole="button" onPress={showClear} style={[styles.clearAction, { borderColor: P.danger }]}><Feather name="trash-2" size={17} color={P.danger} /><Text style={[styles.clearText, { color: P.danger }]}>Tüm sohbeti temizle</Text></Pressable>
          </> : null}
          </ScrollView>
        </View></Pressable>
      </Modal>
      <Modal visible={!!roomToClose} transparent animationType="fade" onRequestClose={() => { if (!closeAdminRoom.isPending) setRoomToClose(null); }}>
        <View style={styles.scrim}><View style={[styles.dialog, { backgroundColor: P.background }]} testID="community-room-close-confirmation">
          <Text style={[styles.sheetTitle, { color: P.text }]}>Oda kapatılsın mı?</Text>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 6, marginBottom: 16 }]}>
            “{roomToClose?.title ?? 'Bu oda'}” sohbet listesinden kaldırılır ve yeni mesaj kabul etmez. Oda isteği ve eski mesajlar silinmez.
          </Text>
          {panelError ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body, marginBottom: 12 }}>{panelError}</Text> : null}
          <View style={styles.dialogActions}>
            <Pressable testID="community-room-close-cancel" accessibilityRole="button" disabled={closeAdminRoom.isPending} onPress={() => setRoomToClose(null)}>
              <Text style={{ color: P.muted, fontFamily: F.semi }}>Vazgeç</Text>
            </Pressable>
            <Pressable testID="community-room-close-confirm" accessibilityRole="button" disabled={closeAdminRoom.isPending}
              accessibilityState={{ disabled: closeAdminRoom.isPending, busy: closeAdminRoom.isPending }}
              onPress={confirmCloseRoom} style={[styles.primaryAction, { backgroundColor: P.danger, opacity: closeAdminRoom.isPending ? .6 : 1 }]}>
              {closeAdminRoom.isPending ? <ActivityIndicator size="small" color={P.background} /> : <Text style={[styles.primaryActionText, { color: P.background }]}>Odayı kapat</Text>}
            </Pressable>
          </View>
        </View></View>
      </Modal>
      <Modal visible={clearConfirmOpen} transparent animationType="fade" onRequestClose={() => { if (!clearRoom.isPending) setClearConfirmOpen(false); }}>
        <View style={styles.scrim}><View style={[styles.dialog, { backgroundColor: P.background }]} testID="community-clear-confirmation">
          <Text style={[styles.sheetTitle, { color: P.text }]}>Tüm sohbet temizlensin mi?</Text>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 6, marginBottom: 16 }]}>Odadaki tüm aktif mesajlar herkesten kaldırılır. Bu işlem geri alınamaz.</Text>
          {panelError ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body, marginBottom: 12 }}>{panelError}</Text> : null}
          <View style={styles.dialogActions}>
            <Pressable testID="community-clear-cancel" accessibilityRole="button" disabled={clearRoom.isPending} onPress={() => setClearConfirmOpen(false)}>
              <Text style={{ color: P.muted, fontFamily: F.semi }}>Vazgeç</Text>
            </Pressable>
            <Pressable testID="community-clear-confirm" accessibilityRole="button" disabled={clearRoom.isPending}
              accessibilityState={{ disabled: clearRoom.isPending, busy: clearRoom.isPending }} onPress={confirmClear}
              style={[styles.primaryAction, { backgroundColor: P.danger, opacity: clearRoom.isPending ? .6 : 1 }]}>
              {clearRoom.isPending ? <ActivityIndicator size="small" color={P.background} /> : <Text style={[styles.primaryActionText, { color: P.background }]}>Tümünü temizle</Text>}
            </Pressable>
          </View>
        </View></View>
      </Modal>
      <Modal visible={roomRequestOpen} transparent animationType="fade" onRequestClose={() => { if (!requestRoom.isPending) setRoomRequestOpen(false); }}>
        <View style={styles.scrim}><View style={[styles.dialog, { backgroundColor: P.background }]}>
          <Text style={[styles.sheetTitle, { color: P.text }]}>Yeni oda isteği</Text>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 5 }]}>İstek ücretsizdir. Yönetici açıkça onaylamadan oda oluşturulmaz.</Text>
          <TextInput testID="community-room-request-title" value={roomTitle} onChangeText={setRoomTitle} maxLength={60} placeholder="Oda adı" placeholderTextColor={P.muted} style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
          <TextInput testID="community-room-request-description" value={roomDescription} onChangeText={setRoomDescription} maxLength={500} multiline placeholder="Odanın konusu (isteğe bağlı)" placeholderTextColor={P.muted} style={[styles.formInput, styles.roomDescriptionInput, { color: P.text, borderColor: P.border }]} />
          {panelError ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body, marginBottom: 10 }}>{panelError}</Text> : null}
          <View style={styles.dialogActions}>
            <Pressable disabled={requestRoom.isPending} onPress={() => setRoomRequestOpen(false)}><Text style={{ color: P.muted, fontFamily: F.semi }}>Vazgeç</Text></Pressable>
            <Pressable testID="community-room-request-submit" accessibilityRole="button" disabled={requestRoom.isPending} onPress={() => void submitRoomRequest()} style={[styles.primaryAction, { backgroundColor: S.bubbleMine, opacity: requestRoom.isPending ? .65 : 1 }]}>
              {requestRoom.isPending ? <ActivityIndicator size="small" color={S.bubbleMineText} /> : <Text style={[styles.primaryActionText, { color: S.bubbleMineText }]}>Yöneticiye gönder</Text>}
            </Pressable>
          </View>
        </View></View>
      </Modal>
      <Modal visible={!!receiptViewRequestId} transparent animationType="fade" onRequestClose={() => setReceiptViewRequestId(null)}>
        <View style={styles.scrim}><View style={[styles.dialog, { backgroundColor: P.background, width: '92%', maxWidth: 430 }]}>
          <View style={styles.sheetHeading}><Text style={[styles.sheetTitle, { color: P.text }]}>Eski talep eki</Text><Pressable accessibilityRole="button" accessibilityLabel="Resmi kapat" onPress={() => setReceiptViewRequestId(null)} style={styles.iconButton}><Feather name="x" size={21} color={P.text} /></Pressable></View>
          {receiptViewError ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body }}>Resim açılamadı. İstek listesini yenileyip tekrar dene.</Text> : receiptViewUri ? <Image source={{ uri: receiptViewUri }} resizeMode="contain" style={{ width: '100%', height: 420, borderRadius: 12 }} /> : <View style={{ height: 180, justifyContent: 'center' }}><ActivityIndicator color={S.foilDeep} /></View>}
        </View></View>
      </Modal>
      <Modal visible={!!kickTarget} transparent animationType="fade" onRequestClose={() => { if (!kickRoomUser.isPending) setKickTarget(null); }}>
        <View style={styles.scrim}><View style={[styles.dialog, { backgroundColor: P.background }]} testID="community-kick-confirmation">
          <Text style={[styles.sheetTitle, { color: P.text }]}>Kullanıcı odadan çıkarılsın mı?</Text>
          <Text style={[styles.personSub, { color: P.muted, marginTop: 6, marginBottom: 14 }]}>
            {kickTarget?.nickname} “{selectedRoom?.title ?? 'bu oda'}” ekranından çıkarılacak. Yeniden hemen katılabilir; mesajları silinmez.
          </Text>
          {kickError ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body, marginBottom: 12 }}>{kickError}</Text> : null}
          <View style={styles.dialogActions}>
            <Pressable testID="community-kick-cancel" accessibilityRole="button" disabled={kickRoomUser.isPending} onPress={() => setKickTarget(null)}>
              <Text style={{ color: P.muted, fontFamily: F.semi }}>Vazgeç</Text>
            </Pressable>
            <Pressable testID="community-kick-confirm" accessibilityRole="button" disabled={kickRoomUser.isPending} onPress={performKick}
              style={[styles.primaryAction, { backgroundColor: P.danger, opacity: kickRoomUser.isPending ? .6 : 1 }]}>
              {kickRoomUser.isPending ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={[styles.primaryActionText, { color: '#FFFFFF' }]}>Odadan çıkar</Text>}
            </Pressable>
          </View>
        </View></View>
      </Modal>
      <Modal visible={!!moderate} transparent animationType="fade" onRequestClose={() => setModerate(null)}>
        <View style={styles.scrim}><View testID={`community-chat-moderation-${moderate?.id ?? 'none'}`} style={[styles.dialog, { backgroundColor: P.background, maxHeight: '88%' }]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10 }}>
            <Text style={[styles.sheetTitle, { color: P.text }]}>{moderate?.nickname} için moderasyon</Text>
            {moderateScope === 'global' && moderate?.canManageAccount
              ? <AdminAccountRestrictions userId={owner} targetId={moderate.id} />
              : <>
                <Text style={[styles.personSub, { color: P.muted, marginTop: 4 }]}>{moderateScope === 'room' ? `Yalnızca “${selectedRoom?.title ?? 'bu oda'}” içinde · süre (saat)` : 'Tüm sohbetlerde · süre (saat)'}</Text>
                <TextInput value={muteHours} onChangeText={setMuteHours} keyboardType="number-pad" style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
                <Text style={[styles.personSub, { color: P.muted }]}>Neden</Text>
                <TextInput value={muteReason} onChangeText={setMuteReason} maxLength={300} style={[styles.formInput, { color: P.text, borderColor: P.border }]} />
                <View style={styles.dialogActions}><Pressable onPress={() => setModerate(null)}><Text style={{ color: P.muted, fontFamily: F.semi }}>Vazgeç</Text></Pressable><Pressable disabled={muteUser.isPending || muteRoomUser.isPending} onPress={performMute} style={[styles.primaryAction, { backgroundColor: S.bubbleMine }]}><Text style={[styles.primaryActionText, { color: S.bubbleMineText }]}>Sessize al</Text></Pressable></View>
              </>}
            <Pressable accessibilityRole="button" onPress={() => setModerate(null)} style={{ alignSelf: 'flex-end', paddingVertical: 8 }}>
              <Text style={{ color: P.muted, fontFamily: F.semi }}>Kapat</Text>
            </Pressable>
          </ScrollView>
        </View></View>
      </Modal>
      <BookPicker visible={bookPickerOpen} onClose={() => setBookPickerOpen(false)} onSelect={(book) => {
        setBookPickerOpen(false);
        void send('', null, null, false, randomUUID(), book.id);
      }} />
    </View>
    {roomToolsOpen ? <ChatRoomWorkspace key={`${owner}:${selectedRoomId}`} owner={owner} roomId={selectedRoomId}
      targetId={roomToolsTarget} muted={muted} onClose={() => setRoomToolsOpen(false)}
      onAppearance={() => { setRoomToolsOpen(false); setAdminPanel(true); }} /> : null}
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  backdrop: { flex: 1, minHeight: 0 },
  backdropWash: StyleSheet.absoluteFill,
  topSafe: { height: Platform.OS === 'web' ? 67 : 0 },
  header: { minHeight: 55, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  iconButton: { width: 38, height: 42, justifyContent: 'center', alignItems: 'center' },
  title: { flex: 1, minWidth: 0, fontFamily: F.serifBold, fontSize: 20 },
  headerAction: { width: 34, height: 40, alignItems: 'center', justifyContent: 'center' },
  roomRail: { height: 42, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  roomRailContent: { alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  roomChip: { maxWidth: 148, minHeight: 27, paddingHorizontal: 10, borderWidth: 1, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  roomChipText: { fontFamily: F.semi, fontSize: 10 },
  roomRequestHit: { minWidth: 88, height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  roomRequestPill: { minHeight: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderRadius: 12, paddingHorizontal: 7 },
  roomRequestText: { fontFamily: F.semi, fontSize: 9 },
  radioBanner: { marginHorizontal: 12, marginTop: 7, minHeight: 38, borderWidth: 1, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  radioText: { fontFamily: F.semi, fontSize: 12 }, radioStatus: { flex: 1, fontFamily: F.body, fontSize: 10 },
  infoBanner: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  infoText: { flex: 1, fontFamily: F.body, fontSize: 12, lineHeight: 17 },
  clipErrorAction: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 6 },
  clipErrorActionText: { fontFamily: F.semi, fontSize: 11 },
  clipErrorDismiss: { padding: 3 },
  menuCard: { position: 'absolute', zIndex: 10, right: 10, width: 258, padding: 14, borderRadius: 17, borderWidth: 1, shadowColor: '#110B1D', shadowOpacity: .24, shadowRadius: 18, elevation: 8 },
  menuTitle: { fontFamily: F.serifBold, fontSize: 16 }, menuCopy: { fontFamily: F.body, fontSize: 12, lineHeight: 17, paddingTop: 5, paddingBottom: 8 },
  menuItem: { minHeight: 39, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(120,100,140,.2)' },
  menuLabel: { fontFamily: F.semi, fontSize: 12 }, menuDismiss: { alignItems: 'flex-end', paddingTop: 8 },
  onlineCount: { minHeight: 34, paddingHorizontal: 10, borderWidth: 1, borderRadius: 18, flexDirection: 'row', alignItems: 'center', gap: 6 },
  onlineDot: { height: 7, width: 7, borderRadius: 4, backgroundColor: '#55A982' },
  onlineCountText: { fontFamily: F.semi, fontSize: 11 },
  historyButton: { minHeight: 34, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 3, marginBottom: 2, paddingHorizontal: 12, borderWidth: 1, borderRadius: 18 },
  historyText: { fontFamily: F.semi, fontSize: 11 },
  avatar: { justifyContent: 'center', alignItems: 'center', overflow: 'hidden', borderWidth: 1 },
  avatarLetters: { fontFamily: F.semi },
  onlineName: { maxWidth: 52, fontFamily: F.body, fontSize: 9 },
  onlineError: { padding: 12 }, transcript: { flex: 1, minHeight: 0 }, transcriptContent: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 12, paddingVertical: 4, gap: 8 },
  messageRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end', maxWidth: '92%' },
  systemNotice: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 7, marginVertical: 5, borderWidth: 1, borderRadius: 18 },
  systemNoticeText: { fontFamily: F.body, fontSize: 12, fontStyle: 'italic' },
  messageMine: { alignSelf: 'flex-end', justifyContent: 'flex-end' },
  messageColumn: { maxWidth: '100%', minWidth: 70, gap: 3 },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderRadius: 16 },
  sender: { fontFamily: F.semi, fontSize: 12, maxWidth: 180, writingDirection: 'ltr', textAlign: 'left' }, time: { fontFamily: F.body, fontSize: 9 },
  bubble: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 17, borderWidth: 1, maxWidth: 300, gap: 6, elevation: 1 },
  replyPreview: { borderLeftWidth: 2, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 5, maxWidth: 290 },
  replyPreviewName: { fontFamily: F.semi, fontSize: 10 }, replyPreviewBody: { fontFamily: F.body, fontSize: 10, marginTop: 2 },
  interactionSummary: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5, paddingHorizontal: 3, marginTop: 1 },
  interactionChip: { minHeight: 23, flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 12, paddingHorizontal: 7 },
  interactionCount: { fontFamily: F.semi, fontSize: 10 }, reactionEmoji: { fontSize: 14 },
  replyCount: { fontFamily: F.body, fontSize: 10, paddingHorizontal: 4 },
  messageAction: { minHeight: 43, flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(120,100,140,.2)' },
  messageActionText: { fontFamily: F.semi, fontSize: 13 },
  messageEditInput: { minHeight: 140, maxHeight: 260, borderWidth: 1, borderRadius: 14, padding: 12, fontFamily: F.body, fontSize: 14, lineHeight: 20, marginTop: 12 },
  messageEditActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 12 },
  reactionChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, paddingBottom: 10 },
  reactionChoice: { minWidth: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 19, borderWidth: 1 },
  replyComposerPreview: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 14, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth },
  replyComposerAccent: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  replyComposerTitle: { fontFamily: F.semi, fontSize: 11 }, replyComposerBody: { fontFamily: F.body, fontSize: 10, marginTop: 2 },
  sharedBook: { minWidth: 225, maxWidth: 270, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 9, borderWidth: 1, borderRadius: 13 },
  sharedBookCopy: { flex: 1, minWidth: 0, gap: 3 },
  sharedBookTitle: { fontFamily: F.semi, fontSize: 13 },
  sharedBookAuthor: { fontFamily: F.body, fontSize: 11 },
  sharedBookLink: { fontFamily: F.semi, fontSize: 10, marginTop: 2 },
  body: { fontFamily: F.body, fontSize: 14, lineHeight: 20, writingDirection: 'ltr', textAlign: 'left' },
  deleted: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1 },
  deletedText: { fontFamily: F.body, fontSize: 12, fontStyle: 'italic' },
  messagePhoto: { width: 230, height: 190, maxWidth: '100%', borderRadius: 11, backgroundColor: '#272235' },
  photoSkeleton: { width: 190, height: 130, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(90,75,105,.15)', borderRadius: 10 },
  mediaNotice: { fontFamily: F.body, fontSize: 12 }, voiceButton: { flexDirection: 'row', alignItems: 'center', gap: 9, minWidth: 175, minHeight: 35 },
  waveLine: { flex: 1, height: 3, borderRadius: 2, backgroundColor: 'rgba(100,90,110,.25)', overflow: 'hidden' },
  waveFill: { width: '43%', height: 3, borderRadius: 2 },
  centerLoading: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  archivedRoomNotice: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, margin: 20, padding: 24, borderWidth: 1, borderRadius: 18 },
  archivedComposer: { minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  skeletonWrap: { flex: 1, padding: 18, gap: 18, justifyContent: 'flex-end' },
  skeletonRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 9, width: '82%' },
  skeletonAvatar: { width: 36, height: 36, borderRadius: 18, opacity: .65 }, skeletonBubble: { height: 56, flex: 1, borderRadius: 17, opacity: .58 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 36 },
  emptyMark: { width: 60, height: 60, borderRadius: 21, justifyContent: 'center', alignItems: 'center', marginBottom: 15 },
  emptyTitle: { fontFamily: F.serifBold, fontSize: 20 }, emptyText: { fontFamily: F.body, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 6, maxWidth: 300 },
  failure: { margin: 20, flex: 1, borderWidth: 1, borderRadius: 20, alignItems: 'center', justifyContent: 'center', gap: 10 },
  failureTitle: { fontFamily: F.serifBold, fontSize: 17 }, retryButton: { padding: 12 },
  attachPreview: { minHeight: 55, flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: 1, paddingHorizontal: 14 },
  attachMenu: { alignSelf: 'flex-start', maxWidth: 290, minWidth: 220, marginLeft: 14, marginBottom: 7, borderWidth: 1, borderRadius: 17, paddingHorizontal: 13, paddingVertical: 5 },
  attachOption: { minHeight: 55, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(120,100,140,.2)' },
  attachOptionTitle: { fontFamily: F.semi, fontSize: 13 }, attachOptionHint: { fontFamily: F.body, fontSize: 10, marginTop: 2 },
  recordPanel: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 14, borderTopWidth: 1 },
  recordDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#B6A9BC' }, recordDotLive: { backgroundColor: '#C54465' },
  recordTitle: { fontFamily: F.semi, fontSize: 12 }, recordTimer: { fontFamily: F.semi, fontSize: 12, fontVariant: ['tabular-nums'] },
  minimumNote: { fontFamily: F.body, fontSize: 10, flex: 1, textAlign: 'right' }, smallAction: { width: 34, height: 34, justifyContent: 'center', alignItems: 'center' },
  sendVoice: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  composer: { minHeight: 64, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  plusButton: { width: 43, height: 43, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  inputFrame: { flex: 1, minHeight: 43, borderWidth: 1, borderRadius: 22, flexDirection: 'row', alignItems: 'flex-end', paddingLeft: 14, paddingRight: 8 },
  input: { flex: 1, minHeight: MIN_COMPOSER_HEIGHT, maxHeight: MAX_COMPOSER_HEIGHT, paddingTop: 10, paddingBottom: 8, fontFamily: F.body, fontSize: 14, writingDirection: 'ltr', textAlign: 'left' },
  gifShortcut: { width: 35, height: 40, justifyContent: 'center', alignItems: 'center' },
  gifTag: { borderWidth: 1.3, borderRadius: 5, fontFamily: F.semi, fontSize: 9, paddingHorizontal: 4, paddingVertical: 2 },
  sendButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  retryStrip: { paddingHorizontal: 14, paddingVertical: 9 },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(14,10,20,.42)' },
  sheet: { maxHeight: '88%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 9, paddingBottom: Platform.OS === 'web' ? 34 : 22 },
  adminPanelScroll: { flexGrow: 0, maxHeight: '78%' },
  onlineOverlay: { flex: 1, backgroundColor: 'rgba(14,10,20,.12)' },
  onlineDropdown: { position: 'absolute', left: 12, right: 12, maxHeight: '74%', borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 8, shadowColor: '#110B1D', shadowOpacity: .2, shadowRadius: 15, elevation: 9 },
  sheetHandle: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 12 },
  sheetHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sheetCloseButton: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginLeft: 10 },
  sheetTitle: { fontFamily: F.serifBold, fontSize: 20 }, sheetSubtitle: { fontFamily: F.body, fontSize: 12, marginTop: 3 },
  personRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  personName: { fontFamily: F.semi, fontSize: 14 }, personSub: { fontFamily: F.body, fontSize: 11, lineHeight: 16 },
  roomRequestCard: { borderWidth: 1, borderRadius: 13, padding: 10, marginBottom: 8 },
  roomDecisionActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 8 },
  roomDecisionButton: { minHeight: 32, minWidth: 76, borderWidth: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  personAction: { width: 37, height: 37, borderRadius: 19, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  sectionLabel: { fontFamily: F.semi, fontSize: 10, letterSpacing: 1, marginBottom: 9 },
  swatches: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  swatch: { height: 34, width: 34, borderRadius: 17, borderWidth: 2 },
  roomColorGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginBottom: 8 },
  roomColorChoice: { width: '23%', alignItems: 'center', gap: 4, paddingVertical: 5 },
  membershipPreferenceList: { gap: 9, marginBottom: 8 },
  membershipOptionCard: { width: '100%', borderWidth: 1, borderRadius: 13, padding: 10 },
  membershipOptionGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  membershipOptionChoice: { width: '31%', minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5, paddingVertical: 6, borderWidth: 1, borderRadius: 10 },
  membershipOptionText: { fontFamily: F.semi, fontSize: 10, textAlign: 'center' },
  roomColorSwatch: { width: 38, height: 38, borderRadius: 19, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  roomColorLabel: { fontFamily: F.body, fontSize: 10, textAlign: 'center' },
  staffStylePreview: { borderRadius: 13, paddingHorizontal: 13, paddingVertical: 10, gap: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(140,120,150,.35)' },
  settingButton: { minHeight: 44, borderWidth: 1, borderRadius: 13, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
  clearPhoto: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-end', paddingVertical: 8 },
  settingText: { fontFamily: F.semi, fontSize: 12 },
  primaryAction: { minHeight: 40, borderRadius: 13, paddingHorizontal: 15, alignItems: 'center', justifyContent: 'center' },
  primaryActionText: { fontFamily: F.semi, fontSize: 12 },
  secondaryAction: { minHeight: 40, borderRadius: 13, paddingHorizontal: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  secondaryActionText: { fontFamily: F.semi, fontSize: 12 },
  loadingLine: { minHeight: 40, justifyContent: 'center' },
  muteRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, gap: 12 },
  clearAction: { minHeight: 46, marginTop: 16, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  clearText: { fontFamily: F.semi, fontSize: 13 },
  dialog: { alignSelf: 'center', width: '88%', maxWidth: 430, padding: 20, borderRadius: 20 },
  formInput: { minHeight: 42, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, marginTop: 6, marginBottom: 12, fontFamily: F.body },
  roomDescriptionInput: { minHeight: 86, textAlignVertical: 'top', paddingTop: 10 },
  dialogActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
});

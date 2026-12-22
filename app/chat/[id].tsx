import React, { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { useLocalSearchParams } from 'expo-router';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import type { DirectMessage, DirectMessageReactionInputEmoji, MessageQuote } from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { useDirectThread } from '@/lib/useDirectThread';
import { F, tap } from '@/components/ui';
import { MarbleBackground, Notice, Skeleton, StateCard } from '@/components/profile/kit';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatComposer } from '@/components/profile/ChatComposer';
import { ReplySwipe } from '@/components/profile/ReplySwipe';
import { GifMessage } from '@/components/profile/GifMessage';
import { PhotoMessage, LocalPhotoPreview } from '@/components/profile/PhotoMessage';
import { go, goBack, useIdentityKey } from '@/components/profile/hooks';
import { StyledNickname } from '@/components/profile/StyledNickname';
import { writerBadgeLabel } from '@/components/profile/writer-badges';
import { SharedVideoMessage } from '@/components/video/VideoScreens';

type Pending = ReturnType<typeof useDirectThread>['pending'][number];
type Item = { kind: 'server'; m: DirectMessage } | { kind: 'pending'; p: Pending };
const DIRECT_MESSAGE_REACTIONS: DirectMessageReactionInputEmoji[] = ['❤️', '😍', '😂', '😮', '😢', '👏', '📖', '👍'];

export default function ChatRoute() {
  const { id: raw } = useLocalSearchParams<{ id: string }>();
  const id = typeof raw === 'string' ? raw : '';
  const key = useIdentityKey(id);
  return <Chat key={key} id={id} />;
}

function Quote({ q, mine, peerId }: { q: Pick<MessageQuote, 'available' | 'sender' | 'body' | 'gif' | 'photo' | 'sharedVideo' | 'mediaExpired'>; mine: boolean; peerId?: string }) {
  const st = useStStyles();
  const who = q.sender ? (q.sender.id === peerId ? q.sender.nickname : 'Sen') : null;
  return (
    <View style={[st.quote, mine ? st.quoteMine : st.quoteTheirs]}>
      {!q.available ? <Text style={[st.quoteBody, mine && st.onMine, { fontStyle: 'italic' }]}>Bu mesaj artık görüntülenemiyor.</Text> : (<>
        {who ? <Text style={[st.quoteWho, mine && st.onMine]} numberOfLines={1}>{who}</Text> : null}
        <Text style={[st.quoteBody, mine && st.onMine]} numberOfLines={2}>{q.body || (q.mediaExpired ? 'Bu medya süresi dolduğu için silindi' : q.sharedVideo ? `Video: ${q.sharedVideo.caption || q.sharedVideo.author.nickname}` : q.photo ? 'Fotoğraf' : q.gif ? 'GIF' + (q.gif.title ? ': ' + q.gif.title : '') : '')}</Text>
      </>)}
    </View>
  );
}

function Chat({ id }: { id: string }) {
  const { magazine: P, social: S } = useTheme();
  const st = useStStyles();
  const ins = useSafeAreaInsets();
  const webTop = Platform.OS === 'web' ? 67 : ins.top;
  const bottomPad = Platform.OS === 'web' ? 34 : ins.bottom;
  const { ready, userId, person } = useCommunity();
  const { connection, mediaCleanupError } = useDirectMessages();
  const t = useDirectThread(id);
  const { conv, messages, pending } = t;
  const [replyTo, setReplyTo] = useState<DirectMessage | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [activeReactionMessageId, setActiveReactionMessageId] = useState<string | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);
  const peer = conv.data?.peer;
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const [mediaTick, setMediaTick] = useState(0);
  useEffect(() => {
    const next = messages.map(m => m.mediaExpiresAt ? Date.parse(m.mediaExpiresAt) : NaN).filter(at => at > Date.now()).sort((a, b) => a - b)[0];
    if (!next) return;
    const timer = setTimeout(() => setMediaTick(n => n + 1), Math.min(2147483647, Math.max(1, next - Date.now())));
    return () => clearTimeout(timer);
  }, [messages, mediaTick]);
  const mediaExpired = (m: DirectMessage) => !!m.mediaExpired || !!m.mediaExpiresAt && Date.parse(m.mediaExpiresAt) <= Date.now();
  const confirmDelete = (m: DirectMessage) => {
    if (m.sender.id !== userId || m.deletedAt) return;
    const remove = () => { void t.deleteMessage(m); };
    const explanation = 'Mesaj her iki taraftan silinecek. Bu işlem geri alınamaz.';
    if (Platform.OS === 'web') { if (window.confirm(explanation)) remove(); }
    else Alert.alert('Mesaj silinsin mi?', explanation, [{ text: 'Vazgeç', style: 'cancel' }, { text: 'Sil', style: 'destructive', onPress: remove }]);
  };
  const reactTo = async (m: DirectMessage, emoji: DirectMessageReactionInputEmoji) => {
    const selected = m.reactions.some((reaction) => reaction.emoji === emoji && reaction.selected);
    const saved = await t.reactToMessage(m, selected ? null : emoji);
    if (saved) setActiveReactionMessageId(null);
  };
  const setPeerBlock = (blocked: boolean) => {
    if (!conv.data || blockBusy) return;
    const prompt = blocked
      ? `${peer?.nickname ?? 'Bu kullanıcı'} artık sana özel mesaj gönderemez. İstediğinde engeli kaldırabilirsin.`
      : `${peer?.nickname ?? 'Bu kullanıcı'} sana yeniden özel mesaj gönderebilsin mi?`;
    const apply = () => {
      setBlockBusy(true); setBlockError(null); setActiveMessageId(null);
      void t.setBlocked(blocked).catch(() => setBlockError('Mesaj engeli güncellenemedi. Bağlantını kontrol edip yeniden dene.'))
        .finally(() => setBlockBusy(false));
    };
    if (Platform.OS === 'web') { if (window.confirm(prompt)) apply(); }
    else Alert.alert(blocked ? 'Mesaj almayı engelle' : 'Engeli kaldır', prompt, [
      { text: 'Vazgeç', style: 'cancel' },
      { text: blocked ? 'Engelle' : 'İzin ver', style: blocked ? 'destructive' : 'default', onPress: apply },
    ]);
  };

  const data: Item[] = [...pending.map((p) => ({ kind: 'pending' as const, p })), ...messages.map((m) => ({ kind: 'server' as const, m }))];
  const conversationBlocked = !!conv.data?.blockedByMe || !!conv.data?.blockedMe;
  const lastMine = messages.find((m) => peer && m.sender.id !== peer.id);
  const status = (conv.error as { status?: number } | null)?.status;
  const localQuote = (rid?: string | null): MessageQuote | null => {
    if (!rid) return null;
    const m = byId.get(rid);
    return m && !m.deletedAt ? { id: m.id, available: true, sender: m.sender, body: m.body,
      gif: mediaExpired(m) ? null : m.gif, photo: mediaExpired(m) ? null : m.photo,
      sharedVideo: mediaExpired(m) ? null : m.sharedVideo, mediaExpired: mediaExpired(m) }
      : { id: rid, available: false, sender: null, body: null, gif: null, sharedVideo: null };
  };

  let body: React.ReactNode;
  if (!ready || (userId && (conv.isLoading || t.loading))) body = <View style={{ padding: 18, gap: 12 }}>{[0, 1, 2].map((i) => <Skeleton key={i} w={i % 2 ? '60%' : '72%'} h={48} r={18} style={{ alignSelf: i % 2 ? 'flex-end' : 'flex-start' }} />)}</View>;
  else if (!userId) body = <StateCard icon="lock" title="Sohbet için giriş yap" text="Mesajlar yalnızca sohbetin iki tarafına görünür." action={{ label: 'Giriş yap', testID: 'chat-signin', onPress: () => go('/sign-in') }} />;
  else if (status === 403 || status === 404) body = <StateCard testID="chat-forbidden" icon="lock" title="Bu sohbete erişimin yok" text="Sohbet yalnızca katılımcılarına açıktır." action={{ label: 'Mesajlara dön', testID: 'chat-back-messages', onPress: () => go('/messages-inbox') }} />;
  else if (!conv.data) body = <StateCard testID="chat-error" icon="wifi-off" title="Sohbet açılamadı" text="İnternet bağlantısı yok, tekrar dene." action={{ label: 'Tekrar dene', testID: 'chat-retry', onPress: () => { void conv.refetch(); t.retry(); } }} />;
  else body = (
    <>
      {t.error ? <Notice tone="error" text="Yeni mesajlar alınamıyor. İnternet bağlantısı yok, tekrar dene." action={{ label: 'Tekrar dene', onPress: t.retry }} />
        : connection === 'reconnecting' || connection === 'offline' ? <Text testID="chat-connection" style={st.meta}>{connection === 'offline' ? 'Çevrimdışı; doğrulanamayan gönderimleri Tekrar dene ile gönderebilirsin.' : 'Yeniden bağlanılıyor...'}</Text> : null}
      {t.deleteError ? <Notice tone="error" testID="chat-delete-error" text={t.deleteError} /> : null}
      {t.reactionError ? <Notice tone="error" testID="chat-reaction-error" text={t.reactionError} /> : null}
      {blockError ? <Notice tone="error" testID="chat-block-error" text={blockError} /> : null}
      {mediaCleanupError ? <Text testID="chat-media-cleanup-status" style={st.meta}>{mediaCleanupError}</Text> : null}
      <FlatList
        testID="chat-list" inverted data={data} style={{ flex: 1, minHeight: 0 }}
        keyExtractor={(it) => it.kind === 'server' ? it.m.id : 'p-' + it.p.clientId}
        keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled"
        windowSize={5} initialNumToRender={12} maxToRenderPerBatch={6}
        contentContainerStyle={{ paddingHorizontal: 14, paddingVertical: 12, gap: 6 }}
        onEndReachedThreshold={0.3}
        onEndReached={() => { if (t.hasOlder && !t.loadingOlder) t.loadOlder(); }}
        ListFooterComponent={t.loadingOlder ? <Text style={st.meta}>Eski mesajlar yükleniyor...</Text> : !t.hasOlder && messages.length > 0 ? <Text style={st.meta}>Sohbetin başlangıcı</Text> : undefined}
        ListEmptyComponent={<View style={{ transform: [{ scaleY: -1 }] }}><StateCard icon="feather" title={`${peer?.nickname ?? ''} ile ilk mektubun`} text="Kibar bir merhaba her güzel yazışmanın başlangıcıdır." /></View>}
        renderItem={({ item }) => {
          if (item.kind === 'pending') {
            const p = item.p;
            const q = localQuote(p.replyToId);
            return (
              <View style={[st.bubble, st.mine, person?.staffStyle?.bubbleColor ? { backgroundColor: person.staffStyle.bubbleColor } : null, { opacity: p.status === 'sending' ? 0.7 : 1 }]}>
                <StyledNickname style={{ fontFamily: F.semi, fontSize: 12, color: person?.staffStyle?.nameColor ?? person?.staff?.color ?? S.bubbleMineText }}
                  staff={person?.staff} usernameColor={person?.usernameColor}>{person?.nickname ?? 'Sen'}</StyledNickname>
                {q ? <Quote q={q} mine peerId={peer?.id} /> : null}
                {p.gif ? <GifMessage gif={p.gif} /> : null}
                {p.photo && userId ? <LocalPhotoPreview owner={userId} photo={p.photo} /> : null}
                {p.body ? <Text style={[st.mineText, person?.staffStyle?.textColor ? { color: person.staffStyle.textColor } : null]}>{p.body}</Text> : null}
                {p.status !== 'sending' ? (
                  !conversationBlocked ? (
                  <Pressable testID={'chat-retry-' + p.clientId} accessibilityRole="button" accessibilityLabel={p.replyUnavailable ? 'Alıntıyı kaldırarak gönder' : 'Tekrar gönder'} onPress={() => { tap(); if (p.replyUnavailable) void t.withoutReply(p); else t.deliver(p); }} style={st.retry}>
                    <MaterialCommunityIcons name="alert-circle-outline" size={14} color={S.igYellow} />
                    <Text style={st.retryText}>{p.status === 'unconfirmed' ? 'Son gönderim doğrulanamadı' : p.error ?? 'Gönderilemedi'} · {p.replyUnavailable ? 'Alıntısız gönder' : 'Tekrar dene'}</Text>
                  </Pressable>
                  ) : <Text style={st.retryText}>Mesajlaşma engelli; gönderim bekliyor.</Text>
                ) : <Text style={st.mineMeta}>Gönderiliyor...</Text>}
              </View>
            );
          }
          const m = item.m; const mine = !!peer && m.sender.id !== peer.id;
          const time = new Date(m.createdAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
          const staffStyle = m.sender.staffStyle;
          const messageTextColor = staffStyle?.textColor ?? (mine ? S.bubbleMineText : P.text);
          return (
            <View style={[st.row, mine ? { justifyContent: 'flex-end' } : null]}>
              {mine && !m.deletedAt ? <ReplyBtn m={m} onReply={setReplyTo} /> : null}
              <View testID={'chat-message-' + m.id} style={[
                st.bubble, mine ? st.mine : st.theirs,
                staffStyle?.bubbleColor ? { backgroundColor: staffStyle.bubbleColor } : null,
                m.sender.premiumChatEffect === 'gold' ? { borderColor: S.foilMid, borderWidth: 1.5 } : null,
                m.sender.premiumChatEffect === 'rose' ? { borderColor: '#B86678', borderWidth: 1.5 } : null,
                m.sender.premiumChatEffect === 'violet' ? { borderColor: '#8071A6', borderWidth: 1.5 } : null,
              ]}>
                <StyledNickname style={{ fontFamily: F.semi, fontSize: 12, color: staffStyle?.nameColor ?? m.sender.staff?.color ?? m.sender.usernameColor ?? (mine ? S.bubbleMineText : P.text) }}
                  staff={m.sender.staff} usernameColor={m.sender.usernameColor}>{m.sender.nickname}</StyledNickname>
                {m.deletedAt ? <Text testID={'chat-deleted-' + m.id} style={[mine ? st.mineText : st.theirText, { color: messageTextColor, fontStyle: 'italic', opacity: 0.8 }]}>Bu mesaj silindi</Text> : <>
                  {m.reply ? <Quote q={m.reply} mine={mine} peerId={peer?.id} /> : null}
                    {mediaExpired(m) ? <Text testID={'chat-expired-' + m.id} style={[mine ? st.mineText : st.theirText, { color: messageTextColor, fontStyle: 'italic', opacity: 0.8 }]}>Bu medya süresi dolduğu için silindi</Text> : <>
                    {m.gif ? <GifMessage gif={m.gif} /> : null}
                    {m.photo ? <PhotoMessage key={m.photo.id} photo={m.photo} expiresAt={m.mediaExpiresAt} /> : null}
                    {m.sharedVideo ? <SharedVideoMessage video={m.sharedVideo} /> : null}
                    {!m.body && !m.gif && !m.photo && !m.sharedVideo ? <Text style={[mine ? st.mineText : st.theirText, { color: messageTextColor, fontStyle: 'italic', opacity: 0.8 }]}>Bu video artık görüntülenemiyor.</Text> : null}
                  </>}
                  {m.body ? <ReplySwipe testID={`gesture-reply-direct-${m.id}`} disabled={conversationBlocked} onReply={() => { tap(); setReplyTo(m); }}><Text style={[mine ? st.mineText : st.theirText, { color: messageTextColor }]}>{m.body}</Text></ReplySwipe> : null}
                </>}
                <View style={st.metaRow}>
                  <Text style={[mine ? st.mineMeta : st.theirMeta, { color: messageTextColor }]}>{time}</Text>
                  {mine ? <MaterialCommunityIcons name={m.readAt ? 'check-all' : 'check'} size={14} color={m.readAt ? S.foilLight : S.bubbleMineText} accessibilityLabel={m.readAt ? 'Okundu' : 'İletildi'} /> : null}
                  {!m.deletedAt ? <Pressable testID={'chat-message-react-open-' + m.id} accessibilityRole="button" accessibilityLabel="Mesaja tepki ekle"
                    accessibilityState={{ expanded: activeReactionMessageId === m.id, disabled: conversationBlocked || t.reactingMessageIds.includes(m.id) }}
                    disabled={conversationBlocked || t.reactingMessageIds.includes(m.id)} hitSlop={8}
                    onPress={() => { tap(); setActiveMessageId(null); setActiveReactionMessageId(activeReactionMessageId === m.id ? null : m.id); }}
                    style={{ minWidth: 30, minHeight: 28, alignItems: 'center', justifyContent: 'center' }}>
                    <Feather name="smile" size={16} color={mine ? S.bubbleMineText : P.muted} />
                  </Pressable> : null}
                  <Pressable testID={'chat-message-options-' + m.id} accessibilityRole="button" accessibilityLabel="Mesaj seçenekleri"
                    accessibilityState={{ expanded: activeMessageId === m.id }} hitSlop={8}
                    onPress={() => { tap(); setActiveReactionMessageId(null); setActiveMessageId(activeMessageId === m.id ? null : m.id); }}
                    style={{ minWidth: 30, minHeight: 28, alignItems: 'center', justifyContent: 'center' }}>
                    <Feather name="more-horizontal" size={16} color={mine ? S.bubbleMineText : P.muted} />
                  </Pressable>
                </View>
                {!m.deletedAt && m.reactions.length > 0 ? <View testID={'chat-message-reactions-' + m.id} style={[st.reactionSummary, { alignSelf: mine ? 'flex-end' : 'flex-start' }]}>
                  {m.reactions.map((reaction) => <Pressable key={reaction.emoji} testID={`chat-message-reaction-${m.id}-${reaction.emoji}`}
                    accessibilityRole="button" accessibilityLabel={`${reaction.emoji} tepkisi, toplam ${reaction.count}`}
                    accessibilityState={{ selected: reaction.selected }} disabled={conversationBlocked || t.reactingMessageIds.includes(m.id)}
                    onPress={() => void reactTo(m, reaction.emoji)} style={[st.reactionChip, { backgroundColor: P.card, borderColor: reaction.selected ? S.foilDeep : P.border }]}>
                    <Text style={st.reactionEmoji}>{reaction.emoji}</Text><Text style={[st.reactionCount, { color: P.text }]}>{reaction.count}</Text>
                  </Pressable>)}
                </View> : null}
                {!m.deletedAt && activeReactionMessageId === m.id ? <View testID={'chat-message-reaction-picker-' + m.id} style={[st.reactionPicker, { alignSelf: mine ? 'flex-end' : 'flex-start' }]}>
                  {DIRECT_MESSAGE_REACTIONS.map((emoji) => {
                    const selected = m.reactions.some((reaction) => reaction.emoji === emoji && reaction.selected);
                    return <Pressable key={emoji} testID={`chat-message-react-${m.id}-${emoji}`} accessibilityRole="button"
                      accessibilityLabel={`${emoji} tepkisi`} accessibilityState={{ selected }}
                      disabled={conversationBlocked || t.reactingMessageIds.includes(m.id)}
                      onPress={() => void reactTo(m, emoji)} style={[st.reactionChoice, { backgroundColor: selected ? P.card : 'transparent', borderColor: selected ? S.foilDeep : P.border }]}>
                      <Text style={st.reactionEmoji}>{emoji}</Text>
                    </Pressable>;
                  })}
                </View> : null}
                {mine && lastMine?.id === m.id ? <Text testID="chat-read-status" style={st.mineMeta}>{m.readAt ? 'Okundu' : 'İletildi'}</Text> : null}
                {activeMessageId === m.id ? <View testID={'chat-message-actions-' + m.id} style={st.messageActions}>
                  {mine ? (
                    <Pressable testID={'chat-action-delete-' + m.id} accessibilityRole="button" disabled={!!m.deletedAt || blockBusy}
                      onPress={() => { setActiveMessageId(null); confirmDelete(m); }} style={st.messageAction}>
                      <Feather name="trash-2" size={15} color={m.deletedAt ? P.muted : P.danger} />
                      <Text style={[st.messageActionText, m.deletedAt && { color: P.muted }]}>{m.deletedAt ? 'Mesaj silindi' : 'Mesajı sil'}</Text>
                    </Pressable>
                  ) : (
                    <Pressable testID={'chat-action-block-' + m.id} accessibilityRole="button" disabled={blockBusy}
                      onPress={() => setPeerBlock(!conv.data?.blockedByMe)} style={st.messageAction}>
                      <Feather name={conv.data?.blockedByMe ? 'user-check' : 'user-x'} size={15} color={conv.data?.blockedByMe ? S.foilDeep : P.danger} />
                      <Text style={st.messageActionText}>{conv.data?.blockedByMe ? 'Engeli kaldır' : 'Mesaj yazmasını engelle'}</Text>
                    </Pressable>
                  )}
                </View> : null}
              </View>
              {!mine && !m.deletedAt ? <ReplyBtn m={m} onReply={setReplyTo} /> : null}
            </View>
          );
        }}
      />
      {conv.data.peerTyping ? <Text testID="chat-typing" style={[st.meta, { color: S.typing, textAlign: 'left', paddingHorizontal: 18 }]}>{peer?.nickname} yazıyor...</Text> : null}
      {t.outboxErr ? <Notice tone="error" testID="chat-outbox-error" text="Bekleyen gönderimlerin okunamadı; silinmedi." action={{ label: 'Tekrar dene', onPress: t.reloadOutbox }} /> : null}
      {conversationBlocked ? <View testID="chat-blocked-composer" style={st.blockedComposer}>
        <Feather name="slash" size={16} color={P.muted} />
        <Text style={[st.blockedText, { color: P.muted }]}>{conv.data?.blockedByMe ? 'Bu kullanıcıya mesaj göndermeyi engelledin.' : 'Bu kullanıcı sana mesaj göndermeyi engelledi.'}</Text>
        {conv.data?.blockedByMe ? <Pressable testID="chat-unblock-peer" accessibilityRole="button" disabled={blockBusy}
          onPress={() => setPeerBlock(false)}><Text style={[st.unblockText, { color: S.foilDeep }]}>{blockBusy ? 'Güncelleniyor…' : 'Engeli kaldır'}</Text></Pressable> : null}
      </View> : <ChatComposer userId={userId} threadId={id} onQueued={t.deliver} replyTo={replyTo} onCancelReply={() => setReplyTo(null)}
        findMessage={(mid) => byId.get(mid)} peerName={peer?.nickname} bottomInset={bottomPad} />}
    </>
  );

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, minHeight: 0 }} keyboardVerticalOffset={0}>
        <View style={[st.header, { paddingTop: webTop + 6 }]}>
          <Pressable testID="chat-back" accessibilityRole="button" accessibilityLabel="Geri" hitSlop={10} onPress={() => { tap(); goBack('/messages-inbox'); }} style={st.back}>
            <Feather name="arrow-left" size={24} color={P.text} />
          </Pressable>
          <View style={{ flex: 1, alignItems: 'center', minWidth: 0 }}>
            <StyledNickname testID="chat-peer-name" accessibilityRole="header" numberOfLines={1} style={st.headerTitle}
              color={peer?.premiumNameColor} effect={peer?.premiumNameEffect} staff={peer?.staff}
              usernameColor={peer?.usernameColor}>{ready && conv.data && peer ? peer.nickname : ''}</StyledNickname>
            {peer && ((peer.writerBadges?.length ?? 0) > 0 || (peer.purchasedWriterBadges?.length ?? 0) > 0 || (peer.premiumChatEffect && peer.premiumChatEffect !== 'none')) ? (
              <Pressable testID="chat-peer-benefits" accessibilityRole="link" accessibilityLabel="Yazar başarıları ve Premium hakkında" onPress={() => go('/premium')} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 2 }}>
                <Feather name="award" size={12} color={P.gold} />
                <Text numberOfLines={1} style={[st.meta, { paddingVertical: 0, color: P.gold }]}>
                  {[writerBadgeLabel(peer.writerBadges, peer.purchasedWriterBadges), peer.premiumChatEffect && peer.premiumChatEffect !== 'none' ? 'Premium sohbet' : ''].filter(Boolean).join(' · ')}
                </Text>
              </Pressable>
            ) : null}
          </View>
          <View style={st.back} />
        </View>
        <View style={{ flex: 1, minHeight: 0 }}>{body}</View>
      </KeyboardAvoidingView>
    </View>
  );
}

function ReplyBtn({ m, onReply }: { m: DirectMessage; onReply: (m: DirectMessage) => void }) {
  const { magazine: P } = useTheme();
  return (
    <Pressable testID={'chat-reply-' + m.id} accessibilityRole="button" accessibilityLabel="Bu mesaja yanıt ver" hitSlop={6}
      onPress={() => { tap(); onReply(m); }} style={({ pressed }) => ({ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.4 : 0.7 })}>
      <Feather name="corner-up-left" size={15} color={P.muted} />
    </Pressable>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: P, social: S } = t;
  return StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: P.border, backgroundColor: P.background },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, minWidth: 0, textAlign: 'center', fontFamily: F.serifBold, fontSize: 18, color: P.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  bubble: { maxWidth: '80%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, gap: 5 },
  mine: { alignSelf: 'flex-end', backgroundColor: S.bubbleMine, borderBottomRightRadius: 6 },
  theirs: { alignSelf: 'flex-start', backgroundColor: P.card, borderWidth: 1, borderColor: P.border, borderBottomLeftRadius: 6 },
  quote: { borderLeftWidth: 3, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, gap: 1 },
  quoteMine: { borderLeftColor: S.foilLight, backgroundColor: 'rgba(255,248,236,0.1)' },
  quoteTheirs: { borderLeftColor: S.foilMid, backgroundColor: P.background },
  quoteWho: { fontFamily: F.semi, fontSize: 11, color: S.foilDeep },
  quoteBody: { fontFamily: F.body, fontSize: 12, lineHeight: 16, color: P.muted },
  onMine: { color: S.bubbleMineText, opacity: 0.85 },
  mineText: { fontFamily: F.body, fontSize: 15, lineHeight: 21, color: S.bubbleMineText },
  theirText: { fontFamily: F.body, fontSize: 15, lineHeight: 21, color: P.text },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-end' },
  mineMeta: { fontFamily: F.body, fontSize: 11, color: S.bubbleMineText, opacity: 0.8, alignSelf: 'flex-end' },
  theirMeta: { fontFamily: F.body, fontSize: 11, color: P.muted },
  reactionSummary: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 3 },
  reactionChip: { minHeight: 24, flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 12, borderWidth: 1, paddingHorizontal: 7 },
  reactionEmoji: { fontSize: 13 },
  reactionCount: { fontFamily: F.semi, fontSize: 10 },
  reactionPicker: { maxWidth: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 3 },
  reactionChoice: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 16, borderWidth: 1 },
  retry: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32 },
  retryText: { fontFamily: F.semi, fontSize: 12, color: S.igYellow },
  meta: { fontFamily: F.body, fontSize: 12, color: P.muted, textAlign: 'center', paddingVertical: 8 },
  messageActions: { alignSelf: 'flex-end', marginTop: 4, minWidth: 184, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: P.border, backgroundColor: P.card, paddingVertical: 2 },
  messageAction: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 11 },
  messageActionText: { fontFamily: F.semi, fontSize: 12, color: P.text },
  blockedComposer: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 18, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border },
  blockedText: { flexShrink: 1, fontFamily: F.body, fontSize: 12, textAlign: 'center' },
  unblockText: { fontFamily: F.semi, fontSize: 12 },
  });
});

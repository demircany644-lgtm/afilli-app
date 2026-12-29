import React from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { Feather } from '@expo/vector-icons';
import type { Conversation } from '@workspace/api-client-react';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { useCommunity } from '@/context/CommunityContext';
import { useApp } from '@/context/AppContext';
import { F, tap } from '@/components/ui';
import { Avatar, timeAgo } from '@/components/bulletins/common';
import { MarbleBackground, RoundIcon, Skeleton, StateCard, TopBar, SectionLabel , useKitStyles } from '@/components/profile/kit';
import { actorRequest, go, withIdentity } from '@/components/profile/hooks';
import { StyledNickname } from '@/components/profile/StyledNickname';
import { WRITER_CHAT_PRIVACY_SUMMARY } from '@/lib/writer-chat-privacy';
import { hideConversationFromInbox, setConversationPushMute } from '@workspace/api-client-react';

function Row({ c, onHide, onMute }: {
  c: Conversation;
  onHide: (id: string) => Promise<void>;
  onMute: (id: string, muted: boolean) => Promise<void>;
}) {
  const { magazine: P, social: S } = useTheme();
  const st = useStStyles();
  const status = c.peerTyping ? 'Yazıyor...' : c.lastMessage ?? 'Henüz mesaj yok';
  const [actionsVisible, setActionsVisible] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [muting, setMuting] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const longPressAt = React.useRef(0);
  return (
    <View testID={'conversation-row-' + c.id} style={st.row}>
      <Pressable testID={'conversation-' + c.id} accessibilityRole="link" accessibilityLabel={`${c.peer.nickname}, ${status}${c.unreadCount ? ', okunmamış mesaj var' : ''}`}
        accessibilityHint="Sohbeti açmak için dokun. Listeden kaldırma seçeneği için basılı tut."
        delayLongPress={450} onLongPress={() => { longPressAt.current = Date.now(); setActionError(null); setConfirming(false); setActionsVisible(true); }}
        onPress={() => { if (Date.now() - longPressAt.current < 800) return; tap(); go('/chat/' + c.id); }}
        style={({ pressed }) => [st.rowMain, { opacity: pressed ? 0.8 : 1 }]}>
        <View>
          <Avatar person={c.peer} size={48} />
          <View style={[st.dot, { backgroundColor: c.peerTyping ? S.typing : c.peerOnline ? S.online : S.offline }]} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <StyledNickname style={[st.name, c.unreadCount > 0 && { fontFamily: F.serifBold }]} numberOfLines={1}
              color={c.peer.premiumNameColor} effect={c.peer.premiumNameEffect} staff={c.peer.staff}
              usernameColor={c.peer.usernameColor}>{c.peer.nickname}</StyledNickname>
            <Text style={st.time}>{timeAgo(c.updatedAt)}</Text>
          </View>
          <Text style={[st.last, c.peerTyping && { color: S.typing }, c.unreadCount > 0 && { color: P.text, fontFamily: F.semi }]} numberOfLines={1}>{status}</Text>
        </View>
        {c.unreadCount > 0 ? <View accessibilityLabel="Okunmamış mesaj var" style={st.badge} /> : null}
      </Pressable>
      {actionsVisible ? <View style={[st.rowActionBar, { borderTopColor: P.border }]}>
        <Pressable testID={`conversation-push-mute-${c.id}`} accessibilityRole="button"
          accessibilityLabel={c.pushMuted ? 'Bu sohbetin push bildirimlerini aç' : 'Bu sohbeti sessize al'}
          disabled={muting} onPress={async () => {
            setMuting(true); setActionError(null);
            try { await onMute(c.id, !c.pushMuted); }
            catch { setActionError('Sohbet bildirimi ayarı kaydedilemedi.'); }
            finally { setMuting(false); }
          }} style={[st.rowDeleteButton, { backgroundColor: P.card, borderColor: P.border, opacity: muting ? 0.6 : 1 }]}>
          <Feather name={c.pushMuted ? 'bell' : 'bell-off'} size={15} color={P.muted} />
          <Text style={[st.rowDeleteText, { color: P.muted }]}>{c.pushMuted ? 'Bildirimleri aç' : 'Sessize al'}</Text>
        </Pressable>
        {!confirming ? <Pressable testID={`conversation-delete-open-${c.id}`} accessibilityRole="button"
          accessibilityLabel={`${c.peer.nickname} sohbetini kendi listenden sil`} disabled={deleting}
          onPress={() => { setActionError(null); setConfirming(true); }}
          style={({ pressed }) => [st.rowDeleteButton, { backgroundColor: pressed ? P.background : P.card, borderColor: P.danger }]}>
          <Feather name="trash-2" size={15} color={P.danger} />
          <Text style={[st.rowDeleteText, { color: P.danger }]}>Sil</Text>
        </Pressable> : <>
          <Text style={[st.rowConfirmText, { color: P.muted }]}>Yalnızca senin listenden kaldırılır.</Text>
          <Pressable testID={`conversation-delete-cancel-${c.id}`} accessibilityRole="button" disabled={deleting}
            onPress={() => { setConfirming(false); setActionError(null); }} style={st.rowCancelButton}>
            <Text style={[st.rowCancelText, { color: P.muted }]}>Vazgeç</Text>
          </Pressable>
          <Pressable testID={`conversation-delete-confirm-${c.id}`} accessibilityRole="button" disabled={deleting}
            accessibilityState={{ busy: deleting }} onPress={async () => {
              setDeleting(true); setActionError(null);
              try { await onHide(c.id); }
              catch { setActionError('Sohbet kaldırılamadı. Bağlantını kontrol edip tekrar dene.'); }
              finally { setDeleting(false); }
            }} style={[st.rowDeleteButton, { backgroundColor: P.danger, borderColor: P.danger, opacity: deleting ? 0.65 : 1 }]}>
            <Feather name={deleting ? 'loader' : 'trash-2'} size={14} color={P.card} />
            <Text style={[st.rowDeleteText, { color: P.card }]}>{deleting ? 'Kaldırılıyor' : 'Kaldır'}</Text>
          </Pressable>
        </>}
        {!confirming && <Pressable testID={`conversation-delete-dismiss-${c.id}`} accessibilityRole="button" accessibilityLabel="Silme seçeneğini kapat"
          onPress={() => setActionsVisible(false)} style={st.rowCancelButton}>
          <Text style={[st.rowCancelText, { color: P.muted }]}>Kapat</Text>
        </Pressable>}
        {actionError ? <Text accessibilityRole="alert" style={[st.rowError, { color: P.danger }]}>{actionError}</Text> : null}
      </View> : null}
    </View>
  );
}

function Archive() {
  const { magazine: P, magazine: m } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const { messages } = useApp();
  if (messages.length === 0) return null;
  return (
    <View testID="messages-local-archive">
      <SectionLabel>Bu cihazdaki eski mesajlar</SectionLabel>
      <View style={k.card}>
        {messages.map((m, i) => (
          <View key={m.id} style={[{ padding: 14, gap: 3 }, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border }]}>
            <Text style={st.name}>{m.from}</Text>
            <Text style={st.last}>{m.text}</Text>
          </View>
        ))}
      </View>
      <Text style={[k.hint, { textAlign: 'center', marginTop: 8 }]}>Arşiv yalnızca bu cihazda saklanır; yanıtlanamaz.</Text>
    </View>
  );
}

function PrivateInbox() {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const { ready, userId } = useCommunity();
  const dm = useDirectMessages();
  const [refreshing, setRefreshing] = React.useState(false);
  const refetch = () => { setRefreshing(true); dm.refresh().finally(() => setRefreshing(false)); };
  const items = dm.conversations;
  const q = { isLoading: dm.loading && items.length === 0, isError: !!dm.error, data: items.length ? items : (dm.loading || dm.error ? undefined : items), refetch, isRefetching: refreshing };
  const hideFromInbox = async (id: string) => {
    if (!userId) throw new Error('Oturum gerekli.');
    await hideConversationFromInbox(id, actorRequest(userId));
    await dm.refresh();
  };
  const updatePushMute = async (id: string, muted: boolean) => {
    if (!userId) throw new Error('Oturum gerekli.');
    await setConversationPushMute(id, { muted }, actorRequest(userId));
    await dm.refresh();
  };

  let body: React.ReactNode;
  if (!ready || (userId && q.isLoading)) body = <View style={{ padding: 18, gap: 10 }}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} w="100%" h={70} r={18} />)}</View>;
  else if (!userId) body = (<>
    <StateCard testID="messages-guest" icon="message-circle" title="Yazarlarla yazışmak için giriş yap" text="Mesajların hesabına bağlıdır ve yalnızca sohbetin iki tarafı görebilir."
      action={{ label: 'Giriş yap', icon: 'log-in', testID: 'messages-signin', onPress: () => go('/sign-in') }} />
    <Archive />
  </>);
  else if (q.isError && !q.data) body = (<>
    <StateCard testID="messages-error" icon="wifi-off" title="Sohbetler yüklenemedi" text="İnternet bağlantısı yok, tekrar dene." action={{ label: 'Tekrar dene', testID: 'messages-retry', onPress: () => q.refetch() }} />
    <Archive />
  </>);
  else body = (
    <FlatList data={items} keyExtractor={(c) => c.id} renderItem={({ item }) => <Row c={item} onHide={hideFromInbox} onMute={updatePushMute} />}
      contentContainerStyle={{ paddingBottom: 30, paddingTop: 4 }}
      refreshing={q.isRefetching} onRefresh={() => q.refetch()}
      ListEmptyComponent={<StateCard testID="messages-empty" icon="feather" title="Henüz bir sohbetin yok" text="Okuduğun bir yazarın profilinden Mesaj'a dokunarak ilk mektubunu yaz."
        action={{ label: 'Okurları keşfet', icon: 'users', testID: 'messages-find-people', onPress: () => go('/search?tab=people') }} />}
      ListFooterComponent={<Archive />} />
  );

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <TopBar back title="Mesajlarım" right={<>
        {userId ? <RoundIcon icon="edit" label="Yeni sohbet" testID="messages-new" onPress={() => go('/search?tab=people')} /> : null}
      </>} />
      {body}
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: P } = t;
  return StyleSheet.create({
  centerIntro: { paddingHorizontal: 22, paddingTop: 22, paddingBottom: 20 },
  centerEyebrow: { color: P.muted, fontFamily: F.semi, fontSize: 10, letterSpacing: 2 },
  centerTitle: { color: P.text, fontFamily: F.serifBold, fontSize: 31, marginTop: 10 },
  centerDescription: { color: P.muted, fontFamily: F.body, fontSize: 14, lineHeight: 21, marginTop: 7, maxWidth: 320 },
  centerChoices: { paddingHorizontal: 18, gap: 12 },
  centerScroll: { paddingBottom: 28 },
  choice: { minHeight: 98, flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 15, paddingVertical: 16, borderRadius: 20, borderWidth: 1, borderColor: P.border, backgroundColor: P.card },
  writerChoice: { borderColor: P.gold },
  okeyChoice: { borderColor: P.gold },
  choiceIcon: { width: 44, height: 44, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: P.background },
  writerIcon: { borderWidth: 1, borderColor: P.gold },
  choiceTitle: { color: P.text, fontFamily: F.semi, fontSize: 16 },
  choiceCopy: { color: P.muted, fontFamily: F.body, fontSize: 12, lineHeight: 17, marginTop: 4 },
  unreadPill: { minWidth: 25, height: 25, borderRadius: 13, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: P.danger },
  unreadText: { color: P.card, fontFamily: F.semi, fontSize: 11 },
  privacyNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, marginHorizontal: 20, marginTop: 20, padding: 13, borderRadius: 14, backgroundColor: P.card },
  privacyCopy: { flex: 1, color: P.muted, fontFamily: F.body, fontSize: 11, lineHeight: 16 },
  row: { marginHorizontal: 18, marginBottom: 8, borderRadius: 18, borderWidth: 1, borderColor: P.border, backgroundColor: P.card, overflow: 'hidden' },
  rowMain: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 74, paddingHorizontal: 14, paddingVertical: 10 },
  rowActionBar: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, flexWrap: 'wrap' },
  rowDeleteButton: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12, borderWidth: 1, borderRadius: 17 },
  rowDeleteText: { fontFamily: F.semi, fontSize: 12 },
  rowConfirmText: { flex: 1, minWidth: 140, fontFamily: F.body, fontSize: 12 },
  rowCancelButton: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 8 },
  rowCancelText: { fontFamily: F.semi, fontSize: 12 },
  rowError: { width: '100%', fontFamily: F.body, fontSize: 12 },
  dot: { position: 'absolute', right: 0, bottom: 0, width: 13, height: 13, borderRadius: 7, borderWidth: 2, borderColor: P.card },
  name: { flex: 1, fontFamily: F.semi, fontSize: 15, color: P.text },
  time: { fontFamily: F.body, fontSize: 11, color: P.muted },
  last: { fontFamily: F.body, fontSize: 13, color: P.muted, marginTop: 2 },
  badge: { width: 9, height: 9, borderRadius: 5, backgroundColor: P.danger },
  });
});

export const MessagesInboxScreen = withIdentity(PrivateInbox);

function Messages() {
  const { magazine: P } = useTheme();
  const { conversations } = useDirectMessages();
  const unreadMessages = conversations.reduce((sum, conversation) => sum + conversation.unreadCount, 0);
  const st = useStStyles();
  return (
    <View style={{ flex: 1, backgroundColor: P.background }} testID="messages-center">
      <MarbleBackground />
      <TopBar title="Mesajlar" />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={st.centerScroll} showsVerticalScrollIndicator={false}>
        <View style={st.centerIntro}>
          <Text style={st.centerEyebrow}>AFILLI · YAZIŞMALAR</Text>
          <Text accessibilityRole="header" style={st.centerTitle}>Sözün iki yolu</Text>
          <Text style={st.centerDescription}>Özel mektupların ya da yazarlarla aynı odada buluş.</Text>
        </View>
        <View style={st.centerChoices}>
          <Pressable testID="messages-choice-private" accessibilityRole="button"
            accessibilityLabel={unreadMessages ? `Mesajlarım, ${unreadMessages} okunmamış mesaj` : 'Mesajlarım'}
            accessibilityHint="Özel mesaj kutunu açar" onPress={() => go('/messages-inbox')}
            style={({ pressed }) => [st.choice, { opacity: pressed ? 0.78 : 1 }]}>
            <View style={st.choiceIcon}><Feather name="mail" size={21} color={P.text} /></View>
            <View style={{ flex: 1 }}>
              <Text style={st.choiceTitle}>Mesajlarım</Text>
              <Text style={st.choiceCopy}>Yalnızca sana ve yazıştığın kişiye ait mektuplar.</Text>
            </View>
            {unreadMessages > 0 ? <View testID="messages-choice-private-unread" accessibilityLabel={`${unreadMessages} okunmamış mesaj`}
              style={st.unreadPill}><Text style={st.unreadText}>{unreadMessages > 99 ? '99+' : unreadMessages}</Text></View> : null}
            <Feather name="chevron-right" size={20} color={P.muted} />
          </Pressable>
          <Pressable testID="messages-choice-writer-chat" accessibilityRole="button" accessibilityLabel="Yazar Sohbeti"
            accessibilityHint="Afilli ortak yazar sohbetini açar" onPress={() => go('/android-web-chat?from=messages')}
            style={({ pressed }) => [st.choice, st.writerChoice, { opacity: pressed ? 0.78 : 1 }]}>
            <View style={[st.choiceIcon, st.writerIcon]}><Feather name="users" size={21} color={P.text} /></View>
            <View style={{ flex: 1 }}>
              <Text style={st.choiceTitle}>Yazar Sohbeti</Text>
              <Text style={st.choiceCopy}>Afilli ana salonunda yazarlarla buluş.</Text>
            </View>
            <Feather name="chevron-right" size={20} color={P.muted} />
          </Pressable>
          <Pressable testID="messages-choice-okey" accessibilityRole="button" accessibilityLabel="Okey Masası"
            accessibilityHint="Açık masaları gör veya Okey masası kur" onPress={() => go('/okey')}
            style={({ pressed }) => [st.choice, st.okeyChoice, { opacity: pressed ? 0.78 : 1 }]}>
            <View style={[st.choiceIcon, st.writerIcon]}><Feather name="grid" size={21} color={P.text} /></View>
            <View style={{ flex: 1 }}>
              <Text style={st.choiceTitle}>Okey Masası</Text>
              <Text style={st.choiceCopy}>Masalara katıl veya arkadaşların için masa kur.</Text>
            </View>
            <Feather name="chevron-right" size={20} color={P.muted} />
          </Pressable>
        </View>
        <View style={st.privacyNote}>
          <Feather name="shield" size={15} color={P.muted} />
          <Text style={st.privacyCopy}>{WRITER_CHAT_PRIVACY_SUMMARY}</Text>
        </View>
      </ScrollView>
    </View>
  );
}

export default withIdentity(Messages);

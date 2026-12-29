import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Feather } from '@expo/vector-icons';
import {
  getConversations, getConversation, getConversationMessages, sendConversationMessage,
  setDirectMessagePeerBlock, hideConversationFromInbox, readConversation,
  type Conversation, type DirectMessage,
} from '@workspace/api-client-react';
import { randomUUID } from 'expo-crypto';
import { useTheme } from '@/hooks/useTheme';
import { actorRequest } from './hooks';
import { StyledNickname } from './StyledNickname';
import { F } from '@/components/ui';

function ordered(items: DirectMessage[]) {
  return [...new Map(items.map(item => [item.id, item])).values()]
    .sort((a, b) => BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0);
}

export function WriterGuestMessages({ visible, owner, initialConversationId, onClose }: {
  visible: boolean;
  owner: string;
  initialConversationId: string | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const P = theme.magazine;
  const S = theme.social;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef<FlatList<DirectMessage>>(null);

  useEffect(() => {
    if (visible && initialConversationId) setConversationId(initialConversationId);
  }, [visible, initialConversationId]);

  const refreshInbox = useCallback(async () => {
    const items = await getConversations(actorRequest(owner));
    setConversations(items);
    if (conversationId && !items.some(item => item.id === conversationId)) setConversationId(null);
  }, [owner, conversationId]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    const refresh = async () => {
      try {
        const items = await getConversations(actorRequest(owner));
        if (active) setConversations(items);
      } catch {
        if (active) setError('Özel mesajlar yüklenemedi. Bağlantını kontrol edip tekrar dene.');
      }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 8000);
    return () => { active = false; clearInterval(timer); };
  }, [visible, owner]);

  useEffect(() => {
    if (!visible || !conversationId) {
      setConversation(null);
      setMessages([]);
      return;
    }
    let active = true;
    setLoading(true);
    const refresh = async () => {
      try {
        const [detail, page] = await Promise.all([
          getConversation(conversationId, actorRequest(owner)),
          getConversationMessages(conversationId, {}, actorRequest(owner)),
        ]);
        if (!active) return;
        setConversation(detail);
        setMessages(old => ordered([...old, ...page.items]));
        const newest = page.items[0];
        if (newest) await readConversation(conversationId, { throughSequence: newest.sequence }, actorRequest(owner));
        setError('');
      } catch (error) {
        if (active) {
          const status = (error as { status?: number }).status;
          if (status === 403 || status === 404) {
            setConversation(null);
            setConversationId(null);
            setMessages([]);
            void refreshInbox();
          }
          setError(status === 403 || status === 404
            ? 'Bu sohbete erişimin yok. Mesajlaşma engellerini Ayarlar’dan yönetebilirsin.'
            : 'Mesajlar alınamadı. Tekrar dene.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [visible, conversationId, owner]);

  const close = () => {
    setConversationId(null);
    setDraft('');
    setError('');
    onClose();
  };
  const send = async () => {
    const body = draft.trim();
    if (!conversationId || !body || sending || conversation?.blockedMe || conversation?.blockedByMe) return;
    setSending(true);
    setError('');
    try {
      const sent = await sendConversationMessage(conversationId, { clientId: randomUUID(), body }, actorRequest(owner));
      setMessages(old => ordered([...old, sent]));
      setDraft('');
      void refreshInbox();
    } catch {
      setError('Mesaj gönderilemedi. Bağlantını kontrol edip tekrar dene.');
    } finally { setSending(false); }
  };
  const changeBlock = async () => {
    if (!conversationId || !conversation) return;
    const blocked = !conversation.blockedByMe;
    const apply = async () => {
      try {
        await setDirectMessagePeerBlock(conversation.peer.id, { blocked }, actorRequest(owner));
        setConversationId(null);
        setConversation(null);
        setMessages([]);
        setError('');
        await refreshInbox();
      } catch { setError('Engelleme tercihi kaydedilemedi.'); }
    };
    const prompt = `${conversation.peer.nickname} ile karşılıklı özel mesaj erişimi kapanacak. Birbirinizin profillerini, sohbet geçmişini ve etkileşim kayıtlarını göremezsiniz. Engeli Ayarlar'dan kaldırabilirsin.`;
    if (blocked) {
      if (Platform.OS === 'web') { if (window.confirm(prompt)) void apply(); }
      else Alert.alert('Karşılıklı engelle', prompt, [
        { text: 'Vazgeç', style: 'cancel' },
        { text: 'Engelle', style: 'destructive', onPress: () => void apply() },
      ]);
      return;
    }
    await apply();
  };
  const hide = async () => {
    if (!conversationId) return;
    try {
      await hideConversationFromInbox(conversationId, actorRequest(owner));
      setConversationId(null);
      setMessages([]);
      await refreshInbox();
    } catch { setError('Sohbet listeden kaldırılamadı.'); }
  };

  return <Modal visible={visible} animationType="slide" onRequestClose={close} statusBarTranslucent>
    <KeyboardAvoidingView style={[s.root, { backgroundColor: P.background }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.header, { borderBottomColor: P.border }]}>
        {conversationId ? <Pressable accessibilityRole="button" accessibilityLabel="Mesaj listesine dön" onPress={() => { setConversationId(null); setError(''); }} style={s.icon}>
          <Feather name="chevron-left" size={24} color={P.text} />
        </Pressable> : null}
        <View style={{ flex: 1 }}>
          {conversationId && conversation ? <StyledNickname style={[s.title, { color: conversation.peer.staff?.color ?? conversation.peer.usernameColor ?? P.text }]}
            staff={conversation.peer.staff} usernameColor={conversation.peer.usernameColor}>{conversation.peer.nickname}</StyledNickname>
            : <Text style={[s.title, { color: P.text }]}>Özel mesajlarım</Text>}
          <Text style={[s.subtitle, { color: P.muted }]}>{conversationId ? 'Yazar Sohbeti misafir oturumu' : 'Hesap açmadan yazışmaya devam edebilirsin'}</Text>
        </View>
        {conversationId && conversation ? <Pressable accessibilityRole="button"
          accessibilityLabel={conversation.blockedByMe ? 'Engeli kaldır' : 'Karşılıklı engelle'}
          onPress={() => void changeBlock()} style={s.icon}>
          <Feather name={conversation.blockedByMe ? 'user-check' : 'user-x'} size={18} color={conversation.blockedByMe ? P.text : P.danger} />
        </Pressable> : null}
        {conversationId ? <Pressable accessibilityRole="button" accessibilityLabel="Sohbeti listeden kaldır" onPress={() => void hide()} style={s.icon}>
          <Feather name="archive" size={18} color={P.muted} />
        </Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Özel mesajları kapat" onPress={close} style={s.icon}>
          <Feather name="x" size={21} color={P.text} />
        </Pressable>
      </View>
      {error ? <Text accessibilityLiveRegion="polite" style={[s.error, { color: P.danger }]}>{error}</Text> : null}
      {!conversationId ? <FlatList data={conversations} keyExtractor={item => item.id}
        contentContainerStyle={s.inbox}
        ListEmptyComponent={<Text style={[s.empty, { color: P.muted }]}>Henüz özel mesaj yok. Çevrimiçi kişilerden birini seçip mesaj gönderebilirsin.</Text>}
        renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => setConversationId(item.id)}
          style={[s.thread, { borderBottomColor: P.border }]}>
          <View style={[s.avatar, { backgroundColor: P.card }]}><Text style={[s.avatarText, { color: P.text }]}>{item.peer.nickname.slice(0, 1).toLocaleUpperCase('tr-TR')}</Text></View>
          <View style={{ flex: 1, gap: 4 }}>
            <StyledNickname numberOfLines={1} style={[s.peer, { color: item.peer.staff?.color ?? item.peer.usernameColor ?? P.text }]}
              staff={item.peer.staff} usernameColor={item.peer.usernameColor}>{item.peer.nickname}</StyledNickname>
            <Text numberOfLines={1} style={[s.preview, { color: P.muted }]}>{item.lastMessage || 'Özel sohbet'}</Text>
          </View>
          {item.unreadCount > 0 ? <View style={[s.badge, { backgroundColor: P.gold }]}><Text style={[s.badgeText, { color: P.background }]}>{item.unreadCount}</Text></View> : null}
        </Pressable>} /> : <>
        {loading && messages.length === 0 ? <ActivityIndicator style={{ marginTop: 24 }} color={P.gold} /> : null}
        <FlatList ref={listRef} data={messages} keyExtractor={item => item.id}
          contentContainerStyle={s.transcript}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          ListEmptyComponent={<Text style={[s.empty, { color: P.muted }]}>Mesajlaşmayı başlat.</Text>}
          renderItem={({ item }) => {
            const mine = item.sender.id === owner;
            const removed = !!item.deletedAt;
            const textColor = item.sender.staffStyle?.textColor ?? (mine ? S.bubbleMineText : P.text);
            return <View style={[s.bubble, mine ? s.mine : s.theirs, {
              backgroundColor: item.sender.staffStyle?.bubbleColor ?? (mine ? S.bubbleMine : P.card),
            }]}>
              <StyledNickname style={{ fontFamily: F.semi, fontSize: 12, color: item.sender.staff?.color ?? item.sender.usernameColor ?? textColor }}
                staff={item.sender.staff} usernameColor={item.sender.usernameColor}>{item.sender.nickname}</StyledNickname>
              <Text style={[s.body, { color: textColor }]}>{removed ? 'Bu mesaj silindi' : item.body || 'Bu mesaj türü misafir görünümünde desteklenmiyor.'}</Text>
              <Text style={[s.time, { color: textColor }]}>{new Date(item.createdAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</Text>
            </View>;
          }} />
        {conversation?.blockedMe || conversation?.blockedByMe ? <Text style={[s.blockNotice, { color: P.muted }]}>
          {conversation.blockedByMe ? 'Bu kişiye mesaj göndermeyi engelledin.' : 'Bu kişi sana mesaj göndermeyi engelledi.'}
        </Text> : <View style={[s.composer, { borderTopColor: P.border }]}>
          <TextInput value={draft} onChangeText={setDraft} placeholder="Mesaj yaz…" placeholderTextColor={P.muted}
            multiline maxLength={4000} accessibilityLabel="Özel mesaj yaz" style={[s.input, { color: P.text, backgroundColor: P.card, borderColor: P.border }]} />
          <Pressable accessibilityRole="button" accessibilityLabel="Mesaj gönder" disabled={!draft.trim() || sending}
            onPress={() => void send()} style={[s.send, { backgroundColor: P.gold, opacity: !draft.trim() || sending ? .5 : 1 }]}>
            {sending ? <ActivityIndicator color={P.background} size="small" /> : <Feather name="send" size={17} color={P.background} />}
          </Pressable>
        </View>}
      </>}
    </KeyboardAvoidingView>
  </Modal>;
}

const s = StyleSheet.create({
  root: { flex: 1, paddingTop: 28 },
  header: { minHeight: 68, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 18, fontWeight: '700' },
  subtitle: { fontSize: 12, marginTop: 3 },
  icon: { width: 38, height: 40, alignItems: 'center', justifyContent: 'center' },
  error: { paddingHorizontal: 16, paddingVertical: 8, fontSize: 13 },
  inbox: { paddingHorizontal: 14, paddingBottom: 24 },
  thread: { minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  avatar: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 17, fontWeight: '700' },
  peer: { fontSize: 15, fontWeight: '700' },
  preview: { fontSize: 13 },
  badge: { minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  empty: { marginTop: 26, paddingHorizontal: 24, textAlign: 'center', lineHeight: 20 },
  transcript: { flexGrow: 1, justifyContent: 'flex-end', padding: 14, gap: 8 },
  bubble: { maxWidth: '84%', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 16 },
  mine: { alignSelf: 'flex-end', borderBottomRightRadius: 5 },
  theirs: { alignSelf: 'flex-start', borderBottomLeftRadius: 5 },
  body: { fontSize: 15, lineHeight: 20 },
  time: { fontSize: 10, alignSelf: 'flex-end', marginTop: 3 },
  blockNotice: { padding: 16, textAlign: 'center' },
  composer: { padding: 10, paddingBottom: 14, gap: 8, flexDirection: 'row', alignItems: 'flex-end', borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 42, maxHeight: 120, borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8, fontSize: 15 },
  send: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
});

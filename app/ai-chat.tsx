import React, { useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetch as expoFetch } from 'expo/fetch';
import { randomUUID } from 'expo-crypto';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { customFetch, getGetAfilliBotHistoryQueryKey, useDeleteAfilliBotHistory, useGetAfilliBotHistory } from '@workspace/api-client-react';
import type { AfilliBotHistoryPage, AfilliBotMessage } from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { useTheme, makeStyles } from '@/hooks/useTheme';
import { F, tap } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { MarbleBackground, Notice, RoundIcon, Skeleton, StateCard, TopBar } from '@/components/profile/kit';
import { actorRequest, go, scoped, useOwnerGuard } from '@/components/profile/hooks';

type LocalMessage = AfilliBotMessage & { clientId?: string };
type PageSnapshot = { cursor: string | undefined; page: AfilliBotHistoryPage };
type PendingSend = { clientId: string; content: string; createdAt: string };

function MessageBubble({ message }: { message: AfilliBotMessage }) {
  const { magazine: P, social: S } = useTheme();
  const mine = message.role === 'user';
  return (
    <View style={[styles.messageLine, mine && styles.mineLine]}>
      {!mine ? <View style={[styles.botMark, { backgroundColor: P.input, borderColor: P.border }]}><Feather name="book-open" size={15} color={P.gold} /></View> : null}
      <View style={[styles.bubble, { backgroundColor: mine ? S.bubbleMine : P.card, borderColor: mine ? S.foilDeep : P.border }]}>
        <Text style={[styles.messageText, { color: mine ? S.bubbleMineText : P.text }]}>{message.content}</Text>
        <Text style={[styles.messageTime, { color: mine ? S.bubbleMineText : P.muted, opacity: 0.72 }]}>{new Date(message.createdAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</Text>
      </View>
    </View>
  );
}

function ChatLoading() {
  return <View style={{ padding: 20, gap: 14 }}>
    <Skeleton w="76%" h={74} r={20} />
    <View style={{ alignItems: 'flex-end' }}><Skeleton w="62%" h={58} r={20} /></View>
    <Skeleton w="82%" h={90} r={20} />
  </View>;
}

function AfilliBotChat() {
  const { magazine: P } = useTheme();
  const { ready, userId } = useCommunity();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const alive = useOwnerGuard(userId);
  const [cursor, setCursor] = useState<string | undefined>();
  const [pages, setPages] = useState<PageSnapshot[]>([]);
  const [draft, setDraft] = useState('');
  const [pendingUser, setPendingUser] = useState<PendingSend | null>(null);
  const [assistantDraft, setAssistantDraft] = useState<AfilliBotMessage | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);
  const appendedCursor = useRef<string | undefined | null>(null);
  const params = useMemo(() => cursor ? { cursor } : undefined, [cursor]);
  const historyKey = useMemo(() => scoped(getGetAfilliBotHistoryQueryKey(params), userId), [params, userId]);
  const history = useGetAfilliBotHistory(params, {
    query: { queryKey: historyKey, enabled: ready && !!userId, staleTime: 20_000 },
    request: actorRequest(userId),
  });
  const clearHistory = useDeleteAfilliBotHistory({ request: actorRequest(userId) });

  React.useEffect(() => {
    if (!history.data || !userId) return;
    const key = cursor ?? undefined;
    setPages(previous => {
      const found = previous.findIndex(item => item.cursor === key);
      if (found < 0) return [...previous, { cursor: key, page: history.data! }];
      const next = [...previous];
      next[found] = { cursor: key, page: history.data! };
      return next;
    });
    appendedCursor.current = key;
  }, [history.data, cursor, userId]);

  const messages = useMemo(() => {
    const seen = new Set<string>();
    const fromPages = pages.flatMap(snapshot => snapshot.page.items).filter(message => {
      if (seen.has(message.id)) return false;
      seen.add(message.id);
      return true;
    });
    const list: AfilliBotMessage[] = [...fromPages];
    if (pendingUser && !list.some(message => message.id === pendingUser.clientId || message.content === pendingUser.content && message.role === 'user')) {
      list.unshift({ id: pendingUser.clientId, role: 'user', content: pendingUser.content, createdAt: pendingUser.createdAt });
    }
    if (assistantDraft && !list.some(message => message.id === assistantDraft.id)) list.unshift(assistantDraft);
    return list.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [pages, pendingUser, assistantDraft]);

  const send = async (retry: PendingSend | null = null) => {
    if (!userId || isSending) return;
    const content = (retry?.content ?? draft).trim();
    if (!content) return;
    const pending: PendingSend = retry ?? { clientId: randomUUID(), content, createdAt: new Date().toISOString() };
    if (!retry) {
      setPendingUser(pending);
      setDraft('');
    }
    setSendError(null);
    setAssistantDraft(null);
    setIsSending(true);
    let completed = false;
    let assistantText = '';
    const assistantId = randomUUID();
    try {
      const response = await customFetch<Response>('/api/ai-bot/messages', {
        method: 'POST',
        headers: {
          ...actorRequest(userId).headers,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ clientId: pending.clientId, content: pending.content }),
        responseType: 'response',
        fetcher: expoFetch as typeof globalThis.fetch,
      });
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Yanıt akışı başlatılamadı. Lütfen tekrar dene.');
      const decoder = new TextDecoder();
      let buffer = '';
      const consume = (raw: string) => {
        const line = raw.trim();
        if (!line.startsWith('data:')) return;
        const data = line.slice(5).trim();
        if (!data) return;
        if (data === '[DONE]') { completed = true; return; }
        const event = JSON.parse(data) as { content?: string; done?: boolean; error?: { code?: string; message?: string } };
        if (event.error) throw new Error(event.error.message || 'Afilli Bot şu anda yanıt veremiyor.');
        if (typeof event.content === 'string' && event.content) {
          assistantText += event.content;
          if (alive()) setAssistantDraft({ id: assistantId, role: 'assistant', content: assistantText, createdAt: new Date().toISOString() });
        }
        if (event.done) completed = true;
      };
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) consume(line);
      }
      buffer += decoder.decode();
      if (buffer.trim()) consume(buffer);
      if (!completed) throw new Error('Yanıt akışı beklenmedik biçimde sona erdi. Aynı mesajı tekrar gönderebilirsin.');
      if (!alive()) return;
      setPendingUser(null);
      setAssistantDraft(null);
      setPages([]);
      setCursor(undefined);
      await queryClient.invalidateQueries({ queryKey: scoped(getGetAfilliBotHistoryQueryKey(), userId), exact: true });
    } catch (error) {
      if (!alive()) return;
      setSendError(apiError(error, 'Afilli Bot yanıt veremedi. Lütfen tekrar dene.'));
    } finally {
      if (alive()) setIsSending(false);
    }
  };

  const clear = () => {
    Alert.alert('Sohbet geçmişini sil', 'Bu işlem yalnızca senin Afilli Bot geçmişini siler. Devam edilsin mi?', [
      { text: 'Vazgeç', style: 'cancel' },
      { text: 'Geçmişi sil', style: 'destructive', onPress: async () => {
        setClearError(null);
        try {
          await clearHistory.mutateAsync();
          if (!alive()) return;
          setPages([]);
          setPendingUser(null);
          setAssistantDraft(null);
          setCursor(undefined);
          await queryClient.invalidateQueries({ queryKey: scoped(getGetAfilliBotHistoryQueryKey(), userId), exact: true });
        } catch (error) { if (alive()) setClearError(apiError(error, 'Sohbet geçmişi silinemedi.')); }
      } },
    ]);
  };
  const greeting = pages[0]?.page.greeting ?? history.data?.greeting ?? 'Okuma yolculuğun hakkında konuşmaya hazırım.';
  const busy = isSending || clearHistory.isPending;

  let content: React.ReactNode;
  if (!ready || (!!userId && history.isLoading && pages.length === 0)) content = <ChatLoading />;
  else if (!userId) content = <StateCard icon="lock" title="Afilli Bot için giriş yap" text="Bu konuşma yalnızca hesabında saklanır ve sana özeldir."
    action={{ label: 'Giriş yap', icon: 'log-in', testID: 'ai-chat-sign-in', onPress: () => go('/sign-in') }} />;
  else if (history.isError && pages.length === 0) content = <StateCard icon="wifi-off" title="Sohbet açılamadı" text={apiError(history.error, 'Sunucuya ulaşılamadı. Tekrar deneyebilirsin.')}
    action={{ label: 'Tekrar dene', icon: 'refresh-cw', testID: 'ai-chat-retry-load', onPress: () => history.refetch() }} />;
  else content = (
    <FlatList
      testID="ai-chat-message-list"
      data={messages}
      inverted
      keyExtractor={item => item.id}
      renderItem={({ item }) => <MessageBubble message={item} />}
      contentContainerStyle={styles.listContent}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={<View style={styles.emptyWrap}>
        <View style={[styles.openBook, { borderColor: P.gold, backgroundColor: P.card }]}><Feather name="book-open" size={25} color={P.gold} /></View>
        <Text style={[styles.emptyTitle, { color: P.text }]}>Bir sayfa açalım</Text>
        <Text style={[styles.emptyText, { color: P.muted }]}>{greeting}</Text>
      </View>}
      ListFooterComponent={history.data?.nextCursor ? <Pressable testID="ai-chat-load-older" accessibilityRole="button" disabled={history.isFetching}
        onPress={() => { if (history.data?.nextCursor) { tap(); setCursor(history.data.nextCursor); } }}
        style={[styles.olderButton, { borderColor: P.border, backgroundColor: P.card }]}>
        <Feather name="chevron-up" size={15} color={P.gold} /><Text style={[styles.olderText, { color: P.muted }]}>{history.isFetching ? 'Yükleniyor' : 'Önceki mesajlar'}</Text>
      </Pressable> : undefined}
    />
  );

  return (
    <View style={[styles.screen, { backgroundColor: P.background }]}>
      <MarbleBackground />
      <TopBar back title="Afilli Bot" backFallback="/messages" right={userId && pages.some(p => p.page.items.length) ? <RoundIcon icon="trash-2" label="Sohbet geçmişini sil" testID="ai-chat-clear" onPress={clear} /> : null} />
      {userId ? <View style={[styles.privacyRow, { borderColor: P.border, backgroundColor: P.card }]}>
        <View style={[styles.privacyIcon, { backgroundColor: P.input }]}><Feather name="lock" size={13} color={P.gold} /></View>
        <Text style={[styles.privacyCopy, { color: P.muted }]}>Bu konuşmayı yalnızca sen görebilirsin.</Text>
        {history.isRefetching ? <Feather name="refresh-cw" size={13} color={P.muted} /> : null}
      </View> : null}
      <KeyboardAvoidingView style={styles.chatBody} behavior="padding" keyboardVerticalOffset={0}>
        <View style={styles.listWrap}>{content}</View>
        {clearError ? <Notice tone="error" text={clearError} testID="ai-chat-clear-error" /> : null}
        {sendError ? <View style={[styles.retryBox, { borderColor: P.danger, backgroundColor: P.card }]}>
          <Text accessibilityRole="alert" style={[styles.retryCopy, { color: P.danger }]}>{sendError}</Text>
          {pendingUser ? <Pressable testID="ai-chat-retry-send" accessibilityRole="button" disabled={busy} onPress={() => void send(pendingUser)} style={styles.retryAction}>
            <Feather name="refresh-cw" size={15} color={P.gold} /><Text style={[styles.retryLabel, { color: P.text }]}>Aynı mesajı yeniden dene</Text>
          </Pressable> : null}
        </View> : null}
        {userId ? <View style={[styles.composer, { borderTopColor: P.border, paddingBottom: Math.max(insets.bottom, Platform.OS === 'web' ? 34 : 8), backgroundColor: P.background }]}>
          <TextInput
            testID="ai-chat-composer"
            accessibilityLabel="Afilli Bot mesajı"
            value={draft}
            onChangeText={setDraft}
            placeholder="Okuduğun bir şeyi sor..."
            placeholderTextColor={P.muted}
            editable={!busy}
            multiline
            maxLength={4000}
            returnKeyType="default"
            style={[styles.input, { backgroundColor: P.card, borderColor: P.border, color: P.text }]}
          />
          <Pressable testID="ai-chat-send" accessibilityRole="button" accessibilityLabel="Mesajı gönder"
            accessibilityState={{ disabled: busy || !draft.trim(), busy: isSending }}
            disabled={busy || !draft.trim()}
            onPress={() => { tap(); void send(); }}
            style={({ pressed }) => [styles.sendButton, { backgroundColor: P.gold, opacity: busy || !draft.trim() ? 0.45 : pressed ? 0.75 : 1 }]}>
            <Feather name={isSending ? 'loader' : 'arrow-up'} size={19} color={P.onAccent} />
          </Pressable>
        </View> : null}
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  chatBody: { flex: 1, minHeight: 0 },
  listWrap: { flex: 1, minHeight: 0 },
  listContent: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 20, flexGrow: 1 },
  messageLine: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 13, paddingRight: '10%' },
  mineLine: { justifyContent: 'flex-end', paddingLeft: '12%', paddingRight: 0 },
  botMark: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  bubble: { maxWidth: '100%', borderWidth: 1, borderRadius: 19, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 8 },
  messageText: { fontFamily: F.body, fontSize: 15, lineHeight: 22 },
  messageTime: { alignSelf: 'flex-end', fontFamily: F.body, fontSize: 10, marginTop: 5 },
  emptyWrap: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 36, transform: [{ scaleY: -1 }] },
  openBook: { height: 58, width: 58, borderRadius: 29, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginBottom: 15 },
  emptyTitle: { fontFamily: F.serifBold, fontSize: 22, textAlign: 'center', marginBottom: 8 },
  emptyText: { fontFamily: F.body, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  olderButton: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7, marginBottom: 14 },
  olderText: { fontFamily: F.med, fontSize: 12 },
  privacyRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 2, paddingHorizontal: 11, paddingVertical: 8, borderWidth: 1, borderRadius: 13 },
  privacyIcon: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  privacyCopy: { flex: 1, fontFamily: F.med, fontSize: 12 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 9, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingTop: 10 },
  input: { flex: 1, maxHeight: 130, minHeight: 46, borderWidth: 1, borderRadius: 22, paddingHorizontal: 15, paddingTop: 12, paddingBottom: 10, fontFamily: F.body, fontSize: 15 },
  sendButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 1 },
  retryBox: { marginHorizontal: 14, marginBottom: 8, borderWidth: 1, borderRadius: 14, padding: 11, gap: 8 },
  retryCopy: { fontFamily: F.med, fontSize: 12, lineHeight: 17 },
  retryAction: { flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start', minHeight: 30 },
  retryLabel: { fontFamily: F.semi, fontSize: 12 },
});

export default function AiChatRoute() {
  return <AfilliBotChat />;
}

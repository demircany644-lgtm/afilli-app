import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteBookNotification, getBookNotifications, getGetBookNotificationsQueryKey, useGetBookNotifications,
  readAllBookNotifications, readBookNotification, type BookNotificationPage, type SocialNotification,
} from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import { TabTitle } from '@/components/TabTitle';
import { Empty, GoldButton } from '@/components/ui';
import { Avatar, Btn, apiError, goSignIn } from '@/components/bulletins/common';
import { useCommunity } from '@/context/CommunityContext';
import { useAuth } from '@/context/AuthContext';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { scoped, actorRequest, useOwnerGuard } from '@/components/profile/hooks';
import { openPublicationNotification } from '@/lib/publication-notification-navigation';
import { PushNotificationsControl } from '@/components/PushNotificationsControl';
import { safeNativePushPath } from '@/lib/push-notifications';

const KIND: Record<SocialNotification['kind'], { icon: keyof typeof Feather.glyphMap; label: string }> = {
  book_published: { icon: 'book-open', label: 'Yeni kitap' },
  chapter: { icon: 'book-open', label: 'Yeni bölüm' },
  message: { icon: 'message-circle', label: 'Yeni özel mesaj' },
  book_like: { icon: 'heart', label: 'Kitabını beğendi' },
  book_comment: { icon: 'message-circle', label: 'Kitabına yorum' },
  video_like: { icon: 'heart', label: 'Videonu beğendi' },
  video_comment: { icon: 'message-circle', label: 'Videona yorum' },
  comment_reply: { icon: 'corner-down-right', label: 'Yorumuna yanıt' },
  follow: { icon: 'user-plus', label: 'Seni takip etmeye başladı' },
  premium_status: { icon: 'award', label: 'Premium durumu' },
  profile_product: { icon: 'shopping-bag', label: 'Profil ürünü satın alımı' },
  store_order: { icon: 'shopping-bag', label: 'Mağaza siparişi' },
  account_appeal: { icon: 'shield', label: 'Engel kaldırma başvurusu' },
  writer_badge: { icon: 'award', label: 'Popüler Yazar rozeti' },
  feedback_reply: { icon: 'message-circle', label: 'Şikâyet veya öneri yanıtı' },
  book_promotion: { icon: 'award', label: 'Kitap tanıtımı kararı' },
  admin_publication: { icon: 'bell', label: 'Yeni yönetici paylaşımı' },
  admin_broadcast: { icon: 'bell', label: 'Afilli duyurusu' },
  visual_story_like: { icon: 'heart', label: 'Görsel hikâyene beğeni' },
  visual_story_comment: { icon: 'message-circle', label: 'Görsel hikâyene yorum' },
  visual_story_reply: { icon: 'corner-down-right', label: 'Görsel hikâye yorumuna yanıt' },
  visual_story_payment: { icon: 'credit-card', label: 'Görsel hikâye ödeme kararı' },
  visual_story_request: { icon: 'book-open', label: 'Görsel hikâye bölüm talebi' },
};
type NotificationFilter = 'all' | 'unread' | 'books' | 'messages' | 'interactions' | 'system';
const FILTERS: { id: NotificationFilter; label: string }[] = [
  { id: 'all', label: 'Tümü' }, { id: 'unread', label: 'Okunmamış' }, { id: 'books', label: 'Kitaplar' },
  { id: 'messages', label: 'Mesajlar' }, { id: 'interactions', label: 'Etkileşimler' }, { id: 'system', label: 'Sistem' },
];

function notificationGroup(kind: SocialNotification['kind']): Exclude<NotificationFilter, 'all' | 'unread'> {
  if (kind === 'message') return 'messages';
  if (kind === 'book_published' || kind === 'chapter') return 'books';
  if (['book_like', 'book_comment', 'comment_reply', 'follow', 'video_like', 'video_comment',
    'visual_story_like', 'visual_story_comment', 'visual_story_reply'].includes(kind)) return 'interactions';
  return 'system';
}

export default function Notifications() {
  const c = useColors();
  const { ready, userId } = useCommunity();
  const { accessMode } = useAuth();
  const { videoNotificationRevision } = useDirectMessages();
  const appealOnly = accessMode === 'appeal';
  const qc = useQueryClient();
  const alive = useOwnerGuard(userId);
  const [openErr, setOpenErr] = useState<string | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [deletingNotificationId, setDeletingNotificationId] = useState<string | null>(null);
  const pushParams = useLocalSearchParams<{ pushNotificationId?: string; pushTarget?: string }>();
  const handledPush = useRef<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: scoped([...getGetBookNotificationsQueryKey(), 'pages'] as const, userId),
    queryFn: ({ pageParam, signal }) => getBookNotifications(pageParam ? { cursor: pageParam } : undefined, { signal, ...actorRequest(userId) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: BookNotificationPage) => last.nextCursor,
    enabled: ready && !!userId,
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  });
  // Canonical unread total shared with the bottom bar (same query key).
  const head = useGetBookNotifications(undefined, { query: { enabled: ready && !!userId, queryKey: scoped(getGetBookNotificationsQueryKey(), userId), refetchInterval: 5_000, refetchIntervalInBackground: false }, request: actorRequest(userId) });
  const items = (q.data?.pages.flatMap((p) => p.items) ?? []).filter((n) => n.kind in KIND);
  const filteredItems = items.filter((item) => filter === 'all' || (filter === 'unread' ? !item.read : notificationGroup(item.kind) === filter));
  const unread = head.data?.unreadCount ?? 0;

  const refresh = useCallback(() => {
    const as = userId ?? 'guest';
    void qc.invalidateQueries({ predicate: (x) => {
      const k = x.queryKey; const last = k[k.length - 1] as { as?: string } | undefined;
      return k[0] === getGetBookNotificationsQueryKey()[0] && !!last && typeof last === 'object' && last.as === as;
    } });
  }, [qc, userId]);
  useEffect(() => { if (videoNotificationRevision) refresh(); }, [videoNotificationRevision, refresh]);
  const markAllRead = async () => {
    if (!userId || unread === 0 || markingAllRead) return;
    setOpenErr(null);
    setMarkingAllRead(true);
    try {
      await readAllBookNotifications(actorRequest(userId));
      refresh();
    } catch (e) {
      if (alive()) setOpenErr(apiError(e, 'Bildirimler okundu olarak işaretlenemedi.'));
    } finally {
      if (alive()) setMarkingAllRead(false);
    }
  };
  const removeNotification = (notification: SocialNotification) => {
    if (!userId || deletingNotificationId) return;
    Alert.alert('Bildirimi sil', 'Bu bildirim yalnızca senin bildirim kutundan kaldırılır.', [
      { text: 'Vazgeç', style: 'cancel' },
      { text: 'Sil', style: 'destructive', onPress: () => {
        setDeletingNotificationId(notification.id);
        void deleteBookNotification(notification.id, actorRequest(userId))
          .then(refresh)
          .catch((error) => { if (alive()) setOpenErr(apiError(error, 'Bildirim silinemedi.')); })
          .finally(() => { if (alive()) setDeletingNotificationId(null); });
      } },
    ]);
  };
  const open = async (n: SocialNotification) => {
    setOpenErr(null);
    if (n.kind === 'message') {
      if (!n.threadId) return;
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Mesaj bildirimi okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push(`/chat/${n.threadId}`);
      return;
    }
    if (n.kind.startsWith('visual_story_')) {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Görsel hikâye bildirimi okundu olarak işaretlenemedi.')); }
      }
      if (!alive()) return;
      if (n.kind === 'visual_story_payment' || n.kind === 'visual_story_request') {
        if (n.visualStoryBookId) router.push(`/visual-story-editor/${n.visualStoryBookId}` as never);
        else router.push('/visual-story-library');
      } else if (n.visualStoryBookId) {
        const chapter = n.visualStoryChapterId ? `?bolum=${n.visualStoryChapterId}` : '';
        router.push(`/visual-story/${n.visualStoryBookId}${chapter}` as never);
      } else {
        router.push('/visual-stories');
      }
      return;
    }
    if (n.kind === 'follow' || ['book_published', 'chapter', 'book_like', 'book_comment', 'comment_reply'].includes(n.kind)
      || (n.kind === 'admin_publication' && (n.bookId || n.bulletinId || !n.videoId))) {
      if (!userId || !alive()) return;
      try {
        const result = await openPublicationNotification(n, {
          isCurrentOwner: alive,
          markRead: id => readBookNotification(id, actorRequest(userId)),
          refresh,
          navigate: target => router.push(target as never),
        });
        if (result === 'invalid' && alive()) {
          setOpenErr('Bu paylaşım artık erişilebilir değil. Bildirim listesi yenileniyor.');
        }
      } catch (e) {
        if (alive()) {
          setOpenErr(apiError(e, 'Paylaşım doğrulanamadı. Bildirim listesi yenileniyor.'));
        }
      }
      return;
    }
    if (n.kind === 'premium_status') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push('/premium');
      return;
    }
    if (n.kind === 'profile_product') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push('/profile');
      return;
    }
    if (n.kind === 'book_promotion') {
      if (!userId || !alive()) return;
      try {
        await readBookNotification(n.id, actorRequest(userId));
        if (!alive()) return;
        refresh();
        Alert.alert('Kitap tanıtımı kararı', n.body, [{ text: 'Tamam' }]);
      } catch (e) {
        if (alive()) setOpenErr(apiError(e, 'Kitap tanıtım bildirimi doğrulanamadı.'));
      }
      return;
    }
    if (n.kind === 'store_order') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push('/cart');
      return;
    }
    if (n.kind === 'account_appeal') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push('/account-appeal');
      return;
    }
    if (n.kind === 'feedback_reply') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Geri bildirim yanıtı okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push('/feedback');
      return;
    }
    if (n.kind === 'writer_badge') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push('/profile');
      return;
    }
    if (n.kind === 'admin_broadcast') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Duyuru bildirimi okundu olarak işaretlenemedi.')); }
      }
      return;
    }
    if (n.kind === 'video_like' || n.kind === 'video_comment') {
      if (!n.videoId) return;
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (alive()) router.push({ pathname: '/video/[id]', params: { id: n.videoId } });
      return;
    }
    if (n.kind === 'admin_publication') {
      if (!n.read && userId) {
        try { await readBookNotification(n.id, actorRequest(userId)); if (alive()) refresh(); }
        catch (e) { if (alive()) setOpenErr(apiError(e, 'Bildirim okundu olarak işaretlenemedi.')); }
      }
      if (!alive()) return;
      if (n.videoId) router.push({ pathname: '/video/[id]', params: { id: n.videoId } });
      return;
    }
  };
  useEffect(() => {
    const notificationId = pushParams.pushNotificationId;
    if (!notificationId || !userId || q.isLoading) return;
    const key = `${userId}:${notificationId}`;
    if (handledPush.current === key) return;
    handledPush.current = key;
    const target = safeNativePushPath(pushParams.pushTarget);
    const found = items.find((item) => item.id === notificationId);
    if (found) {
      if (found.kind === 'book_promotion'
        && target?.startsWith('/web-purchase?kind=book_promotion&bookId=')) {
        void (async () => {
          try {
            if (!found.read) await readBookNotification(notificationId, actorRequest(userId));
            if (!alive()) return;
            refresh();
            router.replace(target as never);
          } catch (error) {
            if (alive()) setOpenErr(apiError(error, 'Kitap tanıtım bildirimi doğrulanamadı.'));
          }
        })();
        return;
      }
      void open(found);
      return;
    }
    void (async () => {
      try {
        await readBookNotification(notificationId, actorRequest(userId));
        if (!alive()) return;
        refresh();
        if (target && target !== '/(tabs)/saved') {
          if (target.startsWith('/web-purchase?kind=book_promotion&bookId=')) router.replace(target as never);
          else router.push(target as never);
        }
      } catch (error) {
        if (alive()) {
          refresh();
          setOpenErr(apiError(error, 'Bildirim artık erişilebilir değil.'));
        }
      }
    })();
  }, [alive, items, open, pushParams.pushNotificationId, pushParams.pushTarget, q.isLoading, refresh, userId]);
  const when = (iso: string) => new Date(iso).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
        <TabTitle title="Bildirimler" sub={unread > 0 ? unread + (appealOnly ? ' okunmamış başvuru bildirimi' : ' okunmamış bildirim') : appealOnly ? 'Başvurunun durumu ve yönetici kararları' : 'Kitapların, yorumların ve yönetici duyurularıyla ilgili haberler'} />
        {unread > 0 && userId ? (
          <Pressable testID="notifications-mark-all-read" accessibilityRole="button" accessibilityLabel="Tümünü okundu işaretle"
            disabled={markingAllRead} onPress={() => void markAllRead()}
            style={({ pressed }) => [styles.markAll, { opacity: markingAllRead ? 0.55 : pressed ? 0.65 : 1 }]}>
            <Feather name="check-circle" size={14} color={c.mutedForeground} />
            <Text style={[styles.markAllText, { color: c.mutedForeground }]}>
              {markingAllRead ? 'İşaretleniyor…' : 'Tümünü okundu işaretle'}
            </Text>
          </Pressable>
        ) : null}
        {userId ? <PushNotificationsControl /> : null}
        {openErr ? <Text style={[styles.err, { color: c.destructive }]}>{openErr}</Text> : null}
        {userId ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
            {FILTERS.map((option) => (
              <Pressable key={option.id} testID={`notifications-filter-${option.id}`}
                accessibilityRole="button" accessibilityState={{ selected: filter === option.id }}
                onPress={() => setFilter(option.id)}
                style={[styles.filter, { borderColor: filter === option.id ? c.primary : c.border,
                  backgroundColor: filter === option.id ? c.secondary : c.background }]}>
                <Text style={{ color: filter === option.id ? c.primary : c.mutedForeground, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>{option.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {!ready ? null : !userId ? (
          <Empty icon="bell" title="Bildirimler hesabına bağlı" text="Kitap ve bölüm beğenileri, yorumlar, yorum yanıtları, yeni takipçiler, kaydettiğin kitapların yeni bölümleri ve yönetici yayınları burada görünür.">
            <GoldButton label="Giriş yap" testID="notifications-signin" onPress={goSignIn} style={{ marginTop: 8 }} />
          </Empty>
        ) : q.isLoading ? (
          <View style={{ gap: 12, marginHorizontal: 20 }}>{[0, 1, 2].map((i) => <View key={i} style={[styles.skel, { backgroundColor: c.secondary }]} />)}</View>
        ) : q.isError && items.length === 0 ? (
          <Empty icon="cloud-off" title="Bildirimler alınamadı" text={apiError(q.error, 'Bağlantını kontrol edip yeniden dene.')}>
            <GoldButton label="Tekrar dene" testID="notifications-retry" onPress={() => void q.refetch()} style={{ marginTop: 8 }} />
          </Empty>
        ) : filteredItems.length === 0 ? (
          <Empty icon="bell" title="Henüz bildirimin yok" text={appealOnly ? 'Başvuru kararın ve hesabının durumu burada gösterilir.' : 'Kitap veya bölümün beğenildiğinde, yorum ya da yanıt aldığında, yeni takipçin olduğunda, kaydettiğin kitaba yeni bölüm eklendiğinde veya yönetici yayın yaptığında haber vereceğiz.'}>
            <GoldButton label={appealOnly ? 'Başvuru durumuna dön' : 'Ana sayfaya dön'} testID="notifications-home" onPress={() => router.navigate(appealOnly ? '/account-appeal' : '/')} style={{ marginTop: 8 }} />
          </Empty>
        ) : <>
          {filteredItems.map((n) => {
            const k = KIND[n.kind];
            const kindLabel = n.kind === 'book_like' && n.chapterId ? 'Bölümünü beğendi' : k.label;
            return (
              <View key={n.id} style={[styles.notification, { backgroundColor: n.read ? c.paper : c.secondary, borderColor: c.border }]}>
              <Pressable testID={'book-notification-' + n.id} accessibilityRole="button"
                accessibilityLabel={kindLabel + ', ' + n.body + (n.read ? ', okundu' : ', okunmadı')} onPress={() => void open(n)}
                style={({ pressed }) => [{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: pressed ? 0.8 : 1 }]}>
                <Avatar person={n.actor} size={40} />
                <View style={{ flex: 1, gap: 5 }}>
                  <Text style={{ color: c.brown, fontFamily: n.read ? 'Inter_500Medium' : 'Inter_700Bold', fontSize: 15 }}>{n.body}</Text>
                  <Text style={{ color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 13 }}>{kindLabel} · {when(n.createdAt)}</Text>
                </View>
                {!n.read && <View style={[styles.dot, { backgroundColor: c.destructive }]} />}
              </Pressable>
              <Pressable testID={`notification-delete-${n.id}`} accessibilityRole="button"
                accessibilityLabel="Bildirimi sil" disabled={deletingNotificationId === n.id}
                onPress={() => removeNotification(n)}
                style={({ pressed }) => ({ padding: 9, opacity: pressed || deletingNotificationId === n.id ? 0.55 : 1 })}>
                <Feather name="trash-2" size={16} color={c.mutedForeground} />
              </Pressable>
              </View>
            );
          })}
          {q.isError ? <Text style={[styles.err, { color: c.destructive }]}>{apiError(q.error, 'Bildirimler yenilenemedi. Gördüklerin duruyor.')}</Text> : null}
          {q.hasNextPage ? <View style={{ marginHorizontal: 20 }}><Btn label="Daha eski bildirimler" ghost busy={q.isFetchingNextPage} testID="notifications-more" onPress={() => void q.fetchNextPage()} /></View> : null}
        </>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { gap: 7, paddingHorizontal: 20, paddingBottom: 12 },
  filter: { paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderRadius: 999 },
  markAll: { alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 20, marginTop: -8, marginBottom: 12, paddingVertical: 5 },
  markAllText: { fontFamily: 'Inter_500Medium', fontSize: 12 },
  pushNotice: { marginHorizontal: 20, marginBottom: 12, padding: 12, borderRadius: 12, borderWidth: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  pushNoticeText: { flex: 1, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 17 },
  notification: { marginHorizontal: 20, marginBottom: 12, padding: 12, borderRadius: 16, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  skel: { height: 72, borderRadius: 16, opacity: 0.6 },
  err: { marginHorizontal: 20, marginBottom: 10, fontFamily: 'Inter_500Medium', fontSize: 13 },
});

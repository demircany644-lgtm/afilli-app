import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { StyledNickname } from '@/components/profile/StyledNickname';
import { BookPublicationManager } from '@/components/BookPublicationManager';
import { BookRemovalHealthCard } from '@/components/BookRemovalHealthCard';
import { AdminChatRoomWorkspaces } from '@/components/ChatRoomWorkspace';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetAdminOverview, getGetAdminOverviewQueryKey, useGetAdminAccounts, getGetAdminAccountsQueryKey,
  useUpdateAdminAccount, useGetAdminContent, getGetAdminContentQueryKey, useUpdateAdminContent,
  useDeleteAdminAccount, useGetAdminAccountDeletion, getGetAdminAccountDeletionQueryKey,
  useGetAdminHistory, getGetAdminHistoryQueryKey, useGetReaderReports, getGetReaderReportsQueryKey, resolveReaderReport,
  useGetAdminVideoReports, getGetAdminVideoReportsQueryKey, decideAdminVideoReport,
  useGetAdminVideoPublishAccessRequests, getGetAdminVideoPublishAccessRequestsQueryKey,
  useDecideAdminVideoPublishAccessRequest,
  useGetAdminPremiumApplications, getGetAdminPremiumApplicationsQueryKey, useDecideAdminPremiumApplication,
  useGetAdminPremiumFeatureRequests, getGetAdminPremiumFeatureRequestsQueryKey, useDecideAdminPremiumFeatureRequest,
  useGetPremiumConfig, getGetPremiumConfigQueryKey,
  useGetAdminAccountAppeals, getGetAdminAccountAppealsQueryKey, useDecideAdminAccountAppeal,
  useGetAdminStoreOrders, getGetAdminStoreOrdersQueryKey, useDecideAdminStoreOrder,
  useGetAdminStoreSettings, getGetAdminStoreSettingsQueryKey, useUpdateAdminStoreSettings,
  useGetAdminQuoteCardAnalytics, getGetAdminQuoteCardAnalyticsQueryKey,
  getGetStoreCatalogQueryKey,
  type ReaderReport, type GetReaderReportsStatus, type AdminVideoReport,
  type AdminAccount, type AdminContent, type AdminContentKind, type AdminRole, type AdminStoreOrder, type AdminAccountAppeal,
  type PremiumFeatureId,
} from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { F, tap } from '@/components/ui';
import { apiError, timeAgo } from '@/components/bulletins/common';
import { FoilButton, MarbleBackground, Notice, PillTabs, SectionLabel, Skeleton, StateCard, TopBar , useKitStyles } from '@/components/profile/kit';
import { AdminGifLibrary } from '@/components/profile/AdminGifLibrary';
import { AdminStoreProducts } from '@/components/profile/AdminStoreProducts';
import { AdminProhibitedImages } from '@/components/profile/AdminProhibitedImages';
import { AdminBookPromotions } from '@/components/profile/AdminBookPromotions';
import { AdminTaskWorkspace } from '@/components/profile/AdminTaskWorkspace';
import { AdminAccountRestrictions } from '@/components/profile/AdminAccountRestrictions';
import { AdminDirectMessageBlocks } from '@/components/profile/AdminDirectMessageBlocks';
import { AdminChatMemberships } from '@/components/profile/AdminChatMemberships';
import { AdminRetiredStoreAccess } from '@/components/profile/AdminRetiredStoreAccess';
import { AdminStaffRoleAppearance } from '@/components/profile/AdminStaffRoleAppearance';
import { StoreProductImage } from '@/components/store/StoreProductImage';
import { mediaUrl } from '@/components/bulletins/common';
import { actorRequest, go, scoped, useFocusedForeground, useOwnerGuard, withIdentity } from '@/components/profile/hooks';
import { getAdminMenuColumnCount } from '@/lib/responsive-layout';
import { AdminWriterBookReviews } from '@/components/AdminWriterBookReviews';
import { AdminFeedback } from '@/components/profile/AdminFeedback';

const PAGE = 25;
type Tab = 'overview' | 'tasks' | 'accounts' | 'directBlocks' | 'content' | 'reports' | 'feedback' | 'videoReports' | 'history' | 'gifs' | 'premiumRequests' | 'store' | 'promotions' | 'appeals' | 'prohibited' | 'chatRooms' | 'subscriptions' | 'staffAppearance' | 'writerReviews' | 'quoteAnalytics';
const ROLE_LABEL: Record<AdminRole, string> = {
  user: 'Kullanıcı', vip: 'VIP yetkisi', master: 'Master yetkisi', operator: 'Operatör',
  admin: 'Yönetici', management: 'Yönetim', superadmin: 'Süper yönetici',
};
const ROLE_RANK: Record<AdminRole, number> = {
  user: 1, vip: 2, master: 3, operator: 4, admin: 5, management: 6, superadmin: 7,
};
const KINDS: { key: AdminContentKind; label: string }[] = [
  { key: 'book', label: 'Kitaplar' }, { key: 'bulletin', label: 'Bültenler' },
  { key: 'writer_comment', label: 'Yazar yorumları' }, { key: 'bulletin_comment', label: 'Bülten yorumları' },
];
const KIND_ONE: Record<AdminContentKind, string> = { book: 'Kitap', bulletin: 'Bülten', writer_comment: 'Yazar yorumu', bulletin_comment: 'Bülten yorumu' };

type Pending =
  | { type: 'role'; account: AdminAccount; role: AdminRole }
  | { type: 'disable'; account: AdminAccount; disabled: boolean }
  | { type: 'nickname'; account: AdminAccount }
  | { type: 'delete'; account: AdminAccount }
  | { type: 'content'; item: AdminContent; hidden: boolean }
  | { type: 'report'; report: ReaderReport; action: 'dismiss' | 'hide' }
  | { type: 'videoReport'; report: AdminVideoReport; action: 'dismiss' | 'hide' };

function useQ(userId: string | null, live: boolean) {
  return { staleTime: 15_000, refetchOnMount: 'always' as const, refetchInterval: live ? 30_000 : (false as const) , enabled: !!userId };
}


function Pager({ offset, total, next, onChange, loading, id }: { offset: number; total: number; next: number | null; onChange: (o: number) => void; loading: boolean; id: string }) {
  const st = useStStyles();
  const from = total === 0 ? 0 : offset + 1; const to = Math.min(offset + PAGE, total);
  return (
    <View style={st.pager}>
      <PagerBtn icon="chevron-left" label="Önceki sayfa" disabled={offset === 0 || loading} onPress={() => onChange(Math.max(0, offset - PAGE))} testID={id + '-prev'} />
      <Text style={st.pagerText} testID={id + '-range'}>{from}–{to} / {total}</Text>
      <PagerBtn icon="chevron-right" label="Sonraki sayfa" disabled={next == null || loading} onPress={() => next != null && onChange(next)} testID={id + '-next'} />
    </View>
  );
}
function PagerBtn({ icon, label, disabled, onPress, testID }: { icon: keyof typeof Feather.glyphMap; label: string; disabled: boolean; onPress: () => void; testID: string }) {
  const { magazine: P } = useTheme();
  const k = useKitStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
      onPress={() => { tap(); onPress(); }} style={({ pressed }) => [k.round, { opacity: disabled ? 0.35 : pressed ? 0.6 : 1 }]}>
      <Feather name={icon} size={18} color={P.text} />
    </Pressable>
  );
}

/** Admin lists are not searchable; text search lives only in central Keşfet (public fields only). */
function KesfetShortcut({ testID }: { testID: string }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  return (
    <Pressable testID={testID} accessibilityRole="link" accessibilityLabel="Arama için Keşfet'e git" onPress={() => { tap(); go('/search?tab=people'); }}
      style={({ pressed }) => [st.search, { opacity: pressed ? 0.6 : 1 }]}>
      <Feather name="compass" size={16} color={P.muted} />
      <Text style={[st.searchInput, { color: P.muted }]}>Arama yalnızca Keşfet'te yapılır</Text>
      <Feather name="chevron-right" size={16} color={P.muted} />
    </Pressable>
  );
}

function ListSkeleton() {
  return <View style={{ paddingHorizontal: 18, gap: 10 }} accessibilityLabel="Yükleniyor">{[0, 1, 2, 3].map((i) => <Skeleton key={i} w="100%" h={74} r={16} />)}</View>;
}

function Chip({ text, tone = 'plain' }: { text: string; tone?: 'plain' | 'gold' | 'danger' }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const c = tone === 'danger' ? P.danger : tone === 'gold' ? P.gold : P.muted;
  return <View style={[st.chip, { borderColor: c }]}><Text style={[st.chipText, { color: c }]}>{text}</Text></View>;
}

type AdminMenuItem = {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  sub: string;
  testID: string;
  onPress: () => void;
};

function Overview({ o, onTab }: { o: { role: AdminRole; users: number; disabledUsers: number; books: number; bulletins: number; comments: number; hiddenContent: number }; onTab: (t: Tab) => void }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const { width } = useWindowDimensions();
  const columns = getAdminMenuColumnCount(width);
  const tileWidth = `${100 / columns - 2}%` as `${number}%`;
  const cells: { label: string; value: number; icon: keyof typeof Feather.glyphMap; id: string }[] = [
    { label: 'Hesap', value: o.users, icon: 'users', id: 'users' },
    { label: 'Askıdaki hesap', value: o.disabledUsers, icon: 'user-x', id: 'disabled' },
    { label: 'Kitap', value: o.books, icon: 'book', id: 'books' },
    { label: 'Bülten', value: o.bulletins, icon: 'file-text', id: 'bulletins' },
    { label: 'Yorum', value: o.comments, icon: 'message-circle', id: 'comments' },
    { label: 'Gizlenen içerik', value: o.hiddenContent, icon: 'eye-off', id: 'hidden' },
  ];
  const groups: { title: string; items: AdminMenuItem[] }[] = [
    {
      title: 'İş akışı',
      items: [
        { label: 'Görevler', sub: 'Atanan işleri görüntüle ve durumunu güncelle', icon: 'check-square', testID: 'admin-go-tasks', onPress: () => onTab('tasks') },
        { label: 'İşlem geçmişi', sub: 'Yönetici işlemleri ve kayıtlı gerekçeler', icon: 'clock', testID: 'admin-go-history', onPress: () => onTab('history') },
      ],
    },
    {
      title: 'Hesap ve güven',
      items: [
        ...(o.role === 'admin' || o.role === 'management' || o.role === 'superadmin'
          ? [{ label: 'Hesap yönetimi', sub: 'Askı, takma ad ve erişim kısıtlamaları', icon: 'users' as const, testID: 'admin-go-accounts', onPress: () => onTab('accounts') }]
          : []),
        ...(o.role === 'admin' || o.role === 'management' || o.role === 'superadmin'
          ? [{ label: 'Özel mesaj engelleri', sub: 'Engelleyen ve engellenen hesapları incele', icon: 'shield' as const, testID: 'admin-go-direct-blocks', onPress: () => onTab('directBlocks') }]
          : []),
        ...(o.role !== 'operator'
          ? [{ label: 'Engel kaldırma talepleri', sub: 'İtirazları incele ve karar ver', icon: 'shield' as const, testID: 'admin-go-account-appeals', onPress: () => onTab('appeals') }]
          : []),
        ...(o.role !== 'operator'
          ? [{ label: 'Yönetici kademeleri', sub: 'Kullanıcı adı ve rozet renklerini düzenle', icon: 'droplet' as const, testID: 'admin-go-staff-appearance', onPress: () => onTab('staffAppearance') }]
          : []),
      ],
    },
    {
      title: 'İçerik ve yayın',
      items: [
        { label: 'İçerik denetimi', sub: 'Kitap, bülten ve yorumların görünürlüğü', icon: 'eye-off', testID: 'admin-go-content', onPress: () => onTab('content') },
        { label: 'Kitap incelemeleri', sub: 'Yazarın gönderdiği revizyonları incele ve karar ver', icon: 'book-open', testID: 'admin-go-writer-reviews', onPress: () => onTab('writerReviews') },
        { label: 'Yorum şikâyetleri', sub: 'Şikâyetleri incele, kapat veya gizle', icon: 'flag', testID: 'admin-go-reports', onPress: () => onTab('reports') },
        ...(o.role === 'admin' || o.role === 'management' || o.role === 'superadmin'
          ? [{ label: 'Şikayet ve öneriler', sub: 'Kullanıcı gönderimlerini yanıtla ve durumunu güncelle', icon: 'message-circle' as const, testID: 'admin-go-feedback', onPress: () => onTab('feedback') }]
          : []),
        { label: 'Video bildirimleri', sub: 'Bildirilen kayıtları incele', icon: 'video', testID: 'admin-go-video-reports', onPress: () => onTab('videoReports') },
        { label: 'Yasaklı paylaşımlar', sub: 'Yasaklı görsel kayıtlarını yönet', icon: 'image', testID: 'admin-go-prohibited', onPress: () => onTab('prohibited') },
        { label: 'Kitap tanıtım talepleri', sub: 'Tanıtım süresi ve yayın talepleri', icon: 'book-open', testID: 'admin-go-promotions', onPress: () => onTab('promotions') },
        ...(o.role !== 'operator'
          ? [{ label: 'Görsel Hikâyeler', sub: 'Yazar erişimi, talepler ve içerik denetimi', icon: 'book' as const, testID: 'admin-go-visual-stories', onPress: () => go('/admin-visual-stories') }]
          : []),
      ],
    },
    {
      title: 'Raporlar',
      items: o.role !== 'operator'
        ? [{
            label: 'Alıntı kartı analitiği',
            sub: 'Android paylaşımlarını 7, 30 veya 90 günlük aralıkta gör',
            icon: 'bar-chart-2',
            testID: 'admin-go-quote-card-analytics',
            onPress: () => onTab('quoteAnalytics'),
          }]
        : [],
    },
    {
      title: 'Topluluk araçları',
      items: [
        ...(o.role === 'superadmin'
          ? [
              { label: 'Afilli Bot', sub: 'Bot profili ve yönetim ayarları', icon: 'message-circle' as const, testID: 'admin-go-ai-bot', onPress: () => go('/ai-bot-admin') },
              { label: 'Sohbet odaları', sub: 'Oda yönetimi ve moderasyon', icon: 'message-circle' as const, testID: 'admin-go-chat-rooms', onPress: () => onTab('chatRooms') },
            ]
          : []),
        ...(o.role !== 'operator'
          ? [{ label: 'GIF kitaplığı', sub: 'Sohbetlerde kullanılacak GIF’leri yönet', icon: 'film' as const, testID: 'admin-go-gifs', onPress: () => onTab('gifs') }]
          : []),
      ],
    },
    {
      title: 'Üyelik ve mağaza',
      items: [
        { label: 'Abonelik talepleri', sub: 'Plan ve özellik taleplerini incele', icon: 'award', testID: 'admin-go-premium', onPress: () => onTab('premiumRequests') },
        ...(o.role === 'superadmin'
          ? [{ label: 'VIP / Premium sohbet üyelikleri', sub: 'Paketleri ve doğrulanmış talepleri yönet', icon: 'award' as const, testID: 'admin-go-subscriptions', onPress: () => onTab('subscriptions') }]
          : []),
        { label: 'Mağaza ve ürün kataloğu', sub: 'Ürünleri, talepleri ve mağaza durumunu yönet', icon: 'shopping-bag', testID: 'admin-go-store', onPress: () => onTab('store') },
      ],
    },
    {
      title: 'Ortak ayarlar',
      items: [
        { label: 'Instagram bağlantısı', sub: 'Tüm profillerde görünen ortak hesap', icon: 'instagram', testID: 'admin-go-settings', onPress: () => go('/social-admin') },
      ],
    },
  ];
  return (
    <View style={{ gap: 14 }}>
      <View style={st.grid}>
        {cells.map((c) => (
          <View key={c.id} style={st.cell} testID={'admin-stat-' + c.id} accessible accessibilityLabel={`${c.label}: ${c.value}`}>
            <Feather name={c.icon} size={16} color={P.gold} />
            <Text style={st.cellValue}>{c.value.toLocaleString('tr-TR')}</Text>
            <Text style={st.cellLabel}>{c.label}</Text>
          </View>
        ))}
      </View>
      {groups.filter((group) => group.items.length > 0).map((group) => (
        <View key={group.title} style={st.menuGroup}>
          <Text accessibilityRole="header" style={st.menuGroupTitle}>{group.title}</Text>
          <View style={st.menuGrid}>
            {group.items.map((item) => (
              <NavTile key={item.testID} {...item} width={tileWidth} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}
function NavTile({ icon, label, sub, onPress, testID, width }: AdminMenuItem & { width: `${number}%` }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${label}. ${sub}`} onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [st.navTile, { width, backgroundColor: pressed ? P.input : P.card, borderColor: pressed ? P.gold : P.border }]}>
      <Feather name={icon} size={18} color={P.gold} />
      <View style={st.navTileCopy}><Text style={st.navTileTitle}>{label}</Text><Text style={st.navTileSub}>{sub}</Text></View>
      <Feather name="chevron-right" size={16} color={P.muted} />
    </Pressable>
  );
}

function Accounts({ userId, live, onAct, role }: { userId: string; live: boolean; onAct: (p: Pending) => void; role: AdminRole }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [offset, setOffset] = useState(0);
  const params = { offset };
  const list = useGetAdminAccounts(params, { request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetAdminAccountsQueryKey(params), userId) } });
  useEffect(() => {
    if (list.data && offset > 0 && offset >= list.data.total) {
      setOffset(Math.max(0, Math.floor((list.data.total - 1) / PAGE) * PAGE));
    }
  }, [list.data?.total, offset]);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View style={{ gap: 12 }}>
      <KesfetShortcut testID="admin-accounts-kesfet" />
      {list.isLoading && !list.data ? <ListSkeleton /> : list.isError && !list.data ? (
        <StateCard icon="wifi-off" title="Hesaplar yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-accounts-retry', onPress: () => list.refetch() }} />
      ) : list.data && list.data.items.length === 0 ? (
        <StateCard icon="user" title="Henüz hesap yok" text="Kayıt olan hesaplar burada listelenir." testID="admin-accounts-empty" />
      ) : list.data ? (<>
        <View style={k.card}>
          {list.data.items.map((a) => {
            const self = a.id === userId; const expanded = open === a.id;
            const canManageTarget = role === 'superadmin' || ROLE_RANK[role] > ROLE_RANK[a.role];
            const canAssign = role === 'superadmin' || role === 'management' || role === 'admin';
            const assignableRoles = (['user', 'vip', 'master', 'operator', 'admin', 'management', 'superadmin'] as AdminRole[])
              .filter((candidate) => candidate !== a.role && (role === 'superadmin' || ROLE_RANK[candidate] < ROLE_RANK[role]));
            return (
              <View key={a.id} style={st.item} testID={'admin-account-' + a.id}>
                <Pressable onPress={() => { tap(); setOpen(expanded ? null : a.id); }} accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={`${a.nickname} hesabı işlemleri`} style={{ gap: 4 }}>
                  <View style={st.itemHead}>
                    <StyledNickname style={[st.rowTitle, { flex: 1 }]} numberOfLines={1}
                      staff={a.staff}>{a.nickname}{self ? ' (sen)' : ''}</StyledNickname>
                    <Feather name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={P.muted} />
                  </View>
                  <Text style={st.rowSub} numberOfLines={1}>{a.email}</Text>
                  <View style={st.chips}>
                    <Chip text={`Hesap rolü · ${ROLE_LABEL[a.role]}`} tone={a.role === 'user' ? 'plain' : 'gold'} />
                    {a.disabled ? <Chip text="Askıda" tone="danger" /> : null}
                    <Chip text={a.emailVerified ? 'E-posta doğrulandı' : 'E-posta doğrulanmadı'} />
                    <Text style={st.meta}>{new Date(a.createdAt).toLocaleDateString('tr-TR')}</Text>
                  </View>
                </Pressable>
                {expanded ? (
                  <>
                  <View style={st.actions}>
                    {self ? <Text style={st.rowSub}>Kendi rolünü değiştiremez veya hesabını askıya alamazsın.</Text> : null}
                    {!canManageTarget ? <Text style={st.rowSub}>Yalnızca daha alt kademedeki hesaplar yönetilebilir.</Text> : null}
                    {canAssign && canManageTarget ? assignableRoles.map((r) => {
                      const blocked = self || (a.disabled && r !== 'user');
                      return <SmallBtn key={r} icon="award" label={`${ROLE_LABEL[r]} yap`} disabled={blocked} testID={`admin-role-${r}-${a.id}`} onPress={() => onAct({ type: 'role', account: a, role: r })} />;
                    }) : null}
                    {a.disabled && a.role === 'user' ? null : a.disabled ? <Text style={st.rowSub}>Askıdaki hesaplara yetki verilemez.</Text> : null}
                    {canManageTarget ? <SmallBtn icon={a.disabled ? 'user-check' : 'user-x'} label={a.disabled ? 'Askıyı kaldır' : 'Askıya al'} danger={!a.disabled} disabled={self} testID={'admin-disable-' + a.id} onPress={() => onAct({ type: 'disable', account: a, disabled: !a.disabled })} /> : null}
                    {canManageTarget ? <SmallBtn icon="edit-2" label="Takma adı değiştir" testID={'admin-nickname-' + a.id} onPress={() => onAct({ type: 'nickname', account: a })} /> : null}
                    {role === 'superadmin' ? <SmallBtn icon="trash-2" label="Hesabı ve içeriklerini sil" danger disabled={self} testID={'admin-delete-' + a.id} onPress={() => onAct({ type: 'delete', account: a })} /> : null}
                  </View>
                  {canManageTarget ? <AdminAccountRestrictions userId={userId} targetId={a.id} /> : null}
                  </>
                ) : null}
              </View>
            );
          })}
        </View>
        <Pager id="admin-accounts" offset={offset} total={list.data.total} next={list.data.nextOffset} onChange={setOffset} loading={list.isFetching} />
      </>) : null}
    </View>
  );
}

const QUOTE_ANALYTICS_RANGES: { days: 7 | 30 | 90; label: string }[] = [
  { days: 7, label: '7 gün' },
  { days: 30, label: '30 gün' },
  { days: 90, label: '90 gün' },
];

function QuoteCardAnalytics({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const params = { days };
  const report = useGetAdminQuoteCardAnalytics(params, {
    request: actorRequest(userId),
    query: { ...useQ(userId, live), queryKey: scoped(getGetAdminQuoteCardAnalyticsQueryKey(params), userId) },
  });

  return (
    <View style={{ paddingHorizontal: 18, gap: 12 }}>
      <SectionLabel>Android alıntı kartı paylaşımları</SectionLabel>
      <Notice text="Yalnızca toplam sayılar gösterilir. Alıntı metni, kitap adı ve hesap bilgisi rapora dahil değildir." />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {QUOTE_ANALYTICS_RANGES.map((range) => {
          const selected = range.days === days;
          return (
            <Pressable
              key={range.days}
              testID={`admin-quote-analytics-range-${range.days}`}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => { tap(); setDays(range.days); }}
              style={[st.kind, selected && { backgroundColor: P.text, borderColor: P.text }]}
            >
              <Text style={[st.kindText, selected && { color: P.card }]}>{range.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {report.isLoading && !report.data ? <ListSkeleton /> : report.isError && !report.data ? (
        <StateCard
          icon="wifi-off"
          title="Rapor yüklenemedi"
          text={apiError(report.error, 'Bağlantı yok, tekrar dene.')}
          action={{ label: 'Tekrar dene', testID: 'admin-quote-analytics-retry', onPress: () => report.refetch() }}
        />
      ) : report.data ? (
        <View style={k.card} testID="admin-quote-analytics-report">
          <View style={[st.item, { borderTopWidth: 0 }]}>
            <Text style={st.cellValue} testID="admin-quote-analytics-total">
              {report.data.totalPosts.toLocaleString('tr-TR')}
            </Text>
            <Text style={st.rowSub}>Android alıntı kartı paylaşımı</Text>
            <Text style={st.meta}>{report.data.from} – {report.data.through} · UTC</Text>
          </View>
          {report.data.daily.map((day) => (
            <View key={day.date} style={[st.item, st.itemHead]} testID={`admin-quote-analytics-day-${day.date}`}>
              <Text style={[st.rowSub, { flex: 1 }]}>
                {new Date(`${day.date}T00:00:00Z`).toLocaleDateString('tr-TR', {
                  day: 'numeric',
                  month: 'short',
                  timeZone: 'UTC',
                })}
              </Text>
              <Text style={st.rowTitle}>{day.posts.toLocaleString('tr-TR')}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function SmallBtn({ icon, label, onPress, disabled, danger, testID }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void; disabled?: boolean; danger?: boolean; testID: string }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const c = danger ? P.danger : P.text;
  return (
    <Pressable testID={testID} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
      onPress={() => { tap(); onPress(); }} style={({ pressed }) => [st.small, { borderColor: danger ? P.danger : P.border, opacity: disabled ? 0.35 : pressed ? 0.6 : 1 }]}>
      <Feather name={icon} size={14} color={c} /><Text style={[st.smallText, { color: c }]}>{label}</Text>
    </Pressable>
  );
}

function Content({ userId, live, onAct }: { userId: string; live: boolean; onAct: (p: Pending) => void }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [kind, setKind] = useState<AdminContentKind>('book');
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(0), [kind]);
  const params = { kind, offset };
  const list = useGetAdminContent(params, { request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetAdminContentQueryKey(params), userId) } });
  return (
    <View style={{ gap: 12 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 18, gap: 8 }}>
        {KINDS.map((x) => {
          const on = x.key === kind;
          return (
            <Pressable key={x.key} testID={'admin-kind-' + x.key} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => { tap(); setKind(x.key); }}
              style={[st.kind, on && { backgroundColor: P.text, borderColor: P.text }]}>
              <Text style={[st.kindText, on && { color: P.card }]}>{x.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <KesfetShortcut testID="admin-content-kesfet" />
      {kind === 'book' ? <BookRemovalHealthCard userId={userId} live={live} /> : null}
      {kind === 'book' ? <Notice text="Taslak kitaplarda yalnızca künye bilgisi görünür; özel metinler yönetici panelinde açılmaz veya düzenlenmez." /> : null}
      {list.isLoading && !list.data ? <ListSkeleton /> : list.isError && !list.data ? (
        <StateCard icon="wifi-off" title="İçerik yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-content-retry', onPress: () => list.refetch() }} />
      ) : list.data && list.data.items.length === 0 ? (
        <StateCard icon="inbox" title="Burada içerik yok" text="Bu türde denetlenecek içerik henüz yok." testID="admin-content-empty" />
      ) : list.data ? (<>
        <View style={k.card}>
          {list.data.items.map((c) => (
            <View key={c.id} style={[st.item, c.hidden && { backgroundColor: P.input }]} testID={'admin-content-' + c.id}>
              <View style={st.itemHead}>
                <Text style={[st.rowTitle, { flex: 1 }]} numberOfLines={2}>{c.title || KIND_ONE[c.kind]}</Text>
                {c.hidden ? <Chip text="Gizli" tone="danger" /> : null}
              </View>
              <Text style={st.rowSub} numberOfLines={1}>{c.author} · {timeAgo(c.createdAt)}{c.publication ? ' · ' + (c.publication === 'draft' ? 'Taslak' : c.publication === 'published' ? 'Yayında' : c.publication === 'removed' ? 'Yayından kaldırıldı' : c.publication === 'scheduled' ? 'Kaldırma planlandı' : c.publication) : ''}</Text>
              {c.body ? <Text style={st.body} numberOfLines={3}>{c.body}</Text> : null}
              <View style={st.actions}>
                {c.kind !== 'book' || c.hidden ? <SmallBtn icon={c.hidden ? 'eye' : 'eye-off'} label={c.hidden ? 'Geri getir' : 'Gizle'} danger={!c.hidden} testID={'admin-moderate-' + c.id} onPress={() => onAct({ type: 'content', item: c, hidden: !c.hidden })} /> : null}
              </View>
              {c.kind === 'book' ? <BookPublicationManager bookId={c.id} title={c.title} userId={userId} live={live} /> : null}
            </View>
          ))}
        </View>
        <Pager id="admin-content" offset={offset} total={list.data.total} next={list.data.nextOffset} onChange={setOffset} loading={list.isFetching} />
      </>) : null}
    </View>
  );
}

const REASON_LABEL: Record<ReaderReport['reason'], string> = { spam: 'Spam', abuse: 'Hakaret / taciz', other: 'Diğer' };
const STATUS_LABEL: Record<ReaderReport['status'], string> = { pending: 'Bekliyor', dismissed: 'Kapatıldı', hidden: 'Gizlendi' };
const REPORT_FILTERS: { key: GetReaderReportsStatus; label: string }[] = [
  { key: 'pending', label: 'Bekleyenler' }, { key: 'dismissed', label: 'Kapatılanlar' }, { key: 'hidden', label: 'Gizlenenler' },
];
const VIDEO_REPORT_REASON_LABEL: Record<AdminVideoReport['reason'], string> = {
  spam: 'Spam veya yanıltıcı', harassment: 'Taciz veya nefret söylemi',
  sexual_content: 'Uygunsuz cinsel içerik', violence: 'Şiddet veya tehlikeli davranış',
  copyright: 'Telif hakkı ihlali', other: 'Diğer kural ihlali',
};

function Reports({ userId, live, onAct }: { userId: string; live: boolean; onAct: (p: Pending) => void }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [status, setStatus] = useState<GetReaderReportsStatus>('pending');
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  useEffect(() => setCursors([undefined]), [status]);
  const cursor = cursors[cursors.length - 1];
  const params = cursor ? { status, cursor } : { status };
  const list = useGetReaderReports(params, { request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetReaderReportsQueryKey(params), userId) } });
  return (
    <View style={{ gap: 12 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 18, gap: 8 }}>
        {REPORT_FILTERS.map((x) => {
          const on = x.key === status;
          return (
            <Pressable key={x.key} testID={'admin-reports-' + x.key} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => { tap(); setStatus(x.key); }}
              style={[st.kind, on && { backgroundColor: P.text, borderColor: P.text }]}>
              <Text style={[st.kindText, on && { color: P.card }]}>{x.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {list.isLoading && !list.data ? <ListSkeleton /> : list.isError && !list.data ? (
        <StateCard icon="wifi-off" title="Şikâyetler yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-reports-retry', onPress: () => list.refetch() }} />
      ) : list.data && list.data.items.length === 0 ? (
        <StateCard icon="flag" title={status === 'pending' ? 'Bekleyen şikâyet yok' : 'Burada kayıt yok'} text="Okurların şikâyet ettiği yorumlar burada incelenir." testID="admin-reports-empty" />
      ) : list.data ? (<>
        <View style={k.card}>
          {list.data.items.map((r) => (
            <View key={r.id} style={st.item} testID={'admin-report-' + r.id}>
              <View style={st.itemHead}>
                <Text style={[st.rowTitle, { flex: 1 }]} numberOfLines={1}>{r.author.nickname} yorumu</Text>
                <Chip text={STATUS_LABEL[r.status]} tone={r.status === 'pending' ? 'gold' : r.status === 'hidden' ? 'danger' : 'plain'} />
              </View>
              <Text style={st.body} numberOfLines={5}>"{r.body}"</Text>
              <View style={st.chips}>
                <Chip text={REASON_LABEL[r.reason]} tone="danger" />
                <Chip text={r.paragraphId ? 'Paragraf yorumu' : r.chapterId ? 'Bölüm yorumu' : 'Genel kitap yorumu'} />
                <Text style={st.meta}>{timeAgo(r.createdAt)}</Text>
              </View>
              <Text style={st.rowSub}>Şikâyet eden: {r.reporter.nickname}{r.details ? ' · ' + r.details : ''}</Text>
              <View style={st.actions}>
                <SmallBtn icon="book-open" label="Kitapta aç" testID={'admin-report-open-' + r.id}
                  onPress={() => go(('/authored-book/' + r.bookId + '?focusComment=' + r.commentId + (r.chapterId ? '&chapter=' + r.chapterId : '')) as string)} />
                {r.status === 'pending' ? <>
                  <SmallBtn icon="check" label="Şikâyeti kapat" testID={'admin-report-dismiss-' + r.id} onPress={() => onAct({ type: 'report', report: r, action: 'dismiss' })} />
                  <SmallBtn icon="eye-off" label="Yorumu gizle" danger testID={'admin-report-hide-' + r.id} onPress={() => onAct({ type: 'report', report: r, action: 'hide' })} />
                </> : null}
              </View>
            </View>
          ))}
        </View>
        <View style={st.pager}>
          <PagerBtn icon="chevron-left" label="Önceki sayfa" disabled={cursors.length <= 1 || list.isFetching} onPress={() => setCursors(c => c.slice(0, -1))} testID="admin-reports-prev" />
          <Text style={st.pagerText}>Sayfa {cursors.length}</Text>
          <PagerBtn icon="chevron-right" label="Sonraki sayfa" disabled={!list.data.nextCursor || list.isFetching} onPress={() => { const n = list.data?.nextCursor; if (n) setCursors(c => [...c, n]); }} testID="admin-reports-next" />
        </View>
      </>) : null}
    </View>
  );
}

function VideoReports({ userId, live, onAct }: { userId: string; live: boolean; onAct: (p: Pending) => void }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [status, setStatus] = useState<AdminVideoReport['status']>('pending');
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(0), [status]);
  const params = { status, offset };
  const list = useGetAdminVideoReports(params, {
    request: actorRequest(userId),
    query: { ...useQ(userId, live), queryKey: scoped(getGetAdminVideoReportsQueryKey(params), userId) },
  });
  const filters: { key: AdminVideoReport['status']; label: string }[] = [
    { key: 'pending', label: 'Bekleyenler' }, { key: 'dismissed', label: 'Kapatılanlar' }, { key: 'hidden', label: 'Gizlenenler' },
  ];
  return (
    <View style={{ gap: 12 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 18, gap: 8 }}>
        {filters.map((x) => {
          const selected = x.key === status;
          return (
            <Pressable key={x.key} testID={'admin-video-reports-' + x.key} accessibilityRole="tab" accessibilityState={{ selected }}
              onPress={() => { tap(); setStatus(x.key); }}
              style={[st.kind, selected && { backgroundColor: P.text, borderColor: P.text }]}>
              <Text style={[st.kindText, selected && { color: P.card }]}>{x.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {list.isLoading && !list.data ? <ListSkeleton /> : list.isError && !list.data ? (
        <StateCard icon="wifi-off" title="Video bildirimleri yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-video-reports-retry', onPress: () => list.refetch() }} />
      ) : list.data && list.data.items.length === 0 ? (
        <StateCard icon="inbox" title={status === 'pending' ? 'Bekleyen video bildirimi yok' : 'Burada kayıt yok'} text="Okurların bildirdiği videolar burada incelenir." testID="admin-video-reports-empty" />
      ) : list.data ? (<>
        <View style={k.card}>
          {list.data.items.map((report) => (
            <View key={report.id} style={st.item} testID={'admin-video-report-' + report.id}>
              <View style={st.itemHead}>
                <Text style={[st.rowTitle, { flex: 1 }]} numberOfLines={2}>{report.caption || 'Açıklamasız video'}</Text>
                <Chip text={report.status === 'pending' ? 'Bekliyor' : report.status === 'hidden' ? 'Gizlendi' : 'Kapatıldı'}
                  tone={report.status === 'pending' ? 'gold' : report.status === 'hidden' ? 'danger' : 'plain'} />
              </View>
              <Text style={st.rowSub}>Yükleyen: {report.authorNickname}</Text>
              <View style={st.chips}>
                <Chip text={VIDEO_REPORT_REASON_LABEL[report.reason]} tone="danger" />
                {report.duplicateCount > 0 ? <Chip text={`${report.duplicateCount} yinelenen gönderim`} /> : null}
                <Text style={st.meta}>{timeAgo(report.createdAt)}</Text>
              </View>
              <Text style={st.rowSub}>Bildiren: {report.reporterNickname || 'Silinmiş hesap'}{report.details ? ` · ${report.details}` : ''}</Text>
              {report.decisionReason ? <Text style={st.rowSub}>Yönetici notu: {report.decisionReason}</Text> : null}
              <View style={st.actions}>
                {!report.moderationHidden ? <SmallBtn icon="play" label="Videoyu aç" testID={'admin-video-report-open-' + report.id}
                  onPress={() => go(('/video/' + report.videoId) as string)} /> : <Text style={st.meta}>Video gizli</Text>}
                {report.status === 'pending' ? <>
                  <SmallBtn icon="check" label="Bildirimi kapat" testID={'admin-video-report-dismiss-' + report.id}
                    onPress={() => onAct({ type: 'videoReport', report, action: 'dismiss' })} />
                  <SmallBtn icon="eye-off" label="Videoyu gizle" danger testID={'admin-video-report-hide-' + report.id}
                    onPress={() => onAct({ type: 'videoReport', report, action: 'hide' })} />
                </> : null}
              </View>
            </View>
          ))}
        </View>
        <Pager id="admin-video-reports" offset={offset} total={list.data.total} next={list.data.nextOffset}
          onChange={setOffset} loading={list.isFetching} />
      </>) : null}
    </View>
  );
}

function History({ userId, live }: { userId: string; live: boolean }) {
  const st = useStStyles();
  const k = useKitStyles();
  const [offset, setOffset] = useState(0);
  const params = { offset };
  const list = useGetAdminHistory(params, { request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetAdminHistoryQueryKey(params), userId) } });
  if (list.isLoading && !list.data) return <ListSkeleton />;
  if (list.isError && !list.data) return <StateCard icon="wifi-off" title="Geçmiş yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-history-retry', onPress: () => list.refetch() }} />;
  if (!list.data) return null;
  if (list.data.items.length === 0) return <StateCard icon="clock" title="Henüz işlem yok" text="Yönetici işlemleri gerekçeleriyle birlikte burada kayıt altına alınır." testID="admin-history-empty" />;
  return (
    <View style={{ gap: 12 }}>
      <View style={k.card}>
        {list.data.items.map((h) => (
          <View key={h.id} style={st.item} testID={'admin-history-' + h.id}>
            <View style={st.itemHead}>
              <Text style={[st.rowTitle, { flex: 1 }]} numberOfLines={1}>{h.action === 'account.delete' ? 'Hesap ve içerikleri silindi' : h.action}</Text>
              <Text style={st.meta}>{new Date(h.createdAt).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}</Text>
            </View>
            <Text style={st.rowSub} numberOfLines={1}>{h.actor} · {h.targetType} · {h.targetId}</Text>
            <Text style={st.body}>"{h.reason}"</Text>
          </View>
        ))}
      </View>
      <Pager id="admin-history" offset={offset} total={list.data.total} next={list.data.nextOffset} onChange={setOffset} loading={list.isFetching} />
    </View>
  );
}

function PremiumApplications({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const params = { offset };
  const billing = useGetPremiumConfig({ request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetPremiumConfigQueryKey(), userId) } });
  const billingActive = billing.data?.billingEnabled === true;
  const list = useGetAdminPremiumApplications(params, { request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetAdminPremiumApplicationsQueryKey(params), userId) } });
  const decision = useDecideAdminPremiumApplication({ request: actorRequest(userId) });
  const [reason, setReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const decide = async (id: string, choice: 'paid' | 'free' | 'reject') => {
    if (reason.trim().length < 3 || busyId) { setError('Gerekçe en az 3 karakter olmalı.'); return; }
    setBusyId(id); setError(''); setNotice('');
    try {
      await decision.mutateAsync({ id, data: { decision: choice, reason: reason.trim() } });
      await qc.invalidateQueries({ queryKey: scoped(getGetAdminPremiumApplicationsQueryKey(params), userId) });
      setReason('');
      setNotice(choice === 'paid' ? 'Başvuru ücretli plan için onaylandı.' : choice === 'free' ? 'Başvuru ücretsiz olarak onaylandı.' : 'Başvuru reddedildi.');
    } catch (e) { setError(apiError(e, 'Karar kaydedilemedi. Yeniden dene.')); }
    finally { setBusyId(null); }
  };
  if (list.isLoading && !list.data) return <ListSkeleton />;
  if (list.isError && !list.data) return <StateCard icon="wifi-off" title="Premium başvuruları yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-premium-retry', onPress: () => void list.refetch() }} />;
  if (!list.data) return null;
  if (!list.data.items.length) return <StateCard icon="award" title="Başvuru yok" text="Yeni Premium başvuruları burada görünür." testID="admin-premium-empty" />;
  return <View style={{ gap: 10, paddingHorizontal: 18 }}>
    {error ? <Notice tone="error" text={error} /> : null}
    {notice ? <Notice text={notice} /> : null}
    <TextInput testID="admin-premium-reason" value={reason} onChangeText={setReason} placeholder="Karar gerekçesi (en az 3 karakter)" placeholderTextColor={P.muted} style={[st.searchInput, { borderWidth: 1, borderColor: P.border, borderRadius: 12, paddingHorizontal: 12, backgroundColor: P.card }]} />
    <View style={k.card}>
      {list.data.items.map((app) => <View key={app.id} testID={'admin-premium-' + app.id} style={st.item}>
        <View style={st.itemHead}><Text style={[st.rowTitle, { flex: 1 }]}>{app.nickname}</Text><Chip text={app.status === 'paid_approved' ? billingActive ? 'Kullanıcıdan ödeme bekleniyor' : 'Eski ödeme · yönetici kararı' : app.status === 'pending' ? 'Bekliyor' : app.status} tone={app.status === 'pending' || app.status === 'paid_approved' && !billingActive ? 'gold' : 'plain'} /></View>
        <Text style={st.rowSub}>{app.email} · Hesap: {app.userId}</Text>
        <Text style={st.rowSub}>{app.packageIdentifier ? `Plan: ${app.planName} · ${app.packageIdentifier}` : `Başvuru: ${app.planName}`}</Text>
        <Text style={st.meta}>Başvuru: {new Date(app.createdAt).toLocaleString('tr-TR')}</Text>
        {app.status === 'pending' ? <View style={st.actions}>
          {billingActive ? <SmallBtn icon="credit-card" label={busyId === app.id ? 'Kaydediliyor…' : 'Ücretli onayla'} disabled={!!busyId} testID={'admin-premium-paid-' + app.id} onPress={() => void decide(app.id, 'paid')} /> : null}
          <SmallBtn icon="check" label="Ücretsiz onayla" disabled={!!busyId} testID={'admin-premium-free-' + app.id} onPress={() => void decide(app.id, 'free')} />
          <SmallBtn icon="x" label="Reddet" danger disabled={!!busyId} testID={'admin-premium-reject-' + app.id} onPress={() => void decide(app.id, 'reject')} />
        </View> : app.status === 'paid_approved' && !billingActive ? <>
          <Text style={st.rowSub}>Bu eski ödeme bekleyen kayıttır. Ücret alınmaz; yönetici ücretsiz onay verebilir veya reddedebilir.</Text>
          <View style={st.actions}>
            <SmallBtn icon="check" label="Ücretsiz onayla" disabled={!!busyId} testID={'admin-premium-free-' + app.id} onPress={() => void decide(app.id, 'free')} />
            <SmallBtn icon="x" label="Reddet" danger disabled={!!busyId} testID={'admin-premium-reject-' + app.id} onPress={() => void decide(app.id, 'reject')} />
          </View>
        </> : app.status === 'paid_approved' ? <Text style={st.rowSub}>Onaylandı; satın alma için kullanıcı bekleniyor.</Text> : null}
      </View>)}
    </View>
    <Pager id="admin-premium" offset={offset} total={list.data.total} next={list.data.nextOffset} onChange={setOffset} loading={list.isFetching} />
  </View>;
}

const FEATURE_TITLE: Record<PremiumFeatureId, string> = {
  profile_frame: 'Profil çerçeveleri',
  profile_background: 'Profil arka planları',
  chat_effect: 'Sohbet efektleri',
  store_design: 'Mağaza görünümleri',
  username_color: 'Kullanıcı adı renkleri',
  username_effect: 'Kullanıcı adı efektleri',
};

function PremiumFeatureRequests({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const params = { offset };
  const billing = useGetPremiumConfig({ request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetPremiumConfigQueryKey(), userId) } });
  const billingActive = billing.data?.billingEnabled === true;
  const list = useGetAdminPremiumFeatureRequests(params, {
    request: actorRequest(userId),
    query: { ...useQ(userId, live), queryKey: scoped(getGetAdminPremiumFeatureRequestsQueryKey(params), userId) },
  });
  const decision = useDecideAdminPremiumFeatureRequest({ request: actorRequest(userId) });
  const decide = async (id: string, choice: 'paid' | 'free' | 'reject') => {
    const reason = (reasons[id] ?? '').trim();
    if (reason.length < 3 || busyId) {
      setError('Her talep için gerekçe en az 3 karakter olmalı.');
      return;
    }
    setBusyId(id); setError(''); setNotice('');
    try {
      const result = await decision.mutateAsync({ id, data: { decision: choice, reason } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: scoped(getGetAdminPremiumFeatureRequestsQueryKey(params), userId) }),
        qc.invalidateQueries({ queryKey: scoped(getGetAdminPremiumApplicationsQueryKey({ offset: 0 }), userId) }),
      ]);
      setNotice(result.status === 'payment_pending'
        ? 'Bu eski mağaza ödeme talebi için ücretli onay kapalı.'
        : choice === 'free' ? 'Ücretsiz özellikler kullanıcı hesabına tanımlandı.' : 'Talep reddedildi.');
      setReasons((current) => { const next = { ...current }; delete next[id]; return next; });
    } catch (e) { setError(apiError(e, 'Karar kaydedilemedi. Yeniden dene.')); }
    finally { setBusyId(null); }
  };
  if (list.isLoading && !list.data) return <ListSkeleton />;
  if (list.isError && !list.data) return <StateCard icon="wifi-off" title="Abonelik talepleri yüklenemedi"
    text={apiError(list.error, 'Bağlantı yok, tekrar dene.')}
    action={{ label: 'Tekrar dene', testID: 'admin-premium-feature-retry', onPress: () => void list.refetch() }} />;
  if (!list.data) return null;
  if (!list.data.items.length) return <StateCard icon="award" title="Abonelik talebi yok"
    text="Kullanıcıların gönderdiği özellik talepleri burada görünür." testID="admin-premium-feature-empty" />;
  return <View style={{ gap: 10, paddingHorizontal: 18 }}>
    {error ? <Notice tone="error" text={error} /> : null}
    {notice ? <Notice text={notice} /> : null}
    <View style={k.card}>
      {list.data.items.map((request) => {
        const titles = request.featureIds.map((id) => FEATURE_TITLE[id] ?? id);
        const label = request.status === 'pending' ? 'Beklemede'
          : request.status === 'payment_pending' ? 'Ödeme bekleniyor'
            : request.status === 'approved' ? 'Onaylandı' : 'Reddedildi';
        return <View key={request.id} testID={'admin-premium-feature-' + request.id} style={st.item}>
          <View style={st.itemHead}>
            <Text style={[st.rowTitle, { flex: 1 }]}>{request.nickname}</Text>
            <Chip text={label} tone={request.status === 'pending' ? 'gold' : 'plain'} />
          </View>
          <Text style={st.rowSub}>{request.email || 'E-posta bilgisi yok'} · Hesap: {request.userId}</Text>
          <Text style={st.rowSub}>Talep edilen: {titles.join(' · ')}</Text>
          {request.planName ? <Text style={st.rowSub}>Premium planı: {request.planName}</Text> : null}
          <Text style={st.meta}>Başvuru: {new Date(request.createdAt).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}</Text>
          {request.status === 'pending' ? <>
            <TextInput testID={'admin-premium-feature-reason-' + request.id}
              value={reasons[request.id] ?? ''} onChangeText={(value) => setReasons((current) => ({ ...current, [request.id]: value }))}
              maxLength={300} multiline placeholder="Karar gerekçesi (en az 3 karakter)"
              placeholderTextColor={P.muted}
              style={[st.searchInput, { minHeight: 64, textAlignVertical: 'top', borderWidth: 1, borderColor: P.border, borderRadius: 12, padding: 10, backgroundColor: P.card }]} />
            <View style={st.actions}>
              {billingActive ? <SmallBtn icon="credit-card" label={busyId === request.id ? 'Kaydediliyor…' : 'Ücretli onayla'}
                disabled={!!busyId} testID={'admin-premium-feature-paid-' + request.id} onPress={() => void decide(request.id, 'paid')} />
                : null}
              <SmallBtn icon="check" label="Ücretsiz onayla" disabled={!!busyId}
                testID={'admin-premium-feature-free-' + request.id} onPress={() => void decide(request.id, 'free')} />
              <SmallBtn icon="x" label="Reddet" danger disabled={!!busyId}
                testID={'admin-premium-feature-reject-' + request.id} onPress={() => void decide(request.id, 'reject')} />
            </View>
          </> : request.status === 'payment_pending'
            ? <Text style={st.rowSub}>{billingActive ? 'Ödeme tamamlanana kadar özellikler etkinleştirilmez.' : 'Eski mağaza ödeme kaydıdır; yeni uygulama içi ödeme alınmaz.'}</Text>
            : null}
        </View>;
      })}
    </View>
    <Pager id="admin-premium-feature" offset={offset} total={list.data.total} next={list.data.nextOffset}
      onChange={setOffset} loading={list.isFetching} />
  </View>;
}

function VideoPublishAccessRequests({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const params = { offset };
  const list = useGetAdminVideoPublishAccessRequests(params, {
    request: actorRequest(userId),
    query: { ...useQ(userId, live), queryKey: scoped(getGetAdminVideoPublishAccessRequestsQueryKey(params), userId) },
  });
  const decision = useDecideAdminVideoPublishAccessRequest({ request: actorRequest(userId) });
  const decide = async (id: string, choice: 'approve' | 'reject') => {
    const reason = (reasons[id] ?? '').trim();
    if (reason.length < 3 || busyId) {
      setError('Karar gerekçesi en az 3 karakter olmalı.');
      return;
    }
    setBusyId(id); setError(''); setNotice('');
    try {
      await decision.mutateAsync({ id, data: { decision: choice, reason } });
      await qc.invalidateQueries({ queryKey: scoped(getGetAdminVideoPublishAccessRequestsQueryKey(params), userId) });
      setReasons((current) => { const next = { ...current }; delete next[id]; return next; });
      setNotice(choice === 'approve' ? 'Video paylaşım hakkı onaylandı.' : 'Video paylaşım başvurusu reddedildi.');
    } catch (e) { setError(apiError(e, 'Karar kaydedilemedi. Yeniden dene.')); }
    finally { setBusyId(null); }
  };
  if (list.isLoading && !list.data) return <ListSkeleton />;
  if (list.isError && !list.data) return <StateCard icon="wifi-off" title="Video başvuruları yüklenemedi"
    text={apiError(list.error, 'Bağlantı yok, tekrar dene.')}
    action={{ label: 'Tekrar dene', testID: 'admin-video-publish-access-retry', onPress: () => void list.refetch() }} />;
  if (!list.data) return null;
  if (!list.data.items.length) return <StateCard icon="video" title="Bekleyen video başvurusu yok"
    text="Özel alan için gönderilen yeni erişim talepleri burada görünür." testID="admin-video-publish-access-empty" />;
  return <View style={{ gap: 10, paddingHorizontal: 18 }}>
    {error ? <Notice tone="error" text={error} /> : null}
    {notice ? <Notice text={notice} /> : null}
    <View style={k.card}>
      {list.data.items.map((request) => <View key={request.id} testID={`admin-video-publish-access-${request.id}`} style={st.item}>
        <View style={st.itemHead}>
          <Text style={[st.rowTitle, { flex: 1 }]}>{request.nickname}</Text>
          <Chip text="Beklemede" tone="gold" />
        </View>
        <Text style={st.rowSub}>{request.email || 'E-posta bilgisi yok'} · Hesap: {request.userId}</Text>
        <Text style={st.meta}>Başvuru: {new Date(request.requestedAt).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}</Text>
        <TextInput testID={`admin-video-publish-access-reason-${request.id}`}
          value={reasons[request.id] ?? ''} onChangeText={(value) => setReasons((current) => ({ ...current, [request.id]: value }))}
          maxLength={300} multiline placeholder="Karar gerekçesi (en az 3 karakter)"
          placeholderTextColor={P.muted}
          style={[st.searchInput, { minHeight: 58, textAlignVertical: 'top', borderWidth: 1, borderColor: P.border, borderRadius: 12, padding: 10, backgroundColor: P.card }]} />
        <View style={st.actions}>
          <SmallBtn icon="check" label={busyId === request.id ? 'Kaydediliyor…' : 'Onayla'}
            disabled={!!busyId} testID={`admin-video-publish-access-approve-${request.id}`}
            onPress={() => void decide(request.id, 'approve')} />
          <SmallBtn icon="x" label="Reddet" danger disabled={!!busyId}
            testID={`admin-video-publish-access-reject-${request.id}`}
            onPress={() => void decide(request.id, 'reject')} />
        </View>
      </View>)}
    </View>
    <Pager id="admin-video-publish-access" offset={offset} total={list.data.total} next={list.data.nextOffset}
      onChange={setOffset} loading={list.isFetching} />
  </View>;
}

const APPEAL_STATUS = { pending: 'Beklemede', approved: 'Onaylandı', rejected: 'Reddedildi' } as const;

function AccountAppeals({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const params = { offset };
  const list = useGetAdminAccountAppeals(params, {
    request: actorRequest(userId),
    query: { ...useQ(userId, live), queryKey: scoped(getGetAdminAccountAppealsQueryKey(params), userId) },
  });
  const decide = useDecideAdminAccountAppeal({ request: actorRequest(userId) });
  useEffect(() => {
    if (list.data && offset > 0 && offset >= list.data.total) setOffset(Math.max(0, Math.floor((list.data.total - 1) / PAGE) * PAGE));
  }, [list.data?.total, offset]);

  const submit = async (appeal: AdminAccountAppeal, choice: 'approve' | 'reject') => {
    const reason = (reasons[appeal.id] ?? '').trim();
    if (reason.length < 3 || busyId) { setError('Yönetici gerekçesi en az 3 karakter olmalı.'); return; }
    setBusyId(appeal.id); setError(''); setNotice('');
    try {
      await decide.mutateAsync({ id: appeal.id, data: { decision: choice, reason } });
      await qc.invalidateQueries({ queryKey: scoped(getGetAdminAccountAppealsQueryKey(params), userId) });
      setNotice(choice === 'approve' ? 'Engel kaldırıldı. Kullanıcının oturumu yeniden etkinleştirildi.' : 'Başvuru reddedildi; hesap kısıtlı kaldı.');
    } catch (e) { setError(apiError(e, 'Başvuru kararı kaydedilemedi. Yeniden dene.')); }
    finally { setBusyId(null); }
  };

  if (list.isLoading && !list.data) return <ListSkeleton />;
  if (list.isError && !list.data) return <StateCard icon="wifi-off" title="Engel kaldırma talepleri yüklenemedi" text={apiError(list.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-appeals-retry', onPress: () => void list.refetch() }} />;
  if (!list.data) return null;
  if (!list.data.items.length) return <StateCard icon="shield" title="Henüz talep yok" text="Ücretsiz veya doğrulanmış ücretli engel kaldırma talepleri burada görünür." testID="admin-appeals-empty" />;

  return (
    <View style={{ gap: 10, paddingHorizontal: 18 }}>
      {error ? <Notice tone="error" text={error} /> : null}
      {notice ? <Notice text={notice} /> : null}
      <View style={k.card}>
        {list.data.items.map(appeal => {
          const pending = appeal.status === 'pending';
          return (
            <View key={appeal.id} testID={`admin-account-appeal-${appeal.id}`} style={st.item}>
              <View style={[st.itemHead, { alignItems: 'flex-start' }]}>
                {appeal.avatar
                  ? <Image source={{ uri: mediaUrl(appeal.avatar) }} style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: P.input }} />
                  : <View style={[st.avatarPlaceholder, { backgroundColor: P.input }]}><Feather name="user" size={18} color={P.muted} /></View>}
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={st.rowTitle}>{appeal.nickname}</Text>
                  <Text style={st.rowSub}>{appeal.email}</Text>
                  <Text style={st.meta}>Hesap: {appeal.userId}</Text>
                </View>
                <Chip text={APPEAL_STATUS[appeal.status]} tone={appeal.status === 'pending' ? 'gold' : appeal.status === 'rejected' ? 'danger' : 'plain'} />
              </View>
              <Text style={st.meta}>Talep: {new Date(appeal.createdAt).toLocaleString('tr-TR')} · {appeal.paymentStatus === 'not_required' ? 'Ücretsiz başvuru' : appeal.paymentVerifiedAt ? `Ödeme: ${new Date(appeal.paymentVerifiedAt).toLocaleString('tr-TR')}` : 'Ödeme bilgisi yok'}</Text>
              <Text style={st.meta}>Engel: {new Date(appeal.blockedAt).toLocaleString('tr-TR')}</Text>
              <Text style={st.body}>Gerekçe: {appeal.blockReason}</Text>
              {appeal.paymentStatus === 'verified' ? <Text style={st.meta}>Ödeme doğrulandı · {appeal.platform === 'ios' ? 'iOS' : 'Android'} · {appeal.productIdentifier}</Text> : null}
              {appeal.transactionId ? <Text style={st.meta}>İşlem: {appeal.transactionId}</Text> : null}
              {appeal.decisionReason ? <Text style={st.meta}>Yönetici notu: {appeal.decisionReason}</Text> : null}
              {pending ? <>
                <TextInput testID={`admin-appeal-reason-${appeal.id}`} value={reasons[appeal.id] ?? ''}
                  onChangeText={value => setReasons(previous => ({ ...previous, [appeal.id]: value }))}
                  placeholder="Karar gerekçesi (en az 3 karakter)" placeholderTextColor={P.muted}
                  maxLength={300} style={[st.searchInput, { borderWidth: 1, borderColor: P.border, borderRadius: 12, paddingHorizontal: 12, backgroundColor: P.card }]} />
                <View style={st.actions}>
                  <SmallBtn icon="user-check" label="Engeli kaldır" disabled={!!busyId || (reasons[appeal.id] ?? '').trim().length < 3}
                    testID={`admin-appeal-approve-${appeal.id}`} onPress={() => void submit(appeal, 'approve')} />
                  <SmallBtn icon="x" label="Reddet" danger disabled={!!busyId || (reasons[appeal.id] ?? '').trim().length < 3}
                    testID={`admin-appeal-reject-${appeal.id}`} onPress={() => void submit(appeal, 'reject')} />
                </View>
              </> : null}
            </View>
          );
        })}
      </View>
      <Pager id="admin-account-appeals" offset={offset} total={list.data.total} next={list.data.nextOffset}
        onChange={setOffset} loading={list.isFetching} />
    </View>
  );
}

const STORE_STATUS: Record<AdminStoreOrder['status'], string> = {
  pending: 'Beklemede', payment_pending: 'Eski ödeme kaydı',
  approved_free: 'Ücretsiz onaylandı', rejected: 'Reddedildi',
};
function StoreOrderCard({ order, live, onDecision }: {
  order: AdminStoreOrder; live: boolean;
  onDecision: (id: string, decision: 'free' | 'reject') => Promise<void>;
}) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const [busy, setBusy] = useState(false);
  const decide = async (decision: 'free' | 'reject') => {
    setBusy(true);
    try { await onDecision(order.id, decision); } finally { setBusy(false); }
  };
  return (
    <View testID={'admin-store-order-' + order.id} style={st.item}>
      <View style={st.itemHead}>
        {order.avatar ? <Image source={{ uri: mediaUrl(order.avatar) }} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: P.input }} /> :
          <View style={[st.avatarPlaceholder, { backgroundColor: P.input }]}><Feather name="user" size={17} color={P.muted} /></View>}
        <View style={{ flex: 1 }}>
          <Text style={st.rowTitle}>{order.nickname}</Text>
          <Text style={st.rowSub}>Talep: {new Date(order.createdAt).toLocaleString('tr-TR')}</Text>
        </View>
        <Chip text={STORE_STATUS[order.status]} tone={order.status === 'pending' ? 'gold' : order.status === 'rejected' ? 'danger' : 'plain'} />
      </View>
      <View style={{ gap: 8, marginTop: 6 }}>
        {order.items.map((item) => (
          <View key={item.productId} style={st.storeItem}>
            <View style={st.storeThumb}><StoreProductImage imageKey={item.imageKey} /></View>
            <View style={{ flex: 1 }}>
              <Text style={st.rowTitle} numberOfLines={2}>{item.name}</Text>
              <Text style={st.rowSub}>{item.quantity} adet · {item.sizeLabel} · Ücretsiz istek</Text>
            </View>
          </View>
        ))}
      </View>
      <Text style={st.rowSub}>Ödeme alınmaz; talep yalnızca yönetici onayıyla uygulanır.</Text>
      {order.decisionNote ? <Text style={st.rowSub}>Yönetici notu: {order.decisionNote}</Text> : null}
      {order.status === 'pending' ? <View style={st.actions}>
        <SmallBtn icon="check" label="Ücretsiz onayla" disabled={busy || !live} testID={'admin-store-free-' + order.id} onPress={() => void decide('free')} />
        <SmallBtn icon="x" label="Reddet" danger disabled={busy || !live} testID={'admin-store-reject-' + order.id} onPress={() => void decide('reject')} />
      </View> : order.status === 'payment_pending' ? <Text style={st.rowSub}>Bu eski bir kayıttır; yeni ödeme alınmaz.</Text> : null}
    </View>
  );
}

function StoreOrders({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const params = { offset };
  const list = useGetAdminStoreOrders(params, { request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetAdminStoreOrdersQueryKey(params), userId) } });
  const settings = useGetAdminStoreSettings({ request: actorRequest(userId), query: { ...useQ(userId, live), queryKey: scoped(getGetAdminStoreSettingsQueryKey(), userId) } });
  const updateSettings = useUpdateAdminStoreSettings({ request: actorRequest(userId) });
  const decideMutation = useDecideAdminStoreOrder({ request: actorRequest(userId) });
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const toggle = async () => {
    if (reason.trim().length < 3 || saving || settings.data === undefined) { setError('İşlem gerekçesi en az 3 karakter olmalı.'); return; }
    setSaving(true); setError(''); setNotice('');
    try {
      await updateSettings.mutateAsync({ data: { active: !settings.data.active, reason: reason.trim() } });
      await qc.invalidateQueries({ queryKey: scoped(getGetAdminStoreSettingsQueryKey(), userId) });
      setReason(''); setNotice(settings.data.active ? 'Ücretsiz mağaza istekleri kapatıldı.' : 'Ücretsiz mağaza istekleri açıldı.');
    } catch (e) { setError(apiError(e, 'Mağaza durumu güncellenemedi.')); }
    finally { setSaving(false); }
  };
  const decide = async (id: string, decision: 'free' | 'reject') => {
    if (reason.trim().length < 3) { setError('Karar gerekçesi en az 3 karakter olmalı.'); return; }
    await decideMutation.mutateAsync({ id, data: { decision, reason: reason.trim() } });
    await qc.invalidateQueries({ queryKey: scoped(getGetAdminStoreOrdersQueryKey(params), userId) });
    setReason('');
  };
  if (list.isLoading && !list.data) return <ListSkeleton />;
  if (list.isError && !list.data) return <StateCard icon="wifi-off" title="Mağaza talepleri yüklenemedi" text={apiError(list.error, 'Bağlantıyı kontrol edip yeniden dene.')} action={{ label: 'Tekrar dene', testID: 'admin-store-retry', onPress: () => void list.refetch() }} />;
  return (
    <View style={{ gap: 12, paddingHorizontal: 18 }}>
      <AdminStoreProducts userId={userId} />
      {error ? <Notice tone="error" text={error} /> : null}
      {notice ? <Notice text={notice} /> : null}
      <View style={k.card}>
        <View style={st.item}>
          <View style={st.itemHead}><Feather name="clipboard" size={18} color={P.gold} /><Text style={[st.rowTitle, { flex: 1 }]}>Sipariş talebi kabulü</Text><Chip text={settings.data?.active ? 'Açık' : 'Kapalı'} tone={settings.data?.active ? 'gold' : 'plain'} /></View>
          <Text style={st.rowSub}>Bu ayar yalnızca ücretsiz ürün taleplerini açar veya kapatır. Ödeme ve satış yapılmaz.</Text>
          <SmallBtn icon={settings.data?.active ? 'pause-circle' : 'play-circle'} label={saving ? 'Kaydediliyor…' : settings.data?.active ? 'Mağazayı kapat' : 'Mağaza taleplerini aç'} disabled={saving || !settings.data || reason.trim().length < 3} testID="admin-store-toggle" onPress={() => void toggle()} />
        </View>
      </View>
      {list.data?.items.length ? <View style={k.card}>
        {list.data.items.map((order) => <StoreOrderCard key={order.id} order={order} live={live} onDecision={decide} />)}
      </View> : <StateCard icon="shopping-bag" title="Sipariş talebi yok" text="Kullanıcıların gönderdiği ürün talepleri burada listelenir." testID="admin-store-empty" />}
      {list.data ? <Pager id="admin-store-orders" offset={offset} total={list.data.total} next={list.data.nextOffset} onChange={setOffset} loading={list.isFetching} /> : null}
    </View>
  );
}

function ConfirmSheet({ pending, userId, onClose, onDone }: { pending: Pending | null; userId: string; onClose: () => void; onDone: (text: string) => void }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const alive = useOwnerGuard(userId);
  const acc = useUpdateAdminAccount({ request: actorRequest(userId) });
  const del = useDeleteAdminAccount({ request: actorRequest(userId) });
  const deletionId = pending?.type === 'delete' ? pending.account.id : '';
  const deletion = useGetAdminAccountDeletion(deletionId, { request: actorRequest(userId), query: {
    queryKey: scoped(getGetAdminAccountDeletionQueryKey(deletionId), userId),
    enabled: !!deletionId, staleTime: 0, refetchOnMount: 'always',
  } });
  const mod = useUpdateAdminContent({ request: actorRequest(userId) });
  const [reason, setReason] = useState(''); const [nick, setNick] = useState('');
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => { setReason(''); setErr(null); setNick(pending?.type === 'nickname' ? pending.account.nickname : ''); }, [pending]);
  if (!pending) return null;
  const r = reason.trim(); const n = nick.trim();
  const reasonBad = pending.type !== 'report' && (r.length < 3 || r.length > 300);
  const nickBad = pending.type === 'nickname' && (n.length < 3 || n.length > 15 || n === pending.account.nickname);
  const self = pending.type !== 'content' && pending.type !== 'report' && pending.type !== 'videoReport' && pending.account.id === userId;
  const deleteBad = pending.type === 'delete' && (!deletion.data || deletion.isError || deletion.isFetching || nick !== deletion.data.nickname);
  const blocked = (pending.type === 'role' && (self || (pending.account.disabled && pending.role !== 'user'))) || ((pending.type === 'disable' || pending.type === 'delete') && self);
  const title = pending.type === 'report' ? (pending.action === 'hide' ? 'Yorumu gizle' : 'Şikâyeti kapat')
    : pending.type === 'videoReport' ? (pending.action === 'hide' ? 'Videoyu gizle' : 'Video bildirimini kapat')
      : pending.type === 'delete' ? 'Hesabı kalıcı sil' : pending.type === 'role' ? 'Rolü değiştir' : pending.type === 'disable' ? (pending.disabled ? 'Hesabı askıya al' : 'Askıyı kaldır') : pending.type === 'nickname' ? 'Takma adı değiştir' : pending.hidden ? 'İçeriği gizle' : 'İçeriği geri getir';
  const desc = pending.type === 'report' ? (pending.action === 'hide'
      ? `${pending.report.author.nickname} kişisinin yorumu ve altındaki konuşma dalı herkesten gizlenecek. Bu bir denetim gizlemesidir: kimsenin yanıtı silinmez, gizleme İçerik sekmesinden geri alınabilir.`
      : 'Şikâyet kapatılacak. Yorum olduğu gibi yayında kalır.')
    : pending.type === 'videoReport' ? (pending.action === 'hide'
      ? `"${pending.report.caption || 'Açıklamasız video'}" yayından ve video paylaşım önizlemelerinden gizlenecek. Video dosyası ve rapor kayıtları silinmeyecek.`
      : 'Bildirim kapatılacak. Video yayında kalır.')
    : pending.type === 'role' ? `${pending.account.nickname} hesabının rolü "${ROLE_LABEL[pending.account.role]}" yerine "${ROLE_LABEL[pending.role]}" olacak.`
    : pending.type === 'disable' ? (pending.disabled ? `${pending.account.nickname} giriş yapamayacak ve paylaşım yapamayacak. Bu işlem geri alınabilir.` : `${pending.account.nickname} yeniden giriş yapabilecek.`)
    : pending.type === 'nickname' ? `${pending.account.nickname} için yeni takma ad gir (3-15 karakter).`
    : pending.type === 'delete' ? `${pending.account.nickname} hesabı, kitapları, taslakları, yorumları, bültenleri, beğenileri ve özel sohbetleri kalıcı silinecek. Bu içeriklere bağlı yanıtlar da kaldırılabilir. Oturumları kapanacak. Bu işlem geri alınamaz.`
    : `${KIND_ONE[pending.item.kind]} "${pending.item.title || pending.item.body.slice(0, 40)}" ${pending.hidden ? 'herkesten gizlenecek. Silinmez; daha sonra geri getirilebilir.' : 'yeniden görünür olacak.'}`;

  const submit = async () => {
    if (lock.current || reasonBad || nickBad || deleteBad || blocked) return;
    lock.current = true; setBusy(true); setErr(null);
    try {
      if (pending.type === 'report') await resolveReaderReport(pending.report.id, { action: pending.action }, actorRequest(userId));
      else if (pending.type === 'videoReport') await decideAdminVideoReport(pending.report.id, { action: pending.action, reason: r }, actorRequest(userId));
      else if (pending.type === 'content') await mod.mutateAsync({ kind: pending.item.kind, id: pending.item.id, data: { hidden: pending.hidden, reason: r } });
      else if (pending.type === 'delete') await del.mutateAsync({ id: pending.account.id, data: { confirmation: nick, reason: r } });
      else await acc.mutateAsync({ id: pending.account.id, data: pending.type === 'role' ? { role: pending.role, reason: r } : pending.type === 'disable' ? { disabled: pending.disabled, reason: r } : { nickname: n, reason: r } });
      await qc.invalidateQueries();
      if (alive()) onDone(pending.type === 'report' ? (pending.action === 'hide' ? 'Yorum gizlendi, şikâyet kapatıldı.' : 'Şikâyet kapatıldı.')
        : pending.type === 'videoReport' ? (pending.action === 'hide' ? 'Video gizlendi, bekleyen bildirimler kapatıldı.' : 'Video bildirimi kapatıldı.')
          : pending.type === 'delete' ? 'Hesap ve içerikleri silindi. Görsel dosyaları temizlik sırasına alındı.' : pending.type === 'content' ? (pending.hidden ? 'İçerik gizlendi.' : 'İçerik geri getirildi.') : 'Hesap güncellendi.');
    } catch (e) { if (alive()) setErr(apiError(e, 'İşlem tamamlanamadı. Tekrar dene.')); }
    finally { lock.current = false; if (alive()) setBusy(false); }
  };
  const close = () => { if (!lock.current) onClose(); };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <Pressable style={st.backdrop} onPress={close} accessibilityLabel="Kapat">
          <Pressable style={st.sheet} onPress={() => {}} testID="admin-confirm-sheet">
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 18, gap: 12 }}>
              <Text style={st.sheetTitle} accessibilityRole="header">{title}</Text>
              <Text style={st.rowSub}>{desc}</Text>
              {pending.type === 'delete' ? (
                <>
                  {deletion.isFetching ? <ActivityIndicator color={P.gold} /> : deletion.isError ? (
                    <Notice tone="error" text={apiError(deletion.error, 'Silme kapsamı yüklenemedi.')} />
                  ) : deletion.data ? <Notice tone="error" text={`${deletion.data.books} kitap/taslak · ${deletion.data.bulletins} bülten · ${deletion.data.comments} yorum · ${deletion.data.conversations} özel sohbet · ${deletion.data.media} görsel. Bağlı kayıtlar da silinir. Yeni eklenen içerikler de silmeye dahildir. Görsellere erişim kapanır; dosyalar yükleme bağlantıları sona erdikten sonra temizlenir. Yönetici işlem kaydı korunur. Cihazdaki çevrimdışı kopyalar uzaktan silinemez.`} /> : null}
                  {deletion.isError ? <FoilButton variant="outline" label="Tekrar dene" testID="admin-delete-retry" onPress={() => { void deletion.refetch(); }} /> : null}
                  <Text style={k.label}>Onay için takma adı aynen yaz: {deletion.data?.nickname ?? pending.account.nickname}</Text>
                  <TextInput testID="admin-delete-confirmation" accessibilityLabel="Silinecek hesabın takma adı" value={nick} onChangeText={setNick} autoCapitalize="none" autoCorrect={false} style={k.input} />
                </>
              ) : null}
              {blocked ? <Notice tone="error" text={self ? 'Kendi rolünü değiştiremez veya kendini askıya alamazsın.' : 'Askıdaki hesaplara yetki verilemez.'} /> : null}
              {pending.type === 'nickname' ? (
                <View>
                  <Text style={k.label}>Yeni takma ad</Text>
                  <TextInput testID="admin-confirm-nickname" accessibilityLabel="Yeni takma ad" value={nick} onChangeText={setNick} maxLength={15} autoCorrect={false} style={k.input} />
                </View>
              ) : null}
              {pending.type === 'report' ? null : <View>
                <Text style={k.label}>Gerekçe</Text>
                <TextInput testID="admin-confirm-reason" accessibilityLabel="Gerekçe" value={reason} onChangeText={(v) => { setReason(v); setErr(null); }} multiline maxLength={300}
                  placeholder="Bu işlemi neden yaptığını kısaca yaz" placeholderTextColor={P.muted} style={[k.input, { minHeight: 90, textAlignVertical: 'top' }]} />
                <Text style={reason && reasonBad ? k.err : k.hint}>{r.length}/300 · en az 3 karakter. İşlem geçmişine kaydedilir.</Text>
              </View>}
              {err ? <Notice tone="error" text={err} testID="admin-confirm-error" /> : null}
              <FoilButton label={pending.type === 'delete' ? 'Kalıcı olarak sil' : 'Onayla'} icon={pending.type === 'delete' ? 'trash-2' : 'check'} testID="admin-confirm-submit" busy={busy} disabled={reasonBad || nickBad || deleteBad || blocked} onPress={submit} style={{ flex: 0, minHeight: 48, flexShrink: 0 }} />
              <FoilButton variant="outline" label="Vazgeç" testID="admin-confirm-cancel" disabled={busy} onPress={close} style={{ flex: 0, minHeight: 48, flexShrink: 0 }} />
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function AdminPanel() {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const { ready, userId } = useCommunity();
  const live = useFocusedForeground();
  const [tab, setTab] = useState<Tab>('overview');
  const [pending, setPending] = useState<Pending | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const ov = useGetAdminOverview({ request: actorRequest(userId), query: { ...useQ(ready ? userId : null, live), retry: 1, queryKey: scoped(getGetAdminOverviewQueryKey(), userId) } });
  const o = ov.data;
  const status = (ov.error as { status?: number } | null)?.status;
  const operator = o?.role === 'operator';
  const act = (p: Pending) => { setMsg(null); setPending(p); };

  let body: React.ReactNode;
  if (!ready || (userId && ov.isLoading)) body = <ListSkeleton />;
  else if (!userId) body = <StateCard testID="admin-login" icon="log-in" title="Giriş yapman gerekiyor" text="Yönetim paneli için yönetici hesabınla giriş yap." action={{ label: 'Giriş yap', testID: 'admin-sign-in', onPress: () => go('/sign-in') }} />;
  else if (ov.isError && (status === 401 || status === 403)) body = <StateCard testID="admin-forbidden" icon="lock" title="Bu sayfa yöneticilere özel" text="Hesabının yönetim yetkisi yok." action={{ label: 'Profile dön', testID: 'admin-back', onPress: () => go('/profile') }} />;
  else if (!o) body = <StateCard testID="admin-error" icon="wifi-off" title="Panel yüklenemedi" text={apiError(ov.error, 'Bağlantı yok, tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-retry', onPress: () => ov.refetch() }} />;
  else if (!['operator', 'admin', 'management', 'superadmin'].includes(o.role)) body = <StateCard testID="admin-forbidden" icon="lock" title="Bu sayfa yöneticilere özel" text="Hesabının yönetim yetkisi yok." action={{ label: 'Profile dön', testID: 'admin-back', onPress: () => go('/profile') }} />;
  else {
      const tabs: { key: Tab; label: string }[] = operator
        ? [{ key: 'tasks', label: 'Görevler' }]
        : [
            { key: 'overview', label: 'Genel' },
            { key: 'tasks', label: 'Görevler' },
            { key: 'accounts', label: 'Hesaplar' },
            { key: 'directBlocks', label: 'Engeller' },
            { key: 'content', label: 'İçerik' },
            { key: 'reports', label: 'Şikâyet' },
            { key: 'feedback', label: 'Geri bildirim' },
            { key: 'history', label: 'Geçmiş' },
          ];
      const t = operator ? 'tasks' : tab;
    body = (
      <View style={{ gap: 14 }}>
        <View style={st.roleLine}>
          <Chip text={`Hesap rolü · ${ROLE_LABEL[o.role]}`} tone="gold" />
          <Pressable testID="admin-refresh" accessibilityRole="button" accessibilityLabel="Yenile" onPress={() => { tap(); setMsg(null); void ov.refetch(); }} hitSlop={8} style={st.refresh}>
            {ov.isFetching ? <ActivityIndicator size="small" color={P.gold} /> : <Feather name="refresh-cw" size={15} color={P.gold} />}
            <Text style={st.refreshText}>Yenile</Text>
          </Pressable>
        </View>
        {!operator ? <PillTabs tabs={tabs} value={t === 'gifs' || t === 'chatRooms' || t === 'staffAppearance' || t === 'writerReviews' || t === 'quoteAnalytics' ? 'overview' : t} onChange={setTab} /> : null}
        {msg ? <Notice text={msg} testID="admin-message" /> : null}
        {t === 'overview' ? <View style={{ paddingHorizontal: 18 }}><Overview o={o} onTab={setTab} /></View>
          : t === 'tasks' ? <View style={{ gap: 12 }}><SectionLabel>Görevler</SectionLabel><AdminTaskWorkspace userId={userId} live={live} role={o.role} /></View>
          : t === 'chatRooms' ? <AdminChatRoomWorkspaces owner={userId} live={live} canManage={o.role === 'superadmin'} />
          : t === 'staffAppearance' && o.role !== 'operator' ? <AdminStaffRoleAppearance userId={userId} />
          : t === 'directBlocks' && o.role !== 'operator' ? <AdminDirectMessageBlocks userId={userId} live={live} />
          : t === 'accounts' ? <Accounts userId={userId} live={live} onAct={act} role={o.role} />
          : t === 'gifs' ? <AdminGifLibrary userId={userId} />
          : t === 'premiumRequests' ? <View style={{ gap: 14 }}>
            <SectionLabel>Eski mağaza Premium erişimi</SectionLabel>
            <AdminRetiredStoreAccess userId={userId} live={live} />
            <SectionLabel>Premium plan başvuruları</SectionLabel>
            <PremiumApplications userId={userId} live={live} />
            <SectionLabel>Abonelik özellik talepleri</SectionLabel>
            <PremiumFeatureRequests userId={userId} live={live} />
            <SectionLabel>Video paylaşım başvuruları</SectionLabel>
            <VideoPublishAccessRequests userId={userId} live={live} />
          </View>
          : t === 'subscriptions' && o.role === 'superadmin' ? <AdminChatMemberships userId={userId} live={live} />
          : t === 'appeals' ? <AccountAppeals userId={userId} live={live} />
          : t === 'promotions' ? <AdminBookPromotions userId={userId} live={live} />
          : t === 'store' ? <StoreOrders userId={userId} live={live} />
          : t === 'prohibited' ? <AdminProhibitedImages userId={userId} />
          : t === 'quoteAnalytics' ? <QuoteCardAnalytics userId={userId} live={live} />
          : t === 'content' ? <Content userId={userId} live={live} onAct={act} />
          : t === 'writerReviews' ? <AdminWriterBookReviews userId={userId} live={live} />
          : t === 'feedback' ? <AdminFeedback userId={userId} live={live} />
          : t === 'reports' ? <Reports userId={userId} live={live} onAct={act} />
          : t === 'videoReports' ? <VideoReports userId={userId} live={live} onAct={act} />
          : <History userId={userId} live={live} />}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <ScrollView contentContainerStyle={{ paddingBottom: 60 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <TopBar back title="Yönetim paneli" />
        {body}
      </ScrollView>
      {userId && o && o.role !== 'user' && status !== 401 && status !== 403 ? <ConfirmSheet pending={pending} userId={userId} onClose={() => setPending(null)} onDone={(text) => { setPending(null); setMsg(text); }} /> : null}
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: P } = t;
  return StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  cell: { width: '31%', flexGrow: 1, minWidth: 96, padding: 12, gap: 4, borderRadius: 16, borderWidth: 1, borderColor: P.border, backgroundColor: P.card },
  cellValue: { fontFamily: F.serifBold, fontSize: 22, color: P.text },
  cellLabel: { fontFamily: F.body, fontSize: 12, color: P.muted },
   menuGroup: { gap: 9 },
   menuGroupTitle: { marginLeft: 3, fontFamily: F.semi, fontSize: 13, color: P.gold },
   menuGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
   navTile: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minHeight: 92, padding: 11, borderRadius: 14, borderWidth: 1 },
   navTileCopy: { flex: 1, minWidth: 0, gap: 5 },
   navTileTitle: { fontFamily: F.semi, fontSize: 13, lineHeight: 17, color: P.text },
   navTileSub: { fontFamily: F.body, fontSize: 11, lineHeight: 15, color: P.muted },
  rowTitle: { fontFamily: F.semi, fontSize: 15, color: P.text },
  rowSub: { fontFamily: F.body, fontSize: 13, lineHeight: 19, color: P.muted },
  body: { fontFamily: F.body, fontSize: 14, lineHeight: 20, color: P.text },
  meta: { fontFamily: F.body, fontSize: 12, color: P.muted },
  item: { paddingHorizontal: 16, paddingVertical: 12, gap: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border },
  itemHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  chip: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  chipText: { fontFamily: F.semi, fontSize: 11 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 },
  avatarPlaceholder: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  storeItem: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, borderRadius: 12, backgroundColor: P.input },
  storeThumb: { width: 56, height: 48, borderRadius: 7, overflow: 'hidden' },
  small: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1, backgroundColor: P.card },
  smallText: { fontFamily: F.semi, fontSize: 13 },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
  pagerText: { fontFamily: F.med, fontSize: 13, color: P.text, minWidth: 90, textAlign: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 18, paddingHorizontal: 14, minHeight: 46, borderRadius: 23, borderWidth: 1, borderColor: P.border, backgroundColor: P.card },
  searchInput: { flex: 1, fontFamily: F.body, fontSize: 15, color: P.text, paddingVertical: 10 },
  kind: { minHeight: 36, paddingHorizontal: 14, borderRadius: 18, borderWidth: 1, borderColor: P.border, backgroundColor: P.card, justifyContent: 'center' },
  kindText: { fontFamily: F.semi, fontSize: 13, color: P.text },
  roleLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20 },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32 },
  refreshText: { fontFamily: F.semi, fontSize: 13, color: P.gold },
  backdrop: { flex: 1, backgroundColor: 'rgba(62,42,26,0.42)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', backgroundColor: P.card, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingBottom: Platform.OS === 'web' ? 34 : 20 },
  sheetTitle: { fontFamily: F.serifBold, fontSize: 20, color: P.text },
  });
});

export default withIdentity(AdminPanel);

import { useEffect } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, Redirect } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { useCommunity } from '@/context/CommunityContext';
import { tap } from '@/components/ui';
import { mediaUrl } from '@/components/bulletins/common';
import { FeatherBookMark } from '@/components/home/Marks';
import { useGetDiscoveryBooks, getGetDiscoveryBooksQueryKey, useGetVisualStories, getGetVisualStoriesQueryKey, useGetBookNotifications, getGetBookNotificationsQueryKey, type DiscoveryBookCard } from '@workspace/api-client-react';
import { useApprovedRecommendations } from '@/hooks/useApprovedRecommendations';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { DiscoveryCover, SHELVES, openBook } from '@/components/discovery/parts';
import Svg, { Defs, Ellipse, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import Animated, { useAnimatedRef } from 'react-native-reanimated';
import { useQueryClient } from '@tanstack/react-query';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { homeCategoryCarouselLayout, homeCoverLayout } from '@/lib/home-cover-layout';
import { HOME_BOOK_CATEGORIES, HOME_CATEGORY_HOME_TITLES, RECOMMENDATION_RANKS, type DiscoveryCategoryId, type DiscoveryShelf, type HomeBookCategory } from '@/lib/discovery-shelves';
import { getHomePalette } from '@/lib/homeLuxuryPalette';

const PILLS = [
  { key: 'store', label: 'Mağazam', href: '/store' },
  { key: 'premium', label: 'Abonelikler', href: '/web-purchase?kind=premium' },
  { key: 'visual-stories', label: 'Görsel Hikâyeler', href: '/visual-stories' },
  { key: 'bulten', label: 'Bültenler', href: '/bultenler' },
] as const;

function HomeSilkBackdrop({ palette }: { palette: ReturnType<typeof getHomePalette> }) {
  const { width, height } = useWindowDimensions();
  const viewBoxHeight = Math.max(900, Math.round(400 * height / width));
  const h = viewBoxHeight;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width={width} height={height} viewBox={`0 0 400 ${viewBoxHeight}`} preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="af-home-wine-base" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={palette.backgroundDeep} />
            <Stop offset="0.38" stopColor={palette.wineGlow} />
            <Stop offset="0.68" stopColor={palette.wine} />
            <Stop offset="1" stopColor={palette.background} />
          </LinearGradient>
          <LinearGradient id="af-home-silk-fold" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={palette.backgroundDeep} stopOpacity="0.06" />
            <Stop offset="0.28" stopColor={palette.wineGlow} stopOpacity="0.5" />
            <Stop offset="0.52" stopColor={palette.wine} stopOpacity="0.14" />
            <Stop offset="0.76" stopColor={palette.goldLight} stopOpacity="0.3" />
            <Stop offset="1" stopColor={palette.background} stopOpacity="0.02" />
          </LinearGradient>
          <LinearGradient id="af-home-gold-glint" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={palette.gold} stopOpacity="0" />
            <Stop offset="0.45" stopColor={palette.goldLight} stopOpacity="0.58" />
            <Stop offset="0.72" stopColor={palette.gold} stopOpacity="0.24" />
            <Stop offset="1" stopColor={palette.gold} stopOpacity="0" />
          </LinearGradient>
          <RadialGradient id="af-home-silk-glow" cx="0.5" cy="0.4" r="0.62">
            <Stop offset="0" stopColor={palette.wineGlow} stopOpacity="0.38" />
            <Stop offset="1" stopColor={palette.background} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="400" height={h} fill="url(#af-home-wine-base)" />
        <Ellipse cx="220" cy={h * 0.18} rx="250" ry={h * 0.2} fill="url(#af-home-silk-glow)" />
        <Ellipse cx="100" cy={h * 0.68} rx="210" ry={h * 0.22} fill="url(#af-home-silk-glow)" opacity="0.58" />
        <Path d={`M-90 ${h * 0.11} C50 ${h * 0.03} 160 ${h * 0.24} 490 ${h * 0.12}`} fill="none" stroke={palette.backgroundDeep} strokeOpacity="0.32" strokeWidth="72" />
        <Path d={`M-90 ${h * 0.11} C50 ${h * 0.03} 160 ${h * 0.24} 490 ${h * 0.12}`} fill="none" stroke="url(#af-home-silk-fold)" strokeWidth="48" />
        <Path d={`M-70 ${h * 0.115} C65 ${h * 0.055} 205 ${h * 0.19} 470 ${h * 0.12}`} fill="none" stroke="url(#af-home-gold-glint)" strokeOpacity="0.46" strokeWidth="2.2" />
        <Path d={`M-80 ${h * 0.43} C65 ${h * 0.34} 170 ${h * 0.55} 470 ${h * 0.42}`} fill="none" stroke={palette.backgroundDeep} strokeOpacity="0.35" strokeWidth="86" />
        <Path d={`M-80 ${h * 0.43} C65 ${h * 0.34} 170 ${h * 0.55} 470 ${h * 0.42}`} fill="none" stroke="url(#af-home-silk-fold)" strokeWidth="56" opacity="0.78" />
        <Path d={`M-60 ${h * 0.435} C95 ${h * 0.37} 210 ${h * 0.51} 450 ${h * 0.425}`} fill="none" stroke="url(#af-home-gold-glint)" strokeOpacity="0.35" strokeWidth="2" />
        <Path d={`M-95 ${h * 0.78} C60 ${h * 0.68} 190 ${h * 0.88} 470 ${h * 0.76}`} fill="none" stroke={palette.backgroundDeep} strokeOpacity="0.42" strokeWidth="82" />
        <Path d={`M-95 ${h * 0.78} C60 ${h * 0.68} 190 ${h * 0.88} 470 ${h * 0.76}`} fill="none" stroke="url(#af-home-silk-fold)" strokeWidth="52" opacity="0.72" />
        <Path d={`M-80 ${h * 0.785} C80 ${h * 0.72} 220 ${h * 0.85} 460 ${h * 0.765}`} fill="none" stroke="url(#af-home-gold-glint)" strokeOpacity="0.3" strokeWidth="2" />
      </Svg>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.background, opacity: 0.12 }]} />
    </View>
  );
}

function HeaderBtn({ icon, label, testID, onPress, dot, ink }: { icon: 'search' | 'bell'; label: string; testID: string; onPress: () => void; dot?: boolean; ink: string }) {
  const st = useStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [st.hbtn, pressed && { opacity: 0.6 }]}>
      {icon === 'bell' ? <Feather name="bell" size={22} color={ink} /> : <Feather name="search" size={23} color={ink} />}
      {dot ? <View testID="notifications-unread-dot" style={st.badge} /> : null}
    </Pressable>
  );
}

/** Real account photo when one exists; otherwise a neutral initials disc. */
function ProfileButton({ ink }: { ink: string }) {
  const st = useStyles();
  const { person } = useCommunity();
  const name = person?.nickname?.trim() ?? '';
  const initials = name ? name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toLocaleUpperCase('tr-TR') : '';
  return (
    <Pressable testID="open-profile" accessibilityRole="button" accessibilityLabel="Profil" hitSlop={6}
      onPress={() => { tap(); router.navigate('/profile'); }} style={({ pressed }) => [st.avatar, pressed && { opacity: 0.7 }]}>
      {person?.avatar ? <Image source={{ uri: mediaUrl(person.avatar) }} style={st.avatarImg} accessibilityIgnoresInvertColors />
        : initials ? <Text style={st.avatarText}>{initials}</Text>
        : <Feather name="user" size={20} color={ink} />}
    </Pressable>
  );
}

function ShelfCover({ b, w, h, testID }: { b: DiscoveryBookCard; w: number; h: number; testID?: string }) {
  const st = useStyles();
  const coverHeight = b.bookType === 'visual_story' ? Math.max(54, Math.round(w * 9 / 16)) : h;
  return (
    <Pressable testID={testID ?? 'home-book-' + b.id} accessibilityRole="button" accessibilityLabel={b.title + ', ' + b.author.nickname + (b.genres.length ? ', ' + b.genres.join(', ') : '')}
      onPress={() => { tap(); openBook(b.id, b.bookType); }}
      style={({ pressed }) => [st.coverWrap, { width: w, height: coverHeight, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
      <View style={st.coverClip}><DiscoveryCover card={b} w={w} h={h} /></View>
      <View pointerEvents="none" style={st.sheen} />
    </Pressable>
  );
}

/** One real shelf: first server page for its sort/category; Tümü continues in Keşfet. */
type HomeShelf = DiscoveryShelf & {
  routeSection?: string;
  compact?: boolean;
  category?: DiscoveryCategoryId;
  hideWhenEmpty?: boolean;
  showAll?: boolean;
};

function Shelf({ sec, w, h, pad, ink, link }: { sec: HomeShelf; w: number; h: number; pad: number; ink: string; link: string }) {
  const st = useStyles();
  const palette = getHomePalette(useTheme());
  const { ready, userId } = useCommunity();
  const params = { sort: sec.sort, ...(sec.category ? { category: sec.category } : {}) };
  const q = useGetDiscoveryBooks(params, { query: {
    enabled: ready && sec.id !== 'oneriler', queryKey: scoped(getGetDiscoveryBooksQueryKey(params), userId), staleTime: 60_000, refetchInterval: 60_000,
  }, request: actorRequest(userId) });
  const featured = useApprovedRecommendations(sec.id === 'oneriler');
  const promoted = sec.id === 'oneriler' ? featured.items : [];
  const items = [...new Map([...(q.data?.items ?? [])].map((book) => [book.id, book])).values()];
  const railItems = sec.id === 'oneriler' ? promoted : items;
  const loading = sec.id === 'oneriler' ? featured.isLoading : q.isLoading;
  const error = sec.id === 'oneriler' ? featured.isError : q.isError;
  const refetch = sec.id === 'oneriler' ? featured.refetch : q.refetch;
  if (sec.hideWhenEmpty && q.data && items.length === 0) return null;
  const muted = palette.creamMuted;
  const cover = homeCoverLayout(h);
  return (
    <View testID={'home-section-' + sec.id} style={st.section}>
      <View style={[st.secRow, { paddingHorizontal: pad }]}>
        <Text numberOfLines={sec.compact ? 2 : 1} accessibilityRole="header" style={[st.sec, sec.compact && st.rankTitle, { color: ink }]}>{sec.title}</Text>
        {sec.showAll === false ? null : (
          <Pressable testID={'home-all-' + sec.id} accessibilityRole="link" accessibilityLabel={sec.title + ', tümünü gör'} hitSlop={8}
            onPress={() => { tap(); if (sec.id === 'oneriler') router.push('/recommendations'); else router.push({ pathname: '/search', params: { section: sec.routeSection ?? sec.id, sort: sec.sort } }); }}
            style={({ pressed }) => [st.all, pressed && { opacity: 0.6 }]}>
            <Text style={[st.allText, { color: link }]}>Tümü</Text>
            <Feather name="chevron-right" size={17} color={link} />
          </Pressable>
        )}
      </View>
      {!ready || loading ? (
        <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: pad, paddingBottom: 14 }} accessibilityLabel={sec.title + ' yükleniyor'}>
          {[0, 1, 2].map((i) => <View key={i} style={[st.ghost, { width: w, height: h }]} />)}
        </View>
      ) : error ? (
        <Pressable testID={'home-retry-' + sec.id} accessibilityRole="button" accessibilityLabel={sec.title + ' yüklenemedi, tekrar dene'} onPress={() => { tap(); void refetch(); }}
          style={[st.shelfNote, { marginHorizontal: pad, height: h }]}>
          <Feather name="refresh-cw" size={18} color={muted} />
          <Text style={[st.shelfNoteText, { color: muted }]}>Raf yüklenemedi. Tekrar denemek için dokun.</Text>
        </Pressable>
      ) : railItems.length === 0 ? (
        sec.hideWhenEmpty ? null : (
        <View style={[st.shelfNote, { marginHorizontal: pad, height: h }]} testID={'home-empty-' + sec.id}>
          <Feather name="feather" size={18} color={muted} />
          <Text style={[st.shelfNoteText, { color: muted }]}>{sec.id === 'oneriler' ? 'Henüz yönetici onaylı kitap önerisi yok.' : 'Bu raf, yazarlar ilk kitaplarını yayımladığında dolacak.'}</Text>
        </View>)
      ) : (
        <View style={{ height: cover.frameHeight, marginTop: cover.marginTop, overflow: 'visible' }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast" snapToInterval={w + 12} snapToAlignment="start"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, height: cover.scrollHeight }}
            testID={'home-shelf-' + sec.id} contentContainerStyle={{ paddingHorizontal: pad, gap: 12, paddingBottom: 14, paddingTop: 2 }}>
          {railItems.map((b) => <ShelfCover key={b.id} b={b} w={w} h={cover.height} />)}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

function RecommendationDetails({ w, h, pad, ink, link }: { w: number; h: number; pad: number; ink: string; link: string }) {
  return (
    <View testID="home-recommendation-details">
      {RECOMMENDATION_RANKS.map((sec) => (
        <Shelf key={sec.id} sec={sec} w={w} h={h} pad={pad} ink={ink} link={link} />
      ))}
    </View>
  );
}

function CategoryBookSection({ category, pad, ink, link, coverWidth, coverHeight, gap }: {
  category: HomeBookCategory;
  pad: number;
  ink: string;
  link: string;
  coverWidth: number;
  coverHeight: number;
  gap: number;
}) {
  const st = useStyles();
  const palette = getHomePalette(useTheme());
  const { ready, userId } = useCommunity();
  const params = { sort: category.sort, category: category.id };
  const q = useGetDiscoveryBooks(params, { query: {
    enabled: ready,
    queryKey: scoped(getGetDiscoveryBooksQueryKey(params), userId),
    staleTime: 60_000,
    refetchInterval: 60_000,
  }, request: actorRequest(userId) });
  const items = [...new Map((q.data?.items ?? []).map((book) => [book.id, book])).values()];

  if (q.data && items.length === 0) return null;

  return (
    <View testID={'home-category-section-' + category.id} style={st.section}>
      <View style={[st.secRow, { paddingHorizontal: pad }]}>
        <Text accessibilityRole="header" style={[st.sec, st.categoryHeading, { color: ink }]}>{HOME_CATEGORY_HOME_TITLES[category.id] ?? category.title}</Text>
        <Pressable testID={'home-category-all-' + category.id} accessibilityRole="link"
          accessibilityLabel={category.title + ', tüm kitapları gör'} hitSlop={8}
          onPress={() => { tap(); router.push({ pathname: '/search', params: { homeCategory: category.id, sort: category.sort } }); }}
          style={({ pressed }) => [st.all, pressed && { opacity: 0.6 }]}>
          <Text style={[st.allText, { color: link }]}>Tümünü Gör</Text>
          <Feather name="chevron-right" size={17} color={link} />
        </Pressable>
      </View>
      {!ready || q.isLoading ? (
        <View style={{ flexDirection: 'row', gap, paddingHorizontal: pad, paddingTop: 2, paddingBottom: 14 }} accessibilityLabel={category.title + ' yükleniyor'}>
          {[0, 1, 2].map((i) => <View key={i} style={[st.ghost, { width: coverWidth, height: coverHeight }]} />)}
        </View>
      ) : q.isError ? (
          <Pressable testID={'home-category-retry-' + category.id} accessibilityRole="button"
          accessibilityLabel={category.title + ' yüklenemedi, tekrar dene'} onPress={() => { tap(); void q.refetch(); }}
           style={[st.categoryMessage, { marginHorizontal: pad }]}>
          <Feather name="refresh-cw" size={17} color={palette.goldLight} />
          <Text style={[st.categoryMessageText, { color: palette.cream }]}>Kitaplar yüklenemedi. Tekrar dene.</Text>
        </Pressable>
      ) : items.length > 0 ? (
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          decelerationRate="fast"
          snapToInterval={coverWidth + gap}
          snapToAlignment="start"
          testID={'home-category-shelf-' + category.id}
          contentContainerStyle={{ paddingHorizontal: pad, gap, paddingTop: 2, paddingBottom: 14 }}
        >
          {items.map((book) => (
            <ShelfCover
              key={book.id}
              b={book}
              w={coverWidth}
              h={coverHeight}
              testID={'home-category-book-' + category.id + '-' + book.id}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function VisualStoryHomeShelf({ pad, ink, link }: { pad: number; ink: string; link: string }) {
  const st = useStyles();
  const palette = getHomePalette(useTheme());
  const { ready, userId } = useCommunity();
  const { width } = useWindowDimensions();
  const params = { sort: 'recommended' as const };
  const stories = useGetVisualStories(params, { query: {
    enabled: ready,
    queryKey: scoped(getGetVisualStoriesQueryKey(params), userId),
    staleTime: 60_000,
  }, request: actorRequest(userId) });
  const cardWidth = Math.min(184, Math.max(128, (Math.min(width, 560) - pad * 2 - 24) / 2.25));

  return (
    <View testID="home-visual-story-section" style={st.section}>
      <View style={[st.secRow, { paddingHorizontal: pad }]}>
        <Text accessibilityRole="header" style={[st.categoryHeading, { color: ink }]}>Öne çıkan görsel hikâyeler</Text>
        <Pressable testID="home-visual-story-all" accessibilityRole="link" accessibilityLabel="Tüm görsel hikâyeleri gör"
          onPress={() => { tap(); router.push('/visual-stories'); }} style={st.all}>
          <Text style={[st.allText, { color: link }]}>Tümü</Text>
          <Feather name="chevron-right" size={17} color={link} />
        </Pressable>
      </View>
      {!ready || stories.isLoading ? (
        <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: pad }}>
          {[0, 1, 2].map(index => <View key={index} style={[st.visualStoryCover, {
            width: cardWidth, aspectRatio: 16 / 9, borderColor: palette.goldDark,
          }]} />)}
        </View>
      ) : stories.isError ? (
        <Pressable testID="home-visual-story-retry" accessibilityRole="button" onPress={() => void stories.refetch()}
          style={[st.categoryMessage, { marginHorizontal: pad }]}>
          <Feather name="refresh-cw" size={17} color={palette.goldLight} />
          <Text style={[st.categoryMessageText, { color: palette.cream }]}>Görsel hikâyeler yüklenemedi. Tekrar dene.</Text>
        </Pressable>
      ) : stories.data?.items.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast"
          snapToInterval={cardWidth + 10} snapToAlignment="start" testID="home-visual-story-shelf"
          contentContainerStyle={{ paddingHorizontal: pad, gap: 10, paddingBottom: 14 }}>
          {stories.data.items.map(story => (
            <Pressable key={story.id} testID={`home-visual-story-${story.id}`} accessibilityRole="button"
              accessibilityLabel={`${story.title}, görsel hikâye, ${story.authorNickname}`}
              onPress={() => { tap(); router.push(`/visual-story/${story.id}` as never); }}
              style={{ width: cardWidth }}>
              {story.coverUrl ? <Image source={{ uri: story.coverUrl }} style={[st.visualStoryCover, {
                width: cardWidth, aspectRatio: 16 / 9, borderColor: palette.goldDark,
              }]} resizeMode="cover" /> : (
                <View style={[st.visualStoryCover, {
                  width: cardWidth, aspectRatio: 16 / 9, borderColor: palette.goldDark,
                  backgroundColor: palette.wineRaised, alignItems: 'center', justifyContent: 'center',
                }]}>
                  <Feather name="image" size={22} color={palette.goldLight} />
                </View>
              )}
              <Text numberOfLines={1} style={[st.visualStoryTitle, { color: ink }]}>{story.title}</Text>
              <Text numberOfLines={1} style={[st.visualStoryAuthor, { color: palette.creamMuted }]}>{story.authorNickname}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : (
        <View style={[st.categoryMessage, { marginHorizontal: pad }]}>
          <Feather name="image" size={17} color={palette.goldLight} />
          <Text style={[st.categoryMessageText, { color: palette.cream }]}>Henüz yayımlanmış görsel hikâye yok.</Text>
        </View>
      )}
    </View>
  );
}

export default function Home() {
  const { isLoaded, userId } = useAuth();
  const palette = getHomePalette(useTheme());
  if (!isLoaded) return <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: palette.background }}><Text style={{ color: palette.creamMuted }}>Oturum kontrol ediliyor…</Text></View>;
  if (!userId) return <Redirect href="/sign-in" />;
  return <HomeContent />;
}

function HomeContent() {
  const st = useStyles();
  const palette = getHomePalette(useTheme());
  const ins = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const directMessages = useDirectMessages();
  const queryClient = useQueryClient();
  const { ready, userId } = useCommunity();
  const notifications = useGetBookNotifications(undefined, {
    query: { enabled: ready && !!userId, queryKey: scoped(getGetBookNotificationsQueryKey(), userId), refetchInterval: 5_000, refetchIntervalInBackground: false },
    request: actorRequest(userId),
  });
  const hasUnreadNotifications = !!userId && (notifications.data?.unreadCount ?? 0) > 0;
  useEffect(() => {
    if (!directMessages.videoNotificationRevision || !userId) return;
    void queryClient.invalidateQueries({ queryKey: scoped(getGetBookNotificationsQueryKey(), userId) });
  }, [directMessages.videoNotificationRevision, queryClient, userId]);
  const ref = useAnimatedRef<Animated.ScrollView>();
  const ink = palette.cream;
  const link = palette.goldLight;
  const top = Platform.OS === 'web' ? 67 : ins.top;
  const pad = width < 360 ? 14 : 18;
  const inner = Math.min(width, 560) - pad;
  const categoryCarousel = homeCategoryCarouselLayout(width, pad);
  // Two full covers plus a visible third edge so every shelf invites a sideways swipe.
  const coverW = Math.round(Math.min(190, (inner - 24) / 2.42));
  const coverH = Math.round(coverW * 1.2);
  return (
    <View testID="home-luxury-skin" style={{ flex: 1, backgroundColor: palette.background }}>
      <HomeSilkBackdrop palette={palette} />
      <View style={[st.header, { paddingTop: top + 6, paddingHorizontal: pad }]}>
        <Pressable testID="logo" accessibilityRole="button" accessibilityLabel="Afilli, en üste dön" onPress={() => ref.current?.scrollTo({ y: 0, animated: true })} style={({ pressed }) => [st.brand, pressed && { opacity: 0.7 }]}>
          <FeatherBookMark size={42} color={ink} bg={palette.background} />
          <Text style={[st.logoText, { color: ink }]}>Afilli</Text>
        </Pressable>
        <View style={st.actions}>
          <HeaderBtn icon="search" label="Keşfet ve ara" testID="open-search" onPress={() => router.push('/search')} ink={ink} />
          <HeaderBtn icon="bell" label={hasUnreadNotifications ? 'Bildirimler, okunmamış bildirim var' : 'Bildirimler'} testID="open-notifications" dot={hasUnreadNotifications} onPress={() => router.push('/saved')} ink={ink} />
          <ProfileButton ink={ink} />
        </View>
      </View>
      <View style={[st.pills, { paddingHorizontal: pad }]}>
        {PILLS.map((p) => (
          <Pressable key={p.key} testID={'pill-' + p.key} accessibilityRole="button" accessibilityLabel={p.label}
            onPress={() => { tap(); router.push(p.href); }}
            style={({ pressed }) => [st.pill, { transform: [{ scale: pressed ? 0.96 : 1 }] }]}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={st.pillText}>
              {p.label}
            </Text>
          </Pressable>
        ))}
      </View>
      <Animated.ScrollView ref={ref} contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
        <Shelf sec={SHELVES[0]} w={coverW} h={coverH} pad={pad} ink={ink} link={link} />
        {HOME_BOOK_CATEGORIES.map((category) => (
          <CategoryBookSection
            key={category.id}
            category={category}
            pad={pad}
            ink={ink}
            link={link}
            coverWidth={categoryCarousel.coverWidth}
            coverHeight={categoryCarousel.coverHeight}
            gap={categoryCarousel.gap}
          />
        ))}
        <RecommendationDetails w={coverW} h={coverH} pad={pad} ink={ink} link={link} />
        <VisualStoryHomeShelf pad={pad} ink={ink} link={link} />
      </Animated.ScrollView>
    </View>
  );
}

const useStyles = makeStyles((theme) => {
  const palette = getHomePalette(theme);
  const lift = { shadowColor: palette.goldDark, shadowOpacity: 0.36, shadowRadius: 9, shadowOffset: { width: 0, height: 3 }, elevation: 5 };
  return StyleSheet.create({
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 8, width: '100%', maxWidth: 560, alignSelf: 'center' },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    logoText: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 36, lineHeight: 44, letterSpacing: 0.35, textShadowColor: palette.goldGlow, textShadowRadius: 8, textShadowOffset: { width: 0, height: 1 } },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    hbtn: { width: 34, height: 40, alignItems: 'center', justifyContent: 'center' },
    badge: { position: 'absolute', top: 6, right: 4, width: 10, height: 10, borderRadius: 5, backgroundColor: '#FF624F', borderWidth: 1.5, borderColor: palette.background, alignItems: 'center', justifyContent: 'center' },
    avatar: { width: 48, height: 48, borderRadius: 24, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: palette.wine, borderWidth: 2, borderColor: palette.gold },
    avatarImg: { width: '100%', height: '100%' },
    avatarText: { fontFamily: 'PlayfairDisplay_700Bold', fontSize: 16, color: palette.cream },
    pills: { flexDirection: 'row', gap: 9, paddingTop: 7, paddingBottom: 12, width: '100%', maxWidth: 560, alignSelf: 'center' },
    pill: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', height: 46, borderRadius: 24, borderWidth: 1.25, borderColor: palette.gold, backgroundColor: palette.pill, paddingHorizontal: 5, ...lift },
    pillText: { fontFamily: 'Inter_500Medium', fontSize: 14, color: palette.pillText, textShadowColor: palette.goldGlow, textShadowRadius: 4, textShadowOffset: { width: 0, height: 1 } },
    scroll: { paddingBottom: 24, width: '100%', maxWidth: 560, alignSelf: 'center' },
    section: { marginTop: 14 },
    secRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 },
    sec: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 26, lineHeight: 34, textShadowColor: palette.goldGlow, textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } },
    rankTitle: { flex: 1, flexShrink: 1, fontSize: 20, lineHeight: 25 },
    categoryHeading: { flex: 1, flexShrink: 1, fontSize: 22, lineHeight: 29 },
    all: { flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 32 },
    allText: { fontFamily: 'Inter_500Medium', fontSize: 16, textShadowColor: palette.goldGlow, textShadowRadius: 5, textShadowOffset: { width: 0, height: 1 } },
    coverWrap: { borderRadius: 10, borderWidth: 1.4, borderColor: palette.gold, backgroundColor: palette.wineRaised, shadowColor: palette.goldDark, shadowOpacity: 0.42, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 7 },
    coverClip: { flex: 1, margin: 1, borderRadius: 8, overflow: 'hidden' },
    ghost: { borderRadius: 10, borderWidth: 1, borderColor: palette.goldDark, backgroundColor: palette.wine, opacity: 0.72 },
    shelfNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: 14, borderWidth: 1, borderStyle: 'dashed', borderColor: palette.goldDark, backgroundColor: palette.card, paddingHorizontal: 18, marginBottom: 14 },
    shelfNoteText: { flexShrink: 1, fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, textAlign: 'center', color: palette.creamMuted },
    categoryMessage: { minHeight: 70, borderWidth: 1, borderColor: palette.goldDark, borderRadius: 16, backgroundColor: palette.card, paddingHorizontal: 14, flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center' },
    categoryMessageText: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19, flexShrink: 1 },
    visualStoryCover: { borderRadius: 10, borderWidth: 1, overflow: 'hidden', backgroundColor: palette.wine },
    visualStoryTitle: { marginTop: 7, fontFamily: 'Inter_600SemiBold', fontSize: 13 },
    visualStoryAuthor: { marginTop: 2, fontFamily: 'Inter_400Regular', fontSize: 11 },
    sheen: { position: 'absolute', top: 1, left: 1, right: 1, bottom: 1, borderRadius: 8, borderWidth: 1, borderTopColor: palette.goldGlow, borderLeftColor: palette.goldGlow, borderRightColor: palette.shadow, borderBottomColor: palette.shadow },
  });
});

import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useGetVisualStories, getGetVisualStoriesQueryKey } from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useColors } from '@/hooks/useColors';

export const VISUAL_STORY_CATEGORIES = [
  'Aşk', 'Dram', 'Polisiye', 'Gerilim', 'Mafya',
  'Fantastik', 'Bilim kurgu', 'Psikolojik', 'İlişkiler', 'Hayat hikâyeleri',
] as const;

export function VisualStoryDiscovery() {
  const colors = useColors();
  const [category, setCategory] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const params = { category: category ?? undefined, cursor };
  const stories = useGetVisualStories(params, {
    query: { queryKey: getGetVisualStoriesQueryKey(params), staleTime: 20_000, refetchOnMount: 'always' },
  });

  return (
    <ScrollView
      testID="visual-story-discovery"
      contentContainerStyle={[styles.page, { backgroundColor: colors.background }]}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.heading}>
        <Text style={[styles.eyebrow, { color: colors.gold }]}>AFILLI ÖNERİLERİ</Text>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>Görsel Hikâyeler</Text>
        <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>Her bölümde sekiz sahnelik görsel anlatılar.</Text>
      </View>
      <ScrollView horizontal style={styles.filterScroll} showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filters}>
        {['Tümü', ...VISUAL_STORY_CATEGORIES].map((label) => {
          const selected = label === 'Tümü' ? category === null : category === label;
          return (
            <Pressable key={label} testID={`visual-story-filter-${label}`} accessibilityRole="button"
              accessibilityState={{ selected }} onPress={() => { setCategory(label === 'Tümü' ? null : label); setCursor(undefined); }}
              style={[styles.filter, { borderColor: selected ? colors.gold : colors.border, backgroundColor: selected ? colors.secondary : colors.card }]}>
              <Text style={{ color: selected ? colors.primary : colors.mutedForeground, fontSize: 12, fontWeight: '600' }}>{label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {stories.isLoading ? <ActivityIndicator color={colors.gold} style={{ marginTop: 40 }} />
        : stories.error ? (
          <View style={styles.state}>
            <Feather name="wifi-off" size={24} color={colors.mutedForeground} />
            <Text style={{ color: colors.foreground, fontWeight: '700' }}>Hikâyeler yüklenemedi</Text>
            <Pressable testID="visual-story-retry" onPress={() => void stories.refetch()}>
              <Text style={{ color: colors.primary, fontWeight: '700' }}>Yeniden dene</Text>
            </Pressable>
          </View>
        ) : stories.data?.items.length ? (
          <View style={styles.list}>
            {stories.data.items.map((story) => (
              <Pressable key={story.id} testID={`visual-story-card-${story.id}`} accessibilityRole="button"
                accessibilityLabel={`${story.title}, ${story.authorNickname}`}
                onPress={() => router.push(`/visual-story/${story.id}` as never)}
                style={({ pressed }) => [styles.card, { backgroundColor: colors.card, borderColor: colors.border, opacity: pressed ? 0.9 : 1 }]}>
                {story.coverUrl ? <Image source={{ uri: story.coverUrl }} style={styles.cover} resizeMode="cover" />
                  : <View style={[styles.cover, styles.coverBlank, { backgroundColor: colors.secondary }]}><Feather name="image" size={26} color={colors.gold} /></View>}
                <View style={styles.details}>
                  <Text numberOfLines={2} style={[styles.cardTitle, { color: colors.foreground }]}>{story.title}</Text>
                  <Text numberOfLines={1} style={{ color: colors.mutedForeground, fontSize: 12, marginTop: 4 }}>{story.authorNickname}</Text>
                  <Text numberOfLines={2} style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 17, marginTop: 8 }}>{story.description}</Text>
                  <View style={styles.metadata}>
                    <Feather name="layers" size={13} color={colors.gold} />
                    <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{story.chapterCount} bölüm</Text>
                    <Text style={{ color: colors.gold, fontSize: 11 }}>·</Text>
                    <Text numberOfLines={1} style={{ color: colors.mutedForeground, fontSize: 11, flex: 1 }}>{story.categories.join(' · ')}</Text>
                  </View>
                </View>
                <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
              </Pressable>
            ))}
          </View>
        ) : (
          <View style={styles.state}>
            <Feather name="book-open" size={26} color={colors.gold} />
            <Text style={{ color: colors.foreground, fontWeight: '700' }}>Bu kategoride henüz yayın yok</Text>
            <Text style={{ color: colors.mutedForeground, textAlign: 'center' }}>Yeni hikâyeler yayınlandığında burada görünür.</Text>
          </View>
        )}

      {stories.data?.nextCursor ? (
        <Pressable testID="visual-story-next-page" accessibilityRole="button"
          disabled={stories.isFetching} onPress={() => setCursor(stories.data?.nextCursor ?? undefined)}
          style={[styles.more, { borderColor: colors.border }]}>
          {stories.isFetching ? <ActivityIndicator color={colors.gold} /> : <Text style={{ color: colors.primary, fontWeight: '700' }}>Sonraki sayfa</Text>}
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, paddingBottom: 48 },
  heading: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 2 },
  title: { fontSize: 27, fontWeight: '700', marginTop: 6 },
  subtitle: { fontSize: 13, marginTop: 5 },
  filterScroll: { height: 52, flexGrow: 0 },
  filters: { alignItems: 'center', gap: 8, paddingHorizontal: 16 },
  filter: { height: 36, borderWidth: 1, borderRadius: 18, paddingHorizontal: 13, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 14, gap: 12, paddingTop: 3 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 18, padding: 10 },
  cover: { width: 88, aspectRatio: 9 / 16, borderRadius: 12 },
  coverBlank: { alignItems: 'center', justifyContent: 'center' },
  details: { flex: 1, minWidth: 0 },
  cardTitle: { fontSize: 16, fontWeight: '700', lineHeight: 21 },
  metadata: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  state: { alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 190, padding: 24 },
  more: { marginHorizontal: 16, marginTop: 18, minHeight: 46, borderWidth: 1, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});

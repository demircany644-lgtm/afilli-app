import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetVisualStory, getGetVisualStoryQueryKey,
  useGetVisualStoryChapters, getGetVisualStoryChaptersQueryKey,
  useGetVisualStoryChapter, getGetVisualStoryChapterQueryKey,
  useSetVisualStorySceneLike, useRecordVisualStoryChapterRead,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { TopBar } from '@/components/bulletins/TopBar';
import { useColors } from '@/hooks/useColors';

export function VisualStoryReader({ id }: { id: string }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { bolum } = useLocalSearchParams<{ bolum?: string }>();
  const story = useGetVisualStory(id, { query: { queryKey: getGetVisualStoryQueryKey(id), staleTime: 20_000 } });
  const chapters = useGetVisualStoryChapters(id, { query: { queryKey: getGetVisualStoryChaptersQueryKey(id), staleTime: 20_000 } });
  const published = useMemo(() => (chapters.data ?? []).filter((chapter) => chapter.readable), [chapters.data]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    const next = typeof bolum === 'string' && published.some((chapter) => chapter.id === bolum)
      ? bolum : published[0]?.id ?? null;
    setSelectedId(next);
  }, [bolum, published]);
  const chapter = useGetVisualStoryChapter(id, selectedId ?? '', {
    query: { enabled: !!selectedId, queryKey: getGetVisualStoryChapterQueryKey(id, selectedId ?? ''), staleTime: 15_000 },
  });
  const like = useSetVisualStorySceneLike();
  const recordRead = useRecordVisualStoryChapterRead();
  useEffect(() => {
    if (chapter.data?.status === 'published') {
      void recordRead.mutateAsync({ id: chapter.data.id }).catch(() => {});
    }
  }, [chapter.data?.id, chapter.data?.status]);

  const activeIndex = published.findIndex((item) => item.id === selectedId);
  const goToChapter = (chapterId: string) => {
    setSelectedId(chapterId);
    router.replace(`/visual-story/${id}?bolum=${chapterId}` as never);
  };
  const share = async () => {
    if (!selectedId) return;
    const domain = process.env.EXPO_PUBLIC_DOMAIN;
    const shareUrl = domain
      ? `https://${domain}/api/share/visual-stories/${id}?chapterId=${selectedId}`
      : null;
    if (!shareUrl) return;
    try {
      await Share.share({ message: `${story.data?.title ?? 'Görsel Hikâye'}\n${shareUrl}` });
    } catch {
      // Sharing is optional; the chapter remains open if the OS share sheet is unavailable.
    }
  };

  if (story.isLoading || chapters.isLoading) {
    return <View style={[styles.state, { backgroundColor: colors.background }]}><ActivityIndicator color={colors.gold} /></View>;
  }
  if (story.error || chapters.error || !story.data) {
    return (
      <View style={[styles.state, { backgroundColor: colors.background }]}>
        <Feather name="wifi-off" size={25} color={colors.mutedForeground} />
        <Text style={{ color: colors.foreground, fontWeight: '700' }}>Görsel hikâye açılamadı</Text>
        <Pressable onPress={() => { void story.refetch(); void chapters.refetch(); }}><Text style={{ color: colors.primary }}>Yeniden dene</Text></Pressable>
      </View>
    );
  }
  if (!published.length) {
    return (
      <ScrollView contentContainerStyle={[styles.page, { backgroundColor: colors.background }]}>
        <View style={styles.state}>
          <Feather name="book-open" size={28} color={colors.gold} />
          <Text style={{ color: colors.foreground, fontWeight: '700' }}>Henüz yayınlanmış bölüm yok</Text>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView testID="visual-story-reader" contentContainerStyle={[styles.page, { backgroundColor: colors.background }]} showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        {story.data.coverUrl ? <Image source={{ uri: story.data.coverUrl }} style={styles.hero} resizeMode="cover" /> : null}
        <Text style={[styles.eyebrow, { color: colors.gold }]}>GÖRSEL HİKÂYE · {story.data.categories.join(' · ')}</Text>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{story.data.title}</Text>
        <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>Yazan {story.data.authorNickname}</Text>
        <Text style={{ color: colors.foreground, lineHeight: 21, marginTop: 10 }}>{story.data.description}</Text>
        <Pressable testID="visual-story-share" accessibilityRole="button" accessibilityLabel="Bölümü paylaş"
          onPress={() => void share()} style={[styles.share, { borderColor: colors.border }]}>
          <Feather name="share-2" size={16} color={colors.gold} />
          <Text style={{ color: colors.primary, fontWeight: '700' }}>Bu bölümü paylaş</Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chapterList}>
        {published.map((item) => (
          <Pressable key={item.id} testID={`visual-story-chapter-${item.chapterNumber}`}
            accessibilityRole="button" accessibilityState={{ selected: item.id === selectedId }}
            onPress={() => goToChapter(item.id)}
            style={[styles.chapterChip, { backgroundColor: item.id === selectedId ? colors.primary : colors.card, borderColor: colors.border }]}>
            <Text style={{ color: item.id === selectedId ? colors.primaryForeground : colors.foreground, fontWeight: '700', fontSize: 12 }}>
              {item.chapterNumber}. {item.title}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {chapter.isLoading ? <ActivityIndicator color={colors.gold} style={{ marginTop: 32 }} />
        : chapter.error || !chapter.data ? (
          <View style={styles.state}><Text style={{ color: colors.mutedForeground }}>Bölüm yüklenemedi.</Text></View>
        ) : (
          <>
            <View style={styles.chapterHeading}>
              <Text style={[styles.chapterNumber, { color: colors.gold }]}>BÖLÜM {chapter.data.chapterNumber}</Text>
              <Text style={[styles.chapterTitle, { color: colors.foreground }]}>{chapter.data.title}</Text>
              <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>
                {chapter.data.uniqueReaders} okur · {chapter.data.likeCount} beğeni · {chapter.data.commentCount} yorum
              </Text>
            </View>
            {chapter.data.scenes.map((scene) => (
              <View key={scene.id} testID={`visual-story-scene-${scene.position}`}
                style={[styles.scene, { backgroundColor: colors.card, borderColor: colors.border }]}>
                {scene.mediaUrl ? <Image source={{ uri: scene.mediaUrl }} style={styles.sceneImage} resizeMode="cover"
                  accessibilityLabel={scene.description || scene.title || `Sahne ${scene.position}`} />
                  : <View style={[styles.sceneImage, styles.sceneBlank, { backgroundColor: colors.secondary }]}>
                    <Feather name="image" size={27} color={colors.gold} />
                  </View>}
                <Text style={[styles.sceneNumber, { color: colors.gold }]}>SAHNE {scene.position}</Text>
                {scene.title ? <Text style={[styles.chapterTitle, { color: colors.foreground }]}>{scene.title}</Text> : null}
                <Text style={[styles.sceneText, { color: colors.foreground }]}>{scene.body}</Text>
                <View style={styles.sceneActions}>
                  <Pressable testID={`visual-story-like-${scene.id}`} accessibilityRole="button"
                    accessibilityLabel={scene.liked ? 'Beğeniyi kaldır' : 'Sahneyi beğen'}
                    accessibilityState={{ selected: scene.liked }} disabled={like.isPending}
                    onPress={async () => {
                      await like.mutateAsync({ id: scene.id, data: { liked: !scene.liked } });
                      await queryClient.invalidateQueries({ queryKey: getGetVisualStoryChapterQueryKey(id, chapter.data.id) });
                    }}
                    style={[styles.action, { borderColor: colors.border }]}>
                    <Feather name={scene.liked ? 'heart' : 'heart'} size={16} color={scene.liked ? colors.destructive : colors.gold} />
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>{scene.likeCount}</Text>
                  </Pressable>
                  <Pressable testID={`visual-story-comments-${scene.id}`} accessibilityRole="button"
                    accessibilityLabel={`Sahne ${scene.position} yorumları`}
                    onPress={() => router.push(`/visual-story/${id}/comments/${scene.id}?chapterId=${chapter.data!.id}` as never)}
                    style={[styles.action, { borderColor: colors.border }]}>
                    <Feather name="message-circle" size={16} color={colors.gold} />
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>{scene.commentCount}</Text>
                  </Pressable>
                </View>
              </View>
            ))}
            <View style={styles.pager}>
              <Pressable testID="visual-story-prev-chapter" disabled={activeIndex <= 0}
                onPress={() => activeIndex > 0 && goToChapter(published[activeIndex - 1].id)}
                style={[styles.pagerBtn, { borderColor: colors.border, opacity: activeIndex <= 0 ? 0.4 : 1 }]}>
                <Feather name="chevron-left" size={18} color={colors.gold} />
                <Text style={{ color: colors.foreground }}>Önceki</Text>
              </Pressable>
              <Pressable testID="visual-story-next-chapter" disabled={activeIndex < 0 || activeIndex >= published.length - 1}
                onPress={() => activeIndex >= 0 && activeIndex < published.length - 1 && goToChapter(published[activeIndex + 1].id)}
                style={[styles.pagerBtn, { borderColor: colors.border, opacity: activeIndex < 0 || activeIndex >= published.length - 1 ? 0.4 : 1 }]}>
                <Text style={{ color: colors.foreground }}>Sonraki</Text>
                <Feather name="chevron-right" size={18} color={colors.gold} />
              </Pressable>
            </View>
          </>
        )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingBottom: 48 },
  header: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 16 },
  hero: { width: '100%', aspectRatio: 16 / 9, borderRadius: 18, marginBottom: 16 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.2, marginBottom: 7 },
  title: { fontSize: 27, fontWeight: '700', marginBottom: 5 },
  share: { alignSelf: 'flex-start', minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, marginTop: 14 },
  chapterList: { gap: 8, paddingHorizontal: 14, paddingVertical: 12 },
  chapterChip: { borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 },
  chapterHeading: { paddingHorizontal: 20, paddingVertical: 16, gap: 5 },
  chapterNumber: { fontSize: 10, fontWeight: '700', letterSpacing: 1.3 },
  chapterTitle: { fontSize: 23, fontWeight: '700' },
  scene: { marginHorizontal: 14, marginBottom: 16, borderWidth: 1, borderRadius: 20, padding: 12, overflow: 'hidden' },
  sceneImage: { width: '100%', aspectRatio: 16 / 9, borderRadius: 14, marginBottom: 12 },
  sceneBlank: { alignItems: 'center', justifyContent: 'center' },
  sceneNumber: { fontSize: 10, fontWeight: '700', letterSpacing: 1.2 },
  sceneText: { fontSize: 15, lineHeight: 23, marginTop: 8 },
  sceneActions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  action: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 19, paddingHorizontal: 13 },
  pager: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 14, marginTop: 5 },
  pagerBtn: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14 },
  state: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, minHeight: 220 },
});

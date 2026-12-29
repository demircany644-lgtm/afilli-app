import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetVisualStoryAccess, getGetVisualStoryAccessQueryKey,
  useGetMyVisualStories, getGetMyVisualStoriesQueryKey,
  useGetMyCommunityChatPaymentRequests, getGetMyCommunityChatPaymentRequestsQueryKey,
  useCreateVisualStory,
  useRequestVisualStoryMediaUpload, useCompleteVisualStoryMediaUpload,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { TopBar } from '@/components/bulletins/TopBar';
import { useColors } from '@/hooks/useColors';
import { VISUAL_STORY_CATEGORIES } from './VisualStoryDiscovery';
import { pickVisualStoryImage, uploadVisualStoryImage } from '@/lib/visual-story-media';
import type { LocalImage } from '@/lib/writer-store';

export function VisualStoryLibrary() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const access = useGetVisualStoryAccess({ query: {
    queryKey: getGetVisualStoryAccessQueryKey(), staleTime: 0, refetchInterval: 5_000,
    refetchIntervalInBackground: false, refetchOnWindowFocus: true,
  } });
  const stories = useGetMyVisualStories({ query: { queryKey: getGetMyVisualStoriesQueryKey(), staleTime: 5_000 } });
  const sharedPayments = useGetMyCommunityChatPaymentRequests({ purpose: 'visual_story' }, {
    query: { queryKey: getGetMyCommunityChatPaymentRequestsQueryKey({ purpose: 'visual_story' }), staleTime: 5_000 },
  });
  const createStory = useCreateVisualStory();
  const requestUpload = useRequestVisualStoryMediaUpload();
  const completeUpload = useCompleteVisualStoryMediaUpload();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [categories, setCategories] = useState<string[]>([]);
  const [cover, setCover] = useState<LocalImage | null>(null);
  const [coverId, setCoverId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = createStory.isPending || requestUpload.isPending || completeUpload.isPending;

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getGetVisualStoryAccessQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getGetMyVisualStoriesQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getGetMyCommunityChatPaymentRequestsQueryKey({ purpose: 'visual_story' }) }),
    ]);
  };
  useFocusEffect(useCallback(() => {
    void refresh();
  }, [queryClient]));
  const openCheckout = () => router.push({ pathname: '/web-purchase', params: { kind: 'visual_story_creator_access' } });
  const chooseCover = async () => {
    const result = await pickVisualStoryImage();
    if ('cancelled' in result) return;
    if ('error' in result) { setNotice(result.error); return; }
    setCover(result.image);
    setCoverId(null);
    setNotice(null);
  };
  const create = async () => {
    if (!title.trim()) { setNotice('Hikâye başlığını yaz.'); return; }
    if (categories.length > 5) { setNotice('En fazla beş kategori seçebilirsin.'); return; }
    try {
      setNotice(null);
      let finalCoverId = coverId;
      if (cover && !finalCoverId) {
        const uploaded = await uploadVisualStoryImage(
          cover, 'cover', requestUpload.mutateAsync, completeUpload.mutateAsync,
        );
        finalCoverId = uploaded.id;
        setCoverId(uploaded.id);
      }
      const story = await createStory.mutateAsync({
        data: { title: title.trim(), description: description.trim(), categories, coverMediaId: finalCoverId },
      });
      await refresh();
      router.push(`/visual-story-editor/${story.id}` as never);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Görsel hikâye oluşturulamadı.');
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <TopBar title="Görsel Hikâyelerim" backTo="/(tabs)/write" />
      <ScrollView testID="visual-story-library" contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Text style={[styles.eyebrow, { color: colors.gold }]}>YAZAR ALANI</Text>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>Görsel Hikâyelerim</Text>
        <Text style={{ color: colors.mutedForeground, lineHeight: 20 }}>
          Bu alan klasik kitap yazımından ayrıdır. Görsel hikâyeyi yayınlamak için içerik ve haklar yönetici incelemesinden geçer.
        </Text>

        {access.isLoading ? <ActivityIndicator color={colors.gold} style={{ margin: 16 }} />
          : access.error ? (
            <View style={[styles.notice, { borderColor: colors.border }]}>
              <Text style={{ color: colors.destructive }}>Yazar erişimi kontrol edilemedi.</Text>
              <Pressable onPress={() => void access.refetch()}><Text style={{ color: colors.primary }}>Yeniden dene</Text></Pressable>
            </View>
          ) : access.data?.hasAccess ? (
            <View style={[styles.access, { borderColor: colors.gold, backgroundColor: colors.secondary }]}>
              <Feather name="check-circle" size={18} color={colors.gold} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.foreground, fontWeight: '700' }}>Yazar erişimin açık</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 12, marginTop: 3 }}>İlk 15 bölüm her kitap için ücretsizdir.</Text>
              </View>
            </View>
          ) : (
            <View style={[styles.access, { borderColor: colors.border, backgroundColor: colors.card }]}>
              <Feather name="lock" size={18} color={colors.gold} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.foreground, fontWeight: '700' }}>Görsel hikâye yazar erişimi</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18, marginTop: 3 }}>
                  {access.data?.checkoutAvailable
                    ? `Yönetici tarafından belirlenen tek seferlik erişim ücreti: ${access.data.priceTry?.toLocaleString('tr-TR')} TL. Web IBAN sayfasında dekont gönderilir; erişim yönetici onayından sonra açılır.`
                    : 'Erişim ve ücret yönetici tarafından açıldığında başvuru yapılabilir.'}
                </Text>
                {sharedPayments.data?.find((payment) => payment.purpose === 'visual_story_creator_access') ? (
                  <Text style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 4 }}>
                    Ödeme durumu: {sharedPayments.data.find((payment) => payment.purpose === 'visual_story_creator_access')?.status}
                  </Text>
                ) : null}
              </View>
              {access.data?.checkoutAvailable ? (
                <Pressable testID="visual-story-start-access-payment" accessibilityRole="button"
                  onPress={() => void openCheckout()} style={[styles.smallButton, { backgroundColor: colors.primary }]}>
                  <Text style={{ color: colors.primaryForeground, fontSize: 12, fontWeight: '700' }}>Web IBAN sayfası</Text>
                </Pressable>
              ) : null}
            </View>
          )}

        {notice ? <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, marginTop: 10 }}>{notice}</Text> : null}

        {access.data?.hasAccess ? (
          <View style={[styles.form, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.formTitle, { color: colors.foreground }]}>Yeni görsel hikâye</Text>
            <TextInput testID="visual-story-new-title" value={title} onChangeText={setTitle}
              placeholder="Hikâye başlığı" placeholderTextColor={colors.mutedForeground} maxLength={120}
              style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
            <TextInput testID="visual-story-new-description" value={description} onChangeText={setDescription}
              placeholder="Kısa açıklama" placeholderTextColor={colors.mutedForeground} multiline maxLength={2000}
              style={[styles.input, styles.description, { borderColor: colors.border, color: colors.foreground }]} />
            <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>En fazla 5 kategori seç.</Text>
            <View style={styles.categoryGrid}>
              {VISUAL_STORY_CATEGORIES.map((category) => {
                const selected = categories.includes(category);
                return <Pressable key={category} testID={`visual-story-new-category-${category}`}
                  accessibilityRole="button" accessibilityState={{ selected }}
                  disabled={!selected && categories.length >= 5}
                  onPress={() => setCategories((current) => selected ? current.filter((item) => item !== category) : [...current, category])}
                  style={[styles.category, { borderColor: selected ? colors.gold : colors.border, backgroundColor: selected ? colors.secondary : colors.card, opacity: !selected && categories.length >= 5 ? 0.45 : 1 }]}>
                  <Text style={{ color: selected ? colors.primary : colors.foreground, fontSize: 12 }}>{category}</Text>
                </Pressable>;
              })}
            </View>
            <Pressable testID="visual-story-cover-pick" accessibilityRole="button" onPress={() => void chooseCover()}
              style={[styles.coverPick, { borderColor: colors.border, backgroundColor: colors.secondary }]}>
              {cover ? <Image source={{ uri: cover.uri }} style={styles.coverPreview} resizeMode="cover" /> : (
                <><Feather name="image" size={22} color={colors.gold} /><Text style={{ color: colors.primary, fontWeight: '700' }}>Kapak görseli ekle</Text></>
              )}
            </Pressable>
            <Pressable testID="visual-story-create" accessibilityRole="button" disabled={busy}
              onPress={() => void create()} style={[styles.create, { backgroundColor: colors.primary, opacity: busy ? 0.55 : 1 }]}>
              {busy ? <ActivityIndicator color={colors.primaryForeground} /> : <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Hikâyeyi oluştur</Text>}
            </Pressable>
          </View>
        ) : null}

        <Text style={[styles.formTitle, { color: colors.foreground, marginTop: 20 }]}>Kitaplarım</Text>
        {stories.isLoading ? <ActivityIndicator color={colors.gold} style={{ margin: 16 }} />
          : stories.error ? <Text style={{ color: colors.destructive }}>Kitap listesi alınamadı.</Text>
            : stories.data?.length ? stories.data.map((story) => (
              <Pressable key={story.id} testID={`visual-story-library-book-${story.id}`}
                onPress={() => router.push(`/visual-story-editor/${story.id}` as never)}
                style={[styles.book, { backgroundColor: colors.card, borderColor: colors.border }]}>
                {story.coverUrl ? <Image source={{ uri: story.coverUrl }} style={styles.bookCover} resizeMode="cover" /> :
                  <View style={[styles.bookCover, styles.coverEmpty, { backgroundColor: colors.secondary }]}><Feather name="image" size={18} color={colors.gold} /></View>}
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={{ color: colors.foreground, fontWeight: '700' }}>{story.title}</Text>
                  <Text style={{ color: colors.mutedForeground, fontSize: 12, marginTop: 3 }}>{story.chapterCount} bölüm · {story.status === 'published' ? 'Yayında' : 'Taslak'}</Text>
                  <Text style={{ color: colors.gold, fontSize: 11, marginTop: 4 }}>
                    {story.hasUnlimitedAccess ? 'Sınırsız bölüm hakkı' : `${Math.min(story.chapterCount, 15)}/15 ücretsiz bölüm`}
                  </Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
              </Pressable>
            )) : <Text style={{ color: colors.mutedForeground, paddingVertical: 12 }}>Henüz görsel hikâye yok.</Text>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 45 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.4 },
  heading: { fontSize: 26, fontWeight: '700', marginTop: 5, marginBottom: 7 },
  access: { borderWidth: 1, borderRadius: 16, padding: 12, marginTop: 15, flexDirection: 'row', alignItems: 'center', gap: 10 },
  smallButton: { minHeight: 38, paddingHorizontal: 11, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  notice: { borderWidth: 1, padding: 12, borderRadius: 14, marginTop: 12, gap: 7 },
  form: { borderWidth: 1, borderRadius: 18, padding: 14, marginTop: 16, gap: 11 },
  formTitle: { fontSize: 19, fontWeight: '700' },
  input: { minHeight: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, fontSize: 14 },
  description: { minHeight: 86, textAlignVertical: 'top', paddingTop: 11 },
  categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  category: { borderWidth: 1, borderRadius: 16, paddingVertical: 7, paddingHorizontal: 10 },
  coverPick: { minHeight: 125, borderWidth: 1, borderStyle: 'dashed', borderRadius: 14, alignItems: 'center', justifyContent: 'center', gap: 6, overflow: 'hidden' },
  coverPreview: { width: '100%', aspectRatio: 16 / 9, borderRadius: 12 },
  create: { minHeight: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  book: { minHeight: 86, borderWidth: 1, borderRadius: 16, padding: 9, flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 9 },
  bookCover: { width: 108, aspectRatio: 16 / 9, borderRadius: 8 },
  coverEmpty: { alignItems: 'center', justifyContent: 'center' },
});

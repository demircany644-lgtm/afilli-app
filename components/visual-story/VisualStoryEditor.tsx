import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, StyleSheet, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetVisualStory, getGetVisualStoryQueryKey,
  useGetVisualStoryChapters, getGetVisualStoryChaptersQueryKey,
  useGetVisualStoryChapter, getGetVisualStoryChapterQueryKey,
  useGetMyVisualStoryChapterRequests, getGetMyVisualStoryChapterRequestsQueryKey,
  useCreateVisualStoryChapter, useSaveVisualStoryChapter,
  useSetVisualStoryChapterPublication, useSetVisualStoryPublication, useUpdateVisualStory,
  useRequestVisualStoryMediaUpload, useCompleteVisualStoryMediaUpload,
  useCreateVisualStoryChapterRequest,
} from '@workspace/api-client-react';
import type { VisualStoryScene } from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { TopBar } from '@/components/bulletins/TopBar';
import { useColors } from '@/hooks/useColors';
import { useCommunity } from '@/context/CommunityContext';
import { VISUAL_STORY_CATEGORIES } from './VisualStoryDiscovery';
import { pickVisualStoryImage, uploadVisualStoryImage } from '@/lib/visual-story-media';
import { restoreImage } from '@/lib/writer-media';
import type { LocalImage } from '@/lib/writer-store';

type SceneDraft = Pick<VisualStoryScene, 'position' | 'title' | 'description' | 'body' | 'mediaId'> & Partial<Pick<VisualStoryScene, 'id' | 'mediaUrl' | 'wordCount' | 'liked' | 'likeCount' | 'commentCount'>>;
type DraftCache = { revision: number; title: string; scenes: SceneDraft[]; localImages: Record<string, LocalImage> };

const wordCount = (value: string) => value.trim() ? value.trim().split(/\s+/u).length : 0;

export function VisualStoryEditor({ id }: { id: string }) {
  const colors = useColors();
  const { userId } = useCommunity();
  const queryClient = useQueryClient();
  const { chapterId: routeChapterId } = useLocalSearchParams<{ chapterId?: string }>();
  const story = useGetVisualStory(id, { query: { queryKey: getGetVisualStoryQueryKey(id), staleTime: 2_000 } });
  const chapters = useGetVisualStoryChapters(id, { query: { queryKey: getGetVisualStoryChaptersQueryKey(id), staleTime: 2_000 } });
  const requests = useGetMyVisualStoryChapterRequests({
    query: { queryKey: getGetMyVisualStoryChapterRequestsQueryKey(), staleTime: 5_000 },
  });
  const [selectedId, setSelectedId] = useState<string | null>(routeChapterId ?? null);
  useEffect(() => {
    if (routeChapterId && chapters.data?.some((item) => item.id === routeChapterId)) setSelectedId(routeChapterId);
    else if (!selectedId && chapters.data?.length) setSelectedId(chapters.data[0].id);
  }, [routeChapterId, chapters.data, selectedId]);
  const chapter = useGetVisualStoryChapter(id, selectedId ?? '', {
    query: { enabled: !!selectedId, queryKey: getGetVisualStoryChapterQueryKey(id, selectedId ?? ''), staleTime: 2_000 },
  });
  const createChapter = useCreateVisualStoryChapter();
  const saveChapter = useSaveVisualStoryChapter();
  const publishChapter = useSetVisualStoryChapterPublication();
  const publishStory = useSetVisualStoryPublication();
  const updateStory = useUpdateVisualStory();
  const requestUpload = useRequestVisualStoryMediaUpload();
  const completeUpload = useCompleteVisualStoryMediaUpload();
  const createRequest = useCreateVisualStoryChapterRequest();

  const [chapterTitle, setChapterTitle] = useState('');
  const [scenes, setScenes] = useState<SceneDraft[]>([]);
  const [localImages, setLocalImages] = useState<Record<string, LocalImage>>({});
  const [revision, setRevision] = useState<number | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newCategories, setNewCategories] = useState<string[]>([]);
  const [newCover, setNewCover] = useState<LocalImage | null>(null);
  const [newCoverId, setNewCoverId] = useState<string | null>(null);
  const [requestedChapters, setRequestedChapters] = useState('5');
  const [requestNote, setRequestNote] = useState('');
  const [paymentRequestId, setPaymentRequestId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveLock = useRef(false);
  const editorRef = useRef({ chapterTitle, scenes, localImages, revision, ready: draftReady });
  const cacheKey = userId && selectedId ? `visual-story-draft:${userId}:${id}:${selectedId}` : null;
  const legacyCacheKey = selectedId ? `visual-story-draft:${id}:${selectedId}` : null;
  const currentChapter = chapter.data;
  const isBeyondFreeLimit = !!story.data && story.data.chapterCount >= story.data.freeChapterLimit && !story.data.hasUnlimitedAccess;
  const ownRequests = useMemo(() => (requests.data ?? []).filter((item) => item.bookId === id), [requests.data, id]);
  const pendingRequest = ownRequests.find((item) => ['pending', 'offered', 'awaiting_payment', 'under_review'].includes(item.status));

  useEffect(() => {
    editorRef.current = { chapterTitle, scenes, localImages, revision, ready: draftReady };
  }, [chapterTitle, scenes, localImages, revision, draftReady]);

  useEffect(() => {
    let cancelled = false;
    setDraftReady(false);
    setRevision(null);
    setChapterTitle('');
    setScenes([]);
    setLocalImages({});
    if (!currentChapter || !cacheKey) return () => { cancelled = true; };
    void (async () => {
      let title = currentChapter.title;
      let nextScenes: SceneDraft[] = currentChapter.scenes.map((scene) => ({
        id: scene.id, position: scene.position, title: scene.title, description: scene.description,
        body: scene.body, mediaId: scene.mediaId,
        mediaUrl: scene.mediaUrl, wordCount: scene.wordCount, liked: scene.liked,
        likeCount: scene.likeCount, commentCount: scene.commentCount,
      }));
      let pendingImages: Record<string, LocalImage> = {};
      try {
        let serialized = await AsyncStorage.getItem(cacheKey);
        if (!serialized && legacyCacheKey) {
          serialized = await AsyncStorage.getItem(legacyCacheKey);
          if (serialized) await AsyncStorage.setItem(cacheKey, serialized);
        }
        const cached = serialized ? JSON.parse(serialized) as DraftCache : null;
        if (cached?.revision === currentChapter.revision && Array.isArray(cached.scenes) && cached.scenes.length <= 8) {
          title = cached.title;
          nextScenes = cached.scenes.map((scene, index) => ({
            ...scene, id: scene.id ?? randomUUID(), position: index + 1,
            title: scene.title ?? '', description: scene.description ?? '',
          }));
          const restored = await Promise.all(Object.entries(cached.localImages ?? {}).map(async ([key, image]) => {
            const owner = nextScenes.find(scene => scene.id === key)
              ?? nextScenes.find(scene => String(scene.position) === key);
            if (!owner?.id) return null;
            try { return [owner.id, await restoreImage(image)] as const; } catch { return null; }
          }));
          pendingImages = Object.fromEntries(restored.filter((entry): entry is readonly [string, LocalImage] => !!entry));
        } else if (serialized) {
          await AsyncStorage.removeItem(cacheKey);
        }
      } catch { /* Server copy remains authoritative if the local cache is damaged. */ }
      if (cancelled) return;
      setChapterTitle(title);
      setScenes(nextScenes);
      setLocalImages(pendingImages);
      setRevision(currentChapter.revision);
      setDraftReady(true);
    })();
    return () => { cancelled = true; };
  }, [currentChapter?.id, currentChapter?.revision, cacheKey, legacyCacheKey]);

  const flushSave = useCallback(async () => {
    if (!selectedId || !cacheKey || !editorRef.current.ready || editorRef.current.revision == null || saveLock.current) return;
    const snapshot = editorRef.current;
    const expectedRevision = snapshot.revision;
    if (expectedRevision === null) return;
    saveLock.current = true;
    setSaving(true);
    const saveId = randomUUID();
    const payload = {
      title: snapshot.chapterTitle,
      expectedRevision,
      saveId,
      scenes: snapshot.scenes.map((scene, index) => ({
        id: scene.id,
        position: index + 1,
        title: scene.title,
        description: scene.description,
        body: scene.body,
        mediaId: scene.mediaId,
      })),
    };
    try {
      const saved = await saveChapter.mutateAsync({ id, chapterId: selectedId, data: payload });
      editorRef.current = { ...editorRef.current, revision: saved.revision };
      setRevision(saved.revision);
      await AsyncStorage.setItem(cacheKey, JSON.stringify({
        revision: saved.revision,
        title: snapshot.chapterTitle,
        scenes: snapshot.scenes,
        localImages: snapshot.localImages,
      } satisfies DraftCache));
      await queryClient.invalidateQueries({ queryKey: getGetVisualStoryChaptersQueryKey(id) });
      await queryClient.invalidateQueries({ queryKey: getGetVisualStoryChapterQueryKey(id, selectedId) });
      if (JSON.stringify(editorRef.current.scenes) !== JSON.stringify(snapshot.scenes)
        || editorRef.current.chapterTitle !== snapshot.chapterTitle) {
        saveTimer.current = setTimeout(() => void flushSave(), 250);
      } else {
        setNotice(null);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Taslak buluta kaydedilemedi; cihazdaki kopya korunuyor.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }, [id, selectedId, cacheKey, queryClient, saveChapter]);

  useEffect(() => {
    if (!draftReady || !cacheKey || revision == null) return;
    const cache: DraftCache = { revision, title: chapterTitle, scenes, localImages };
    void AsyncStorage.setItem(cacheKey, JSON.stringify(cache)).catch(() => {});
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushSave(), 1_000);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [chapterTitle, scenes, localImages, revision, draftReady, cacheKey, flushSave]);

  useFocusEffect(useCallback(() => {
    if (draftReady) void flushSave();
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: getGetVisualStoryQueryKey(id) }),
      queryClient.invalidateQueries({ queryKey: getGetVisualStoryChaptersQueryKey(id) }),
      queryClient.invalidateQueries({ queryKey: getGetMyVisualStoryChapterRequestsQueryKey() }),
    ]);
    return () => {};
  }, [draftReady, flushSave, queryClient, id]));

  const refreshStory = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getGetVisualStoryQueryKey(id) }),
      queryClient.invalidateQueries({ queryKey: getGetVisualStoryChaptersQueryKey(id) }),
      queryClient.invalidateQueries({ queryKey: getGetMyVisualStoryChapterRequestsQueryKey() }),
    ]);
  };

  const makeChapter = async () => {
    if (isBeyondFreeLimit) {
      setNotice('Bu kitabın ilk 15 bölüm hakkı tamamlandı. Devam etmek için yöneticiye bölüm artırma talebi gönderebilirsiniz.');
      return;
    }
    try {
      const created = await createChapter.mutateAsync({ id });
      setSelectedId(created.id);
      router.replace(`/visual-story-editor/${id}?chapterId=${created.id}` as never);
      await refreshStory();
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Bölüm oluşturulamadı.');
    }
  };

  const updateScene = (sceneId: string, field: 'title' | 'description' | 'body', value: string) => {
    setScenes((current) => current.map((scene) => {
      if (scene.id !== sceneId) return scene;
      return field === 'body'
        ? { ...scene, body: value, wordCount: wordCount(value) }
        : { ...scene, [field]: value };
    }));
    setNotice(null);
  };
  const chooseSceneImage = async (sceneId: string) => {
    const result = await pickVisualStoryImage();
    if ('cancelled' in result) return;
    if ('error' in result) { setNotice(result.error); return; }
    setLocalImages((current) => ({ ...current, [sceneId]: result.image }));
    setScenes((current) => current.map((scene) => scene.id === sceneId
      ? { ...scene, mediaId: null, mediaUrl: null } : scene));
    setNotice(null);
    try {
      const uploaded = await uploadVisualStoryImage(result.image, 'scene', requestUpload.mutateAsync, completeUpload.mutateAsync);
      setScenes((current) => current.map((scene) => scene.id === sceneId
        ? { ...scene, mediaId: uploaded.id, mediaUrl: uploaded.url } : scene));
      setLocalImages((current) => { const next = { ...current }; delete next[sceneId]; return next; });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Görsel cihazda saklandı; bağlantı gelince yeniden yükle.');
    }
  };
  const uploadPendingScene = async (sceneId: string) => {
    const image = localImages[sceneId];
    if (!image) return;
    try {
      const uploaded = await uploadVisualStoryImage(image, 'scene', requestUpload.mutateAsync, completeUpload.mutateAsync);
      setScenes((current) => current.map((scene) => scene.id === sceneId
        ? { ...scene, mediaId: uploaded.id, mediaUrl: uploaded.url } : scene));
      setLocalImages((current) => { const next = { ...current }; delete next[sceneId]; return next; });
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Görsel yüklenemedi.');
    }
  };
  const addScene = () => {
    if (scenes.length >= 8) return;
    setScenes((current) => [...current, {
      id: randomUUID(), position: current.length + 1, title: '', description: '', body: '', mediaId: null,
    }]);
    setNotice(null);
  };
  const moveScene = (sceneId: string, offset: -1 | 1) => {
    setScenes((current) => {
      const from = current.findIndex((scene) => scene.id === sceneId);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      [next[from], next[to]] = [next[to], next[from]];
      return next.map((scene, index) => ({ ...scene, position: index + 1 }));
    });
  };
  const removeScene = (scene: SceneDraft) => {
    const remove = () => {
      setScenes((current) => current.filter((item) => item.id !== scene.id)
        .map((item, index) => ({ ...item, position: index + 1 })));
      if (scene.id) setLocalImages((current) => {
        const next = { ...current };
        delete next[scene.id!];
        return next;
      });
    };
    Alert.alert(
      'Sahne silinsin mi?',
      'Bu sahneyle birlikte ona ait beğeni ve yorumlar da kaldırılır.',
      [
        { text: 'Vazgeç', style: 'cancel' },
        { text: 'Sahneyi sil', style: 'destructive', onPress: remove },
      ],
    );
  };
  const removeSceneImage = (sceneId: string) => {
    setScenes((current) => current.map((scene) => scene.id === sceneId
      ? { ...scene, mediaId: null, mediaUrl: null } : scene));
    setLocalImages((current) => { const next = { ...current }; delete next[sceneId]; return next; });
  };
  const publishCurrentChapter = async () => {
    if (!selectedId) return;
    if (!scenes.length || scenes.length > 8 || scenes.some((scene) =>
      !scene.title.trim() || !scene.description.trim() || !scene.body.trim() || !scene.mediaId)) {
      setNotice('Yayınlamak için her sahneye başlık, görsel açıklaması, metin ve görsel ekle.');
      return;
    }
    try {
      await flushSave();
      await publishChapter.mutateAsync({ id, chapterId: selectedId, data: { status: 'published' } });
      await refreshStory();
      setNotice('Bölüm yayınlandı.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Bölüm yayınlanamadı.');
    }
  };

  const saveBookDetails = async () => {
    if (!story.data) return;
    try {
      let finalCoverId = newCoverId ?? story.data.coverMediaId;
      if (newCover && !newCoverId) {
        const uploaded = await uploadVisualStoryImage(newCover, 'cover', requestUpload.mutateAsync, completeUpload.mutateAsync);
        finalCoverId = uploaded.id;
        setNewCoverId(uploaded.id);
      }
      await updateStory.mutateAsync({
        id,
        data: {
          title: newTitle.trim() || story.data.title,
          description: newDescription.trim() || story.data.description,
          categories: newCategories.length ? newCategories : story.data.categories,
          coverMediaId: finalCoverId,
        },
      });
      await refreshStory();
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Kitap bilgileri kaydedilemedi.');
    }
  };
  const changeBookPublication = async () => {
    if (!story.data) return;
    try {
      await publishStory.mutateAsync({ id, data: { status: story.data.status === 'published' ? 'unpublished' : 'published' } });
      await refreshStory();
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Hikâye durumu değiştirilemedi.');
    }
  };
  const sendChapterRequest = async () => {
    const amount = Number(requestedChapters);
    if (!Number.isInteger(amount) || amount < 5 || amount % 5 !== 0) { setNotice('Bölüm talebi 5’in katı olmalı.'); return; }
    try {
      const result = await createRequest.mutateAsync({
        id, data: { requestedChapters: amount, note: requestNote.trim(), clientId: randomUUID() },
      });
      setNotice('Talep yöneticiye gönderildi. Ücret ve onay bilgisi burada görünür.');
      setRequestNote('');
      await refreshStory();
      if (result.status === 'offered') setPaymentRequestId(result.id);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Bölüm talebi gönderilemedi.');
    }
  };
  const openChapterOffer = (requestId: string) => {
    setPaymentRequestId(requestId);
    setNotice(null);
    router.push({
      pathname: '/web-purchase',
      params: { kind: 'visual_story_book_access', requestId },
    });
  };

  if (story.isLoading) return <View style={[styles.center, { backgroundColor: colors.background }]}><ActivityIndicator color={colors.gold} /></View>;
  if (!story.data) return <View style={[styles.center, { backgroundColor: colors.background }]}><Text style={{ color: colors.foreground }}>Görsel hikâye yüklenemedi.</Text></View>;
  const matchingRequest = paymentRequestId ? ownRequests.find((item) => item.id === paymentRequestId) : null;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <TopBar title="Görsel Hikâye Düzenle" backTo="/visual-story-library" />
      <KeyboardAwareScrollViewCompat testID="visual-story-editor" contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Text style={[styles.eyebrow, { color: colors.gold }]}>YAZAR STÜDYOSU</Text>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{story.data.title}</Text>
        <View style={[styles.stats, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={{ color: colors.foreground }}>{story.data.chapterCount} bölüm</Text>
          <Text style={{ color: colors.gold }}>·</Text>
          <Text style={{ color: colors.foreground }}>{story.data.status === 'published' ? 'Yayında' : 'Taslak'}</Text>
          <Text style={{ color: colors.gold }}>·</Text>
          <Text style={{ color: colors.foreground }}>{story.data.hasUnlimitedAccess ? 'Sınırsız hak' : `İlk ${story.data.freeChapterLimit} ücretsiz`}</Text>
        </View>

        <View style={[styles.form, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Kitap bilgileri</Text>
          <TextInput testID="visual-story-edit-title" value={newTitle} onChangeText={setNewTitle} placeholder={story.data.title}
            placeholderTextColor={colors.mutedForeground} maxLength={120} style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
          <TextInput testID="visual-story-edit-description" value={newDescription} onChangeText={setNewDescription}
            placeholder={story.data.description || 'Kısa açıklama'} placeholderTextColor={colors.mutedForeground} multiline maxLength={2000}
            style={[styles.input, styles.description, { borderColor: colors.border, color: colors.foreground }]} />
          <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Kategori seçimini değiştir (en fazla 5)</Text>
          <View style={styles.categoryGrid}>
            {VISUAL_STORY_CATEGORIES.map((category) => {
              const selected = newCategories.length ? newCategories.includes(category) : story.data!.categories.includes(category);
              const selectedCount = newCategories.length || story.data!.categories.length;
              return <Pressable key={category} testID={`visual-story-edit-category-${category}`}
                accessibilityRole="button" accessibilityState={{ selected }}
                disabled={!selected && selectedCount >= 5}
                onPress={() => {
                  const base = newCategories.length ? newCategories : story.data!.categories;
                  setNewCategories(selected ? base.filter((item) => item !== category) : [...base, category]);
                }}
                style={[styles.category, { borderColor: selected ? colors.gold : colors.border, backgroundColor: selected ? colors.secondary : colors.card, opacity: !selected && selectedCount >= 5 ? 0.45 : 1 }]}>
                <Text style={{ color: selected ? colors.primary : colors.foreground, fontSize: 12 }}>{category}</Text>
              </Pressable>;
            })}
          </View>
          {newCover ? <Image source={{ uri: newCover.uri }} style={styles.bookCover} resizeMode="cover" />
            : story.data.coverUrl ? <Image source={{ uri: story.data.coverUrl }} style={styles.bookCover} resizeMode="cover" /> : null}
          <Pressable testID="visual-story-edit-cover" onPress={async () => {
            const image = await pickVisualStoryImage();
            if ('error' in image) setNotice(image.error);
            else if (!('cancelled' in image)) { setNewCover(image.image); setNewCoverId(null); }
          }} style={[styles.outlineButton, { borderColor: colors.border }]}>
            <Feather name="image" size={16} color={colors.gold} /><Text style={{ color: colors.primary }}>Kapak görselini değiştir</Text>
          </Pressable>
          <View style={styles.actionRow}>
            <Pressable testID="visual-story-save-book" onPress={() => void saveBookDetails()} style={[styles.primaryButton, { backgroundColor: colors.primary }]}>
              <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Kitap bilgilerini kaydet</Text>
            </Pressable>
            <Pressable testID="visual-story-book-publication" onPress={() => void changeBookPublication()}
              style={[styles.outlineButton, { borderColor: colors.border }]}>
              <Text style={{ color: colors.primary }}>{story.data.status === 'published' ? 'Yayından kaldır' : 'Kitabı yayınla'}</Text>
            </Pressable>
          </View>
        </View>

        <View style={[styles.form, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.titleRow}>
            <Text style={[styles.sectionTitle, { color: colors.foreground, flex: 1 }]}>Bölümler</Text>
            <Pressable testID="visual-story-new-chapter" disabled={createChapter.isPending || isBeyondFreeLimit}
              onPress={() => void makeChapter()} style={[styles.smallAdd, { backgroundColor: colors.primary, opacity: isBeyondFreeLimit ? 0.45 : 1 }]}>
              {createChapter.isPending ? <ActivityIndicator color={colors.primaryForeground} /> : <><Feather name="plus" size={16} color={colors.primaryForeground} /><Text style={{ color: colors.primaryForeground, fontSize: 12, fontWeight: '700' }}>Yeni bölüm</Text></>}
            </Pressable>
          </View>
          <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18 }}>
            Bölüm başına en fazla 8 sahne ekleyebilirsin. Her sahne 20.000 karaktere kadar metin alır; yayın için başlık, görsel açıklaması, metin ve görsel gerekir.
          </Text>
          {chapters.data?.map((item) => (
            <Pressable key={item.id} testID={`visual-story-editor-chapter-${item.chapterNumber}`}
              onPress={() => { setSelectedId(item.id); router.replace(`/visual-story-editor/${id}?chapterId=${item.id}` as never); }}
              style={[styles.chapterRow, { borderColor: item.id === selectedId ? colors.gold : colors.border, backgroundColor: item.id === selectedId ? colors.secondary : colors.background }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.foreground, fontWeight: '700' }}>{item.chapterNumber}. {item.title}</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 11, marginTop: 3 }}>{item.status === 'published' ? 'Yayında' : 'Taslak'}</Text>
              </View>
              <Feather name="chevron-right" size={17} color={colors.mutedForeground} />
            </Pressable>
          ))}
          {isBeyondFreeLimit ? (
            <View style={[styles.requestBox, { borderColor: colors.gold }]}>
              <Text style={{ color: colors.foreground, fontWeight: '700' }}>Bu kitabın ilk 15 bölüm hakkı tamamlandı. Devam etmek için yöneticiye bölüm artırma talebi gönderebilirsiniz.</Text>
              {pendingRequest ? (
                <View style={{ gap: 8, marginTop: 9 }}>
                  <Text style={{ color: colors.mutedForeground }}>Talep: {pendingRequest.status} · {pendingRequest.offeredChapters ?? pendingRequest.requestedChapters} bölüm
                    {pendingRequest.offeredPriceTry ? ` · ${pendingRequest.offeredPriceTry.toLocaleString('tr-TR')} TL` : ''}</Text>
                  {['offered', 'awaiting_payment', 'under_review'].includes(pendingRequest.status) ? (
                    <Pressable testID="visual-story-chapter-offer" onPress={() => void openChapterOffer(pendingRequest.id)}
                      style={[styles.primaryButton, { backgroundColor: colors.primary }]}>
                      <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>IBAN ödeme ayrıntılarını aç</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <>
                  <TextInput testID="visual-story-request-chapter-count" value={requestedChapters}
                    onChangeText={(value) => setRequestedChapters(value.replace(/[^\d]/g, ''))} keyboardType="number-pad"
                    placeholder="5, 10, 15…" placeholderTextColor={colors.mutedForeground}
                    style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
                  <TextInput testID="visual-story-request-note" value={requestNote} onChangeText={setRequestNote} maxLength={500}
                    placeholder="Yöneticiye not (isteğe bağlı)" placeholderTextColor={colors.mutedForeground}
                    style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
                  <Pressable testID="visual-story-chapter-request-submit" disabled={createRequest.isPending}
                    onPress={() => void sendChapterRequest()} style={[styles.primaryButton, { backgroundColor: colors.primary }]}>
                    <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Bölüm artırma talebi gönder</Text>
                  </Pressable>
                </>
              )}
            </View>
          ) : null}
        </View>

        {matchingRequest && paymentRequestId ? (
          <Text style={{ color: colors.mutedForeground }}>Bu kitaba ait bölüm hakkı ödeme durumu: {matchingRequest.status}</Text>
        ) : null}

        {selectedId && chapter.isLoading ? <ActivityIndicator color={colors.gold} style={{ margin: 20 }} /> : null}
        {selectedId && currentChapter && draftReady ? (
          <View style={[styles.form, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.titleRow}>
              <Text style={[styles.sectionTitle, { color: colors.foreground, flex: 1 }]}>Bölüm düzenleyici</Text>
              <Text style={{ color: saving ? colors.gold : colors.mutedForeground, fontSize: 11 }}>{saving ? 'Kaydediliyor…' : 'Otomatik kayıt'}</Text>
            </View>
            <TextInput testID="visual-story-chapter-title" value={chapterTitle} onChangeText={setChapterTitle}
              placeholder="Bölüm başlığı" placeholderTextColor={colors.mutedForeground} maxLength={120}
              style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
            {scenes.map((scene) => {
              const sceneId = scene.id ?? `scene-${scene.position}`;
              const image = localImages[sceneId];
              const imageUri = image?.uri ?? scene.mediaUrl;
              const words = wordCount(scene.body);
              return (
                <View key={sceneId} testID={`visual-story-editor-scene-${scene.position}`}
                  style={[styles.scene, { borderColor: colors.border, backgroundColor: colors.background }]}>
                  <View style={styles.titleRow}>
                    <Text style={{ color: colors.gold, fontWeight: '700' }}>SAHNE {scene.position} / 8</Text>
                    <Text accessibilityLiveRegion="polite" style={{ color: colors.mutedForeground, fontSize: 12 }}>{words} kelime · {scene.body.length}/20000 karakter</Text>
                  </View>
                  {imageUri ? <Image source={{ uri: imageUri }} style={styles.sceneImage} resizeMode="cover"
                    accessibilityLabel={scene.description || scene.title || `Sahne ${scene.position}`} /> : (
                    <View style={[styles.sceneImage, styles.blankImage, { backgroundColor: colors.secondary }]}>
                      <Feather name="image" size={24} color={colors.gold} />
                      <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>16:9 sahne görseli</Text>
                    </View>
                  )}
                  <View style={styles.actionRow}>
                    <Pressable testID={`visual-story-scene-image-${scene.position}`} onPress={() => void chooseSceneImage(sceneId)}
                      style={[styles.outlineButton, { borderColor: colors.border, flex: 1 }]}>
                      <Feather name="image" size={15} color={colors.gold} /><Text style={{ color: colors.primary, fontSize: 12 }}>Görsel seç / değiştir</Text>
                    </Pressable>
                    {image ? <Pressable testID={`visual-story-scene-upload-${scene.position}`} onPress={() => void uploadPendingScene(sceneId)}
                      style={[styles.outlineButton, { borderColor: colors.gold }]}>
                      <Text style={{ color: colors.primary, fontSize: 12 }}>Yükle</Text>
                    </Pressable> : null}
                  </View>
                  {scene.mediaId ? <Pressable testID={`visual-story-scene-remove-image-${scene.position}`}
                    onPress={() => removeSceneImage(sceneId)} style={styles.inlineAction}>
                    <Text style={{ color: colors.destructive, fontSize: 12 }}>Görseli kaldır</Text>
                  </Pressable> : null}
                  <TextInput testID={`visual-story-scene-title-${scene.position}`} value={scene.title}
                    onChangeText={(value) => updateScene(sceneId, 'title', value)} maxLength={120}
                    placeholder="Sahne başlığı" placeholderTextColor={colors.mutedForeground}
                    style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
                  <TextInput testID={`visual-story-scene-description-${scene.position}`} value={scene.description}
                    onChangeText={(value) => updateScene(sceneId, 'description', value)} multiline maxLength={500}
                    placeholder="Görseli anlatan kısa açıklama" placeholderTextColor={colors.mutedForeground}
                    style={[styles.input, styles.description, { borderColor: colors.border, color: colors.foreground }]} />
                  <TextInput testID={`visual-story-scene-text-${scene.position}`} value={scene.body}
                    onChangeText={(value) => updateScene(sceneId, 'body', value)} multiline maxLength={20000}
                    placeholder={`Sahne ${scene.position} metni`} placeholderTextColor={colors.mutedForeground}
                    style={[styles.input, styles.sceneText, { borderColor: colors.border, color: colors.foreground }]} />
                  <View style={styles.actionRow}>
                    <Pressable testID={`visual-story-scene-up-${scene.position}`} disabled={scene.position <= 1}
                      onPress={() => moveScene(sceneId, -1)} style={[styles.outlineButton, { borderColor: colors.border, opacity: scene.position <= 1 ? 0.45 : 1 }]}>
                      <Feather name="arrow-up" size={14} color={colors.gold} /><Text style={{ color: colors.primary, fontSize: 12 }}>Yukarı taşı</Text>
                    </Pressable>
                    <Pressable testID={`visual-story-scene-down-${scene.position}`} disabled={scene.position >= scenes.length}
                      onPress={() => moveScene(sceneId, 1)} style={[styles.outlineButton, { borderColor: colors.border, opacity: scene.position >= scenes.length ? 0.45 : 1 }]}>
                      <Feather name="arrow-down" size={14} color={colors.gold} /><Text style={{ color: colors.primary, fontSize: 12 }}>Aşağı taşı</Text>
                    </Pressable>
                    <Pressable testID={`visual-story-scene-remove-${scene.position}`} onPress={() => removeScene(scene)}
                      style={[styles.outlineButton, { borderColor: colors.destructive }]}>
                      <Feather name="trash-2" size={14} color={colors.destructive} /><Text style={{ color: colors.destructive, fontSize: 12 }}>Sahneyi sil</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
            <Pressable testID="visual-story-preview" accessibilityRole="button"
              accessibilityState={{ expanded: previewOpen }} onPress={() => setPreviewOpen((open) => !open)}
              style={[styles.outlineButton, { borderColor: colors.gold }]}>
              <Feather name="eye" size={15} color={colors.gold} />
              <Text style={{ color: colors.primary }}>{previewOpen ? 'Önizlemeyi kapat' : 'Bölümü önizle'}</Text>
            </Pressable>
            {previewOpen ? (
              <View testID="visual-story-live-preview" style={[styles.preview, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={{ color: colors.gold, fontSize: 10, fontWeight: '700' }}>OKUR ÖNİZLEMESİ</Text>
                <Text style={{ color: colors.foreground, fontSize: 20, fontWeight: '700' }}>{chapterTitle || 'Bölüm başlığı'}</Text>
                {scenes.map((scene) => {
                  const sceneId = scene.id ?? `scene-${scene.position}`;
                  const uri = localImages[sceneId]?.uri ?? scene.mediaUrl;
                  return <View key={sceneId} style={styles.previewScene}>
                    {uri ? <Image source={{ uri }} style={styles.sceneImage} resizeMode="cover"
                      accessibilityLabel={scene.description || scene.title || `Sahne ${scene.position}`} /> : null}
                    <Text style={{ color: colors.gold, fontSize: 10, fontWeight: '700' }}>SAHNE {scene.position}</Text>
                    {scene.title ? <Text style={{ color: colors.foreground, fontSize: 17, fontWeight: '700' }}>{scene.title}</Text> : null}
                    <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 21 }}>{scene.body}</Text>
                  </View>;
                })}
              </View>
            ) : null}
            <Pressable testID="visual-story-scene-add" accessibilityRole="button" disabled={scenes.length >= 8}
              onPress={addScene} style={[styles.outlineButton, { borderColor: colors.gold, opacity: scenes.length >= 8 ? 0.45 : 1 }]}>
              <Feather name="plus" size={16} color={colors.gold} />
              <Text style={{ color: colors.primary, fontWeight: '700' }}>{scenes.length >= 8 ? 'En fazla 8 sahne' : 'Sahne ekle'}</Text>
            </Pressable>
            <View style={styles.actionRow}>
              <Pressable testID="visual-story-save-now" disabled={saving} onPress={() => void flushSave()}
                style={[styles.outlineButton, { borderColor: colors.border, flex: 1 }]}>
                <Feather name="save" size={15} color={colors.gold} /><Text style={{ color: colors.primary }}>Şimdi kaydet</Text>
              </Pressable>
              <Pressable testID="visual-story-chapter-publication" disabled={publishChapter.isPending}
                onPress={() => void publishCurrentChapter()} style={[styles.primaryButton, { backgroundColor: colors.primary, flex: 1 }]}>
                {publishChapter.isPending ? <ActivityIndicator color={colors.primaryForeground} /> : <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>
                  {currentChapter.status === 'published' ? 'Bölümü yayında tut' : 'Bölümü yayınla'}
                </Text>}
              </Pressable>
            </View>
          </View>
        ) : null}

        {notice ? <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, marginTop: 10 }}>{notice}</Text> : null}
      </KeyboardAwareScrollViewCompat>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: 14, paddingTop: 16, paddingBottom: 56 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.4 },
  heading: { fontSize: 25, fontWeight: '700', marginTop: 5, marginBottom: 11 },
  stats: { minHeight: 42, borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  form: { borderWidth: 1, borderRadius: 18, padding: 13, marginTop: 14, gap: 10 },
  sectionTitle: { fontSize: 18, fontWeight: '700' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { minHeight: 43, borderWidth: 1, borderRadius: 12, paddingHorizontal: 11, fontSize: 13 },
  description: { minHeight: 78, textAlignVertical: 'top', paddingTop: 10 },
  categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  category: { borderWidth: 1, borderRadius: 16, paddingVertical: 7, paddingHorizontal: 10 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  primaryButton: { minHeight: 42, borderRadius: 12, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center' },
  outlineButton: { minHeight: 40, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  smallAdd: { minHeight: 36, paddingHorizontal: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 5 },
  chapterRow: { minHeight: 54, borderWidth: 1, borderRadius: 12, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center' },
  requestBox: { borderWidth: 1, borderRadius: 14, padding: 11, gap: 8 },
  scene: { borderWidth: 1, borderRadius: 15, padding: 10, gap: 9 },
  preview: { borderWidth: 1, borderRadius: 15, padding: 12, gap: 10 },
  previewScene: { gap: 7, paddingBottom: 12 },
  inlineAction: { alignSelf: 'flex-end', paddingVertical: 3, paddingHorizontal: 4 },
  sceneImage: { width: '100%', aspectRatio: 16 / 9, borderRadius: 12 },
  blankImage: { alignItems: 'center', justifyContent: 'center', gap: 7 },
  sceneText: { minHeight: 130, textAlignVertical: 'top', paddingTop: 10 },
  bookCover: { width: '100%', aspectRatio: 16 / 9, borderRadius: 12 },
});

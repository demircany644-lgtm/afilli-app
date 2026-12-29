import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import type { ImagePickerAsset } from 'expo-image-picker';
import { Feather } from '@expo/vector-icons';
import { File } from 'expo-file-system';
import { randomUUID } from 'expo-crypto';
import { fetch as expoFetch } from 'expo/fetch';
import { useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetFeedbackMediaAccessQueryKey, getGetMyFeedbackQueryKey, useCompleteFeedbackUpload,
  useCreateFeedback, useGetFeedbackMediaAccess, useGetMyFeedback, useRequestFeedbackUpload,
  type FeedbackInput, type FeedbackItem, type FeedbackStatus,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { Notice, TopBar, useKitStyles } from '@/components/profile/kit';
import { F, tap } from '@/components/ui';
import { actorRequest, go, scoped, useOwnerGuard, withIdentity } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';
import { useCommunity } from '@/context/CommunityContext';

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: 'Yeni',
  reviewing: 'İnceleniyor',
  answered: 'Yanıtlandı',
  resolved: 'Çözüldü',
  rejected: 'Reddedildi',
};
const DATE = (value: string) => new Intl.DateTimeFormat('tr-TR', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(value));

function FeedbackAttachment({ id, userId }: { id: string | null; userId: string }) {
  const { magazine: P } = useTheme();
  const request = actorRequest(userId);
  const access = useGetFeedbackMediaAccess(id ?? '', {
    request,
    query: {
      enabled: !!id,
      queryKey: scoped(getGetFeedbackMediaAccessQueryKey(id ?? ''), userId),
      refetchOnMount: 'always',
      staleTime: 3 * 60_000,
      refetchInterval: 3 * 60_000,
      refetchOnWindowFocus: true,
      retry: false,
    },
  });
  if (!id) return null;
  if (access.isLoading) return <View testID={`feedback-photo-loading-${id}`} style={{ height: 160, marginTop: 10, borderRadius: 12, backgroundColor: P.input }} />;
  if (!access.data?.url) return <Text testID={`feedback-photo-unavailable-${id}`} style={{ marginTop: 8, color: P.muted, fontFamily: F.body, fontSize: 12 }}>Ek fotoğraf şu anda açılamıyor.</Text>;
  return <Image testID={`feedback-photo-${id}`} source={{ uri: access.data.url }} resizeMode="contain"
    style={{ width: '100%', height: 210, marginTop: 10, borderRadius: 12, backgroundColor: P.input }} />;
}

function FeedbackScreen() {
  const { magazine: P } = useTheme();
  const k = useKitStyles();
  const { ready, userId } = useCommunity();
  const routeParams = useLocalSearchParams<{ type?: string }>();
  const alive = useOwnerGuard(userId);
  const request = actorRequest(userId);
  const queryClient = useQueryClient();
  const [type, setType] = useState<'complaint' | 'suggestion'>('suggestion');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<ImagePickerAsset | null>(null);
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestIdRef = useRef<{ fingerprint: string; id: string } | null>(null);

  useEffect(() => {
    if (routeParams.type === 'complaint' || routeParams.type === 'suggestion') setType(routeParams.type);
  }, [routeParams.type]);

  const params = { offset };
  const personalKey = scoped(getGetMyFeedbackQueryKey(params), userId);
  const list = useGetMyFeedback(params, {
    request,
    query: {
      enabled: ready && !!userId,
      queryKey: personalKey,
      refetchOnMount: 'always',
    },
  });
  const uploadRequest = useRequestFeedbackUpload({ request });
  const completeUpload = useCompleteFeedbackUpload({ request });
  const create = useCreateFeedback({ request });
  const busy = uploadRequest.isPending || completeUpload.isPending || create.isPending;

  const choosePhoto = async () => {
    setError('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 1,
      });
      if (result.canceled || !result.assets[0]) return;
      const selected = result.assets[0];
      const mimeType = selected.mimeType || 'image/jpeg';
      if (!ALLOWED_TYPES.includes(mimeType)) {
        setError('JPEG, PNG veya WebP fotoğraf seç.');
        return;
      }
      if (selected.fileSize && selected.fileSize > MAX_BYTES) {
        setError('Fotoğraf en fazla 10 MB olabilir.');
        return;
      }
      setPhoto(selected);
      setAttachmentId(null);
    } catch {
      setError('Fotoğraf seçilemedi. Yeniden dene.');
    }
  };

  const submit = async () => {
    if (!userId || !ready || busy) return;
    const cleanSubject = subject.trim();
    const cleanDescription = description.trim();
    if (!cleanSubject || cleanSubject.length > 120 || !cleanDescription || cleanDescription.length > 5000) {
      setError('Konu ve açıklama ekle. Konu en fazla 120, açıklama 5000 karakter olabilir.');
      return;
    }
    setError('');
    setNotice('');
    try {
      let mediaId = attachmentId ?? undefined;
      if (photo && !mediaId) {
        const mimeType = photo.mimeType || 'image/jpeg';
        const body = Platform.OS === 'web' ? await (await fetch(photo.uri)).blob() : new File(photo.uri);
        const size = photo.fileSize ?? body.size;
        if (!size || size > MAX_BYTES) throw new Error('Fotoğraf en fazla 10 MB olabilir.');
        const ticket = await uploadRequest.mutateAsync({
          data: { contentType: mimeType as 'image/jpeg' | 'image/png' | 'image/webp', size },
        });
        const uploaded = await expoFetch(ticket.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': mimeType },
          body,
        });
        if (!uploaded.ok) throw new Error('Fotoğraf yüklenemedi. Yeniden dene.');
        await completeUpload.mutateAsync({ id: ticket.id });
        if (!alive()) return;
        setAttachmentId(ticket.id);
        mediaId = ticket.id;
      }
      const fingerprint = JSON.stringify([type, cleanSubject, cleanDescription, mediaId ?? null]);
      if (requestIdRef.current?.fingerprint !== fingerprint) {
        requestIdRef.current = { fingerprint, id: randomUUID() };
      }
      const data: FeedbackInput = {
        requestId: requestIdRef.current.id,
        type,
        subject: cleanSubject,
        description: cleanDescription,
        ...(mediaId ? { attachmentId: mediaId } : {}),
      };
      await create.mutateAsync({ data });
      if (!alive()) return;
      requestIdRef.current = null;
      setSubject('');
      setDescription('');
      setPhoto(null);
      setAttachmentId(null);
      setOffset(0);
      setNotice('Geri bildirimin alındı. Durumunu ve yanıtı bu ekranda görebilirsin.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: personalKey }),
        queryClient.invalidateQueries({ queryKey: getGetMyFeedbackQueryKey() }),
      ]);
    } catch (reason) {
      if (alive()) setError(reason instanceof Error ? reason.message : 'Geri bildirim gönderilemedi. Yeniden dene.');
    }
  };

  const chooseType = (value: 'complaint' | 'suggestion') => {
    tap();
    setType(value);
    setError('');
  };

  if (!ready) {
    return <View style={{ flex: 1, backgroundColor: P.background }}><TopBar back title="Şikayet ve Öneriler" /><ActivityIndicator style={{ marginTop: 40 }} color={P.gold} /></View>;
  }
  if (!userId) {
    return <View style={{ flex: 1, backgroundColor: P.background }}><TopBar back title="Şikayet ve Öneriler" /><Notice tone="error" text="Geri bildirim göndermek için giriş yap." /><Pressable onPress={() => go('/sign-in')} style={{ padding: 18 }}><Text style={{ color: P.gold, fontFamily: F.semi }}>Giriş yap</Text></Pressable></View>;
  }

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <KeyboardAwareScrollViewCompat contentContainerStyle={{ paddingBottom: 42 }} keyboardShouldPersistTaps="handled" bottomOffset={60}>
        <TopBar back title="Şikayet ve Öneriler" />
        <View style={{ paddingHorizontal: 18, paddingTop: 4 }}>
          <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 13, lineHeight: 20 }}>
            Sorunları ve geliştirme fikirlerini Afilli ekibine ilet. Gönderimlerinin durumunu ve yanıtları buradan takip edebilirsin.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 16 }}>
            {(['complaint', 'suggestion'] as const).map(value => {
              const selected = type === value;
              return <Pressable key={value} testID={`feedback-type-${value}`} accessibilityRole="button"
                accessibilityState={{ selected }} onPress={() => chooseType(value)}
                style={({ pressed }) => [{
                  flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center',
                  paddingHorizontal: 8, borderRadius: 12, borderWidth: 1,
                  borderColor: selected ? P.gold : P.border,
                  backgroundColor: selected ? P.card : 'transparent',
                }, { opacity: pressed ? 0.72 : 1 }]}>
                <Text style={{ color: selected ? P.gold : P.muted, fontFamily: F.semi, fontSize: 12, textAlign: 'center' }}>
                  {value === 'complaint' ? 'Şikayet Bildir' : 'Öneri Gönder'}
                </Text>
              </Pressable>;
            })}
          </View>
          <View style={[k.card, { marginTop: 14, padding: 16, gap: 12 }]}>
            <View>
              <Text style={k.label}>Konu</Text>
              <TextInput testID="feedback-subject" accessibilityLabel="Konu" value={subject}
                onChangeText={setSubject} maxLength={120} placeholder="Kısaca başlık ekle"
                placeholderTextColor={P.muted} style={k.input} returnKeyType="next" />
              <Text style={k.hint}>{subject.length}/120</Text>
            </View>
            <View>
              <Text style={k.label}>Açıklama</Text>
              <TextInput testID="feedback-description" accessibilityLabel="Açıklama" value={description}
                onChangeText={setDescription} maxLength={5000} multiline textAlignVertical="top"
                placeholder="Sorunu veya önerini ayrıntılı anlat"
                placeholderTextColor={P.muted}
                style={[k.input, { minHeight: 132, paddingTop: 12, textAlignVertical: 'top' }]} />
              <Text style={k.hint}>{description.length}/5000</Text>
            </View>
            <Pressable testID="feedback-photo-picker" accessibilityRole="button"
              accessibilityLabel={photo ? 'Fotoğrafı değiştir' : 'İsteğe bağlı fotoğraf ekle'}
              disabled={busy} onPress={() => { tap(); void choosePhoto(); }}
              style={({ pressed }) => [{
                minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10,
                paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed',
                borderColor: P.border, opacity: pressed || busy ? 0.65 : 1,
              }]}>
              <Feather name="image" size={17} color={P.gold} />
              <Text style={{ flex: 1, color: P.muted, fontFamily: F.semi, fontSize: 12 }}>
                {photo ? (photo.fileName ?? 'Fotoğraf seçildi') : 'Fotoğraf veya ekran görüntüsü ekle (isteğe bağlı)'}
              </Text>
            </Pressable>
            {photo ? <View style={{ gap: 8 }}>
              <Image source={{ uri: photo.uri }} resizeMode="contain" style={{ width: '100%', height: 190, borderRadius: 12, backgroundColor: P.input }} />
              <Pressable testID="feedback-photo-remove" accessibilityRole="button" accessibilityLabel="Fotoğrafı kaldır"
                onPress={() => { setPhoto(null); setAttachmentId(null); }} style={{ alignSelf: 'flex-end', padding: 8 }}>
                <Text style={{ color: P.danger, fontFamily: F.semi, fontSize: 12 }}>Fotoğrafı kaldır</Text>
              </Pressable>
            </View> : null}
            <Text style={k.hint}>JPEG, PNG veya WebP · en fazla 10 MB. Fotoğraflar özel olarak saklanır.</Text>
            {error ? <Notice tone="error" text={error} testID="feedback-error" /> : null}
            {notice ? <Notice text={notice} testID="feedback-success" /> : null}
            <Pressable testID="feedback-submit" accessibilityRole="button" disabled={busy || !subject.trim() || !description.trim()}
              onPress={() => { tap(); void submit(); }}
              style={({ pressed }) => [{
                minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
                borderRadius: 12, backgroundColor: P.gold, opacity: busy || !subject.trim() || !description.trim() ? 0.5 : pressed ? 0.75 : 1,
              }]}>
              {busy ? <ActivityIndicator size="small" color={P.background} /> : null}
              <Text style={{ color: P.background, fontFamily: F.semi, fontSize: 13 }}>{busy ? 'Gönderiliyor…' : 'Geri bildirim gönder'}</Text>
            </Pressable>
          </View>

          <View style={{ marginTop: 25, marginBottom: 10 }}>
            <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 11, letterSpacing: 1 }}>GÖNDERİMLERİM</Text>
            <Text style={{ marginTop: 4, color: P.text, fontFamily: F.serifBold, fontSize: 21 }}>Durum ve yanıtlar</Text>
          </View>
          {list.isLoading ? <ActivityIndicator testID="feedback-list-loading" style={{ marginTop: 22 }} color={P.gold} />
            : list.isError && !list.data ? <Notice tone="error" text="Gönderimlerin yüklenemedi. Bağlantını kontrol et ve yeniden dene." testID="feedback-list-error" />
              : (list.data?.items ?? []).length === 0 ? <View testID="feedback-list-empty" style={[k.card, { padding: 18 }]}>
                <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 13 }}>Henüz gönderimin yok.</Text>
              </View> : (list.data?.items ?? []).map(item => <FeedbackCard key={item.id} item={item} userId={userId} />)}
          {list.isRefetchError && list.data ? <Text testID="feedback-list-stale" style={{ marginTop: 8, color: P.danger, fontFamily: F.body, fontSize: 11 }}>Yenileme başarısız oldu; görünen kayıtlar korunuyor.</Text> : null}
          {list.data && list.data.total > 20 ? <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
            <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 11 }}>{offset + 1}–{Math.min(offset + list.data.items.length, list.data.total)} / {list.data.total}</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable testID="feedback-prev" accessibilityRole="button" disabled={offset === 0 || list.isFetching}
                onPress={() => setOffset(Math.max(0, offset - 20))} style={[k.round, { opacity: offset === 0 || list.isFetching ? 0.4 : 1 }]}>
                <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 12 }}>Önceki</Text>
              </Pressable>
              <Pressable testID="feedback-next" accessibilityRole="button" disabled={list.data.nextOffset == null || list.isFetching}
                onPress={() => list.data?.nextOffset != null && setOffset(list.data.nextOffset)} style={[k.round, { opacity: list.data.nextOffset == null || list.isFetching ? 0.4 : 1 }]}>
                <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 12 }}>Sonraki</Text>
              </Pressable>
            </View>
          </View> : null}
        </View>
      </KeyboardAwareScrollViewCompat>
    </View>
  );
}

function FeedbackCard({ item, userId }: { item: FeedbackItem; userId: string }) {
  const { magazine: P } = useTheme();
  const k = useKitStyles();
  return <View testID={`feedback-card-${item.id}`} style={[k.card, { marginTop: 10, padding: 14, gap: 8 }]}>
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
      <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 11 }}>{item.type === 'complaint' ? 'Şikayet' : 'Öneri'}</Text>
        <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 11 }}>· {STATUS_LABEL[item.status]}</Text>
      </View>
      <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 10 }}>{DATE(item.createdAt)}</Text>
    </View>
    <Text testID={`feedback-subject-${item.id}`} style={{ color: P.text, fontFamily: F.semi, fontSize: 15 }}>{item.subject}</Text>
    <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 13, lineHeight: 19 }}>{item.description}</Text>
    <FeedbackAttachment id={item.attachmentId} userId={userId} />
    {item.adminReply ? <View testID={`feedback-reply-${item.id}`} style={{ borderLeftWidth: 2, borderLeftColor: P.gold, paddingLeft: 10, paddingVertical: 4 }}>
      <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 11 }}>Afilli ekibinden yanıt</Text>
      <Text style={{ marginTop: 4, color: P.text, fontFamily: F.body, fontSize: 13, lineHeight: 19 }}>{item.adminReply}</Text>
      <Text style={{ marginTop: 5, color: P.muted, fontFamily: F.body, fontSize: 10 }}>Son güncelleme · {DATE(item.updatedAt)}</Text>
    </View> : null}
  </View>;
}

export default withIdentity(FeedbackScreen);

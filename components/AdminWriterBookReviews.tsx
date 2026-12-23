import React, { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminWriterBookReviewsQueryKey, useGetAdminWriterBookReviews, useDecideAdminWriterBookReview,
  type WriterBookReview,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useTheme } from '@/hooks/useTheme';
import { apiError } from '@/components/bulletins/common';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { FoilButton, StateCard } from '@/components/profile/kit';

const PAGE = 25;
function excerpt(html: string) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim().slice(0, 320);
}

export function AdminWriterBookReviews({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const params = { status: 'pending' as const, offset };
  const query = useGetAdminWriterBookReviews(params, {
    request: actorRequest(userId),
    query: {
      enabled: !!userId, staleTime: 15_000, refetchOnMount: 'always', refetchInterval: live ? 30_000 : false,
      queryKey: scoped(getGetAdminWriterBookReviewsQueryKey(params), userId),
    },
  });
  const decision = useDecideAdminWriterBookReview({ request: actorRequest(userId) });
  const refresh = async () => qc.invalidateQueries({ queryKey: scoped(getGetAdminWriterBookReviewsQueryKey(params), userId) });
  const decide = async (review: WriterBookReview, action: 'approve' | 'reject') => {
    if (action === 'reject' && note.trim().length < 3) return;
    try {
      await decision.mutateAsync({ id: review.id, data: { decision: action, ...(action === 'reject' ? { note: note.trim() } : {}) } });
      setRejecting(null); setNote('');
      await refresh();
    } catch (error) {
      Alert.alert('Karar kaydedilemedi', apiError(error, 'Bağlantıyı kontrol edip tekrar dene.'));
    }
  };
  if (query.isLoading && !query.data) return <View style={s.center}><ActivityIndicator color={P.gold} /><Text style={[s.muted, { color: P.muted }]}>Onay kuyruğu yükleniyor</Text></View>;
  if (query.isError && !query.data) return <StateCard icon="wifi-off" title="Onay kuyruğu açılamadı" text={apiError(query.error, 'Bağlantıyı kontrol et.')} action={{ label: 'Yeniden dene', testID: 'admin-writer-review-retry', onPress: () => void query.refetch() }} />;
  const page = query.data;
  return <View style={{ gap: 12 }} testID="admin-writer-book-reviews">
    <View style={[s.summary, { borderColor: P.border, backgroundColor: P.card }]}>
      <Feather name="book-open" size={19} color={P.gold} />
      <View style={{ flex: 1 }}><Text style={[s.title, { color: P.text }]}>Kitap inceleme kuyruğu</Text>
        <Text style={[s.muted, { color: P.muted }]}>{page?.total ?? 0} bekleyen kitap · onay yalnızca gönderilen revizyona uygulanır.</Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Onay kuyruğunu yenile" testID="admin-writer-review-refresh" onPress={() => void query.refetch()} style={s.iconButton}>
        <Feather name="refresh-cw" size={16} color={P.gold} />
      </Pressable>
    </View>
    {!page?.items.length ? <StateCard icon="check-circle" title="Bekleyen kitap yok" text="Yeni inceleme istekleri burada görünür." /> : null}
    {page?.items.map(review => {
      const open = expanded === review.id;
      return <View key={review.id} style={[s.card, { borderColor: P.border, backgroundColor: P.card }]} testID={`admin-writer-review-${review.id}`}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setExpanded(open ? null : review.id)} style={s.head}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={[s.title, { color: P.text }]}>{review.title}</Text>
            <Text style={[s.muted, { color: P.muted }]}>{review.authorName} · Revizyon {review.revision}</Text>
            <Text style={[s.muted, { color: P.muted }]}>{new Date(review.requestedAt).toLocaleString('tr-TR')}</Text>
          </View>
          <Feather name={open ? 'chevron-up' : 'chevron-down'} size={18} color={P.muted} />
        </Pressable>
        {open ? <View style={{ gap: 9 }}>
          <Text style={[s.body, { color: P.text }]}>{review.document.description || 'Açıklama yok.'}</Text>
          <Text style={[s.muted, { color: P.muted }]}>Türler: {review.document.genres.join(' · ') || 'Belirtilmedi'} · {review.document.ageRating}+ · {review.document.language}</Text>
          <Text style={[s.label, { color: P.text }]}>Bölümler</Text>
          {review.document.chapters.map((chapter, index) => <View key={chapter.id} style={[s.chapter, { borderColor: P.border }]}>
            <Text style={[s.label, { color: P.text }]}>{index + 1}. {chapter.title} · {chapter.status === 'supporter' ? 'Destekçi' : chapter.status === 'published' ? 'Herkese açık' : 'Taslak'}</Text>
            <Text style={[s.body, { color: P.muted }]}>{excerpt(chapter.html) || 'Metin yok.'}</Text>
          </View>)}
          <Text style={[s.muted, { color: P.muted }]}>Yazar telif sorumluluğunu {new Date(review.copyrightConsentAt).toLocaleString('tr-TR')} tarihinde onayladı.</Text>
          {rejecting === review.id ? <View style={{ gap: 8 }}>
            <TextInput value={note} onChangeText={setNote} maxLength={500} multiline placeholder="Ret gerekçesi (en az 3 karakter)" placeholderTextColor={P.muted}
              accessibilityLabel="Kitap incelemesi ret gerekçesi" style={[s.note, { color: P.text, borderColor: P.border }]} />
            <View style={s.actions}>
              <FoilButton testID={`admin-writer-review-reject-confirm-${review.id}`} label="Ret kararını kaydet" variant="outline" disabled={note.trim().length < 3 || decision.isPending} onPress={() => void decide(review, 'reject')} />
              <FoilButton testID={`admin-writer-review-reject-cancel-${review.id}`} label="Vazgeç" variant="outline" onPress={() => { setRejecting(null); setNote(''); }} />
            </View>
          </View> : <View style={s.actions}>
            <FoilButton testID={`admin-writer-review-approve-confirm-${review.id}`} label="Revizyonu onayla" variant="foil" disabled={decision.isPending} onPress={() => Alert.alert(
              'Revizyonu onayla', `${review.authorName} adlı yazarın ${review.revision}. revizyonunu onaylamak istiyor musun? Bu karar kitabı yayımlamaz.`,
              [{ text: 'Vazgeç', style: 'cancel' }, { text: 'Onayla', onPress: () => void decide(review, 'approve') }],
            )} />
            <FoilButton testID={`admin-writer-review-reject-start-${review.id}`} label="Reddet" variant="outline" disabled={decision.isPending} onPress={() => { setRejecting(review.id); setNote(''); }} />
          </View>}
        </View> : null}
      </View>;
    })}
    <View style={s.actions}>
      <FoilButton testID="admin-writer-review-prev" label="Önceki" variant="outline" disabled={offset === 0 || query.isFetching} onPress={() => setOffset(Math.max(0, offset - PAGE))} />
      <Text style={[s.muted, { color: P.muted }]}>{page?.total ? offset + 1 : 0}–{Math.min(offset + PAGE, page?.total ?? 0)} / {page?.total ?? 0}</Text>
      <FoilButton testID="admin-writer-review-next" label="Sonraki" variant="outline" disabled={page?.nextOffset == null || query.isFetching} onPress={() => page?.nextOffset != null && setOffset(page.nextOffset)} />
    </View>
  </View>;
}

const s = StyleSheet.create({
  center: { minHeight: 100, alignItems: 'center', justifyContent: 'center', gap: 8 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderWidth: 1, borderRadius: 14 },
  card: { padding: 14, borderWidth: 1, borderRadius: 14, gap: 12 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 16, fontWeight: '700' },
  muted: { fontSize: 12, lineHeight: 17 },
  body: { fontSize: 13, lineHeight: 19 },
  label: { fontSize: 12, fontWeight: '700' },
  chapter: { padding: 10, borderWidth: 1, borderRadius: 10, gap: 5 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  note: { minHeight: 76, borderWidth: 1, borderRadius: 10, padding: 10, textAlignVertical: 'top' },
  iconButton: { padding: 9 },
});

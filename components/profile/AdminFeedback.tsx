import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminFeedbackHistoryQueryKey, getGetAdminFeedbackQueryKey,
  getGetFeedbackMediaAccessQueryKey, useGetAdminFeedback, useGetAdminFeedbackHistory,
  useGetFeedbackMediaAccess, useUpdateAdminFeedback,
  type AdminFeedback as FeedbackRecord, type FeedbackAdminUpdate, type FeedbackStatus, type FeedbackType,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { F, tap } from '@/components/ui';
import { Notice, SectionLabel, useKitStyles } from '@/components/profile/kit';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';

const PAGE = 25;
const STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: 'Yeni',
  reviewing: 'İnceleniyor',
  answered: 'Yanıtlandı',
  resolved: 'Çözüldü',
  rejected: 'Reddedildi',
};
const TYPES: { id: FeedbackType | ''; label: string }[] = [
  { id: '', label: 'Tümü' },
  { id: 'complaint', label: 'Şikayet' },
  { id: 'suggestion', label: 'Öneri' },
];
const STATUSES: { id: FeedbackStatus | ''; label: string }[] = [
  { id: '', label: 'Tümü' },
  { id: 'new', label: 'Yeni' },
  { id: 'reviewing', label: 'İnceleniyor' },
  { id: 'answered', label: 'Yanıtlandı' },
  { id: 'resolved', label: 'Çözüldü' },
  { id: 'rejected', label: 'Reddedildi' },
];
const DATE = (value: string) => new Intl.DateTimeFormat('tr-TR', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(value));

function FeedbackImage({ id, userId }: { id: string | null; userId: string }) {
  const { magazine: P } = useTheme();
  const access = useGetFeedbackMediaAccess(id ?? '', {
    request: actorRequest(userId),
    query: {
      enabled: !!id,
      queryKey: scoped(getGetFeedbackMediaAccessQueryKey(id ?? ''), userId),
      refetchOnMount: 'always',
      staleTime: 3 * 60_000,
      refetchOnWindowFocus: true,
      retry: false,
    },
  });
  if (!id) return null;
  if (access.isLoading) return <View testID={`admin-feedback-image-loading-${id}`} style={{ height: 150, borderRadius: 12, backgroundColor: P.input }} />;
  if (!access.data?.url) return <Text testID={`admin-feedback-image-error-${id}`} style={{ color: P.muted, fontFamily: F.body, fontSize: 11 }}>Fotoğraf açılamadı.</Text>;
  return <Image testID={`admin-feedback-image-${id}`} source={{ uri: access.data.url }} resizeMode="contain"
    style={{ width: '100%', height: 210, borderRadius: 12, backgroundColor: P.input }} />;
}

function FeedbackHistory({ id, userId, enabled }: { id: string; userId: string; enabled: boolean }) {
  const { magazine: P } = useTheme();
  const history = useGetAdminFeedbackHistory(id, {
    request: actorRequest(userId),
    query: { enabled, queryKey: scoped(getGetAdminFeedbackHistoryQueryKey(id), userId), refetchOnMount: 'always' },
  });
  const entries = useMemo(() => [...(history.data ?? [])].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()), [history.data]);
  return <View testID={`admin-feedback-history-${id}`} style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: P.border }}>
    <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 11 }}>İşlem geçmişi</Text>
    {!enabled ? null : history.isLoading ? <ActivityIndicator style={{ marginTop: 10 }} color={P.gold} />
      : history.isError ? <Text style={{ marginTop: 8, color: P.danger, fontFamily: F.body, fontSize: 11 }}>Geçmiş yüklenemedi.</Text>
        : !entries.length ? <Text style={{ marginTop: 8, color: P.muted, fontFamily: F.body, fontSize: 11 }}>Henüz yönetici işlemi yok.</Text>
          : entries.map(entry => <View key={entry.id} testID={`admin-feedback-history-row-${entry.id}`} style={{ marginTop: 8 }}>
            <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 11 }}>Yanıt veya durum güncellendi</Text>
            <Text style={{ marginTop: 2, color: P.muted, fontFamily: F.body, fontSize: 10 }}>
              {entry.actorNickname ?? 'Yönetici'}{entry.actorRole ? ` · ${entry.actorRole}` : ''} · {DATE(entry.createdAt)}
            </Text>
            {entry.previousStatus || entry.nextStatus ? <Text style={{ marginTop: 2, color: P.muted, fontFamily: F.body, fontSize: 10 }}>
              {entry.previousStatus ? STATUS_LABEL[entry.previousStatus] : 'Başlangıç'} → {entry.nextStatus ? STATUS_LABEL[entry.nextStatus] : '—'}
            </Text> : null}
            {entry.replyChanged ? <Text style={{ marginTop: 2, color: P.gold, fontFamily: F.body, fontSize: 10 }}>Yanıt güncellendi</Text> : null}
          </View>)}
  </View>;
}

function FeedbackRow({ item, userId, live, selected, onSelect, onSaved }: {
  item: FeedbackRecord;
  userId: string;
  live: boolean;
  selected: boolean;
  onSelect: () => void;
  onSaved: (id: string) => void;
}) {
  const { magazine: P } = useTheme();
  const k = useKitStyles();
  const [status, setStatus] = useState<FeedbackStatus>(item.status);
  const [reply, setReply] = useState(item.adminReply ?? '');
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const update = useUpdateAdminFeedback({ request: actorRequest(userId) });
  useEffect(() => { setStatus(item.status); setReply(item.adminReply ?? ''); }, [item.id, item.status, item.adminReply]);

  const save = async () => {
    if (update.isPending) return;
    setError('');
    const data: FeedbackAdminUpdate = { status, reply: reply.trim() || null };
    try {
      await update.mutateAsync({ id: item.id, data });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetAdminFeedbackQueryKey() }),
        queryClient.invalidateQueries({ queryKey: scoped(getGetAdminFeedbackHistoryQueryKey(item.id), userId) }),
      ]);
      onSaved(item.id);
    } catch {
      setError(status === 'answered' && !reply.trim()
        ? 'Yanıtlanan durum için önce kullanıcıya yanıt yaz.'
        : 'Değişiklik kaydedilemedi. Yeniden dene.');
    }
  };

  return <View testID={`admin-feedback-row-${item.id}`} style={[k.card, { marginTop: 10, padding: 14, gap: 9, borderColor: selected ? P.gold : P.border }]}>
    <Pressable testID={`admin-feedback-select-${item.id}`} accessibilityRole="button" accessibilityState={{ selected }}
      onPress={() => { tap(); onSelect(); }} style={{ gap: 5 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 11 }}>{item.type === 'complaint' ? 'Şikayet' : 'Öneri'}</Text>
        <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 11 }}>· {STATUS_LABEL[item.status]}</Text>
        <Text style={{ marginLeft: 'auto', color: P.muted, fontFamily: F.body, fontSize: 10 }}>{DATE(item.createdAt)}</Text>
      </View>
      <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 15 }}>{item.subject}</Text>
      <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 11 }}>{item.nickname} · {item.email}</Text>
    </Pressable>
    {!selected ? null : <>
      <Text style={{ color: P.text, fontFamily: F.body, fontSize: 13, lineHeight: 19 }}>{item.description}</Text>
      <FeedbackImage id={item.attachmentId} userId={userId} />
      <View style={{ marginTop: 4 }}>
        <Text style={k.label}>Durum</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {STATUSES.filter(option => option.id).map(option => {
            const selectedStatus = status === option.id;
            return <Pressable key={option.id} testID={`admin-feedback-status-${item.id}-${option.id}`}
              accessibilityRole="button" accessibilityState={{ selected: selectedStatus }}
              onPress={() => { setStatus(option.id as FeedbackStatus); setError(''); }}
              style={{ minHeight: 34, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 10, borderWidth: 1, borderColor: selectedStatus ? P.gold : P.border, backgroundColor: selectedStatus ? P.input : 'transparent' }}>
              <Text style={{ color: selectedStatus ? P.gold : P.muted, fontFamily: F.semi, fontSize: 10 }}>{option.label}</Text>
            </Pressable>;
          })}
        </View>
      </View>
      <View>
        <Text style={k.label}>Kullanıcıya yanıt</Text>
        <TextInput testID={`admin-feedback-reply-${item.id}`} accessibilityLabel="Kullanıcıya yanıt"
          value={reply} onChangeText={setReply} maxLength={3000} multiline textAlignVertical="top"
          placeholder="Yanıt yaz" placeholderTextColor={P.muted}
          style={[k.input, { minHeight: 100, paddingTop: 12, textAlignVertical: 'top' }]} />
        <Text style={k.hint}>{reply.length}/3000</Text>
      </View>
      {error ? <Notice tone="error" text={error} testID={`admin-feedback-error-${item.id}`} /> : null}
      <Pressable testID={`admin-feedback-save-${item.id}`} accessibilityRole="button" disabled={update.isPending}
        onPress={() => { tap(); void save(); }}
        style={({ pressed }) => [{ minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: P.gold, opacity: update.isPending ? 0.55 : pressed ? 0.75 : 1 }]}>
        {update.isPending ? <ActivityIndicator size="small" color={P.background} /> : <Text style={{ color: P.background, fontFamily: F.semi, fontSize: 12 }}>Durum ve yanıtı kaydet</Text>}
      </Pressable>
      <FeedbackHistory id={item.id} userId={userId} enabled={live && selected} />
    </>}
  </View>;
}

export function AdminFeedback({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const k = useKitStyles();
  const [type, setType] = useState<FeedbackType | ''>('');
  const [status, setStatus] = useState<FeedbackStatus | ''>('');
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const request = actorRequest(userId);
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchDraft.trim()); setOffset(0); }, 250);
    return () => clearTimeout(timer);
  }, [searchDraft]);
  const params = { type: type || undefined, status: status || undefined, q: search || undefined, offset };
  const list = useGetAdminFeedback(params, {
    request,
    query: {
      enabled: !!userId && live,
      queryKey: scoped(getGetAdminFeedbackQueryKey(params), userId),
      refetchOnMount: 'always',
      refetchInterval: live ? 30_000 : false,
      placeholderData: previous => previous,
    },
  });
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  useEffect(() => { if (!items.some(item => item.id === selectedId)) setSelectedId(items[0]?.id ?? ''); }, [items, selectedId]);

  return <View style={{ paddingHorizontal: 18, paddingBottom: 20 }}>
    <SectionLabel>Şikayet ve Öneriler</SectionLabel>
    <Text style={{ marginTop: -4, marginBottom: 12, color: P.muted, fontFamily: F.body, fontSize: 12, lineHeight: 18 }}>
      Gönderimleri incele, kullanıcıya yanıt ver ve yapılan değişikliklerin geçmişini kontrol et.
    </Text>
    <TextInput testID="admin-feedback-search" accessibilityLabel="Geri bildirim ara" value={searchDraft}
      onChangeText={setSearchDraft} placeholder="Konu, kullanıcı veya e-posta ara"
      placeholderTextColor={P.muted} style={[k.input, { marginBottom: 10 }]} />
    <View style={{ marginBottom: 8 }}>
      <Text style={k.label}>Tür filtresi</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {TYPES.map(option => <Pressable key={option.id || 'all'} testID={`admin-feedback-filter-type-${option.id || 'all'}`}
          accessibilityRole="button" accessibilityState={{ selected: type === option.id }}
          onPress={() => { setType(option.id); setOffset(0); }}
          style={{ minHeight: 34, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: type === option.id ? P.gold : P.border }}>
          <Text style={{ color: type === option.id ? P.gold : P.muted, fontFamily: F.semi, fontSize: 10 }}>{option.label}</Text>
        </Pressable>)}
      </View>
    </View>
    <View style={{ marginBottom: 10 }}>
      <Text style={k.label}>Durum filtresi</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {STATUSES.map(option => <Pressable key={option.id || 'all'} testID={`admin-feedback-filter-status-${option.id || 'all'}`}
          accessibilityRole="button" accessibilityState={{ selected: status === option.id }}
          onPress={() => { setStatus(option.id); setOffset(0); }}
          style={{ minHeight: 34, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 10, borderWidth: 1, borderColor: status === option.id ? P.gold : P.border }}>
          <Text style={{ color: status === option.id ? P.gold : P.muted, fontFamily: F.semi, fontSize: 10 }}>{option.label}</Text>
        </Pressable>)}
      </View>
    </View>
    <Text testID="admin-feedback-sort" style={{ marginBottom: 4, color: P.muted, fontFamily: F.body, fontSize: 10 }}>En yeni önce</Text>
    {list.isLoading && !list.data ? <ActivityIndicator testID="admin-feedback-loading" style={{ marginTop: 24 }} color={P.gold} />
      : list.isError && !list.data ? <Notice tone="error" text="Geri bildirimler yüklenemedi." testID="admin-feedback-load-error" />
        : !items.length ? <View testID="admin-feedback-empty" style={[k.card, { padding: 16 }]}>
          <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 12 }}>Filtrelerle eşleşen kayıt yok.</Text>
        </View> : items.map(item => <FeedbackRow key={item.id} item={item} userId={userId} live={live}
          selected={selectedId === item.id} onSelect={() => setSelectedId(item.id)} onSaved={setSelectedId} />)}
    {list.isRefetchError && list.data ? <Text testID="admin-feedback-stale" style={{ marginTop: 8, color: P.danger, fontFamily: F.body, fontSize: 11 }}>Yenileme başarısız oldu; görünen kayıtlar korunuyor.</Text> : null}
    {list.data && list.data.total > PAGE ? <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }}>
      <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 10 }}>{offset + 1}–{Math.min(offset + items.length, list.data.total)} / {list.data.total}</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable testID="admin-feedback-prev" disabled={offset === 0 || list.isFetching} onPress={() => setOffset(Math.max(0, offset - PAGE))}
          style={[k.round, { opacity: offset === 0 || list.isFetching ? 0.4 : 1 }]}><Text style={{ color: P.text, fontFamily: F.semi, fontSize: 11 }}>Önceki</Text></Pressable>
        <Pressable testID="admin-feedback-next" disabled={list.data.nextOffset == null || list.isFetching}
          onPress={() => list.data?.nextOffset != null && setOffset(list.data.nextOffset)}
          style={[k.round, { opacity: list.data.nextOffset == null || list.isFetching ? 0.4 : 1 }]}><Text style={{ color: P.text, fontFamily: F.semi, fontSize: 11 }}>Sonraki</Text></Pressable>
      </View>
    </View> : null}
  </View>;
}

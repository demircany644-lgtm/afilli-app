import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminCommunityChatModerationQueryKey,
  useCreateAdminCommunityChatBannedTerm,
  useDeleteAdminCommunityChatBannedTerm,
  useGetAdminCommunityChatModeration,
  useUnmuteAdminCommunityChatTermViolation,
  useUpdateAdminCommunityChatBannedTerm,
} from '@workspace/api-client-react';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';

export function AdminChatWordModeration({ owner, live, canManage }: {
  owner: string; live: boolean; canManage: boolean;
}) {
  const sourceLabel: Record<string, string> = {
    public_chat: 'Oda sohbeti',
    direct_message: 'Özel mesaj',
    room_private_message: 'Oda özel mesajı',
    book_comment: 'Kitap/bölüm yorumu',
    bulletin_comment: 'Bülten yorumu',
  };
  const P = useTheme().magazine;
  const cache = useQueryClient();
  const [termDraft, setTermDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const moderationKey = useMemo(
    () => scoped(getGetAdminCommunityChatModerationQueryKey(), owner),
    [owner],
  );
  const moderation = useGetAdminCommunityChatModeration({
    query: { queryKey: moderationKey, enabled: canManage, refetchInterval: canManage && live ? 30_000 : false },
    request: actorRequest(owner),
  });
  const createTerm = useCreateAdminCommunityChatBannedTerm({ request: actorRequest(owner) });
  const updateTerm = useUpdateAdminCommunityChatBannedTerm({ request: actorRequest(owner) });
  const deleteTerm = useDeleteAdminCommunityChatBannedTerm({ request: actorRequest(owner) });
  const unmute = useUnmuteAdminCommunityChatTermViolation({ request: actorRequest(owner) });
  const textStyle = { color: P.text, fontFamily: F.body, fontSize: 14 } as const;
  const busy = createTerm.isPending || updateTerm.isPending || deleteTerm.isPending || unmute.isPending;
  const refresh = async () => {
    await cache.invalidateQueries({ queryKey: moderationKey });
  };
  const submit = async () => {
    const term = termDraft.trim();
    if (!term || busy) return;
    setError('');
    try {
      if (editingId) await updateTerm.mutateAsync({ termId: editingId, data: { term } });
      else await createTerm.mutateAsync({ data: { term } });
      setTermDraft('');
      setEditingId(null);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Yasaklı ifade kaydedilemedi.');
    }
  };
  const remove = async (id: string) => {
    if (busy) return;
    setError('');
    try {
      await deleteTerm.mutateAsync({ termId: id });
      setRemoveId(null);
      if (editingId === id) { setEditingId(null); setTermDraft(''); }
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Yasaklı ifade kaldırılamadı.');
    }
  };
  const unmuteUser = async (userId: string) => {
    if (busy) return;
    setError('');
    try {
      await unmute.mutateAsync({ userId });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Susturma kaldırılamadı.');
    }
  };
  const button = (label: string, action: () => void, disabled = false, testID?: string) => (
    <Pressable key={label} testID={testID} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy }} disabled={disabled || busy} onPress={action}
      style={({ pressed }) => ({
        minHeight: 40, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1,
        borderColor: P.border, borderRadius: 10, opacity: disabled || busy ? .45 : pressed ? .7 : 1,
      })}>
      <Text style={textStyle}>{label}</Text>
    </Pressable>
  );
  if (!canManage) return null;
  return <View style={{ padding: 18, gap: 12 }}>
    <Text accessibilityRole="header" style={{ ...textStyle, fontFamily: F.serifBold, fontSize: 22 }}>
      Yasaklı ifadeler ve susturmalar
    </Text>
    <Text style={{ ...textStyle, color: P.muted }}>
      Filtre oda sohbetlerinde, özel mesajlarda, kitap/bölüm ve bülten yorumlarında sunucuda uygulanır. Uygunsuz metin hiçbir kanala kaydedilmez. İlk ihlalde kullanıcıya uyarı gösterilir; ikinci ihlalde bir saat boyunca yazması engellenir.
    </Text>
    {!moderation.data && moderation.isLoading ? <ActivityIndicator color={P.gold} /> : null}
    {moderation.error ? <Text accessibilityRole="alert" style={{ ...textStyle, color: P.danger }}>
      {moderation.error instanceof Error ? moderation.error.message : 'Yönetim bilgileri yüklenemedi.'}
    </Text> : null}
    <Text accessibilityRole="header" style={{ ...textStyle, fontFamily: F.semi, marginTop: 8 }}>
      Yasaklı kelime ve ifade listesi
    </Text>
    <TextInput testID="admin-chat-banned-term-input" accessibilityLabel="Yasaklı kelime veya ifade"
      value={termDraft} onChangeText={setTermDraft} maxLength={80} autoCapitalize="none" autoCorrect={false}
      placeholder="Örnek ifade" placeholderTextColor={P.muted}
      style={{ ...textStyle, minHeight: 46, paddingHorizontal: 12, borderWidth: 1, borderColor: P.border, borderRadius: 10 }} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {button(editingId ? 'Değişikliği kaydet' : 'Listeye ekle', () => void submit(), !termDraft.trim(), 'admin-chat-banned-term-save')}
      {editingId ? button('Düzenlemeyi bırak', () => { setEditingId(null); setTermDraft(''); }) : null}
    </View>
    {moderation.data?.terms.length ? moderation.data.terms.map(term => <View key={term.id}
      testID={`admin-chat-banned-term-${term.id}`}
      style={{ padding: 12, borderWidth: 1, borderColor: P.border, borderRadius: 12, gap: 8 }}>
      <Text style={{ ...textStyle, fontFamily: F.semi }}>{term.term}</Text>
      {removeId === term.id ? <Text style={{ ...textStyle, color: P.danger }}>
        Bu ifade kaldırılırsa sonraki mesajlara uygulanmaz; eski ihlal kayıtları korunur.
      </Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {button('Düzenle', () => { setEditingId(term.id); setTermDraft(term.term); setRemoveId(null); })}
        {removeId === term.id
          ? button('Kaldır', () => void remove(term.id), false, `admin-chat-banned-term-confirm-${term.id}`)
          : button('Kaldır…', () => setRemoveId(term.id))}
        {removeId === term.id ? button('Vazgeç', () => setRemoveId(null)) : null}
      </View>
    </View>) : <Text style={{ ...textStyle, color: P.muted }}>Henüz yasaklı ifade eklenmedi.</Text>}

    <Text accessibilityRole="header" style={{ ...textStyle, fontFamily: F.semi, marginTop: 12 }}>
      Etkin otomatik susturmalar
    </Text>
    {moderation.data?.mutes.length ? moderation.data.mutes.map(mute => <View key={mute.userId}
      testID={`admin-chat-term-mute-${mute.userId}`}
      style={{ padding: 12, borderWidth: 1, borderColor: P.border, borderRadius: 12, gap: 8 }}>
      <Text style={{ ...textStyle, fontFamily: F.semi }}>{mute.nickname}</Text>
      <Text style={{ ...textStyle, color: P.muted }}>
        Bitiş: {new Date(mute.mutedUntil).toLocaleString('tr-TR')} · {mute.reason}
      </Text>
      {button('Susturmayı kaldır ve sayacı sıfırla', () => void unmuteUser(mute.userId),
        false, `admin-chat-term-unmute-${mute.userId}`)}
    </View>) : <Text style={{ ...textStyle, color: P.muted }}>Etkin otomatik susturma yok.</Text>}

    <Text accessibilityRole="header" style={{ ...textStyle, fontFamily: F.semi, marginTop: 12 }}>
      Son ihlaller
    </Text>
    {moderation.data?.violations.length ? moderation.data.violations.map(violation => <View key={violation.id}
      testID={`admin-chat-term-violation-${violation.id}`}
      style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: P.border }}>
      <Text style={textStyle}>
        {violation.nickname} · {violation.violationNumber === 1 ? 'İlk ihlal' : 'İkinci ihlal'}
      </Text>
      <Text style={{ ...textStyle, color: P.muted }}>
        “{violation.term ?? 'Kaldırılmış ifade'}” · {sourceLabel[violation.source] ?? violation.source}
        {violation.roomTitle ? ` · ${violation.roomTitle}` : ''} · Başlangıç: {new Date(violation.createdAt).toLocaleString('tr-TR')}
      </Text>
      {violation.mutedUntil ? <Text style={{ ...textStyle, color: P.muted }}>
        Susturma bitişi: {new Date(violation.mutedUntil).toLocaleString('tr-TR')}
      </Text> : null}
      {violation.liftedAt ? <Text style={{ ...textStyle, color: P.muted }}>
        {violation.liftedByNickname ?? 'Yönetici'} kaldırdı: {new Date(violation.liftedAt).toLocaleString('tr-TR')}
      </Text> : null}
      {violation.warning ? <Text style={{ ...textStyle, color: P.muted }}>{violation.warning}</Text> : null}
    </View>) : <Text style={{ ...textStyle, color: P.muted }}>Henüz ihlal kaydı yok.</Text>}
    {error ? <Text accessibilityRole="alert" style={{ ...textStyle, color: P.danger }}>{error}</Text> : null}
  </View>;
}

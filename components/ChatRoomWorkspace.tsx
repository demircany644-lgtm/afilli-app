import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import {
  useGetChatRoomWorkspace, useActChatRoomWorkspace, useGetChatRoomPrivateMessages, useSendChatRoomPrivateMessage,
  useStartConversation, useSetDirectMessagePeerBlock,
  getChatRoomPrivateMessages, getGetChatRoomWorkspaceQueryKey, getGetChatRoomPrivateMessagesQueryKey,
  useGetAdminCommunityChatRooms, getGetAdminCommunityChatRoomsQueryKey,
  getGetChatRoomHistoryQueryKey,
  type ChatRoomActionInput, type ChatRoomPrivateMessage,
} from '@workspace/api-client-react';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';
import { isRoomLifecycleAction, RoomLifecycleAttempts } from '@/lib/room-lifecycle-attempts';
import { ChatRoomHistory } from '@/components/ChatRoomHistory';
import { AdminChatWordModeration } from '@/components/AdminChatWordModeration';
import { ReplySwipe } from '@/components/profile/ReplySwipe';

function errorText(error: unknown) { return error instanceof Error ? error.message : 'İşlem tamamlanamadı. Tekrar dene.'; }
export function ChatRoomWorkspace({ owner, roomId, targetId, muted, onClose, onAppearance }: {
  owner: string; roomId: string; targetId?: string; muted: boolean; onClose: () => void; onAppearance: () => void;
}) {
  const P = useTheme().magazine, insets = useSafeAreaInsets(), cache = useQueryClient();
  const [memberId, setMemberId] = useState(targetId), [peerId, setPeerId] = useState<string | null>(null);
  const [reason, setReason] = useState(''), [duration, setDuration] = useState('');
  const [unit, setUnit] = useState<'minute' | 'hour' | 'day'>('minute');
  const [confirm, setConfirm] = useState<ChatRoomActionInput['action'] | null>(null), [error, setError] = useState('');
  const params = memberId ? { memberId } : undefined;
  const workspace = useGetChatRoomWorkspace(roomId, params, { query: {
    queryKey: scoped(getGetChatRoomWorkspaceQueryKey(roomId, params), owner),
    staleTime: 0, refetchInterval: 10000,
  }, request: actorRequest(owner) });
  const action = useActChatRoomWorkspace({ request: actorRequest(owner) }), data = workspace.data;
  const startDirect = useStartConversation({ request: actorRequest(owner) });
  const setDirectBlock = useSetDirectMessagePeerBlock({ request: actorRequest(owner) });
  useEffect(() => {
    if (!workspace.isError && data?.isAdmin !== false) return;
    const historyKey = getGetChatRoomHistoryQueryKey(roomId)[0];
    const matchesHistory = ({ queryKey }: { queryKey: readonly unknown[] }) =>
      queryKey[0] === historyKey && queryKey.some(part =>
        typeof part === 'object' && part !== null && 'as' in part && part.as === owner);
    void cache.cancelQueries({ predicate: matchesHistory }).then(() => {
      cache.removeQueries({ predicate: matchesHistory });
    });
  }, [cache, data?.isAdmin, owner, roomId, workspace.isError]);
  const attempts = useRef(new RoomLifecycleAttempts(randomUUID)), submitting = useRef(false);
  const chooseLifecycle = (next: 'close' | 'reopen' | 'archive') => {
    attempts.current.reset(owner, roomId, next);
    setConfirm(next);
  };
  const target = data?.target;
  const openDirectMessage = async () => {
    if (!target || target.directMessageBlockedByMe || target.directMessageBlockedMe) return;
    setError('');
    try {
      const conversation = await startDirect.mutateAsync({ data: { peerId: target.id } });
      onClose();
      router.push({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (e) { setError(errorText(e)); }
  };
  const toggleDirectBlock = async () => {
    if (!target) return;
    setError('');
    try {
      await setDirectBlock.mutateAsync({ peerId: target.id, data: { blocked: !target.directMessageBlockedByMe } });
      await cache.invalidateQueries({ queryKey: getGetChatRoomWorkspaceQueryKey(roomId) });
      await workspace.refetch();
    } catch (e) { setError(errorText(e)); }
  };
  const text = { color: P.text, fontFamily: F.body, fontSize: 15 } as const;
  const button = (label: string, onPress: () => void, disabled = false) => <Pressable key={label} accessibilityRole="button"
    accessibilityLabel={label} disabled={disabled || action.isPending} onPress={onPress}
    style={{ padding: 12, marginVertical: 4, borderWidth: 1, borderColor: P.border, borderRadius: 12, opacity: disabled || action.isPending ? .45 : 1 }}>
    <Text style={text}>{label}</Text></Pressable>;
  const apply = async () => {
    if (!confirm || submitting.current || action.isPending) return;
    setError('');
    if (['close','reopen','archive'].includes(confirm) && (!data?.isSuperAdmin || data.isSystem !== false || workspace.isError)) {
      setError('Bu oda işlemi yalnızca en üst yöneticiye açık.');
      return;
    }
    if (['mute','ban'].includes(confirm) && reason.trim().length < 3) { setError('En az 3 karakterlik neden yaz.'); return; }
    if (duration && (!/^[1-9]\d*$/.test(duration) || Number(duration) > 525600)) { setError('Geçerli bir süre yaz veya süresiz için boş bırak.'); return; }
    submitting.current = true;
    try {
      const attempt = isRoomLifecycleAction(confirm) ? attempts.current.get(owner, roomId, confirm, reason) : null;
      await action.mutateAsync({ roomId, data: { action: confirm, userId: memberId,
        ...(attempt ? { clientId: attempt.clientId } : {}),
        reason: reason.trim() || undefined,
        ...(['mute','ban'].includes(confirm) && duration ? { durationValue: Number(duration), durationUnit: unit } : {}),
      } });
      if (attempt) attempts.current.complete(attempt);
      const closed = confirm === 'close' || confirm === 'archive';
      setConfirm(null);
      await cache.invalidateQueries({ queryKey: getGetChatRoomWorkspaceQueryKey(roomId) });
      await cache.invalidateQueries({ queryKey: getGetAdminCommunityChatRoomsQueryKey() });
      await cache.invalidateQueries({ queryKey: getGetChatRoomHistoryQueryKey(roomId) });
      await workspace.refetch();
      if (closed) onClose();
    } catch (e) { setError(errorText(e)); }
    finally { submitting.current = false; }
  };
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <KeyboardAwareScrollViewCompat keyboardShouldPersistTaps="handled" bottomOffset={24} style={{ flex: 1, backgroundColor: P.background }}
      contentContainerStyle={{ padding: 20, paddingTop: (Platform.OS === 'web' ? Math.max(67, insets.top) : insets.top) + 16,
        paddingBottom: (Platform.OS === 'web' ? Math.max(34, insets.bottom) : insets.bottom) + 24 }}>
      {button('Sohbete dön', onClose)}
      <Text accessibilityRole="header" style={{ ...text, fontFamily: F.serifBold, fontSize: 25, marginVertical: 12 }}>{data?.title ?? 'Oda'}</Text>
      <Text style={{ ...text, color: P.muted }}>Bu bölümdeki mesajlar ve kısıtlamalar yalnızca bu odaya aittir.</Text>
      {workspace.isLoading ? <ActivityIndicator color={P.text} /> : null}
      {workspace.error ? <Text accessibilityRole="alert" style={{ ...text, color: P.danger }}>{errorText(workspace.error)}</Text> : null}
      {peerId ? <RoomConversation key={`${roomId}:${peerId}`} owner={owner} roomId={roomId} peerId={peerId} muted={muted}
        name={target?.id === peerId ? target.nickname : data?.conversations.find(c => c.peerId === peerId)?.nickname ?? 'Özel konuşma'}
        onBack={() => setPeerId(null)} /> : <>
        <Text accessibilityRole="header" style={{ ...text, fontFamily: F.semi, marginTop: 20 }}>Çevrimiçi katılımcılar ({data?.members.filter(m => m.online).length ?? 0})</Text>
        {data?.members.map(member => <Pressable key={member.id} onPress={() => { setMemberId(member.id); setConfirm(null); setError(''); }}
          accessibilityRole="button" accessibilityLabel={`${member.nickname} oda işlemleri`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderColor: P.border }}>
          {member.avatar ? <Image source={{ uri: member.avatar }} style={{ width: 36, height: 36, borderRadius: 18 }} /> : <Text style={text}>●</Text>}
          <Text style={[text, { flex: 1 }]}>{member.nickname}{member.id === owner ? ' (sen)' : ''}</Text>
          <Text style={{ ...text, color: P.muted }}>{member.online ? 'Çevrimiçi' : 'Çevrimdışı'} · ⋯</Text>
        </Pressable>)}
        {target ? <View style={{ padding: 16, borderWidth: 1, borderColor: P.border, borderRadius: 14, marginVertical: 14 }}>
          <Text style={{ ...text, fontFamily: F.semi }}>{target.nickname}</Text>
          <Text selectable style={{ ...text, color: P.muted }}>Kullanıcı: {target.id}{'\n'}Yetki: {target.role}{'\n'}{target.online ? 'Bu odada çevrimiçi' : 'Bu odada çevrimdışı'}</Text>
          {target.mutedUntil ? <Text style={text}>Susturma: {new Date(target.mutedUntil).getFullYear() > 9000 ? 'Süresiz' : new Date(target.mutedUntil).toLocaleString('tr-TR')}</Text> : null}
          {target.banned ? <Text style={{ ...text, color: P.danger }}>Ban: {target.banUntil ? new Date(target.banUntil).toLocaleString('tr-TR') : 'Süresiz'}</Text> : null}
          {!owner.startsWith('guest_') && !target.id.startsWith('guest_') ? button('Profili görüntüle', () => { onClose(); router.push({ pathname: '/people/[id]', params: { id: target.id } }); }) : null}
          {target.id !== owner && !target.id.startsWith('guest_') ? <>
            {button(startDirect.isPending ? 'Özel mesaj açılıyor…' : 'Doğrudan özel mesaj başlat', () => void openDirectMessage(),
              startDirect.isPending || target.directMessageBlockedByMe || target.directMessageBlockedMe)}
            {button(setDirectBlock.isPending ? 'Engel kaydediliyor…' : target.directMessageBlockedByMe
              ? 'Yalnızca özel mesaj engelini kaldır' : 'Yalnızca özel mesajlarda engelle',
            () => void toggleDirectBlock(), setDirectBlock.isPending)}
            {target.directMessageBlockedMe ? <Text style={{ ...text, color: P.muted }}>Bu kullanıcı seni özel mesajlarda engellemiş.</Text> : null}
          </> : null}
          {target.id !== owner ? button('Bu odada özel mesaj', () => setPeerId(target.id), !target.online || target.banned || !!target.mutedUntil || muted) : null}
          {target.id !== owner && (data?.isAdmin || data?.isOperator) ? <>
            {button(target.mutedUntil ? 'Susturmayı kaldır' : 'Yalnızca bu odada sustur', () => setConfirm(target.mutedUntil ? 'unmute' : 'mute'))}
            {data?.isAdmin ? button(target.banned ? 'Banı kaldır' : 'Yalnızca bu odada banla', () => setConfirm(target.banned ? 'unban' : 'ban')) : null}
          </> : null}
        </View> : null}
        <Text accessibilityRole="header" style={{ ...text, fontFamily: F.semi, marginTop: 20 }}>Bu odadaki özel konuşmalarım</Text>
        {data?.conversations.length === 0 ? <Text style={{ ...text, color: P.muted }}>Henüz özel konuşma yok.</Text> : null}
        {data?.conversations.map(c => button(`${c.nickname} · ${c.lastMessage.slice(0, 45)}`, () => { setMemberId(c.peerId); setPeerId(c.peerId); }))}
        {data?.isAdmin && !workspace.isError ? <>
          <Text accessibilityRole="header" style={{ ...text, fontFamily: F.semi, marginTop: 20 }}>Yönetici araçları</Text>
          {!data.closedAt && !data.archivedAt ? button('Bu odanın rengini ve arka plan resmini düzenle', onAppearance) : null}
          {data.isSuperAdmin ? data.isSystem === false ? <>
            {button(data.closedAt ? 'Odayı yeniden aç' : 'Odayı geçici kapat', () => chooseLifecycle(data.closedAt ? 'reopen' : 'close'), !!data.archivedAt)}
            {button('Odayı kalıcı arşivle', () => chooseLifecycle('archive'), !!data.archivedAt)}
            <Text style={{ ...text, color: P.muted }}>Arşivleme odayı kalıcı kapatır; kullanıcı, mesaj ve ödeme kayıtlarını silmez.</Text>
          </> : <Text style={{ ...text, color: P.muted }}>Sistem odaları kapatılamaz veya arşivlenemez.</Text> : null}
          {workspace.isFetching
            ? <Text accessibilityLiveRegion="polite" style={{ ...text, color: P.muted }}>Yönetim yetkisi doğrulanıyor; geçmiş geçici olarak gizlendi.</Text>
            : <ChatRoomHistory key={`${owner}:${roomId}`} owner={owner} roomId={roomId} />}
          <Text accessibilityRole="header" style={{ ...text, fontFamily: F.semi, marginTop: 20 }}>Ban geçmişi</Text>
          {data.bans.length === 0 ? <Text style={text}>Ban kaydı yok.</Text> : null}
          {data.bans.map(b => <View key={b.id} style={{ paddingVertical: 12, borderBottomWidth: 1, borderColor: P.border }}>
            <Text style={text}>{b.nickname} · {b.active ? 'Aktif' : b.revokedAt ? 'Kaldırılmış' : 'Süresi dolmuş'}</Text>
            <Text style={{ ...text, color: P.muted }}>{b.reason}{'\n'}Yönetici: {b.actorName}{'\n'}Başlangıç: {new Date(b.createdAt).toLocaleString('tr-TR')}{'\n'}Bitiş: {b.expiresAt ? new Date(b.expiresAt).toLocaleString('tr-TR') : 'Süresiz'}</Text>
            {button(`${b.nickname} kısıtlamalarını aç`, () => { setMemberId(b.userId); setConfirm(null); })}
          </View>)}
        </> : null}
        {confirm ? <View style={{ padding: 14, marginTop: 16, borderWidth: 1, borderColor: P.border, borderRadius: 12 }}>
          <Text style={{ ...text, fontFamily: F.semi }}>İşlemi onayla: {({ close: 'Geçici kapat', reopen: 'Yeniden aç', archive: 'Kalıcı arşivle', ban: 'Oda banı', unban: 'Banı kaldır', mute: 'Oda susturması', unmute: 'Susturmayı kaldır' })[confirm]}</Text>
          {['ban','mute'].includes(confirm) ? <>
            <TextInput accessibilityLabel="İşlem nedeni" placeholder="İşlem nedeni" placeholderTextColor={P.muted} maxLength={300} value={reason} onChangeText={setReason} style={{ ...text, padding: 12, borderWidth: 1, borderColor: P.border, marginTop: 10 }} />
            <TextInput accessibilityLabel="Kısıtlama süresi" placeholder="Süresiz için boş bırak" placeholderTextColor={P.muted} keyboardType="number-pad" value={duration} onChangeText={setDuration} maxLength={6} style={{ ...text, padding: 12, borderWidth: 1, borderColor: P.border, marginTop: 10 }} />
            <View style={{ flexDirection: 'row', gap: 8 }}>{(['minute','hour','day'] as const).map(u => button(`${unit === u ? '● ' : ''}${({ minute: 'Dakika', hour: 'Saat', day: 'Gün' })[u]}`, () => setUnit(u)))}</View>
          </> : null}
          {confirm === 'archive' ? <Text style={{ ...text, color: P.danger }}>Bu oda tekrar açılamaz. Veriler ve işlem geçmişi korunur.</Text> : null}
          {button(action.isPending ? 'İşleniyor…' : 'Onayla', () => void apply(), action.isPending)}
          {button('Vazgeç', () => setConfirm(null), action.isPending)}
        </View> : null}
      </>}
      {error ? <Text accessibilityRole="alert" style={{ ...text, color: P.danger }}>{error}</Text> : null}
    </KeyboardAwareScrollViewCompat>
  </Modal>;
}

export function AdminChatRoomWorkspaces({ owner, live, canManage }: { owner: string; live: boolean; canManage: boolean }) {
  const P = useTheme().magazine;
  const [roomId, setRoomId] = useState<string | null>(null);
  const params = { includeAll: true };
  const list = useGetAdminCommunityChatRooms(params, { query: {
    queryKey: scoped(getGetAdminCommunityChatRoomsQueryKey(params), owner), staleTime: 0,
    refetchInterval: canManage && live ? 10000 : false, enabled: canManage,
  }, request: actorRequest(owner) });
  return <View style={{ padding: 18, gap: 12 }}>
    <Text accessibilityRole="header" style={{ color: P.text, fontFamily: F.serifBold, fontSize: 23 }}>Sohbet odaları ve yetkiler</Text>
    {!canManage ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body }}>Tüm oda yönetimi yalnızca en üst yöneticiye açıktır.</Text> : null}
    {canManage ? <Text style={{ color: P.muted, fontFamily: F.body }}>Odaları açıp kapatabilir, yeniden adlandırabilir ve arşivleyebilirsin. Arşivler silinmez.</Text> : null}
    {list.isLoading ? <ActivityIndicator color={P.text} /> : null}
    {list.error ? <Text accessibilityRole="alert" style={{ color: P.danger, fontFamily: F.body }}>{errorText(list.error)}</Text> : null}
    {list.data?.map(room => <Pressable key={room.id} accessibilityRole="button" testID={`admin-chat-room-${room.id}`}
      onPress={() => setRoomId(room.id)} style={{ padding: 16, borderWidth: 1, borderRadius: 14, borderColor: P.border }}>
      <Text style={{ color: P.text, fontFamily: F.semi }}>{room.title}</Text>
      <Text style={{ color: P.muted, fontFamily: F.body }}>{room.archivedAt ? 'Kalıcı arşiv' : room.closedAt ? 'Geçici kapalı' : 'Açık'} · {room.operatorNickname ?? 'Sistem odası'}</Text>
      <Text style={{ color: P.text, fontFamily: F.body }}>Odayı ve ban geçmişini yönet ›</Text>
    </Pressable>)}
    <AdminChatWordModeration owner={owner} live={live} canManage={canManage} />
    {roomId ? <ChatRoomWorkspace owner={owner} roomId={roomId} muted={false} onClose={() => { setRoomId(null); void list.refetch(); }}
      onAppearance={() => { const selected = roomId; setRoomId(null); router.push({ pathname: '/community-chat', params: { roomId: selected, settings: '1' } }); }} /> : null}
  </View>;
}

function RoomConversation({ owner, roomId, peerId, muted, name, onBack }: {
  owner: string; roomId: string; peerId: string; muted: boolean; name: string; onBack: () => void;
}) {
  const P = useTheme().magazine, cache = useQueryClient(), [body, setBody] = useState(''), [error, setError] = useState('');
  const [replyTarget, setReplyTarget] = useState<ChatRoomPrivateMessage | null>(null);
  const [pending, setPending] = useState<{ body: string; clientId: string; replyToId: string | null; replyPreview?: { senderNickname: string; body: string } } | null>(null);
  const [older, setOlder] = useState<ChatRoomPrivateMessage[]>([]), [olderNext, setOlderNext] = useState<string | null | undefined>();
  const [loading, setLoading] = useState(false);
  const params = { peerId };
  const query = useGetChatRoomPrivateMessages(roomId, params, { query: {
    queryKey: scoped(getGetChatRoomPrivateMessagesQueryKey(roomId, params), owner), refetchInterval: 10000, staleTime: 0,
  }, request: actorRequest(owner) });
  const send = useSendChatRoomPrivateMessage({ request: actorRequest(owner) });
  const rows = useMemo(() => Array.from(new Map([...older, ...(query.data?.items ?? [])].map(m => [m.id, m])).values())
    .sort((a,b) => BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0), [older, query.data]);
  const text = { color: P.text, fontFamily: F.body, fontSize: 15 } as const;
  const submit = async () => {
    const message = pending ?? {
      body: body.trim(),
      clientId: randomUUID(),
      replyToId: replyTarget?.id ?? null,
      ...(replyTarget ? { replyPreview: { senderNickname: replyTarget.senderId === owner ? 'Sen' : name, body: replyTarget.body } } : {}),
    };
    if (!message.body || muted) return;
    setError(''); setPending(message);
    try {
      await send.mutateAsync({ roomId, data: { body: message.body, clientId: message.clientId, peerId, replyToId: message.replyToId } });
      setReplyTarget(current => current?.id === message.replyToId ? null : current);
      setBody(''); setPending(null);
      await query.refetch();
      await cache.invalidateQueries({ queryKey: getGetChatRoomWorkspaceQueryKey(roomId) });
    } catch (e) { setError(errorText(e)); }
  };
  const more = async () => {
    const before = olderNext === undefined ? query.data?.nextBefore : olderNext;
    if (!before || loading) return;
    setLoading(true); setError('');
    try {
      const page = await getChatRoomPrivateMessages(roomId, { peerId, before }, actorRequest(owner));
      setOlder(items => [...page.items, ...items]); setOlderNext(page.nextBefore);
    } catch (e) { setError(errorText(e)); } finally { setLoading(false); }
  };
  return <View style={{ gap: 12, marginTop: 18 }}>
    <Pressable onPress={onBack} accessibilityRole="button" style={{ paddingVertical: 12 }}><Text style={text}>‹ Katılımcılar ve konuşmalar</Text></Pressable>
    <Text accessibilityRole="header" style={{ ...text, fontFamily: F.semi }}>{name} · Odaya özel konuşma</Text>
    {muted ? <Text style={{ ...text, color: P.danger }}>Bu odada susturulduğun için özel mesaj gönderemezsin. Geçmişi okuyabilirsin.</Text> : null}
    {(olderNext === undefined ? query.data?.nextBefore : olderNext) ? <Pressable accessibilityRole="button" disabled={loading} onPress={() => void more()} style={{ padding: 12 }}><Text style={text}>{loading ? 'Yükleniyor…' : 'Önceki mesajları yükle'}</Text></Pressable> : null}
    {query.isLoading ? <ActivityIndicator color={P.text} /> : null}
    {rows.map(m => <View key={m.id} testID={`room-private-${m.id}`} style={{ alignSelf: m.senderId === owner ? 'flex-end' : 'flex-start',
      maxWidth: '90%', borderWidth: 1, borderColor: P.border, backgroundColor: P.card, padding: 12, borderRadius: 14 }}>
      {m.reply && <View testID={`quote-room-private-${m.id}`} style={{ borderLeftWidth: 3, borderLeftColor: P.text, paddingLeft: 8, marginBottom: 6 }}>
        <Text numberOfLines={1} style={{ ...text, fontFamily: F.semi, fontSize: 12 }}>{m.reply.senderNickname} kişisine yanıt</Text>
        <Text numberOfLines={2} style={{ ...text, fontSize: 12, color: P.muted }}>{m.reply.body}</Text>
      </View>}
      <ReplySwipe testID={`gesture-reply-room-private-${m.id}`} disabled={muted} onReply={() => setReplyTarget(m)}><Text selectable style={text}>{m.body}</Text></ReplySwipe>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Bu oda özel mesajına yanıt ver" testID={`button-reply-room-private-${m.id}`}
          disabled={muted} onPress={() => setReplyTarget(m)} style={{ paddingVertical: 4, opacity: muted ? .45 : 1 }}>
          <Feather name="corner-up-left" size={14} color={P.muted} />
        </Pressable>
        <Text style={{ ...text, fontSize: 11, color: P.muted }}>{new Date(m.createdAt).toLocaleString('tr-TR')}</Text>
      </View>
    </View>)}
    {pending?.replyPreview ? <View testID="status-room-private-reply-pending" style={{ borderLeftWidth: 3, borderLeftColor: P.text, paddingLeft: 8 }}>
      <Text style={{ ...text, fontFamily: F.semi, fontSize: 12 }}>{pending.replyPreview.senderNickname} kişisine yanıt</Text>
      <Text numberOfLines={1} style={{ ...text, fontSize: 12, color: P.muted }}>{pending.replyPreview.body}</Text>
    </View> : replyTarget ? <View testID="status-room-private-reply-preview" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftWidth: 3, borderLeftColor: P.text, paddingLeft: 8 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ ...text, fontFamily: F.semi, fontSize: 12 }}>{replyTarget.senderId === owner ? 'Sen' : name} kişisine yanıt</Text>
        <Text numberOfLines={1} style={{ ...text, fontSize: 12, color: P.muted }}>{replyTarget.body}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Yanıtı iptal et" testID="button-cancel-room-private-reply" onPress={() => setReplyTarget(null)}>
        <Feather name="x" size={16} color={P.muted} />
      </Pressable>
    </View> : null}
    <TextInput testID="room-private-input" accessibilityLabel="Odaya özel mesaj" multiline value={body}
      editable={!muted && !send.isPending && !pending} onChangeText={setBody} maxLength={4000} placeholder="Bu odada özel mesaj yaz…" placeholderTextColor={P.muted}
      style={{ ...text, borderWidth: 1, borderColor: P.border, padding: 12, borderRadius: 12, minHeight: 64 }} />
    <Pressable accessibilityRole="button" accessibilityLabel={pending ? 'Aynı özel mesajı tekrar gönder' : 'Özel mesajı gönder'}
      disabled={muted || send.isPending || (!body.trim() && !pending)} onPress={() => void submit()} style={{ padding: 14, borderWidth: 1, borderColor: P.border, borderRadius: 12 }}>
      <Text style={text}>{send.isPending ? 'Gönderiliyor…' : pending ? 'Aynı mesajı tekrar gönder' : 'Gönder'}</Text>
    </Pressable>
    {pending && !send.isPending ? <Pressable onPress={() => { setPending(null); setError(''); }} style={{ padding: 12 }}><Text style={text}>Yeniden denemeyi bırak, taslağı düzenle</Text></Pressable> : null}
    {error || query.error ? <Text accessibilityRole="alert" style={{ ...text, color: P.danger }}>{error || errorText(query.error)}</Text> : null}
  </View>;
}

import React, { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminTasksQueryKey, getSearchAdminTaskAssigneesQueryKey,
  useCreateAdminTask, useGetAdminTasks, useSearchAdminTaskAssignees, useUpdateAdminTask,
  type AdminRole, type AdminTask, type AdminTaskStatus,
} from '@workspace/api-client-react';
import { useTheme, makeStyles } from '@/hooks/useTheme';
import { F, tap } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { actorRequest, scoped } from './hooks';
import { FoilButton, Notice, Skeleton, StateCard, useKitStyles } from './kit';

const PAGE = 25;
const ROLE: Record<AdminRole, string> = {
  user: 'Okur', vip: 'VIP', master: 'Master', operator: 'Operatör',
  admin: 'Yönetici', management: 'Yönetim', superadmin: 'Süper yönetici',
};
const STATUS: Record<AdminTaskStatus, string> = { pending: 'Bekliyor', in_progress: 'Sürüyor', completed: 'Tamamlandı' };
const NEXT: Record<AdminTaskStatus, AdminTaskStatus> = { pending: 'in_progress', in_progress: 'completed', completed: 'pending' };

export function AdminTaskWorkspace({ userId, live, role }: { userId: string; live: boolean; role: AdminRole }) {
  const { magazine: P } = useTheme();
  const st = useStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const [offsets, setOffsets] = useState<number[]>([0]);
  const offset = offsets[offsets.length - 1];
  const params = { offset };
  const listKey = scoped(getGetAdminTasksQueryKey(params), userId);
  const list = useGetAdminTasks(params, { request: actorRequest(userId), query: { enabled: !!userId, queryKey: listKey, staleTime: 15_000, refetchInterval: live ? 30_000 : false } });
  const create = useCreateAdminTask({ request: actorRequest(userId) });
  const update = useUpdateAdminTask({ request: actorRequest(userId) });
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [search, setSearch] = useState('');
  const [assignee, setAssignee] = useState<{ id: string; nickname: string; role: AdminRole } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const actionLock = useRef(false);
  const q = search.trim();
  const assigneeParams = { q, offset: 0 };
  const assignees = useSearchAdminTaskAssignees(assigneeParams, { request: actorRequest(userId), query: { enabled: !!userId && q.length >= 2, queryKey: scoped(getSearchAdminTaskAssigneesQueryKey(assigneeParams), userId), staleTime: 15_000 } });

  const refresh = async () => qc.invalidateQueries({ queryKey: getGetAdminTasksQueryKey() });
  const makeTask = async () => {
    if (!assignee || title.trim().length < 3 || busy || actionLock.current) return;
    actionLock.current = true;
    setBusy('create'); setError('');
    try {
      await create.mutateAsync({ data: { title: title.trim(), description: description.trim(), assignedTo: assignee.id } });
      setTitle(''); setDescription(''); setSearch(''); setAssignee(null);
      await refresh();
    } catch (e) { setError(apiError(e, 'Görev oluşturulamadı.')); }
    finally { actionLock.current = false; setBusy(null); }
  };
  const changeStatus = async (task: AdminTask) => {
    if (busy || actionLock.current) return;
    actionLock.current = true;
    setBusy(task.id); setError('');
    try { await update.mutateAsync({ taskId: task.id, data: { status: NEXT[task.status] } }); await refresh(); }
    catch (e) { setError(apiError(e, 'Görev durumu güncellenemedi.')); }
    finally { actionLock.current = false; setBusy(null); }
  };
  const statusTone = (status: AdminTaskStatus) => status === 'completed' ? P.gold : status === 'in_progress' ? P.text : P.muted;

  return <View style={{ gap: 12 }}>
    <View style={[k.card, st.createCard]}>
      <Text accessibilityRole="header" style={st.heading}>Yeni görev</Text>
      <Text style={st.meta}>{role === 'operator' ? 'Görev oluşturabilir ve operatör ya da yöneticiye atayabilirsin.' : 'Görevleri operatörlere veya yöneticilere ata.'}</Text>
      <TextInput testID="admin-task-title" accessibilityLabel="Görev başlığı" value={title} onChangeText={setTitle} maxLength={120} placeholder="Görev başlığı" placeholderTextColor={P.muted} style={st.input} />
      <TextInput testID="admin-task-description" accessibilityLabel="Görev açıklaması" value={description} onChangeText={setDescription} maxLength={2000} multiline placeholder="Açıklama (isteğe bağlı)" placeholderTextColor={P.muted} style={[st.input, { minHeight: 72, textAlignVertical: 'top' }]} />
      <TextInput testID="admin-task-assignee-search" accessibilityLabel="Görev alıcısı ara" value={search} onChangeText={value => { setSearch(value); setAssignee(null); }} autoCapitalize="none" placeholder="Operatör veya yönetici ara" placeholderTextColor={P.muted} style={st.input} />
      {assignees.isLoading ? <ActivityIndicator color={P.gold} /> : assignees.isError ? <Notice tone="error" text={apiError(assignees.error, 'Kişiler yüklenemedi.')} testID="admin-task-assignees-error" /> :
        assignee ? <Pressable testID="admin-task-assignee-selected" accessibilityRole="button" onPress={() => setAssignee(null)} style={st.selected}><Feather name="user-check" size={16} color={P.gold} /><Text style={st.body}>{assignee.nickname} · {ROLE[assignee.role]} · Değiştir</Text></Pressable> :
          q.length >= 2 ? (assignees.data?.items.filter(person => person.role !== 'user').length ?? 0) > 0 ? assignees.data?.items.filter(person => person.role !== 'user').map(person => <Pressable key={person.id} testID={`admin-task-assignee-${person.id}`} accessibilityRole="button" onPress={() => setAssignee(person)} style={st.person}><Text style={st.personName}>{person.nickname}</Text><Text style={st.meta}>{ROLE[person.role]}</Text></Pressable>) : <Text style={st.meta}>Eşleşen görevli yok.</Text> : null}
      <FoilButton testID="admin-task-create" icon="plus" label={busy === 'create' ? 'Oluşturuluyor…' : 'Görev ata'} busy={busy === 'create'} disabled={!assignee || title.trim().length < 3 || !!busy} onPress={() => void makeTask()} />
    </View>
    {error ? <Notice tone="error" text={error} testID="admin-task-error" /> : null}
    {list.isLoading && !list.data ? <View style={{ paddingHorizontal: 18, gap: 8 }}><Skeleton w="100%" h={86} /><Skeleton w="100%" h={86} /></View> :
      list.isError && !list.data ? <StateCard icon="wifi-off" title="Görevler yüklenemedi" text={apiError(list.error, 'Bağlantıyı kontrol edip tekrar dene.')} action={{ label: 'Tekrar dene', testID: 'admin-tasks-retry', onPress: () => void list.refetch() }} /> :
      !list.data?.items.length ? <StateCard icon="check-square" title="Görev yok" text="Atanan işler burada görünür." testID="admin-tasks-empty" /> :
      <View style={k.card}>
        {list.data.items.map(task => <View key={task.id} testID={`admin-task-${task.id}`} style={st.task}>
          <View style={st.taskHeader}><Text style={st.taskTitle}>{task.title}</Text><Text style={[st.status, { color: statusTone(task.status) }]}>{STATUS[task.status]}</Text></View>
          {task.description ? <Text style={st.body}>{task.description}</Text> : null}
          <Text style={st.meta}>Atanan: {task.assignedNickname} · Oluşturan: {task.creatorNickname}</Text>
          <Text style={st.meta}>Güncellendi: {new Date(task.updatedAt).toLocaleString('tr-TR')}</Text>
          <Pressable testID={`admin-task-status-${task.id}`} accessibilityRole="button" disabled={busy === task.id} onPress={() => void changeStatus(task)} style={[st.statusButton, { borderColor: P.border, opacity: busy === task.id ? 0.5 : 1 }]}>
            {busy === task.id ? <ActivityIndicator size="small" color={P.gold} /> : <Feather name={task.status === 'completed' ? 'rotate-ccw' : 'arrow-right'} size={15} color={P.gold} />}
            <Text style={st.statusAction}>{task.status === 'completed' ? 'Yeniden aç' : `Durumu: ${STATUS[NEXT[task.status]]}`}</Text>
          </Pressable>
        </View>)}
      </View>}
    {list.data && list.data.total > PAGE ? <View style={st.pager}>
      <Pressable testID="admin-tasks-prev" accessibilityRole="button" disabled={offsets.length <= 1 || list.isFetching} onPress={() => setOffsets(current => current.slice(0, -1))} style={[st.more, { opacity: offsets.length <= 1 ? 0.4 : 1 }]}><Feather name="chevron-left" size={16} color={P.gold} /><Text style={st.statusAction}>Önceki</Text></Pressable>
      <Text style={st.meta}>{offset + 1}–{Math.min(offset + PAGE, list.data.total)} / {list.data.total}</Text>
      <Pressable testID="admin-tasks-next" accessibilityRole="button" disabled={list.data.nextOffset == null || list.isFetching} onPress={() => list.data?.nextOffset != null && setOffsets(current => [...current, list.data!.nextOffset!])} style={[st.more, { opacity: list.data.nextOffset == null ? 0.4 : 1 }]}><Text style={st.statusAction}>Sonraki</Text><Feather name="chevron-right" size={16} color={P.gold} /></Pressable>
    </View> : null}
  </View>;
}

const useStyles = makeStyles(t => {
  const { magazine: P } = t;
  return StyleSheet.create({
    createCard: { padding: 14, gap: 10 },
    heading: { fontFamily: F.serifBold, fontSize: 18, color: P.text },
    input: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input, color: P.text, fontFamily: F.body, fontSize: 14 },
    selected: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 38 },
    person: { minHeight: 42, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderColor: P.border, borderRadius: 10 },
    personName: { fontFamily: F.semi, fontSize: 13, color: P.text },
    meta: { fontFamily: F.body, fontSize: 11, lineHeight: 16, color: P.muted },
    body: { fontFamily: F.body, fontSize: 13, lineHeight: 18, color: P.text },
    task: { gap: 6, padding: 13, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border },
    taskHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    taskTitle: { flex: 1, fontFamily: F.semi, fontSize: 14, lineHeight: 19, color: P.text },
    status: { fontFamily: F.semi, fontSize: 11 },
    statusButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 40, borderWidth: 1, borderRadius: 12, marginTop: 3 },
    statusAction: { fontFamily: F.semi, fontSize: 12, color: P.gold },
    more: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
    pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18 },
  });
});

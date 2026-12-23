import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Feather } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import type { WriterEntity } from '@workspace/api-client-react';
import { F, tap } from '@/components/ui';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { Confirm } from '@/components/writer/parts';
import { useWriterPalette, writerPalette } from '@/components/writer/parts';
import type { WriterBookApi } from '@/components/writer/useWriterBook';
import { readableForeground } from '@/lib/community-chat-contrast';

type EntityKind = 'characters' | 'locations';
type Draft = { id: string | null; name: string; role: string; desc: string };
const EMPTY: Draft = { id: null, name: '', role: '', desc: '' };

export function BookEntities({ api }: { api: WriterBookApi }) {
  const W = useWriterPalette();
  const s = useEntityStyles();
  const theme = useTheme();
  const [kind, setKind] = useState<EntityKind>('characters');
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const items = useMemo(() => api.rec!.doc[kind] ?? [], [api.rec, kind]);
  const title = kind === 'characters' ? 'Karakterler' : 'Mekânlar';
  const hasName = !!draft.name.trim();
  const saveBackground = hasName ? theme.light.primary : theme.light.secondary;
  const saveForeground = readableForeground(
    hasName ? theme.light.primaryForeground : theme.light.secondaryForeground,
    saveBackground,
    theme.light.foreground,
  );

  const save = () => {
    const name = draft.name.trim();
    if (!name) return;
    const entity: WriterEntity = {
      id: draft.id ?? randomUUID(),
      name,
      role: draft.role.trim(),
      desc: draft.desc.trim(),
    };
    api.edit((doc) => {
      const current = doc[kind] ?? [];
      return { ...doc, [kind]: draft.id
        ? current.map((item) => item.id === draft.id ? entity : item)
        : [...current, entity] };
    });
    setDraft(EMPTY);
  };

  const remove = () => {
    if (!deleteId) return;
    api.edit((doc) => ({ ...doc, [kind]: (doc[kind] ?? []).filter((item) => item.id !== deleteId) }));
    if (draft.id === deleteId) setDraft(EMPTY);
    setDeleteId(null);
  };

  return (
    <View style={s.card} testID="writer-book-entities">
      <Text style={s.heading} accessibilityRole="header">Hikâye rehberi</Text>
      <Text style={s.help}>Karakter ve mekân bilgileri kitap taslağınla birlikte kaydedilir.</Text>
      <View style={s.tabs}>
        {(['characters', 'locations'] as const).map((value) => (
          <Pressable key={value} testID={`writer-entity-tab-${value}`} accessibilityRole="button"
            accessibilityState={{ selected: kind === value }} onPress={() => { tap(); setKind(value); setDraft(EMPTY); }}
            style={[s.tab, kind === value && s.tabSelected]}>
            <Text style={[s.tabText, kind === value && s.tabTextSelected]}>{value === 'characters' ? 'Karakterler' : 'Mekânlar'}</Text>
            <Text style={[s.count, kind === value && s.tabTextSelected]}>{(api.rec!.doc[value] ?? []).length}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={s.label}>{draft.id ? `${title.slice(0, -1)} düzenle` : `Yeni ${kind === 'characters' ? 'karakter' : 'mekân'}`}</Text>
      <TextInput testID="writer-entity-name" value={draft.name} maxLength={60}
        onChangeText={(name) => setDraft((old) => ({ ...old, name }))} placeholder={kind === 'characters' ? 'Karakter adı' : 'Mekân adı'}
        placeholderTextColor={W.muted} accessibilityLabel={kind === 'characters' ? 'Karakter adı' : 'Mekân adı'} style={s.input} />
      <TextInput testID="writer-entity-role" value={draft.role} maxLength={60}
        onChangeText={(role) => setDraft((old) => ({ ...old, role }))} placeholder={kind === 'characters' ? 'Rol / tür' : 'Mekân türü'}
        placeholderTextColor={W.muted} accessibilityLabel="Rol veya tür" style={s.input} />
      <TextInput testID="writer-entity-description" value={draft.desc} maxLength={500} multiline textAlignVertical="top"
        onChangeText={(desc) => setDraft((old) => ({ ...old, desc }))} placeholder="Kısa tanıtım"
        placeholderTextColor={W.muted} accessibilityLabel="Açıklama" style={[s.input, s.description]} />
      <View style={s.actionRow}>
        {draft.id ? <Pressable testID="writer-entity-cancel" onPress={() => setDraft(EMPTY)} style={s.secondaryButton}>
          <Text style={s.secondaryText}>Vazgeç</Text>
        </Pressable> : null}
        <Pressable testID="writer-entity-save" accessibilityRole="button" accessibilityState={{ disabled: !hasName }}
          disabled={!hasName} onPress={save}
          style={[s.saveButton, { backgroundColor: saveBackground, borderColor: theme.light.border }]}>
          <Feather name="check" size={15} color={saveForeground} /><Text style={[s.saveText, { color: saveForeground }]}>{draft.id ? 'Değişikliği kaydet' : 'Ekle'}</Text>
        </Pressable>
      </View>
      <View style={s.list} testID={`writer-entity-list-${kind}`}>
        {items.length ? items.map((item) => (
          <View key={item.id} style={s.item} testID={`writer-entity-${item.id}`}>
            <View style={s.itemCopy}>
              <Text style={s.itemName}>{item.name}</Text>
              {item.role ? <Text style={s.itemMeta}>{item.role}</Text> : null}
              {item.desc ? <Text style={s.itemDesc}>{item.desc}</Text> : null}
            </View>
            <Pressable testID={`writer-entity-edit-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.name} düzenle`}
              onPress={() => setDraft({ id: item.id, name: item.name, role: item.role, desc: item.desc })} style={s.iconButton}>
              <Feather name="edit-2" size={15} color={W.ink} />
            </Pressable>
            <Pressable testID={`writer-entity-delete-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.name} sil`}
              onPress={() => setDeleteId(item.id)} style={s.iconButton}>
              <Feather name="trash-2" size={15} color={W.danger} />
            </Pressable>
          </View>
        )) : <Text style={s.empty}>Henüz {kind === 'characters' ? 'karakter' : 'mekân'} eklenmedi.</Text>}
      </View>
      <Confirm visible={!!deleteId} title="Kayıt silinsin mi?" confirm="Sil" danger onCancel={() => setDeleteId(null)} onConfirm={remove}
        text="Bu karakter veya mekân kitap taslağından kaldırılır." />
    </View>
  );
}

const useEntityStyles = makeStyles((t) => {
  const W = writerPalette(t);
  return StyleSheet.create({
    card: { marginHorizontal: 16, marginTop: 14, padding: 16, borderRadius: 20, borderWidth: 1, borderColor: W.line, backgroundColor: W.paper, gap: 9 },
    heading: { fontFamily: F.serifBold, fontSize: 19, color: W.ink },
    help: { fontFamily: F.body, fontSize: 12, lineHeight: 18, color: W.muted },
    tabs: { flexDirection: 'row', gap: 8, marginVertical: 4 },
    tab: { flex: 1, minHeight: 42, borderRadius: 12, borderWidth: 1, borderColor: W.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 7 },
    tabSelected: { borderColor: W.gold, backgroundColor: W.cream },
    tabText: { fontFamily: F.semi, fontSize: 12, color: W.muted },
    tabTextSelected: { color: W.ink },
    count: { fontFamily: F.semi, fontSize: 11, color: W.muted },
    label: { fontFamily: F.semi, fontSize: 12, color: W.ink, marginTop: 2 },
    input: { minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderColor: W.line, borderRadius: 12, backgroundColor: W.cream, color: W.ink, fontFamily: F.body, fontSize: 14 },
    description: { minHeight: 76, paddingTop: 11 },
    actionRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    saveButton: { minHeight: 42, paddingHorizontal: 15, borderRadius: 21, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
    saveText: { fontFamily: F.semi, fontSize: 13 },
    secondaryButton: { minHeight: 42, paddingHorizontal: 13, borderRadius: 21, borderWidth: 1, borderColor: W.line, alignItems: 'center', justifyContent: 'center' },
    secondaryText: { fontFamily: F.med, fontSize: 13, color: W.ink },
    list: { gap: 8, marginTop: 4 },
    item: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 10, borderRadius: 12, backgroundColor: W.cream },
    itemCopy: { flex: 1, gap: 3 },
    itemName: { fontFamily: F.semi, fontSize: 14, color: W.ink },
    itemMeta: { fontFamily: F.med, fontSize: 11, color: W.gold },
    itemDesc: { fontFamily: F.body, fontSize: 12, lineHeight: 17, color: W.muted },
    iconButton: { width: 38, height: 40, alignItems: 'center', justifyContent: 'center' },
    empty: { paddingVertical: 10, fontFamily: F.body, fontSize: 12, color: W.muted, textAlign: 'center' },
  });
});

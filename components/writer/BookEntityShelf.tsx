import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import type { WriterEntity } from '@workspace/api-client-react';
import { F } from '@/components/ui';
import { makeStyles } from '@/hooks/useTheme';
import { useWriterPalette, writerPalette } from '@/components/writer/parts';

export function BookEntityShelf({ characters = [], locations = [], night = false }: {
  characters?: WriterEntity[];
  locations?: WriterEntity[];
  night?: boolean;
}) {
  const W = useWriterPalette();
  const st = useShelfStyles();
  const [kind, setKind] = useState<'characters' | 'locations'>('characters');
  const items = kind === 'characters' ? characters : locations;
  if (!characters.length && !locations.length) return null;
  return (
    <View style={[st.wrap, night && { backgroundColor: '#171613', borderColor: '#49443a' }]} testID="book-entity-shelf">
      <Text style={[st.title, night && { color: '#eee8dc' }]} accessibilityRole="header">Hikâye rehberi</Text>
      <View style={st.tabs}>
        {(['characters', 'locations'] as const).map((value) => (
          <Pressable key={value} testID={`book-entity-tab-${value}`} accessibilityRole="button"
            accessibilityState={{ selected: kind === value }} onPress={() => setKind(value)}
            style={[st.tab, kind === value && { borderColor: W.gold, backgroundColor: W.cream }, night && { borderColor: '#49443a' }, night && kind === value && { backgroundColor: '#29251e' }]}>
            <Text style={[st.tabText, kind === value && { color: W.ink }, night && { color: '#bdb3a3' }, night && kind === value && { color: '#eee8dc' }]}>{value === 'characters' ? 'Karakterler' : 'Mekânlar'}</Text>
            <Text style={st.count}>{(value === 'characters' ? characters : locations).length}</Text>
          </Pressable>
        ))}
      </View>
      <View style={{ gap: 8 }}>
        {items.length ? items.map((item) => (
          <View key={item.id} style={[st.item, night && { backgroundColor: '#23211d' }]} testID={`book-entity-${item.id}`}>
            <Text style={[st.name, night && { color: '#eee8dc' }]}>{item.name}</Text>
            {item.role ? <Text style={st.role}>{item.role}</Text> : null}
            {item.desc ? <Text style={[st.desc, night && { color: '#bdb3a3' }]}>{item.desc}</Text> : null}
          </View>
        )) : <Text style={st.empty}>Bu kitapta henüz {kind === 'characters' ? 'karakter' : 'mekân'} yok.</Text>}
      </View>
    </View>
  );
}

const useShelfStyles = makeStyles((t) => {
  const W = writerPalette(t);
  return StyleSheet.create({
    wrap: { marginTop: 14, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: W.line, backgroundColor: W.paper, gap: 10 },
    title: { fontFamily: F.serifBold, fontSize: 17, color: W.ink },
    tabs: { flexDirection: 'row', gap: 8 },
    tab: { flex: 1, minHeight: 40, borderRadius: 12, borderWidth: 1, borderColor: W.line, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 7 },
    tabText: { fontFamily: F.semi, fontSize: 12, color: W.muted },
    count: { fontFamily: F.med, fontSize: 11, color: W.muted },
    item: { padding: 11, borderRadius: 12, backgroundColor: W.cream, gap: 4 },
    name: { fontFamily: F.semi, fontSize: 14, color: W.ink },
    role: { fontFamily: F.med, fontSize: 11, color: W.gold },
    desc: { fontFamily: F.body, fontSize: 12, lineHeight: 18, color: W.muted },
    empty: { fontFamily: F.body, fontSize: 12, color: W.muted, textAlign: 'center', padding: 10 },
  });
});

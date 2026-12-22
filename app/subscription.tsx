import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { F, tap } from '@/components/ui';
import { MagazineHeader } from '@/components/MagazineUI';
import { useMagazine } from '@/context/MagazineContext';

export default function Subscription() {
  const { magazine: m } = useTheme();
  const mag = useMagazine();
  const st = useStStyles();
  return (
    <View style={st.screen}>
      <MagazineHeader title="Abonelik" backTo="/dergi" backLabel="Dergiye dön" />
      <ScrollView contentContainerStyle={st.content}>
        <View style={st.card}>
          <MaterialCommunityIcons name="crown" size={56} color={m.gold} style={{ alignSelf: 'center' }} />
          <Text style={st.title}>{mag.isSubscriber ? 'Dergi Yazarlığı' : 'Dergi Yazarı Aboneliği'}</Text>
          <View style={st.pill}><Text style={st.pillText}>{mag.isSubscriber ? 'Ücretsiz erişim açık' : 'Abonelik geçici olarak kapalı'}</Text></View>
          <Text style={st.body}>
            {mag.isSubscriber
              ? 'Dergi yazısı oluşturma ve yayımlama şu anda ücretsiz kullanılabilir. Abonelik ve satın alma işlemleri geçici olarak devre dışı.'
              : 'Ödeme sistemi geçici olarak kapalı. Abonelik başlatılamaz; dergi yazarlığı tekrar açıldığında bu sayfadan bilgi alabilirsin.'}
          </Text>
          <Pressable
            testID="subscription-back" accessibilityRole="button" accessibilityLabel="Dergiye dön"
            onPress={() => { tap(); router.navigate('/dergi'); }}
            style={({ pressed }) => [st.backBtn, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={st.backText}>Dergiye dön</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: m } = t;
  return StyleSheet.create({
  screen: { flex: 1, backgroundColor: m.background },
  content: { padding: 16 },
  card: { backgroundColor: m.card, borderRadius: 18, borderWidth: 1, borderColor: m.border, padding: 22, gap: 14 },
  title: { fontSize: 22, fontFamily: F.semi, fontWeight: '700', color: m.text, textAlign: 'center' },
  pill: { alignSelf: 'center', backgroundColor: m.input, borderWidth: 1, borderColor: m.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  pillText: { fontSize: 12, fontFamily: F.med, color: m.text },
  body: { fontSize: 15, lineHeight: 22, fontFamily: F.body, color: m.text },
  disabledBtn: { height: 48, borderRadius: 8, backgroundColor: m.gold, opacity: 0.45, alignItems: 'center', justifyContent: 'center' },
  disabledText: { fontSize: 16, fontFamily: F.semi, color: m.text },
  backBtn: { height: 48, borderRadius: 8, borderWidth: 1, borderColor: m.border, alignItems: 'center', justifyContent: 'center' },
  backText: { fontSize: 16, fontFamily: F.semi, color: m.text },
  });
});

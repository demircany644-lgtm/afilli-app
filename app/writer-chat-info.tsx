import React, { useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';
import { FoilButton, MarbleBackground, Notice, TopBar } from '@/components/profile/kit';
import {
  MINNIT_COOKIE_INFO_URL, MINNIT_PRIVACY_URL,
  WRITER_CHAT_PRIVACY_SECTIONS, WRITER_CHAT_PRIVACY_SUMMARY,
} from '@/lib/writer-chat-privacy';

export default function WriterChatInfo() {
  const { magazine: P } = useTheme();
  const st = useStyles();
  const [error, setError] = useState<string | null>(null);
  const open = async (url: string) => {
    setError(null);
    try { await Linking.openURL(url); }
    catch { setError('Bağlantı açılamadı. İnternetini kontrol edip yeniden dene.'); }
  };
  return (
    <View testID="writer-chat-info" style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <TopBar back title="Sohbet gizliliği" />
      <ScrollView contentContainerStyle={st.content}>
        <Text style={st.intro}>{WRITER_CHAT_PRIVACY_SUMMARY}</Text>
        {WRITER_CHAT_PRIVACY_SECTIONS.map(section => (
          <View key={section.title} style={st.card}>
            <Text accessibilityRole="header" style={st.title}>{section.title}</Text>
            <Text style={st.text}>{section.text}</Text>
          </View>
        ))}
        {error ? <Notice tone="error" text={error} testID="writer-chat-policy-error" /> : null}
        <FoilButton label="Minnit gizlilik politikası" icon="external-link" testID="writer-chat-policy"
          onPress={() => void open(MINNIT_PRIVACY_URL)} style={st.link} />
        <FoilButton label="Minnit çerez ve oturum bilgisi" variant="outline" icon="external-link" testID="writer-chat-cookies"
          onPress={() => void open(MINNIT_COOKIE_INFO_URL)} style={st.link} />
        <Text selectable style={st.source}>{MINNIT_PRIVACY_URL}</Text>
        <Text style={st.source}>Resmî kaynakların kontrol tarihi: 28 Kasım 2026. Bu açıklama Minnit’in kendi politikasının yerine geçmez.</Text>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles(t => StyleSheet.create({
  content: { padding: 16, paddingBottom: 40, gap: 12 },
  intro: { fontFamily: F.body, fontSize: 15, lineHeight: 23, color: t.magazine.text },
  card: { padding: 16, gap: 8, borderRadius: 18, borderWidth: 1, borderColor: t.magazine.border, backgroundColor: t.magazine.card },
  title: { fontFamily: F.semi, fontSize: 16, color: t.magazine.text },
  text: { fontFamily: F.body, fontSize: 14, lineHeight: 22, color: t.magazine.muted },
  link: { flex: 0 },
  source: { fontFamily: F.body, fontSize: 12, lineHeight: 18, color: t.magazine.muted },
}));

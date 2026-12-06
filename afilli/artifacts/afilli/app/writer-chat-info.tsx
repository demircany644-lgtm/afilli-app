import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';
import { FoilButton, MarbleBackground, TopBar } from '@/components/profile/kit';
import { go } from '@/components/profile/hooks';
import {
  WRITER_CHAT_PRIVACY_SECTIONS, WRITER_CHAT_PRIVACY_SUMMARY,
} from '@/lib/writer-chat-privacy';

export default function WriterChatInfo() {
  const { magazine: P } = useTheme();
  const st = useStyles();
  return (
    <View testID="writer-chat-info" style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <TopBar back title="AFILLI sohbeti hakkında" />
      <ScrollView contentContainerStyle={st.content}>
        <Text style={st.intro}>{WRITER_CHAT_PRIVACY_SUMMARY}</Text>
        {WRITER_CHAT_PRIVACY_SECTIONS.map(section => (
          <View key={section.title} style={st.card}>
            <Text accessibilityRole="header" style={st.title}>{section.title}</Text>
            <Text style={st.text}>{section.text}</Text>
          </View>
        ))}
        <FoilButton label="AFILLI sohbetini aç" icon="message-circle" testID="writer-chat-open"
          onPress={() => go('/writer-chat')} style={st.link} />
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
}));

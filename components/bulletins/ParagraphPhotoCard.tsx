import React from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { F, tap } from '@/components/ui';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { WriterCover, useCoverUri } from '@/components/writer/parts';
import type { AuthoredBook } from '@workspace/api-client-react';

export function ParagraphPhotoCard({
  book,
  bookTitle,
  chapterTitle,
  paragraphText,
  deepLink,
  authorName,
  testID = 'paragraph-photo-card',
  interactive = true,
}: {
  book?: AuthoredBook | null;
  bookTitle: string;
  chapterTitle: string;
  paragraphText: string;
  deepLink: string;
  authorName?: string;
  testID?: string;
  interactive?: boolean;
}) {
  const { magazine: theme } = useTheme();
  const st = useStyles();
  const cover = useCoverUri(book?.coverUrl ?? book?.cover ?? null, null, 'published');
  const openParagraph = () => {
    tap();
    const joiner = deepLink.includes('?') ? '&' : '?';
    router.push(`${deepLink}${joiner}request=${Date.now()}` as never);
  };

  return (
    <LinearGradient
      colors={[theme.background, theme.text, '#8D4B42']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={st.card}
      testID={testID}
    >
      <View style={st.header}>
        {cover ? <WriterCover uri={cover} title={bookTitle} author={book?.author.nickname ?? ''} w={54} /> : (
          <View style={st.coverFallback}><Feather name="book-open" size={20} color={theme.gold} /></View>
        )}
        <View style={st.headerText}>
          <Text style={st.kicker}>KİTAPTAN PARAGRAF</Text>
          <Text style={st.bookTitle} numberOfLines={2}>{bookTitle}</Text>
          <Text style={st.chapterTitle} numberOfLines={2}>{chapterTitle}</Text>
        </View>
      </View>
      <View style={st.rule} />
      <Text style={st.quoteMark} accessibilityElementsHidden>“</Text>
      <Text style={st.quote} selectable>{paragraphText}</Text>
      <View style={st.footer}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={st.author} numberOfLines={1}>{authorName ? `Yazan: ${authorName}` : 'Afilli Bülten'}</Text>
          <Text style={st.footerHint}>Okumaya devam etmek için</Text>
        </View>
        <Pressable
          testID={`${testID}-read`}
          disabled={!interactive}
          accessibilityRole="button"
          accessibilityState={{ disabled: !interactive }}
          accessibilityLabel={`${bookTitle}, ${chapterTitle} bölümünde bu paragrafı oku`}
          onPress={interactive ? openParagraph : undefined}
          style={({ pressed }) => [st.readButton, { opacity: !interactive ? 0.7 : pressed ? 0.75 : 1 }]}
        >
          <Text style={st.readText}>Oku</Text>
          <Feather name="arrow-right" size={15} color={theme.text} />
        </Pressable>
      </View>
    </LinearGradient>
  );
}

const useStyles = makeStyles((t) => {
  const { magazine: b } = t;
  return StyleSheet.create({
    card: { marginTop: 12, overflow: 'hidden', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: b.gold },
    header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    coverFallback: { width: 54, height: 78, borderRadius: 6, borderWidth: 1, borderColor: b.gold, backgroundColor: b.card, alignItems: 'center', justifyContent: 'center' },
    headerText: { flex: 1, minWidth: 0, gap: 3 },
    kicker: { fontFamily: F.semi, fontSize: 9, letterSpacing: 1.5, color: b.gold },
    bookTitle: { fontFamily: F.serifBold, fontSize: 17, lineHeight: 22, color: b.white },
    chapterTitle: { fontFamily: F.med, fontSize: 12, color: '#F0DAB7' },
    rule: { height: StyleSheet.hairlineWidth, backgroundColor: b.gold, opacity: 0.7, marginVertical: 14 },
    quoteMark: { color: b.gold, fontFamily: F.serifBold, fontSize: 38, lineHeight: 38 },
    quote: { marginTop: -7, color: '#FFFAF1', fontFamily: F.serif, fontSize: 17, lineHeight: 26 },
    footer: { marginTop: 15, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#FFFFFF55', flexDirection: 'row', alignItems: 'center', gap: 10 },
    author: { fontFamily: F.semi, color: '#FFFAF1', fontSize: 12 },
    footerHint: { fontFamily: F.body, color: '#F0DAB7', fontSize: 10, marginTop: 2 },
    readButton: { minHeight: 40, borderRadius: 22, paddingHorizontal: 15, backgroundColor: '#FFF7E8', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
    readText: { color: b.text, fontFamily: F.semi, fontSize: 13 },
  });
});

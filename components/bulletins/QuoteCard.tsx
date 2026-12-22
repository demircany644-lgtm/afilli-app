import React, { useEffect, useRef, useState } from 'react';
import { Image as NativeImage, Platform, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { F, tap } from '@/components/ui';
import type { Bulletin } from '@workspace/api-client-react';
import { createQuoteCardArtwork, type QuoteCardArtwork } from '@workspace/reader-core';
import { mediaUrl } from '@/components/bulletins/common';
import { WriterCover, useCoverUri } from '@/components/writer/parts';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import Svg, { SvgXml } from 'react-native-svg';

type Book = NonNullable<Bulletin['book']>;
type QuoteCardData = NonNullable<Bulletin['quoteCard']>;

export function BulletinQuoteCard({
  book,
  quoteCard,
  testID = 'bulletin-quote-card',
  allowImageExport = true,
}: {
  book: Book;
  quoteCard: QuoteCardData;
  testID?: string;
  allowImageExport?: boolean;
}) {
  const { magazine: b } = useTheme();
  const st = useStyles();
  const cover = useCoverUri(book.coverUrl ?? book.cover, null, 'published');
  const captureRef = useRef<Svg | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareNotice, setShareNotice] = useState('');
  const [shareArtwork, setShareArtwork] = useState<QuoteCardArtwork | null>(null);
  const openChapter = () => {
    tap();
    if (Platform.OS === 'web') {
      router.push(`/oku/${encodeURIComponent(book.id)}/${encodeURIComponent(quoteCard.chapterId)}` as never);
    } else {
      router.push({
        pathname: '/authored-book/[id]',
        params: { id: book.id, quoteChapter: quoteCard.chapterId, quoteRequest: Date.now().toString() },
      } as never);
    }
  };

  const prepareShare = async () => {
    if (sharing) return;
    setSharing(true);
    setShareNotice('');
    try {
      let shareCover = cover;
      if (cover && /^https?:/.test(cover)) {
        const coverLoaded = await NativeImage.prefetch(cover).catch(() => false);
        if (!coverLoaded) {
          shareCover = null;
          setShareNotice('Kapak alınamadı; kart yedek kapakla paylaşılacak.');
        }
      }
      setShareArtwork(createQuoteCardArtwork({
        quote: quoteCard.quote,
        bookTitle: book.title,
        author: book.author.nickname,
        chapterTitle: quoteCard.chapterTitle,
        coverUrl: shareCover,
      }));
    } catch {
      setSharing(false);
      setShareNotice('Alıntı görseli hazırlanamadı. Lütfen tekrar dene.');
    }
  };

  useEffect(() => {
    if (!shareArtwork) return;
    let active = true;
    let settled = false;
    const timeout = setTimeout(() => {
      if (!active || settled) return;
      settled = true;
      setShareNotice('Alıntı görselinin oluşturulması zaman aşımına uğradı. Lütfen tekrar dene.');
      setShareArtwork(null);
      setSharing(false);
    }, 20_000);
    const frame = requestAnimationFrame(() => {
      const svg = captureRef.current;
      if (!svg) {
        settled = true;
        clearTimeout(timeout);
        setShareNotice('Alıntı görseli oluşturulamadı. Lütfen tekrar dene.');
        setShareArtwork(null);
        setSharing(false);
        return;
      }
      try {
        svg.toDataURL((base64) => {
          if (!active || settled) return;
          settled = true;
          clearTimeout(timeout);
          void (async () => {
            let imageFile: File | null = null;
            try {
              if (!base64) throw new Error('Alıntı görseli oluşturulamadı.');
              if (Platform.OS === 'web') {
                const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
                const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
                const link = document.createElement('a');
                link.href = url;
                link.download = 'afilli-alinti-karti.png';
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                setShareNotice('Alıntı kartı PNG olarak indirildi.');
              } else {
                if (!await Sharing.isAvailableAsync()) throw new Error('Bu cihazda paylaşım kullanılamıyor.');
                imageFile = new File(Paths.cache, `afilli-alinti-${Date.now()}.png`);
                await imageFile.write(base64, { encoding: 'base64' });
                await Sharing.shareAsync(imageFile.uri, {
                  mimeType: 'image/png',
                  dialogTitle: 'Alıntı kartını paylaş',
                  UTI: 'public.png',
                });
              }
            } catch (error) {
              setShareNotice(error instanceof Error ? error.message : 'Alıntı görseli hazırlanamadı.');
            } finally {
              try { if (imageFile?.exists) await imageFile.delete(); } catch { /* cache file cleanup */ }
              if (active) {
                setSharing(false);
                setShareArtwork(null);
              }
            }
          })();
        }, { width: shareArtwork.width, height: shareArtwork.height });
      } catch {
        settled = true;
        clearTimeout(timeout);
        setShareNotice('Alıntı görseli oluşturulamadı. Lütfen tekrar dene.');
        setShareArtwork(null);
        setSharing(false);
      }
    });
    return () => { active = false; settled = true; clearTimeout(timeout); cancelAnimationFrame(frame); };
  }, [shareArtwork]);

  return (
    <View
      testID={testID}
      accessibilityLabel={`Kitaptan alıntı. ${book.title}, ${quoteCard.chapterTitle}. ${quoteCard.quote}`}
    >
      <View style={st.card}>
        <View style={st.labelRow}>
          <View style={st.labelGroup}>
            <Feather name="book-open" size={14} color={b.gold} accessibilityElementsHidden />
            <Text style={st.label}>KİTAPTAN ALINTI</Text>
          </View>
          {allowImageExport && <Pressable
            testID={`${testID}-share-image`}
            accessibilityRole="button"
            accessibilityLabel="Alıntı kartını görsel olarak paylaş"
            accessibilityState={{ disabled: sharing, busy: sharing }}
            disabled={sharing}
            hitSlop={8}
            onPress={() => { tap(); void prepareShare(); }}
            style={({ pressed }) => [st.shareButton, { opacity: sharing ? 0.45 : pressed ? 0.65 : 1 }]}
          >
            <Feather name={sharing ? 'loader' : 'share-2'} size={17} color={b.gold} />
          </Pressable>}
        </View>
        <Text style={st.quoteMark} accessibilityElementsHidden>“</Text>
        <Text style={st.quote} selectable>{quoteCard.quote}</Text>
        <Text style={st.chapter}>{quoteCard.chapterTitle}</Text>
        <View style={st.footer}>
          <WriterCover uri={cover ? mediaUrl(cover) : null} title={book.title} author={book.author.nickname} w={48} />
          <View style={st.bookInfo}>
            <Text style={st.bookTitle} numberOfLines={2}>{book.title}</Text>
            <Text style={st.author} numberOfLines={1}>{book.author.nickname}</Text>
          </View>
          <Pressable
            testID={`${testID}-read`}
            accessibilityRole="link"
            accessibilityLabel={`${book.title}, ${quoteCard.chapterTitle} bölümünü oku`}
            onPress={openChapter}
            style={({ pressed }) => [st.readButton, { opacity: pressed ? 0.72 : 1 }]}
          >
            <Text style={st.readText}>Bölümü oku</Text>
            <Feather name="arrow-up-right" size={14} color={b.card} />
          </Pressable>
        </View>
      </View>
      {shareNotice ? <Text testID={`${testID}-share-status`} accessibilityLiveRegion="polite" style={st.shareNotice}>{shareNotice}</Text> : null}
      {shareArtwork ? <SvgXml
        xml={shareArtwork.svg}
        width={shareArtwork.width}
        height={shareArtwork.height}
        override={{ ref: captureRef }}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={st.offscreenArtwork}
      /> : null}
    </View>
  );
}

const useStyles = makeStyles((t) => {
  const { magazine: b } = t;
  return StyleSheet.create({
    card: { marginTop: 12, overflow: 'hidden', borderRadius: 16, padding: 14, backgroundColor: b.background, borderWidth: 1, borderColor: b.gold },
    labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
    labelGroup: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    shareButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    shareNotice: { marginTop: 6, color: b.muted, fontFamily: F.body, fontSize: 12 },
    offscreenArtwork: { position: 'absolute', left: -12000, top: 0, opacity: 0 },
    label: { color: b.gold, fontFamily: F.semi, fontSize: 10, letterSpacing: 1.1 },
    quoteMark: { marginTop: 5, color: b.gold, fontFamily: F.serifBold, fontSize: 38, lineHeight: 38 },
    quote: { marginTop: -6, color: b.text, fontFamily: F.serifBold, fontSize: 17, lineHeight: 25 },
    chapter: { marginTop: 9, color: b.muted, fontFamily: F.med, fontSize: 12 },
    footer: { marginTop: 13, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: b.border, flexDirection: 'row', alignItems: 'center', gap: 10 },
    bookInfo: { flex: 1, minWidth: 0, gap: 3 },
    bookTitle: { color: b.text, fontFamily: F.serifBold, fontSize: 13 },
    author: { color: b.muted, fontFamily: F.body, fontSize: 11 },
    readButton: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 20, paddingHorizontal: 11, backgroundColor: b.text },
    readText: { color: b.card, fontFamily: F.semi, fontSize: 11 },
  });
});

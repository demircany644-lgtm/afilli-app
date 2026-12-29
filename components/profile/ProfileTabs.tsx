import React, { useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useGetProfileContent, getGetProfileContentQueryKey, type ProfileBook } from '@workspace/api-client-react';
import { F, tap } from '@/components/ui';
import { BookCover, mediaUrl } from '@/components/bulletins/common';
import { BulletinCard } from '@/components/bulletins/BulletinCard';
import { useCommunity } from '@/context/CommunityContext';
import { FoilButton, Skeleton, StateCard } from './kit';
import { go, scoped } from './hooks';
import { StyledNickname } from './StyledNickname';
import { writerBadgeLabel } from './writer-badges';

export type ContentTab = 'books' | 'bulletins';
type ProfileTabAction = ContentTab | 'rules';
const TABS: { key: ProfileTabAction; label: string }[] = [
  { key: 'books', label: 'Kitaplarım' }, { key: 'bulletins', label: 'Bültenler' }, { key: 'rules', label: 'Afilli Kuralları' },
];

function BookCard({ book }: { book: ProfileBook }) {
  const { social: S } = useTheme();
  const st = useStStyles();
  const coverUri = book.cover ? mediaUrl(book.cover) : null;
  const meta = [book.genre, book.year ? String(book.year) : null].filter(Boolean).join(' • ');
  return (
    <Pressable testID={'profile-book-' + book.id} accessibilityRole="link" accessibilityLabel={book.title + ', kitabı aç'}
      onPress={() => { tap(); go(book.bookType === 'visual_story'
        ? (!book.isPublic ? '/visual-story-editor/' + book.id : '/visual-story/' + book.id)
        : '/authored-book/' + book.id); }} style={({ pressed }) => [st.book, { transform: [{ scale: pressed ? 0.98 : 1 }] }]}>
      <View style={st.coverBox}>
        {coverUri ? <View style={[st.coverImg, book.bookType === 'visual_story' && { aspectRatio: 16 / 9 }]}><Image source={{ uri: coverUri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /></View> : <BookCover title={book.title} author={book.author.nickname} w={132} />}
        <View style={st.ribbon}><MaterialCommunityIcons name="bookmark" size={22} color={S.foilMid} /></View>
        {!book.isPublic ? <View style={st.private}><Text style={st.privateText}>Gizli</Text></View> : null}
      </View>
      <Text style={st.bookTitle} numberOfLines={2}>{book.title}</Text>
      <StyledNickname style={st.meta} color={book.author.premiumNameColor} effect={book.author.premiumNameEffect}
        staff={book.author.staff} usernameColor={book.author.usernameColor}>{book.author.nickname}</StyledNickname>
      {book.author.writerBadges?.length || book.author.purchasedWriterBadges?.length ? <Text style={st.badges}>{writerBadgeLabel(book.author.writerBadges, book.author.purchasedWriterBadges)}</Text> : null}
      <Text style={st.meta} numberOfLines={1}>{meta || 'Tür ve yıl belirtilmemiş'}</Text>
      <Text style={st.reads}>{book.readCount} okuma</Text>
    </Pressable>
  );
}

function ContentPage({ id, tab, cursor, isFirst, isLast, onNext, isMe }: { id: string; tab: ContentTab; cursor?: string; isFirst: boolean; isLast: boolean; onNext: (c: string) => void; isMe: boolean }) {
  const { magazine: b } = useTheme();
  const st = useStStyles();
  const { ready, userId } = useCommunity();
  const params = cursor ? { tab, cursor } : { tab };
  const q = useGetProfileContent(id, params, { query: { enabled: ready && !!id, queryKey: scoped(getGetProfileContentQueryKey(id, params), userId) } });
  if (q.isLoading) return <View style={st.grid}>{[0, 1].map((i) => <Skeleton key={i} w="47%" h={220} r={14} />)}</View>;
  if (q.isError || !q.data) return <StateCard testID="profile-content-error" icon="wifi-off" title="İçerik yüklenemedi" text="İnternet bağlantısı yok, tekrar dene." action={{ label: 'Tekrar dene', onPress: () => q.refetch(), testID: 'profile-content-retry' }} />;
  const { books, bulletins, nextCursor } = q.data;
  const empty = tab === 'books' ? books.length === 0 : bulletins.length === 0;
  if (isFirst && empty) {
    const copy = {
      books: isMe ? ['Rafın seni bekliyor', 'İlk kitabını yaz; okurların seni kelimelerinden tanısın.'] : ['Henüz yayımlanmış kitap yok', 'Bu yazarın yayımladığı kitaplar burada görünecek.'],
      bulletins: isMe ? ['Henüz bülten paylaşmadın', 'Okurlarına kısa bir not bırak.'] : ['Henüz bülten yok', 'Bu yazarın paylaştığı bültenler burada görünecek.'],
    }[tab];
    const action = isMe && tab === 'books' ? { label: 'Kitap Yaz', icon: 'feather' as const, testID: 'profile-empty-write', onPress: () => go('/write') }
      : isMe && tab === 'bulletins' ? { label: 'Bülten paylaş', icon: 'edit-3' as const, testID: 'profile-empty-bulletin', onPress: () => go('/bultenler') } : undefined;
    return <StateCard testID={'profile-empty-' + tab} icon={tab === 'books' ? 'book' : 'file-text'} title={copy[0]} text={copy[1]} action={action} />;
  }
  return (
    <View>
      {tab === 'books' ? <View style={st.grid}>{books.map((b) => <BookCard key={b.id} book={b} />)}</View>
        : <View style={{ paddingHorizontal: 12 }}>{bulletins.map((b) => <BulletinCard key={b.id} post={b} />)}</View>}
      {isLast && nextCursor ? <View style={{ paddingHorizontal: 18, paddingTop: 6 }}><FoilButton variant="outline" label="Daha fazla göster" testID={'profile-more-' + tab} onPress={() => onNext(nextCursor)} style={{ flex: 0 }} /></View> : null}
    </View>
  );
}

export function ProfileTabs({ profileId, isMe, tab, onTab, onRules }: { profileId: string; isMe: boolean; tab: ContentTab; onTab: (t: ContentTab) => void; onRules: () => void }) {
  const { magazine: P, social: S } = useTheme();
  const st = useStStyles();
  const [cursors, setCursors] = useState<Record<ContentTab, (string | undefined)[]>>({ books: [undefined], bulletins: [undefined] });
  const list = cursors[tab];
  return (
    <View style={{ marginTop: 22, gap: 14 }}>
      <View style={st.shortcutRow} testID="profile-shortcuts">
        {TABS.map((item) => {
          const selected = item.key === tab;
          const icon = item.key === 'books' ? 'book-open' : item.key === 'bulletins' ? 'file-text' : 'shield';
          return (
            <Pressable key={item.key} accessibilityRole="button" accessibilityState={{ selected }}
              accessibilityLabel={`${item.label}${selected ? ', seçili' : ''}`} testID={`profile-shortcut-${item.key}`}
              onPress={() => { tap(); item.key === 'rules' ? onRules() : onTab(item.key); }}
              style={({ pressed }) => [st.shortcut, { borderColor: selected ? P.gold : P.border, opacity: pressed ? 0.82 : 1 }]}>
              <LinearGradient colors={[S.foilDeep, P.background]} style={st.shortcutFill}>
                <Feather name={icon} size={18} color={P.gold} />
                <Text numberOfLines={1} style={[st.shortcutLabel, { color: P.text }]}>{item.label}</Text>
                <Feather name="chevron-right" size={13} color={P.gold} />
              </LinearGradient>
            </Pressable>
          );
        })}
      </View>
      {list.map((c, i) => (
        <ContentPage key={tab + (c ?? 'first')} id={profileId} tab={tab} cursor={c} isFirst={i === 0} isLast={i === list.length - 1} isMe={isMe}
          onNext={(n) => setCursors((p) => ({ ...p, [tab]: [...p[tab], n] }))} />
      ))}
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: P, social: S } = t;
  return StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 18, paddingHorizontal: 18 },
  shortcutRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 18 },
  shortcut: { flex: 1, minWidth: 0, overflow: 'hidden', borderWidth: 1, borderRadius: 14 },
  shortcutFill: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 5 },
  shortcutLabel: { flexShrink: 1, fontFamily: F.semi, fontSize: 9, textAlign: 'center' },
  book: { width: '47%', gap: 4 },
  coverBox: { alignItems: 'center', borderRadius: 12, overflow: 'hidden', backgroundColor: P.card, borderWidth: 1, borderColor: P.border, paddingVertical: 10 },
  coverImg: { width: '100%', aspectRatio: 2 / 3, marginVertical: -10 },
  ribbon: { position: 'absolute', top: 0, right: 8 },
  private: { position: 'absolute', left: 8, top: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: P.card, borderWidth: 1, borderColor: P.border },
  privateText: { fontFamily: F.semi, fontSize: 10, color: P.muted },
  bookTitle: { fontFamily: F.serifBold, fontSize: 15, color: P.text, marginTop: 6 },
  meta: { fontFamily: F.body, fontSize: 12, color: P.muted },
  reads: { fontFamily: F.med, fontSize: 12, color: S.foilDeep },
  badges: { fontFamily: F.semi, fontSize: 11, color: S.foilDeep },
  });
});

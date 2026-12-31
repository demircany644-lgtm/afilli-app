import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { Feather } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { useQueryClient } from '@tanstack/react-query';
import { getAuthoredBook, useCreateBulletin, useUpdateBulletin, getGetBulletinsQueryKey, type AuthoredBook, type Bulletin } from '@workspace/api-client-react';
import { getReaderParagraphs } from '@workspace/reader-core';
import { F, tap } from '@/components/ui';
import { useApp } from '@/context/AppContext';
import { useCommunity } from '@/context/CommunityContext';
import { restoreBulletinPhotos, uploadBulletinPhoto, type LocalBulletinPhoto } from '@/lib/bulletin-photos';
import { Avatar, BookCover, Btn, Sheet, apiError, goSignIn } from '@/components/bulletins/common';
import { PhotoSourceSheet, PhotoPreview, MAX_PHOTOS } from '@/components/bulletins/PhotoTools';
import { BookPicker } from '@/components/bulletins/BookPicker';
import { BulletinQuoteCard } from '@/components/bulletins/QuoteCard';
import { StyledNickname } from '@/components/profile/StyledNickname';

type Mode = 'text' | 'photo' | 'book' | 'quote';
type QuoteDraft = { chapterId: string; chapterTitle: string; quote: string };
type Draft = { clientId: string; mode: Mode; body: string; photos: LocalBulletinPhoto[]; book: AuthoredBook | null; quoteCard: QuoteDraft | null };
const LIMIT = 1000;
const fresh = (): Draft => ({ clientId: Crypto.randomUUID(), mode: 'text', body: '', photos: [], book: null, quoteCard: null });
const keyFor = (uid: string) => 'afilli:bulletin-draft:v1:' + uid;
const MODES: { key: Mode; label: string; icon: keyof typeof Feather.glyphMap }[] = [
  { key: 'text', label: 'Yazı Paylaş', icon: 'edit-3' },
  { key: 'photo', label: 'Fotoğraf Paylaş', icon: 'image' },
  { key: 'book', label: 'Kitap Paylaş', icon: 'book' },
  { key: 'quote', label: 'Alıntı Kartı', icon: 'book-open' },
];

function fromPost(p: Bulletin): Draft {
  return {
    clientId: Crypto.randomUUID(), body: p.body, book: p.book, quoteCard: p.quoteCard,
    mode: p.quoteCard ? 'quote' : p.book ? 'book' : p.photos.length ? 'photo' : 'text',
    photos: p.photos.map((x) => ({ id: x.id, uri: x.url, width: 0, height: 0, mimeType: 'image/jpeg', size: 0, uploadedId: x.id })),
  };
}

export function Composer({ editing, onCreated, onDone }: { editing?: Bulletin; onCreated?: (b: Bulletin) => void; onDone?: (b: Bulletin | null) => void }) {
  const { magazine: b } = useTheme();
  const st = useStStyles();
  const qc = useQueryClient();
  const { name } = useApp();
  const { userId, person, ready, error: sessionError } = useCommunity();
  const [d, setD] = useState<Draft>(() => editing ? fromPost(editing) : fresh());
  const [loaded, setLoaded] = useState(!!editing);
  const [msg, setMsg] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [storeErr, setStoreErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState<Record<string, 'up' | 'fail'>>({});
  const [busy, setBusy] = useState(false);
  const [modeSheet, setModeSheet] = useState(false);
  const [photoSheet, setPhotoSheet] = useState(false);
  const [bookSheet, setBookSheet] = useState(false);
  const busyRef = useRef(false);
  const currentOwner = useRef(userId); currentOwner.current = userId;
  useEffect(() => { currentOwner.current = userId; return () => { currentOwner.current = null; }; }, [userId]);
  const loadedFor = useRef<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const request: { headers: Record<string, string> } = { headers: userId ? { 'X-Afilli-Actor': userId } : {} };
  const create = useCreateBulletin({ request });
  const update = useUpdateBulletin({ request });

  useEffect(() => {
    if (editing) return;
    loadedFor.current = null;
    setD(fresh()); setStoreErr(null); setLoaded(false);
    if (!userId) { setLoaded(true); return; }
    let live = true;
    AsyncStorage.getItem(keyFor(userId)).then(async (raw) => {
      if (!live) return;
      if (raw) {
        const saved = JSON.parse(raw) as Draft;
        setD({ ...fresh(), ...saved });
        const photos = await restoreBulletinPhotos(saved.photos ?? []);
        if (live) setD({ ...fresh(), ...saved, photos });
      }
      if (live) { loadedFor.current = userId; setLoaded(true); }
    }).catch(() => { if (live) setStoreErr('Kayıtlı taslak açılamadı; kayıtların üzerine yazılmadı. Tekrar deneyebilirsin.'); });
    return () => { live = false; };
  }, [userId, editing, loadAttempt]);

  useEffect(() => {
    if (!editing?.quoteCard || !userId || !d.book?.id || d.book.chapters?.length) return;
    const owner = userId;
    let live = true;
    void getAuthoredBook(d.book.id, { headers: { 'X-Afilli-Actor': owner } }).then((book) => {
      if (!live || currentOwner.current !== owner || book.author.id !== owner || book.published === false) return;
      setD((current) => current.book?.id === book.id ? { ...current, book } : current);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [editing?.id, userId, d.book?.id, d.book?.chapters?.length]);

  useEffect(() => {
    if (editing || !userId || !loaded || loadedFor.current !== userId) return;
    AsyncStorage.setItem(keyFor(userId), JSON.stringify(d)).then(() => setStoreErr(null))
      .catch(() => setStoreErr('Taslak cihaza kaydedilemedi; sayfadan ayrılırsan kaybolabilir.'));
  }, [d, userId, loaded, editing]);

  const patch = (p: Partial<Draft>) => { setMsg(null); setD((x) => ({ ...x, ...p })); };
  const setMode = (mode: Mode) => {
    if (!userId) return goSignIn();
    if (mode === 'quote' && d.book) {
      const chapters = d.book.chapters?.filter((chapter) => chapter.status === 'published') ?? [];
      const existing = d.quoteCard && chapters.some((chapter) => chapter.id === d.quoteCard?.chapterId) ? d.quoteCard : null;
      const first = chapters[0];
      patch({ mode, quoteCard: existing ?? (first ? { chapterId: first.id, chapterTitle: first.title, quote: '' } : d.quoteCard) });
      return;
    }
    patch({ mode });
    if (mode === 'photo' && d.photos.length < MAX_PHOTOS) setPhotoSheet(true);
    if (mode === 'book' || mode === 'quote') setBookSheet(true);
  };

  const publish = async () => {
    if (!userId) return goSignIn();
    const owner = userId;
    if (busyRef.current) return;
    const body = d.body.trim().slice(0, LIMIT);
    const photos = d.mode === 'photo' ? d.photos : [];
    const book = d.mode === 'book' || d.mode === 'quote' ? d.book : null;
    if (!body && d.mode === 'text') return setMsg({ text: 'Önce yazını yaz', tone: 'error' });
    if (!body && d.mode === 'photo' && !photos.length) return setMsg({ text: 'En az bir fotoğraf ya da yazı ekle', tone: 'error' });
    if (!body && d.mode === 'book' && !book) return setMsg({ text: 'Bir kitap seç ya da yazı ekle', tone: 'error' });
    if (d.mode === 'quote' && !book) return setMsg({ text: 'Alıntı kartı için kendi yayınlanmış kitabını seç.', tone: 'error' });
    if (d.mode === 'quote' && (!d.quoteCard?.chapterId || !d.quoteCard.quote.trim())) return setMsg({ text: 'Bir yayınlanmış bölüm ve alıntı metni seç.', tone: 'error' });
    busyRef.current = true; setBusy(true); setMsg(null);
    try {
      const ids: string[] = [];
      for (const p of photos) {
        if (p.uploadedId) { ids.push(p.uploadedId); continue; }
        setUploading((u) => ({ ...u, [p.id]: 'up' }));
        try {
          const uploadedId = await uploadBulletinPhoto(p, owner);
          if (currentOwner.current !== owner) return;
          ids.push(uploadedId);
          setD((x) => ({ ...x, photos: x.photos.map((y) => y.id === p.id ? { ...y, uploadedId } : y) }));
          setUploading((u) => { const n = { ...u }; delete n[p.id]; return n; });
        } catch (e) {
          setUploading((u) => ({ ...u, [p.id]: 'fail' }));
          throw new Error('Fotoğraf yüklenemedi. ' + apiError(e, 'Bağlantı yok, tekrar dene'));
        }
      }
      const data = {
        clientId: d.clientId,
        body,
        photoIds: ids,
        bookId: book?.id ?? null,
        sourcePlatform: Platform.OS === 'web' ? 'web' as const : 'app' as const,
        quoteCard: d.mode === 'quote' && d.quoteCard ? { chapterId: d.quoteCard.chapterId, quote: d.quoteCard.quote.trim() } : null,
      };
      if (currentOwner.current !== owner) return;
      if (editing) {
        const next = await update.mutateAsync({ id: editing.id, data });
        if (currentOwner.current !== owner) return;
        qc.invalidateQueries({ queryKey: getGetBulletinsQueryKey() });
        onDone?.(next);
      } else {
        const created = await create.mutateAsync({ data });
        if (currentOwner.current !== owner) return;
        if (userId) await AsyncStorage.removeItem(keyFor(userId)).catch(() => {});
        setD(fresh()); setUploading({});
        setMsg({ text: 'Bültenin paylaşıldı.', tone: 'info' });
        onCreated?.(created);
        qc.invalidateQueries({ queryKey: getGetBulletinsQueryKey() });
      }
    } catch (e) {
      setMsg({ text: e instanceof Error && e.message.startsWith('Fotoğraf') ? e.message : apiError(e, 'Bağlantı yok, tekrar dene'), tone: 'error' });
    } finally { busyRef.current = false; setBusy(false); }
  };

  const display = person ?? { nickname: name, avatar: null, premiumNameColor: null, premiumNameEffect: null,
    staff: null, usernameColor: null, isGuest: false, staffStyle: null };
  const quoteChapters = d.book?.chapters?.filter((chapter) => chapter.status === 'published') ?? [];
  const selectedQuoteChapter = quoteChapters.find((chapter) => chapter.id === d.quoteCard?.chapterId);
  const quoteTitle = selectedQuoteChapter?.title ?? d.quoteCard?.chapterTitle ?? '';
  const locked = busy || !loaded;
  return (
    <View style={st.card} testID={editing ? 'bulletin-editor' : 'bulletin-composer'}>
      <View style={st.composerHeader}>
        <View style={st.author}>
          <Avatar person={display} size={46} />
          <StyledNickname style={st.nick} numberOfLines={1} color={display.premiumNameColor} effect={display.premiumNameEffect}
            staff={display.staff} usernameColor={display.usernameColor}>{display.nickname}</StyledNickname>
        </View>
        <Pressable testID="bulletin-composer-mode-menu" accessibilityRole="button"
          accessibilityLabel={`Paylaşım türünü seç. Şu an: ${MODES.find((mode) => mode.key === d.mode)?.label ?? 'Yazı Paylaş'}`}
          accessibilityState={{ expanded: modeSheet }} aria-expanded={modeSheet} disabled={locked}
          onPress={() => { tap(); setModeSheet(true); }}
          style={({ pressed }) => [st.modeMenuButton, { opacity: locked ? 0.45 : pressed ? 0.7 : 1 }]}>
          <Feather name="edit-3" size={17} color={b.gold} />
        </Pressable>
      </View>
      <TextInput testID="composer-input" value={d.body} editable={!busy && loaded} maxLength={LIMIT} multiline
        onFocus={() => { if (!userId) goSignIn(); }}
        onChangeText={(t) => patch({ body: t.slice(0, LIMIT) })}
        placeholder="Bültenini paylaş..." placeholderTextColor={b.muted} style={st.input} accessibilityLabel="Bülten yazısı" />
      <Text style={[st.counter, d.body.length >= LIMIT && { color: b.danger }]} accessibilityLabel={d.body.length + ' / 1000 karakter'}>{d.body.length} / {LIMIT}</Text>
      {d.mode === 'photo' ? (
        <>
          <PhotoPreview photos={d.photos} uploading={uploading} locked={locked} onRemove={(id) => patch({ photos: d.photos.filter((p) => p.id !== id) })} />
          {d.photos.length < MAX_PHOTOS ? <Btn label={'Fotoğraf ekle (' + d.photos.length + '/' + MAX_PHOTOS + ')'} ghost icon="plus" disabled={locked} onPress={() => setPhotoSheet(true)} style={{ marginTop: 10, alignSelf: 'flex-start' }} testID="add-photo" /> : null}
        </>
      ) : null}
      {d.mode === 'book' ? (d.book ? (
        <View style={st.book}>
          <BookCover title={d.book.title} author={d.book.author.nickname} w={50} />
          <View style={{ flex: 1 }}><Text style={st.bookTitle} numberOfLines={2}>{d.book.title}</Text><StyledNickname style={st.muted} color={d.book.author.premiumNameColor} effect={d.book.author.premiumNameEffect} staff={d.book.author.staff} usernameColor={d.book.author.usernameColor}>{d.book.author.nickname}</StyledNickname></View>
          <Pressable disabled={locked} accessibilityRole="button" accessibilityLabel="Kitabı değiştir" onPress={() => setBookSheet(true)} hitSlop={8}><Feather name="refresh-cw" size={18} color={b.text} /></Pressable>
          <Pressable disabled={locked} accessibilityRole="button" accessibilityLabel="Kitabı kaldır" onPress={() => patch({ book: null })} hitSlop={8}><Feather name="x" size={20} color={b.text} /></Pressable>
        </View>
      ) : <Btn label="Kitabını seç" ghost icon="book-open" disabled={locked} onPress={() => setBookSheet(true)} style={{ marginTop: 10, alignSelf: 'flex-start' }} testID="choose-book" />) : null}
      {d.mode === 'quote' ? (
        <View style={st.quotePanel} testID="quote-card-editor">
          {!d.book ? (
            <Btn label="Yayınlanmış kitabını seç" ghost icon="book-open" disabled={locked} onPress={() => setBookSheet(true)} testID="quote-choose-book" />
          ) : (
            <>
              <View style={st.quoteBookRow}>
                <View style={{ flex: 1 }}>
                  <Text style={st.quoteLabel}>Kitap</Text>
                  <Text style={st.quoteBookTitle} numberOfLines={2}>{d.book.title}</Text>
                </View>
                <Btn label="Değiştir" ghost icon="refresh-cw" disabled={locked} onPress={() => setBookSheet(true)} testID="quote-change-book" />
              </View>
              <Text style={st.quoteLabel}>Yayınlanmış bölüm</Text>
              {quoteChapters.length ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chapterList} accessibilityLabel="Yayınlanmış bölümler">
                  {quoteChapters.map((chapter, index) => (
                    <Pressable
                      key={chapter.id}
                      testID={`quote-chapter-${chapter.id}`}
                      accessibilityRole="radio"
                      accessibilityLabel={`${index + 1}. bölüm, ${chapter.title}`}
                      accessibilityState={{ checked: d.quoteCard?.chapterId === chapter.id }}
                      aria-checked={d.quoteCard?.chapterId === chapter.id}
                      onPress={() => patch({ quoteCard: { chapterId: chapter.id, chapterTitle: chapter.title, quote: d.quoteCard?.quote ?? '' } })}
                      style={[st.chapterChip, d.quoteCard?.chapterId === chapter.id && st.chapterChipOn]}
                    >
                      <Text style={[st.chapterText, d.quoteCard?.chapterId === chapter.id && st.chapterTextOn]} numberOfLines={1}>{index + 1}. {chapter.title}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              ) : <Text style={st.muted}>Bu kitapta paylaşılabilir yayınlanmış bölüm bulunamadı.</Text>}
              {selectedQuoteChapter ? (
                <>
                  <Text style={st.quoteLabel}>Bölümden hazır alıntı seç</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.excerptList} accessibilityLabel="Bölüm alıntı seçenekleri">
                    {getReaderParagraphs(selectedQuoteChapter.html).slice(0, 12).map((paragraph) => {
                      const excerpt = paragraph.text.trim().slice(0, 500);
                      if (!excerpt) return null;
                      return <Pressable key={paragraph.path} accessibilityRole="button" accessibilityLabel={`Alıntıyı kullan: ${excerpt}`} onPress={() => patch({ quoteCard: { chapterId: selectedQuoteChapter.id, chapterTitle: selectedQuoteChapter.title, quote: excerpt } })} style={st.excerptChip}>
                        <Text numberOfLines={3} style={st.excerptText}>{excerpt}</Text>
                      </Pressable>;
                    })}
                  </ScrollView>
                </>
              ) : null}
              <TextInput
                testID="quote-card-text"
                value={d.quoteCard?.quote ?? ''}
                editable={!locked}
                maxLength={500}
                multiline
                onChangeText={(quote) => d.quoteCard && patch({ quoteCard: { ...d.quoteCard, chapterTitle: quoteTitle, quote: quote.slice(0, 500) } })}
                placeholder="Kendi bölümünden bir alıntı yaz veya yukarıdan seç..."
                placeholderTextColor={b.muted}
                style={st.quoteInput}
                accessibilityLabel="Kitap alıntısı"
              />
              <Text style={st.quoteCounter}>{d.quoteCard?.quote.length ?? 0} / 500</Text>
              {d.quoteCard?.quote.trim() && quoteTitle ? (
                <BulletinQuoteCard book={d.book} quoteCard={{ chapterId: d.quoteCard.chapterId, chapterTitle: quoteTitle, quote: d.quoteCard.quote.trim() }} testID="quote-card-preview" allowImageExport={false} />
              ) : <Text style={st.muted}>Alıntını yazınca kartın önizlemesi burada görünür.</Text>}
            </>
          )}
        </View>
      ) : null}
      {msg ? <Text style={[st.msg, msg.tone === 'error' && { color: b.danger }]} accessibilityLiveRegion="polite" testID="composer-message">{msg.text}</Text> : null}
      {storeErr ? <Text style={[st.msg, { color: b.danger }]}>{storeErr}</Text> : null}
      {storeErr && !loaded ? <Btn label="Taslağı yeniden aç" ghost onPress={() => setLoadAttempt((value) => value + 1)} /> : null}
      {!editing && userId && ready && sessionError ? <Text style={[st.msg, { color: b.danger }]}>{sessionError}</Text> : null}
      <View style={st.foot}>
        {busy ? <View style={st.status}><ActivityIndicator size="small" color={b.gold} /><Text style={st.muted}>{Object.values(uploading).includes('up') ? 'Fotoğraflar yükleniyor…' : 'Paylaşılıyor…'}</Text></View> : <View style={{ flex: 1 }} />}
        {editing ? <Btn label="Vazgeç" ghost disabled={busy} onPress={() => onDone?.(null)} /> : null}
        {userId ? <Btn label={editing ? 'Kaydet' : 'Paylaş'} icon="send" busy={busy} disabled={!loaded} onPress={publish} testID="composer-publish" />
          : <Btn label="Paylaşmak için giriş yap" icon="log-in" onPress={goSignIn} testID="composer-signin" />}
      </View>
      <PhotoSourceSheet visible={photoSheet} onClose={() => setPhotoSheet(false)} remaining={MAX_PHOTOS - d.photos.length}
        onAdd={(ps, e) => { setD((x) => ({ ...x, mode: 'photo', photos: [...x.photos, ...ps].slice(0, MAX_PHOTOS) })); setMsg(e ? { text: e, tone: 'error' } : null); }} />
      <BookPicker visible={bookSheet} onClose={() => setBookSheet(false)} onSelect={(book) => {
        setBookSheet(false);
        if (d.mode === 'quote') {
          const first = book.chapters?.find((chapter) => chapter.status === 'published');
          patch({ book, mode: 'quote', quoteCard: first ? { chapterId: first.id, chapterTitle: first.title, quote: '' } : null });
        } else patch({ book, mode: 'book' });
      }} />
      <Sheet visible={modeSheet} onClose={() => setModeSheet(false)} title="Paylaşım türü" testID="bulletin-mode-sheet">
        {MODES.map((item) => {
          const selected = d.mode === item.key;
          return (
            <Pressable key={item.key} testID={'mode-' + item.key} accessibilityRole="radio"
              accessibilityLabel={item.label} accessibilityState={{ checked: selected, disabled: locked }}
              aria-checked={selected} disabled={locked}
              onPress={() => { setModeSheet(false); tap(); setMode(item.key); }}
              style={({ pressed }) => [st.modeRow, { opacity: locked ? 0.45 : pressed ? 0.65 : 1 }]}>
              <Feather name={item.icon} size={18} color={selected ? b.gold : b.text} />
              <Text style={[st.modeRowText, selected && { color: b.gold }]}>{item.label}</Text>
              {selected ? <Feather name="check" size={17} color={b.gold} /> : null}
            </Pressable>
          );
        })}
      </Sheet>
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: b } = t;
  return StyleSheet.create({
  card: { backgroundColor: b.card, borderRadius: 20, padding: 14, borderWidth: 1.5, borderColor: b.gold, marginBottom: 18 },
  composerHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  author: { minWidth: 0, flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  nick: { flexShrink: 1, fontFamily: F.semi, fontSize: 13, color: b.text },
  modeMenuButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1.5, borderColor: b.gold, backgroundColor: b.background },
  input: { minHeight: 92, maxHeight: 220, backgroundColor: b.background, borderRadius: 14, padding: 12, fontFamily: F.body, fontSize: 15, lineHeight: 21, color: b.text, textAlignVertical: 'top', borderWidth: 1, borderColor: b.border },
  counter: { alignSelf: 'flex-end', fontFamily: F.med, fontSize: 11, color: b.muted, marginTop: 4 },
  modeRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: b.border },
  modeRowText: { flex: 1, fontFamily: F.semi, fontSize: 14, color: b.text },
  msg: { fontFamily: F.med, fontSize: 13, color: b.text, marginTop: 10 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  status: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  muted: { fontFamily: F.body, fontSize: 12, color: b.muted },
  book: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: b.background, borderWidth: 1, borderColor: b.gold },
  bookTitle: { fontFamily: F.serifBold, fontSize: 15, color: b.text },
  quotePanel: { marginTop: 12, padding: 12, gap: 8, borderRadius: 14, backgroundColor: b.background, borderWidth: 1, borderColor: b.border },
  quoteBookRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  quoteLabel: { fontFamily: F.semi, fontSize: 11, color: b.gold, letterSpacing: 0.5 },
  quoteBookTitle: { fontFamily: F.serifBold, fontSize: 15, color: b.text, marginTop: 3 },
  chapterList: { gap: 7, paddingVertical: 3 },
  chapterChip: { maxWidth: 210, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: b.border, backgroundColor: b.card },
  chapterChipOn: { backgroundColor: b.text, borderColor: b.text },
  chapterText: { fontFamily: F.med, fontSize: 11, color: b.text },
  chapterTextOn: { color: b.card },
  excerptList: { gap: 8, paddingVertical: 3 },
  excerptChip: { width: 190, minHeight: 60, justifyContent: 'center', padding: 9, borderRadius: 10, backgroundColor: b.card, borderWidth: 1, borderColor: b.border },
  excerptText: { fontFamily: F.body, fontSize: 11, lineHeight: 16, color: b.text },
  quoteInput: { minHeight: 86, maxHeight: 180, backgroundColor: b.card, borderRadius: 12, padding: 10, fontFamily: F.body, fontSize: 14, lineHeight: 20, color: b.text, textAlignVertical: 'top', borderWidth: 1, borderColor: b.border },
  quoteCounter: { alignSelf: 'flex-end', fontFamily: F.med, fontSize: 10, color: b.muted },
  });
});

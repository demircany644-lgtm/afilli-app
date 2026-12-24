import React, { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { makeStyles } from '@/hooks/useTheme';
import { Feather } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import {
  copyWriterBook, useGetWriterLibrary, getGetWriterLibraryQueryKey, useGetDeletedWriterLibrary,
  getGetDeletedWriterLibraryQueryKey, useRestoreWriterBook, type WriterSummary, type DeletedWriterSummary,
} from '@workspace/api-client-react';
import { F, tap } from '@/components/ui';
import { Btn, apiError, goSignIn } from '@/components/bulletins/common';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { scoped, actorRequest } from '@/components/profile/hooks';
import { useApp, type Draft } from '@/context/AppContext';
import { claimGuestRecord, listRecords, newRecord, updateRecord, isDirty, type WriterRecord } from '@/lib/writer-store';
import { emptyDocument, legacyTextToChapters, clockTR, TITLE_MAX } from '@/lib/writer-text';
import { copyWriterDocument } from '@/lib/writer-copy';
import { adoptRemote } from '@/lib/writer-sync';
import { useWriterPalette, writerPalette, WriterCover, useCoverUri, Banner, Confirm, Skeleton, FadeIn, Toast, type ToastMsg } from '@/components/writer/parts';
import { useNewWriterBook } from '@/components/writer/useNewWriterBook';
import { BookPromotionPaymentButton } from '@/components/writer/BookPromotionPayment';

const open = (id: string) => router.push({ pathname: '/write', params: { book: id } });

/** Landing of Kitap Yaz: start a book, reopen local/cloud ones, explicitly convert or claim old drafts. */
export function WriterShelf({ owner, offline }: { owner: string; offline: boolean }) {
  const W = useWriterPalette();
  const sh = useShStyles();
  const signed = owner !== 'guest';
  const { drafts, deleteDraft, legacyAvailable, importLocalData } = useApp();
  const lib = useGetWriterLibrary({ query: { enabled: signed, queryKey: scoped(getGetWriterLibraryQueryKey(), owner) }, request: actorRequest(signed ? owner : null) });
  const deleted = useGetDeletedWriterLibrary({ query: { enabled: signed, queryKey: scoped(getGetDeletedWriterLibraryQueryKey(), owner) }, request: actorRequest(signed ? owner : null) });
  const restoreMutation = useRestoreWriterBook({ request: actorRequest(signed ? owner : null) });
  const [local, setLocal] = useState<WriterRecord[] | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const [guest, setGuest] = useState<WriterRecord[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [delDraft, setDelDraft] = useState<Draft | null>(null);
  const [toastMsg, setToast] = useState<ToastMsg>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [sort, setSort] = useState<'updated' | 'oldest' | 'title'>('updated');
  const creation = useNewWriterBook(owner, open);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const l = await listRecords(owner);
      setLocal(l.records); setBroken(l.broken);
      if (signed) setGuest((await listRecords('guest')).records); else setGuest([]);
    } catch (e) { setErr((e as Error)?.message || 'Cihazdaki kitaplar okunamadı.'); }
  }, [owner, signed]);
  useFocusEffect(useCallback(() => { void load(); if (signed) void lib.refetch(); // eslint-disable-next-line react-hooks/exhaustive-deps
    if (signed) void deleted.refetch();
  }, [load, signed, deleted.refetch]));

  const remote = lib.data ?? [];
  const byId = new Map<string, { rec?: WriterRecord; sum?: WriterSummary }>();
  (local ?? []).forEach((r) => byId.set(r.id, { rec: r }));
  remote.forEach((s) => byId.set(s.id, { ...(byId.get(s.id) ?? {}), sum: s }));
  const rows = [...byId.entries()];
  const query = search.trim().toLocaleLowerCase('tr-TR');
  const visibleRows = rows
    .filter(([, x]) => {
      const publication = x.rec?.publication ?? x.sum?.publication;
      return (!query || (x.rec?.doc.title ?? x.sum?.title ?? '').toLocaleLowerCase('tr-TR').includes(query))
        && (statusFilter === 'all' || publication === statusFilter);
    })
    .sort((a, b) => {
      if (sort === 'title') return (a[1].rec?.doc.title ?? a[1].sum?.title ?? '').localeCompare(b[1].rec?.doc.title ?? b[1].sum?.title ?? '', 'tr');
      const at = a[1].rec?.localSavedAt ?? (a[1].sum?.updatedAt ? new Date(a[1].sum.updatedAt).getTime() : 0);
      const bt = b[1].rec?.localSavedAt ?? (b[1].sum?.updatedAt ? new Date(b[1].sum.updatedAt).getTime() : 0);
      return sort === 'oldest' ? at - bt : bt - at;
    });
  const libraryStats = rows.reduce((acc, [, x]) => ({
    books: acc.books + 1,
    chapters: acc.chapters + (x.rec?.doc.chapters.length ?? x.sum?.chapterCount ?? 0),
    reads: acc.reads + (x.sum?.readCount ?? 0),
    likes: acc.likes + (x.sum?.likeCount ?? 0),
  }), { books: 0, chapters: 0, reads: 0, likes: 0 });

  const matchLegacy = (d: Draft) => (local ?? []).find((r) => r.localId === d.id || (r.source?.kind === 'legacy-draft' && r.source.draftId === d.id))?.id
    ?? remote.find((s) => s.localId === d.id)?.id;
  const convert = async (d: Draft) => {
    const existing = matchLegacy(d);
    if (existing) { open(existing); return; }
    if (signed && lib.isLoading) { setToast({ text: 'Bulut kitapların yükleniyor; birazdan tekrar dene.', tone: 'warn', at: Date.now() }); return; }
    if (signed && lib.isError) { setToast({ text: 'Bulut kitapların alınamadı. Aynı kitabın ikinci kopyasını önlemek için önce bağlan.', tone: 'err', at: Date.now() }); return; }
    setBusy(d.id);
    try {
      const id = randomUUID();
      const doc = { ...emptyDocument(), title: (d.title || 'Adsız kitap').slice(0, TITLE_MAX), chapters: legacyTextToChapters(d.body) };
      await updateRecord(owner, id, () => newRecord(owner, id, d.id, doc, { kind: 'legacy-draft', draftId: d.id }));
      open(id);
    } catch (e) { setToast({ text: (e as Error)?.message || 'Dönüştürülemedi.', tone: 'err', at: Date.now() }); } finally { setBusy(null); }
  };
  const claim = async (r: WriterRecord) => {
    setBusy(r.id);
    try { await claimGuestRecord(owner, r.id); await load(); setToast({ text: '"' + (r.doc.title || 'Adsız kitap') + '" hesabına aktarıldı.', tone: 'ok', at: Date.now() }); }
    catch (e) { setToast({ text: (e as Error)?.message || 'Aktarılamadı.', tone: 'err', at: Date.now() }); } finally { setBusy(null); }
  };
  const restoreDeleted = async (book: DeletedWriterSummary) => {
    setBusy('restore:' + book.id);
    try {
      await restoreMutation.mutateAsync({ id: book.id });
      await Promise.all([lib.refetch(), deleted.refetch()]);
      setToast({ text: '"' + book.title + '" kitabı geri yüklendi.', tone: 'ok', at: Date.now() });
    } catch (e) {
      setToast({ text: apiError(e, 'Kitap geri yüklenemedi; silinen kayıt korunuyor.'), tone: 'err', at: Date.now() });
      await deleted.refetch();
    }
    finally { setBusy(null); }
  };

  return (
    <View style={{ flex: 1 }}>
      <KeyboardAwareScrollViewCompat contentContainerStyle={{ paddingBottom: 60 }}>
        <FadeIn>
          <Pressable testID="writer-new" accessibilityRole="button" accessibilityLabel="Yeni Kitap Yaz" disabled={creation.busy || !!busy} onPress={() => { tap(); void creation.create(); }}
            style={({ pressed }) => [sh.hero, pressed && { transform: [{ scale: 0.99 }], opacity: 0.92 }]}>
            <View style={sh.heroIcon}><Feather name="feather" size={26} color={W.gold} /></View>
            <View style={{ flex: 1 }}>
              <Text style={sh.heroTitle}>{creation.busy ? 'Kitap hazırlanıyor…' : 'Yeni Kitap Yaz'}</Text>
              <Text style={sh.heroSub}>Kapak, bölümler ve zengin metin. Yazdığın her şey önce bu cihaza kaydedilir.</Text>
            </View>
            <Feather name="arrow-right" size={22} color={W.paper} />
          </Pressable>
        </FadeIn>
        {!signed ? <Banner icon="smartphone" tone="info" title="Misafir olarak yazıyorsun" text="Taslakların yalnızca bu cihazda kalır. Giriş yaptığında onları hesabına kendin aktarırsın; otomatik aktarılmaz."><Btn label="Giriş yap" ghost onPress={goSignIn} /></Banner> : null}
        {creation.error ? <Banner icon="hard-drive" tone="err" title="Yeni kitap açılamadı" text={creation.error} /> : null}
        {err ? <Banner icon="alert-triangle" tone="err" title="Cihazdaki kitaplar okunamadı" text={err + ' Kayıtlar silinmedi.'}><Btn label="Tekrar dene" ghost onPress={() => void load()} /></Banner> : null}
        {broken.length ? <Banner icon="alert-octagon" tone="err" title={broken.length + ' kayıt açılamadı'} text="Bu kayıtların verisi bozuk görünüyor. Üzerine yazılmadı ve silinmedi." /> : null}
        {signed && lib.isError ? <Banner icon="cloud-off" tone="warn" title="Bulut kitapların alınamadı" text={offline ? 'Bağlantı yok. Cihazdaki kitapların aşağıda.' : apiError(lib.error, 'Sunucuya ulaşılamadı.')}><Btn label="Tekrar dene" ghost onPress={() => void lib.refetch()} /></Banner> : null}

        <Text style={sh.h}>Kitaplarım</Text>
        {rows.length ? <>
          <View style={sh.stats} accessibilityLabel="Kitaplık özeti">
            <ShelfStat label="Kitap" value={libraryStats.books} />
            <ShelfStat label="Bölüm" value={libraryStats.chapters} />
            <ShelfStat label="Okuma" value={libraryStats.reads} />
            <ShelfStat label="Beğeni" value={libraryStats.likes} />
          </View>
          <TextInput testID="writer-shelf-search" value={search} onChangeText={setSearch} placeholder="Kitap ara" placeholderTextColor={W.muted}
            accessibilityLabel="Kitap ara" returnKeyType="search" style={sh.search} />
          <View style={sh.filters} accessibilityLabel="Kitap filtresi">
            {([{ value: 'all', label: 'Tümü' }, { value: 'published', label: 'Yayında' }, { value: 'draft', label: 'Taslak' }] as const).map((option) =>
              <Pressable key={option.value} testID={'writer-shelf-filter-' + option.value} accessibilityRole="button"
                accessibilityState={{ selected: statusFilter === option.value }} onPress={() => setStatusFilter(option.value)}
                style={[sh.filter, statusFilter === option.value && sh.filterOn]}>
                <Text style={[sh.filterText, statusFilter === option.value && sh.filterTextOn]}>{option.label}</Text>
              </Pressable>)}
            <View style={{ flex: 1 }} />
            <Pressable testID="writer-shelf-sort" accessibilityRole="button" accessibilityLabel="Sıralama"
              onPress={() => setSort(current => current === 'updated' ? 'oldest' : current === 'oldest' ? 'title' : 'updated')}
              style={sh.sort}>
              <Feather name="filter" size={14} color={W.ink} />
              <Text style={sh.filterText}>{sort === 'updated' ? 'En yeni' : sort === 'oldest' ? 'En eski' : 'Başlık'}</Text>
            </Pressable>
          </View>
        </> : null}
        {local === null || (signed && lib.isLoading) ? <View style={{ gap: 10, paddingHorizontal: 16 }}><Skeleton h={96} /><Skeleton h={96} /></View>
          : rows.length === 0 ? (
            <View style={sh.empty}>
              <Feather name="book" size={26} color={W.gold} />
              <Text style={sh.emptyTitle}>Henüz bir kitabın yok</Text>
              <Text style={sh.emptyText}>İlk cümle her zaman en zorudur. Yukarıdan yeni bir kitap başlat.</Text>
            </View>
          ) : visibleRows.length === 0 ? <View style={sh.empty}><Text style={sh.emptyText}>Bu aramayla eşleşen kitap yok.</Text></View>
          : visibleRows.map(([id, x], i) => <FadeIn key={id} delay={Math.min(i, 6) * 40}>
            <ShelfRow id={id} rec={x.rec} sum={x.sum} owner={owner}
              onCopied={copyId => { void load(); if (signed) void lib.refetch(); open(copyId); }} />
          </FadeIn>)}

        {signed ? <>
          <Pressable testID="writer-deleted-toggle" accessibilityRole="button" accessibilityState={{ expanded: deletedOpen }}
            onPress={() => { tap(); setDeletedOpen(value => !value); }} style={sh.deletedToggle}>
            <Feather name="trash-2" size={16} color={W.muted} />
            <Text style={sh.filterText}>{deletedOpen ? 'Silinen kitapları gizle' : 'Silinen kitaplar'}{deleted.data?.length ? ` (${deleted.data.length})` : ''}</Text>
            <Feather name={deletedOpen ? 'chevron-up' : 'chevron-down'} size={16} color={W.muted} />
          </Pressable>
          {deletedOpen ? deleted.isLoading ? <Skeleton h={80} /> : deleted.isError
            ? <Banner icon="cloud-off" tone="warn" title="Silinen kitaplar yüklenemedi" text={apiError(deleted.error, 'Sunucuya ulaşılamadı.')}><Btn label="Tekrar dene" ghost onPress={() => void deleted.refetch()} /></Banner>
            : deleted.data?.length ? deleted.data.map(book => <View key={book.id} style={sh.deletedRow} testID={'writer-deleted-book-' + book.id}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={sh.title} numberOfLines={2}>{book.title || 'Adsız kitap'}</Text>
                <Text style={sh.meta}>{book.chapterCount} bölüm · Silinme: {new Date(book.deletedAt).toLocaleDateString('tr-TR')} · 15 gün içinde geri yükle</Text>
              </View>
              <Btn label="Geri yükle" icon="refresh-cw" busy={busy === 'restore:' + book.id} onPress={() => void restoreDeleted(book)}
                testID={'writer-restore-book-' + book.id} />
            </View>)
            : <View style={sh.empty}><Text style={sh.emptyText}>Geri yüklenebilecek silinmiş kitap yok.</Text></View> : null}
        </> : null}

        {guest.length ? (
          <>
            <Text style={sh.h}>Misafirken yazdıkların</Text>
            <Text style={sh.note}>Bu cihazda giriş yapmadan yazılmış kitaplar. Hesabına aktarmak sana ait olduklarını onaylar; aktarmadan önce kayıt güvenli bir kopyaya alınır.</Text>
            {guest.map((r) => (
              <View key={r.id} style={sh.row}>
                <Feather name="smartphone" size={18} color={W.gold} />
                <Text style={[sh.title, { flex: 1 }]} numberOfLines={1}>{r.doc.title || 'Adsız kitap'}</Text>
                <Btn label="Hesabıma aktar" icon="user-check" busy={busy === r.id} onPress={() => void claim(r)} testID={'claim-' + r.id} />
              </View>
            ))}
          </>
        ) : null}

        {drafts.length ? (
          <>
            <Text style={sh.h}>Eski düz metin taslakların</Text>
            <Text style={sh.note}>Orijinal taslak olduğu gibi korunur. Dönüştürmek, uzun metni kesmeden bölümlere ayırıp yeni bir kitap oluşturur.</Text>
            {drafts.map((d) => {
              const m = matchLegacy(d);
              return (
                <View key={d.id} style={sh.row}>
                  <Feather name="file-text" size={18} color={W.gold} />
                  <View style={{ flex: 1 }}>
                    <Text style={sh.title} numberOfLines={1}>{d.title || 'Adsız taslak'}</Text>
                    <Text style={sh.meta}>{d.body.length.toLocaleString('tr-TR')} karakter · {new Date(d.updatedAt).toLocaleDateString('tr-TR')}</Text>
                  </View>
                  <Btn label={m ? 'Aç' : 'Dönüştür'} icon={m ? 'book-open' : 'refresh-cw'} ghost busy={busy === d.id} onPress={() => void convert(d)} testID={'legacy-' + d.id} />
                  <Pressable accessibilityRole="button" accessibilityLabel="Eski taslağı sil" hitSlop={8} onPress={() => setDelDraft(d)} testID={'legacy-delete-' + d.id}><Feather name="trash-2" size={18} color={W.danger} /></Pressable>
                </View>
              );
            })}
          </>
        ) : null}
        {signed && legacyAvailable ? (
          <Banner icon="download" tone="info" title="Bu cihazda eski kayıtlar var" text="Giriş yapmadan önce kaydedilmiş taslak ve listeler. Aktarım açıkça senin onayınla yapılır; orijinal kopya korunur.">
            <Btn label="Hesabıma aktar" ghost busy={busy === 'legacy'} onPress={async () => {
              setBusy('legacy');
              try { await importLocalData(); setToast({ text: 'Eski kayıtlar hesabına aktarıldı.', tone: 'ok', at: Date.now() }); }
              catch (e) { setToast({ text: (e as Error)?.message || 'Aktarılamadı.', tone: 'err', at: Date.now() }); } finally { setBusy(null); }
            }} />
          </Banner>
        ) : null}
      </KeyboardAwareScrollViewCompat>
      <Toast msg={toastMsg} />
      <Confirm visible={!!delDraft} title="Emin misin?" confirm="Sil" danger onCancel={() => setDelDraft(null)}
        onConfirm={() => { if (delDraft) { try { deleteDraft(delDraft.id); } catch (e) { setToast({ text: (e as Error).message, tone: 'err', at: Date.now() }); } } setDelDraft(null); }}
        text={'"' + (delDraft?.title || 'Adsız taslak') + '" eski taslağı bu cihazdan silinecek. ' + (delDraft && matchLegacy(delDraft) ? 'Dönüştürülmüş kitap etkilenmez.' : 'Henüz dönüştürülmedi; metin tamamen kaybolur.')} />
    </View>
  );
}

export function ShelfRow({ id, rec, sum, onPress, owner, onCopied }: {
  id: string; rec?: WriterRecord; sum?: WriterSummary; onPress?: () => void; owner?: string | null; onCopied?: (id: string) => void;
}) {
  const W = useWriterPalette();
  const sh = useShStyles();
  const title = rec?.doc.title || sum?.title || 'Adsız kitap';
  const uri = useCoverUri(rec ? rec.doc.cover : null, rec?.coverLocal?.uri ?? null);
  const cover = uri ?? sum?.coverUrl ?? null;
  const pub = (rec?.publication ?? sum?.publication) === 'published';
  const local = rec && (isDirty(rec) || rec.pending || !rec.cloud);
  const count = rec?.doc.chapters.length ?? sum?.chapterCount ?? 0;
  const when = rec ? clockTR(rec.localSavedAt) + ' · ' + new Date(rec.localSavedAt).toLocaleDateString('tr-TR') : sum?.updatedAt ? new Date(sum.updatedAt).toLocaleDateString('tr-TR') : 'Kayıt zamanı bilinmiyor';
  return (
    <View style={sh.book}>
      <Pressable testID={'shelf-' + id} accessibilityRole="button" accessibilityLabel={title + ', ' + (pub ? 'yayında' : 'taslak')} onPress={() => { tap(); if (onPress) onPress(); else open(id); }}
        style={({ pressed }) => [sh.bookMain, pressed && { opacity: 0.85 }]}>
        <WriterCover uri={cover && !/^\/api\//.test(cover) ? cover : uri} title={title} w={54} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={sh.title} numberOfLines={2}>{title}</Text>
          <Text style={sh.meta}>{count} bölüm · {when}</Text>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            <View style={[sh.pill, pub && { backgroundColor: W.ok }]}><Text style={[sh.pillText, pub && { color: W.paper }]}>{pub ? 'Yayında' : 'Taslak'}</Text></View>
            {local ? <View style={sh.pill}><Text style={sh.pillText}>{rec?.cloud ? 'Cihazda değişiklik var' : 'Yalnızca cihazda'}</Text></View> : null}
            {rec?.conflict ? <View style={[sh.pill, { backgroundColor: W.danger }]}><Text style={[sh.pillText, { color: W.paper }]}>Çakışma</Text></View> : null}
          </View>
        </View>
        <Feather name="chevron-right" size={20} color={W.muted} />
      </Pressable>
      {owner && onCopied ? <View style={{ alignItems: 'center', gap: 4 }}>
        <WriterCopyAction id={id} title={title} owner={owner} rec={rec} onCopied={onCopied} />
        {sum?.publication === 'published' && owner !== 'guest' ? <BookPromotionPaymentButton
          bookId={id} bookTitle={title} userId={owner} published /> : null}
      </View> : null}
    </View>
  );
}

function ShelfStat({ label, value }: { label: string; value: number }) {
  const sh = useShStyles();
  return <View style={sh.stat}><Text style={sh.statValue}>{value.toLocaleString('tr-TR')}</Text><Text style={sh.statLabel}>{label}</Text></View>;
}

function WriterCopyAction({ id, title, owner, rec, onCopied }: {
  id: string; title: string; owner: string; rec?: WriterRecord; onCopied: (id: string) => void;
}) {
  const W = useWriterPalette();
  const sh = useShStyles();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastMsg>(null);
  const requestId = useRef<string | null>(null);
  const doCopy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      let copyId: string;
      if (rec && (owner === 'guest' || !rec.cloud || isDirty(rec) || rec.pending || rec.conflict)) {
        copyId = requestId.current ?? randomUUID();
        requestId.current = copyId;
        const document = copyWriterDocument(rec.doc, randomUUID);
        await updateRecord(owner, copyId, current => current ? null : {
          ...newRecord(owner, copyId, randomUUID(), document),
          coverLocal: rec.coverLocal,
        });
      } else {
        if (owner === 'guest') throw new Error('Bu kitap için yerel taslak bulunamadı.');
        const copied = await copyWriterBook(id, { clientRequestId: requestId.current ?? (requestId.current = randomUUID()), sourcePlatform: 'app' },
          { headers: { 'X-Afilli-Actor': owner } });
        const adopted = await adoptRemote(owner, copied);
        if (!adopted) throw new Error('Kopya cihazdaki kitap rafına kaydedilemedi; kaynak kitap değişmedi.');
        copyId = copied.id;
      }
      requestId.current = null;
      setConfirm(false);
      onCopied(copyId);
    } catch (error) {
      setToast({ text: apiError(error, 'Kitap kopyalanamadı. Kaynak kitap korunuyor.'), tone: 'err', at: Date.now() });
    } finally { setBusy(false); }
  };
  return (
    <>
      <Pressable testID={'writer-book-copy-' + id} accessibilityRole="button" accessibilityLabel={title + ' kitabını kopyala'}
        disabled={busy} onPress={() => { tap(); setConfirm(true); }}
        style={({ pressed }) => [sh.copyAction, { opacity: busy ? 0.45 : pressed ? 0.65 : 1 }]}>
        <Feather name="copy" size={18} color={W.ink} />
      </Pressable>
      <Confirm visible={confirm} title="Kitabı kopyala" confirm="Yeni taslak oluştur" busy={busy}
        onCancel={() => setConfirm(false)} onConfirm={() => void doCopy()}
        text={'"' + title + '" kitabının metni ve bölümleri yeni, düzenlenebilir bir taslak olur. Kaynak kitap ve yayımlanmış sürümü değişmez; beğeni, yorum, yanıt ve okuma kayıtları kopyalanmaz.'} />
      <Toast msg={toast} />
    </>
  );
}

const useShStyles = makeStyles((t) => {
  const W = writerPalette(t);
  return StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center', gap: 14, margin: 16, padding: 18, borderRadius: 22, backgroundColor: W.ink },
  heroIcon: { width: 52, height: 52, borderRadius: 26, borderWidth: 1.5, borderColor: W.gold, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { fontFamily: F.serifBold, fontSize: 20, color: W.paper },
  heroSub: { fontFamily: F.body, fontSize: 12.5, lineHeight: 18, color: '#E6D6BC', marginTop: 3 },
  h: { fontFamily: F.serifBold, fontSize: 20, color: W.ink, marginHorizontal: 18, marginTop: 22, marginBottom: 10 },
  stats: { flexDirection: 'row', gap: 7, marginHorizontal: 16, marginBottom: 12 },
  stat: { flex: 1, minWidth: 0, alignItems: 'center', paddingVertical: 9, borderRadius: 12, backgroundColor: W.paper, borderWidth: 1, borderColor: W.line },
  statValue: { fontFamily: F.serifBold, fontSize: 16, color: W.ink },
  statLabel: { fontFamily: F.body, fontSize: 10, color: W.muted },
  search: { minHeight: 44, marginHorizontal: 16, marginBottom: 8, borderRadius: 12, borderWidth: 1, borderColor: W.line, backgroundColor: W.paper, paddingHorizontal: 12, color: W.ink, fontFamily: F.body, fontSize: 14 },
  filters: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginHorizontal: 16, marginBottom: 12 },
  filter: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 11, borderRadius: 17, borderWidth: 1, borderColor: W.line, backgroundColor: W.paper },
  filterOn: { backgroundColor: W.ink, borderColor: W.ink },
  filterText: { fontFamily: F.semi, fontSize: 11, color: W.ink },
  filterTextOn: { color: W.paper },
  sort: { minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, borderRadius: 17, borderWidth: 1, borderColor: W.line, backgroundColor: W.paper },
  deletedToggle: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 9, marginHorizontal: 16, marginTop: 18, paddingHorizontal: 12, borderWidth: 1, borderColor: W.line, borderRadius: 12, backgroundColor: W.paper },
  deletedRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginBottom: 8, padding: 12, borderRadius: 14, backgroundColor: W.paper, borderWidth: 1, borderColor: W.line },
  note: { fontFamily: F.body, fontSize: 12.5, lineHeight: 18, color: W.muted, marginHorizontal: 18, marginTop: -4, marginBottom: 10 },
  book: { flexDirection: 'row', alignItems: 'center', gap: 4, marginHorizontal: 16, marginBottom: 10, padding: 8, borderRadius: 18, backgroundColor: W.paper, borderWidth: 1, borderColor: W.line },
  bookMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0, padding: 4 },
  copyAction: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderLeftWidth: 1, borderLeftColor: W.line },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginBottom: 8, padding: 12, borderRadius: 14, backgroundColor: W.paper, borderWidth: 1, borderColor: W.line },
  title: { fontFamily: F.serifBold, fontSize: 15.5, color: W.ink },
  meta: { fontFamily: F.body, fontSize: 11.5, color: W.muted },
  pill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: W.input },
  pillText: { fontFamily: F.semi, fontSize: 10, color: W.ink },
  empty: { alignItems: 'center', gap: 8, marginHorizontal: 16, padding: 26, borderRadius: 20, borderWidth: 1, borderStyle: 'dashed', borderColor: W.border },
  emptyTitle: { fontFamily: F.serifBold, fontSize: 17, color: W.ink },
  emptyText: { fontFamily: F.body, fontSize: 13, color: W.muted, textAlign: 'center' },
  });
});

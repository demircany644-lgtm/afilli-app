import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Linking, Platform, Pressable, Share, StyleSheet, View, type ViewInstance } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { makeStyles } from '@/hooks/useTheme';
import { Feather } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetAuthoredBook, getGetAuthoredBookQueryKey, useGetWriterBook, getGetWriterBookQueryKey, getGetReaderChapterQueryKey, recordReaderChapterRead, setAuthoredBookLike,
  useGetReaderBookRating, getGetReaderBookRatingQueryKey, setReaderBookRating,
  useGetReadingPosition, getGetReadingPositionQueryKey, useGetWriterCommentPath, getGetWriterCommentPathQueryKey,
  useShareParagraphBulletin, getGetBulletinsQueryKey,
  type AuthoredBook, type ReaderChapter, type ReaderParagraph, type WriterChapter,
} from '@workspace/api-client-react';
import * as Clipboard from 'expo-clipboard';
import { getReaderParagraphs } from '@workspace/reader-core';
import { F, tap } from '@/components/ui';
import { MagazineScrollView, type MagazineScrollHandle } from '@/components/MagazineUI';
import { TopBar } from '@/components/bulletins/TopBar';
import { Avatar, Btn, Sheet, SheetRow, apiError, goSignIn, OFFLINE } from '@/components/bulletins/common';
import { scoped, actorRequest, useOwnerGuard, compactCount, useFocusedForeground } from '@/components/profile/hooks';
import { useCommunity } from '@/context/CommunityContext';
import { useApp } from '@/context/AppContext';
import { useWriterPalette, writerPalette, WriterCover, useCoverUri, Banner, Skeleton, FadeIn, Toast, type ToastMsg } from '@/components/writer/parts';
import { HtmlView } from '@/components/writer/HtmlView';
import { StyledNickname } from '@/components/profile/StyledNickname';
import { writerBadgeLabel } from '@/components/profile/writer-badges';
import { BookComments, DiscussionLive } from '@/components/writer/BookComments';
import { useChapterDiscussion, useReaderLike, useReaderHighlight, useChapterApplause, ParagraphBar, ParagraphThread, ChapterEnd, StaleChapterBanner, HashErrorBanner } from '@/components/writer/ReaderDiscussion';
import { CopyGuard, CopyProtectionHint } from '@/components/writer/CopyGuard';
import { chapterStats, escapeHtml, AGE_LABEL } from '@/lib/writer-text';
import { progressStore, useProgress } from '@/lib/reading-progress';
import { useSavedBookSetter } from '@/lib/book-subscriptions';
import { ReaderControls, type ReaderSurface, type ReaderTypeface } from '@/components/writer/ReaderControls';
import { useReaderSwipe } from '@/hooks/useReaderSwipe';
import { BookPromotionRequest } from '@/components/writer/BookPromotionRequest';
import { BookEntityShelf } from '@/components/writer/BookEntityShelf';
import { createBookShareDetails } from '@/lib/book-share';
import { ParagraphPhotoCard } from '@/components/bulletins/ParagraphPhotoCard';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';
const READER_COLORS: Record<ReaderSurface, { bg: string; paper: string; ink: string; muted: string; line: string }> = {
  day: { bg: '#FFF9EC', paper: '#FFFDF7', ink: '#3E2A1A', muted: '#75695C', line: '#E3D7C5' },
  night: { bg: '#211A14', paper: '#2A1F15', ink: '#EADBC4', muted: '#B9A58A', line: '#3A2C1F' },
  sepia: { bg: '#E8D7BB', paper: '#F4E7D0', ink: '#402B1D', muted: '#76614E', line: '#CBB99D' },
  gold: { bg: '#F4E9C5', paper: '#FBF1D3', ink: '#3B2A18', muted: '#80652F', line: '#D9C68D' },
};

/** Reader instance is keyed by book + live owner: an account switch remounts it with no carried-over progress. */
export default function AuthoredBookScreen() {
  const { id, preview, focusComment, chapter, quoteChapter, quoteRequest, paragraphChapter, paragraphIndex, paragraphRequest } = useLocalSearchParams<{ id: string; preview?: string; focusComment?: string; chapter?: string; quoteChapter?: string; quoteRequest?: string; paragraphChapter?: string; paragraphIndex?: string; paragraphRequest?: string }>();
  const bookId = String(id ?? '');
  const { ready, userId } = useCommunity();
  const owner = ready ? userId ?? 'guest' : 'pending';
  return <Reader key={bookId + ':' + owner} bookId={bookId} preview={preview === '1'} focusComment={focusComment ? String(focusComment) : null} notifChapter={chapter ? String(chapter) : null} quoteChapter={quoteChapter ? String(quoteChapter) : null} quoteRequest={quoteRequest ? String(quoteRequest) : null} paragraphChapter={paragraphChapter ? String(paragraphChapter) : null} paragraphIndex={paragraphIndex ? String(paragraphIndex) : null} paragraphRequest={paragraphRequest ? String(paragraphRequest) : null} />;
}

function Reader({ bookId, preview, focusComment, notifChapter, quoteChapter, quoteRequest, paragraphChapter, paragraphIndex, paragraphRequest }: { bookId: string; preview: boolean; focusComment: string | null; notifChapter: string | null; quoteChapter: string | null; quoteRequest: string | null; paragraphChapter: string | null; paragraphIndex: string | null; paragraphRequest: string | null }) {
  const W = useWriterPalette();
  const st = useStStyles();
  const { userId, ready } = useCommunity();
  const app = useApp();
  const guard = useOwnerGuard(userId);
  const qc = useQueryClient();
  const scrollRef = useRef<MagazineScrollHandle>(null);
  const scrollViewportRef = useRef<ViewInstance>(null);
  const scrollY = useRef(0);
  const pageY = useRef(0);
  const scrollToFocusTarget = useCallback((target: ViewInstance | null) => {
    if (!target) return;
    requestAnimationFrame(() => {
      target.measureInWindow((_targetX, targetY) => {
        scrollViewportRef.current?.measureInWindow((_viewportX, viewportY) => {
          scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + targetY - viewportY - 18), animated: true });
        });
      });
    });
  }, []);
  const key = scoped(getGetAuthoredBookQueryKey(bookId), userId);
  const q = useGetAuthoredBook(bookId, { query: { enabled: ready && !!bookId, queryKey: key, retry: 1 }, request: actorRequest(userId) });
  const notFound = (q.error as { status?: number } | null)?.status === 404;
  const wantPreview = !!userId && (preview || notFound);
  const w = useGetWriterBook(bookId, { query: { enabled: ready && wantPreview, queryKey: scoped(getGetWriterBookQueryKey(bookId), userId), retry: false }, request: actorRequest(userId) });
  const draft = wantPreview && w.data ? w.data : null;
  const book = q.data;
  const [surface, setSurface] = useState<ReaderSurface>('day');
  const [typeface, setTypeface] = useState<ReaderTypeface>('sans');
  const [lineSpacing, setLineSpacing] = useState(1.65);
  const night = surface === 'night';
  const [fontSize, setFontSize] = useState(17);
  const [reading, setReading] = useState(false);
  const likeLock = useRef(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [likeErr, setLikeErr] = useState<string | null>(null);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingErr, setRatingErr] = useState<string | null>(null);
  const ratingKey = scoped(getGetReaderBookRatingQueryKey(bookId), userId);
  const bookRating = useGetReaderBookRating(bookId, {
    query: { enabled: ready && !!book?.published && !draft, queryKey: ratingKey, refetchInterval: 15_000 },
    request: actorRequest(userId),
  });

  const chapters: WriterChapter[] = useMemo(() => {
    if (draft) return draft.document.chapters;
    if (!book) return [];
    const pub = (book.chapters ?? []).filter((c) => c.status === 'published');
    if (pub.length) return pub;
    if (book.body?.trim()) return [{ id: 'legacy', title: book.title, status: 'published', html: book.body.split(/\n{2,}/).map((p) => '<p>' + escapeHtml(p).replace(/\n/g, '<br>') + '</p>').join('') }];
    return [];
  }, [draft, book]);
  const realChapters = chapters.length > 0 && chapters[0].id !== 'legacy';

  // Durable progress: only published reader truth, only for a signed-in owner, never for draft preview.
  const progressOn = ready && !!userId && !!book && !draft && !wantPreview && realChapters;
  const progress = useProgress(userId, bookId);
  const [queueReady, setQueueReady] = useState(false);
  useEffect(() => {
    if (!progressOn || !userId) return;
    let alive = true;
    void progressStore.settled(userId, bookId).then(() => { if (alive) setQueueReady(true); });
    return () => { alive = false; };
  }, [progressOn, userId, bookId]);
  const posKey = scoped(getGetReadingPositionQueryKey(bookId), userId);
  const pos = useGetReadingPosition(bookId, { query: { enabled: progressOn && queueReady, queryKey: posKey, retry: 1, staleTime: 0, refetchOnMount: 'always' }, request: actorRequest(userId) });

  const [chId, setChId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [missing, setMissing] = useState(false);
  const lastSaved = useRef<string | null>(null);
  const [hydrateError, setHydrateError] = useState<string | null>(null);
  const [hydrateAttempt, setHydrateAttempt] = useState(0);
  useEffect(() => {
    if (hydrated || chapters.length === 0) return;
    if (!progressOn) {
      // Guests, drafts and legacy single-body books read locally without server progress.
      if (!q.isLoading && (!wantPreview || !w.isLoading)) setChId((c) => c ?? chapters[0].id);
      return;
    }
    if (pos.isError) { setChId(c => c ?? chapters[0].id); return; }
    if (!pos.data || !pos.isFetchedAfterMount || pos.isFetching || !queueReady || !userId) return;
    const position = pos.data;
    let alive = true;
    void (async () => {
      const pending = await progressStore.pending(userId, bookId);
      if (!alive || !guard()) return;
      const validPending = pending && chapters.some(c => c.id === pending.chapterId);
      const saved = position.chapterId && chapters.some(c => c.id === position.chapterId) ? position.chapterId : null;
      if (pending && !validPending) await progressStore.discard(userId, bookId, pending);
      if (!alive || !guard()) return;
      progressStore.seed(userId, bookId, position.resumed ? saved : null);
      lastSaved.current = validPending ? pending.chapterId : position.resumed ? saved : null;
      setMissing(position.chapterMissing || !!pending && !validPending);
      setChId(validPending ? pending.chapterId : saved ?? chapters[0].id);
      setHydrateError(null); setHydrated(true);
      if (validPending) void progressStore.request(userId, bookId, pending.chapterId);
    })().catch(e => {
      if (alive && guard()) { setHydrateError(apiError(e, 'Cihazdaki okuma konumu alınamadı.')); setChId(c => c ?? chapters[0].id); }
    });
    return () => { alive = false; };
  }, [hydrated, chapters, progressOn, pos.data, pos.isError, pos.isFetching, pos.isFetchedAfterMount, queueReady, userId, bookId, guard, hydrateAttempt, q.isLoading, wantPreview, w.isLoading]);
  const saveState: SaveState = progress.status === 'paused' ? 'error' : progress.status;
  const saveErr = progress.error ?? progress.storageError ?? (progress.status === 'paused' ? 'Konum hesabın yeniden açıldığında gönderilecek.' : null);
  const lastKnownChapter = progress.desired ?? lastSaved.current;
  const persist = (cid: string) => {
    if (hydrated && progressOn && userId && cid !== 'legacy' && guard()) void progressStore.request(userId, bookId, cid);
  };

  const cur = chapters.find((c) => c.id === chId) ?? null;
  const curIdx = cur ? chapters.indexOf(cur) : -1;
  const readerParagraphs = useMemo(() => cur ? getReaderParagraphs(cur.html) : [], [cur?.html]);
  const select = (id: string, scroll = true) => {
    if (progressOn && !hydrated && !pos.isError && !hydrateError) return;
    setChId(id); setMissing(false);
    persist(id);
    if (scroll) requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: Math.max(0, pageY.current - 12), animated: true }));
  };
  const canSelect = !(progressOn && !hydrated && !pos.isError && !hydrateError);
  const navigateChapter = (id: string) => {
    if (!canSelect || !ready || (userId && !guard()) || !chapters.some(chapter => chapter.id === id)) return false;
    select(id, false);
    setReading(true);
    // Also handle picking the already-current chapter without changing its saved position.
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: 0, animated: false }));
    return true;
  };
  const showNotificationChapter = useCallback((id: string) => {
    if (!canSelect || !ready || (userId && !guard()) || !chapters.some(chapter => chapter.id === id)) return false;
    setChId(id); setMissing(false); setReading(true);
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: 0, animated: false }));
    return true;
  }, [canSelect, ready, userId, guard, chapters]);
  const startReading = () => { tap(); if (cur) navigateChapter(cur.id); };
  useEffect(() => {
    if (!reading) return;
    const frame = requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: 0, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [reading, chId]);

  const meta = draft ? { title: draft.document.title, description: draft.document.description, genres: draft.document.genres as string[], age: draft.document.ageRating, completion: draft.document.completion, lang: draft.document.language }
    : book ? { title: book.title, description: book.description ?? '', genres: book.genres ?? [], age: book.ageRating ?? 'all', completion: book.completion ?? 'ongoing', lang: book.language ?? 'Türkçe' } : null;
  const cover = useCoverUri(draft ? draft.document.cover : book?.coverUrl ?? null, null, draft ? 'private' : 'published');
  const perChapter = useMemo(() => chapters.map((c) => chapterStats(c.html)), [chapters]);
  const stats = perChapter.reduce((a, s) => ({ words: a.words + s.words, minutes: a.minutes + s.minutes }), { words: 0, minutes: 0 });
  const swipeHandlers = useReaderSwipe({
    index: curIdx, count: chapters.length, disabled: !canSelect || !cur || !ready,
    onSelectIndex: index => { const chapter = chapters[index]; if (chapter) { tap(); navigateChapter(chapter.id); } },
  });
  const chapterOptions = useMemo(() => chapters.map((chapter, index) => ({
    id: chapter.id, title: chapter.title, status: chapter.status, minutes: perChapter[index]?.minutes,
  })), [chapters, perChapter]);

  const like = async () => {
    if (!book || !userId) { goSignIn(); return; }
    if (likeLock.current) return;
    likeLock.current = true;
    setLikeBusy(true); setLikeErr(null);
    try {
      const next = await setAuthoredBookLike(bookId, { liked: !book.liked }, actorRequest(userId));
      if (guard()) qc.setQueryData<AuthoredBook>(key, next);
    } catch (e) { if (guard()) setLikeErr(apiError(e, 'Beğeni kaydedilemedi.')); } finally { likeLock.current = false; if (guard()) setLikeBusy(false); }
  };
  const shareBook = async () => {
    if (!book || draft) return;
    const details = createBookShareDetails({
      id: bookId,
      title: book.title,
      authorHandle: book.author.nickname,
      cover: book.coverUrl ?? book.cover ?? '',
    });
    try {
      await Share.share({ title: details.title, message: Platform.OS === 'ios' ? details.message : details.text,
        ...(Platform.OS === 'ios' ? { url: details.shareUrl } : {}) }, { dialogTitle: 'Kitabı paylaş' });
    } catch {
      await Linking.openURL(details.canonicalUrl).catch(() => undefined);
    }
  };
  const rateBook = async (rating: number) => {
    if (!book || !book.published || draft) return;
    if (!userId) { goSignIn(); return; }
    if (book.author.id === userId) { setRatingErr('Yazar kendi kitabına puan veremez.'); return; }
    if (ratingBusy || !guard()) return;
    setRatingBusy(true); setRatingErr(null);
    try {
      const result = await setReaderBookRating(bookId, { rating }, actorRequest(userId));
      if (guard()) qc.setQueryData(ratingKey, result);
    } catch (error) {
      if (guard()) setRatingErr(apiError(error, 'Kitap puanı kaydedilemedi.'));
    } finally {
      if (guard()) setRatingBusy(false);
    }
  };
  const saved = app.isSaved(bookId);
  const saver = useSavedBookSetter();
  const bookmarkBusy = saver.busyId === bookId;
  const bookmarkErr = saver.error?.id === bookId ? saver.error.message : null;
  // Server subscription first; the local bookmark flips only after success.
  const bookmark = () => { tap(); void saver.set(bookId, !saved); };
  // Notification deep link: offered only after reading position settles, never auto-switched.
  const [chapterDismissed, setChapterDismissed] = useState(false);
  const positionSettled = !progressOn || hydrated || pos.isError || !!hydrateError;
  const notifTarget = notifChapter && !focusComment && !chapterDismissed && positionSettled && chId ? chapters.find((c) => c.id === notifChapter) ?? null : null;
  const openedQuoteChapter = useRef<string | null>(null);
  useEffect(() => {
    const requestKey = quoteRequest ?? quoteChapter;
    if (!quoteChapter || !requestKey || openedQuoteChapter.current === requestKey || !positionSettled || !chId) return;
    const target = chapters.find((chapter) => chapter.id === quoteChapter);
    if (!target) {
      openedQuoteChapter.current = requestKey;
      return;
    }
    if (target.id === chId) {
      openedQuoteChapter.current = requestKey;
      return;
    }
    if (!canSelect || !ready || (userId && !guard())) return;
    openedQuoteChapter.current = requestKey;
    navigateChapter(target.id);
  }, [quoteChapter, quoteRequest, chapters, positionSettled, chId, canSelect, ready, userId, guard, navigateChapter]);
  const readerColors = READER_COLORS[surface];
  const bg = surface === 'day' ? W.cream : readerColors.bg;
  const loading = !ready || q.isLoading || (wantPreview && w.isLoading);
  const positionFailed = progressOn && !hydrated && (pos.isError || !!hydrateError);
  const positionPending = progressOn && !hydrated && !positionFailed;
  const resumeLabel = progressOn && hydrated && lastKnownChapter && curIdx > 0 ? 'Okumaya devam et' : 'Oku';
  const nightInk = { color: surface === 'day' ? W.ink : readerColors.ink };

  // Public snapshots only; older books also receive stable released chapter IDs.
  const focused = useFocusedForeground();
  const discussable = !!book?.published && !draft && !!cur && cur.id !== 'legacy' && !positionPending;
  const live = focused && discussable;
  const disc = useChapterDiscussion({
    bookId, chapterId: discussable && cur ? cur.id : null, html: discussable && cur ? cur.html : null, enabled: discussable, live,
    onStale: () => { void q.refetch(); },
  });
  const likes = useReaderLike(bookId, discussable && cur ? cur.id : null, disc.key);
  const highlights = useReaderHighlight(bookId, discussable && cur ? cur.id : null, disc.key);
  const applause = useChapterApplause(bookId, discussable && cur ? cur.id : null, disc.key);
  const [openPara, setOpenPara] = useState<string | null>(null);
  const [selectedReaderParagraph, setSelectedReaderParagraph] = useState<{ path: string; index: number; text: string } | null>(null);
  const [previewParagraph, setPreviewParagraph] = useState<{ index: number; text: string; chapterId: string } | null>(null);
  const [shareToast, setShareToast] = useState<ToastMsg>(null);
  const [focusParagraphPath, setFocusParagraphPath] = useState<string | null>(null);
  const shareParagraph = useShareParagraphBulletin();
  const focusRequestHandled = useRef<string | null>(null);
  const [chapterReadError, setChapterReadError] = useState<string | null>(null);
  const [chapterReadAttempt, setChapterReadAttempt] = useState(0);
  const [chapterOpen, setChapterOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [openArchived, setOpenArchived] = useState<string | null>(null);
  useEffect(() => { setOpenPara(null); setSelectedReaderParagraph(null); setFocusParagraphPath(null); setChapterReadError(null); setChapterOpen(false); setArchivedOpen(false); setOpenArchived(null); }, [chId]);
  useEffect(() => {
    if (!reading || !discussable || !userId || !cur || !guard()) return;
    let alive = true;
    setChapterReadError(null);
    void recordReaderChapterRead(bookId, cur.id, actorRequest(userId)).then(result => {
      if (alive && guard()) qc.setQueryData<ReaderChapter>(scoped(getGetReaderChapterQueryKey(bookId, cur.id), userId), result);
    }).catch(error => {
      if (alive && guard()) setChapterReadError(apiError(error, 'Bölüm okuması kaydedilemedi.'));
    });
    return () => { alive = false; };
  }, [reading, discussable, userId, cur?.id, bookId, guard, qc, chapterReadAttempt]);
  useEffect(() => {
    const index = paragraphIndex === null ? Number.NaN : Number(paragraphIndex);
    const requestKey = paragraphRequest ?? `${paragraphChapter}:${paragraphIndex}`;
    if (!paragraphChapter || !Number.isInteger(index) || index < 0 || !positionSettled || !chId || !cur || !requestKey) return;
    const target = chapters.find((chapter) => chapter.id === paragraphChapter);
    if (!target) return;
    if (target.id !== chId) {
      if (canSelect && ready && (!userId || guard())) navigateChapter(target.id);
      return;
    }
    if (focusRequestHandled.current === requestKey) return;
    const selected = getReaderParagraphs(cur.html)[index];
    if (!selected) return;
    focusRequestHandled.current = requestKey;
    setReading(true);
    setFocusParagraphPath(selected.path);
  }, [paragraphChapter, paragraphIndex, paragraphRequest, positionSettled, chId, cur, chapters, canSelect, ready, userId, guard, navigateChapter]);
  const refreshCounts = () => { void qc.invalidateQueries({ queryKey: key }); void disc.q.refetch(); };
  // Comment notifications open the target chapter and discussion without changing saved reading progress.
  const focusPath = useGetWriterCommentPath(focusComment ?? '', { query: { enabled: ready && !!focusComment, queryKey: scoped(getGetWriterCommentPathQueryKey(focusComment ?? ''), userId) }, request: actorRequest(userId) });
  const focusTarget = focusPath.data?.find(c => c.id === focusComment) ?? null;
  const focusHandled = useRef<{ id: string | null; handled: boolean }>({ id: null, handled: false });
  useEffect(() => {
    if (focusHandled.current.id !== focusComment) focusHandled.current = { id: focusComment, handled: false };
    if (!focusComment || focusHandled.current.handled || !focusTarget || !cur || focusTarget.bookId !== bookId) return;
    if (focusTarget.chapterId === null) {
      focusHandled.current.handled = true;
      return;
    }
    if (focusTarget.chapterId !== cur.id) {
      if (canSelect) showNotificationChapter(focusTarget.chapterId);
      return;
    }
    if (!disc.matched || !disc.meta) return;
    focusHandled.current.handled = true;
    const pid = focusTarget.paragraphId;
    if (!pid) { setChapterOpen(true); return; }
    if (disc.meta.paragraphs.some(p => p.id === pid && !p.archived)) setOpenPara(pid);
    else if (disc.meta.archived.some(p => p.id === pid)) { setArchivedOpen(true); setOpenArchived(pid); }
  }, [focusComment, focusTarget, cur, disc.matched, disc.meta, bookId, canSelect, showNotificationChapter]);
  const annotate = disc.matched && cur ? (path: string, el: React.ReactNode) => {
    const p = disc.byPath.get(path);
    if (!p) return el;
    const open = openPara === p.id;
    return (
        <View style={p.highlighted ? { borderLeftWidth: 3, borderLeftColor: W.gold, backgroundColor: night ? readerColors.bg : W.cream, borderRadius: 8, paddingLeft: 8 } : undefined}>
        {el}
          <ParagraphBar p={p} open={open} night={night} busy={likes.busy.has(p.id)} highlightBusy={highlights.busy.has(p.id)}
            error={likes.err?.id === p.id ? likes.err.text : highlights.err?.id === p.id ? highlights.err.text : null}
            onToggle={() => setOpenPara(open ? null : p.id)} onLike={() => { void likes.like(p.id, !p.liked); }}
            onHighlight={() => { void highlights.highlight(p.id, !p.highlighted); }} />
        {open ? <ParagraphThread bookId={bookId} chapterId={cur.id} p={p} night={night} onClose={() => setOpenPara(null)} onCount={refreshCounts} focusId={focusComment} onFocusTarget={scrollToFocusTarget} /> : null}
      </View>
    );
  } : undefined;
  const requestParagraphActions = (path: string) => {
    const index = readerParagraphs.findIndex((paragraph) => paragraph.path === path);
    const paragraph = readerParagraphs[index];
    if (paragraph) setSelectedReaderParagraph({ path, index, text: paragraph.text });
  };
  const openSelectedParagraph = () => {
    const selected = selectedReaderParagraph;
    setSelectedReaderParagraph(null);
    const paragraph = selected ? disc.byPath.get(selected.path) : null;
    if (paragraph && disc.matched && disc.meta?.paragraphs.some(item => item.id === paragraph.id && !item.archived)) setOpenPara(paragraph.id);
  };
  const copySelectedParagraph = async () => {
    const selected = selectedReaderParagraph;
    if (!selected) return;
    try {
      await Clipboard.setStringAsync(selected.text);
      setShareToast({ text: 'Paragraf kopyalandı.', tone: 'ok', at: Date.now() });
    } catch {
      setShareToast({ text: 'Paragraf kopyalanamadı.', tone: 'err', at: Date.now() });
    }
    setSelectedReaderParagraph(null);
  };
  const confirmParagraphShare = async () => {
    if (!previewParagraph || !userId) {
      setShareToast({ text: 'Paylaşmak için giriş yapmalısın.', tone: 'warn', at: Date.now() });
      return;
    }
    try {
      const result = await shareParagraph.mutateAsync({
        data: {
          bookId,
          chapterId: previewParagraph.chapterId,
          paragraphIndex: previewParagraph.index,
          paragraphText: previewParagraph.text,
          sourcePlatform: Platform.OS === 'web' ? 'web' : 'app',
        },
      });
      setPreviewParagraph(null);
      await qc.invalidateQueries({ queryKey: getGetBulletinsQueryKey() });
      setShareToast({ text: result.alreadyShared ? 'Bu paragraf zaten paylaşılmış.' : 'Bültenlerde paylaşıldı.', tone: result.alreadyShared ? 'warn' : 'ok', at: Date.now() });
      router.replace(result.alreadyShared ? '/bultenler?shared=exists' : '/bultenler?shared=1');
    } catch (error) {
      setShareToast({ text: apiError(error, 'Paragraf paylaşılamadı.'), tone: 'err', at: Date.now() });
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: bg }}>
      {!reading || !meta || chapters.length === 0 ? <TopBar title={draft ? 'Taslak önizleme' : 'Kitap'} backTo="/library" icons={false} /> : null}
      {meta && chapters.length > 0 ? <ReaderControls
        chapters={chapterOptions} currentId={chId} disabled={!canSelect} fontSize={fontSize}
        surface={surface} typeface={typeface} lineSpacing={lineSpacing} reading={reading} bookTitle={meta.title || 'Adsız kitap'} onSelect={navigateChapter}
        onFontChange={delta => setFontSize(size => Math.max(14, Math.min(28, size + delta)))}
        onSurfaceChange={setSurface} onTypefaceChange={setTypeface} onLineSpacingChange={setLineSpacing}
        onDetails={() => { setReading(false); requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: 0, animated: false })); }}
      /> : null}
      <View ref={scrollViewportRef} style={{ flex: 1 }}>
      <MagazineScrollView ref={scrollRef} contentContainerStyle={st.wrap} onScroll={(event) => { scrollY.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}>
        {loading ? <View style={{ gap: 12 }}><Skeleton h={260} /><Skeleton h={400} /></View>
          : !meta ? (
            <View style={st.empty}>
              <Feather name="book" size={28} color={W.danger} />
              <Text style={st.title}>{notFound ? 'Bu kitap bulunamadı ya da yayında değil.' : apiError(q.error, OFFLINE)}</Text>
              <Btn label="Tekrar dene" icon="refresh-cw" onPress={() => { void q.refetch(); if (wantPreview) void w.refetch(); }} />
            </View>
          ) : (
            <FadeIn>
              {draft ? <Banner icon="eye-off" tone="info" title="Taslak önizleme" text="Bunu yalnızca sen görüyorsun. Okuma konumu kaydedilmez. Okurlar yalnızca yayımladığın bölümleri görür.">
                <Btn label="Düzenle" icon="edit-3" ghost onPress={() => router.push({ pathname: '/write', params: { book: bookId } })} /></Banner> : null}
              <View style={[st.hero, reading && { display: 'none' }]}>
                <WriterCover uri={cover} title={meta.title} author={draft ? undefined : book?.author.nickname} w={150} adult={meta.age === '18'} completed={meta.completion === 'completed'} copyrighted={!!book?.published && !draft} />
                <Text style={[st.title, nightInk]} accessibilityRole="header">{meta.title || 'Adsız kitap'}</Text>
                {book && !draft ? <Pressable accessibilityRole="link" accessibilityLabel={book.author.nickname + ' profilini aç'} onPress={() => router.push(('/people/' + book.author.id) as never)} style={st.byline}><Avatar person={book.author} size={26} /><StyledNickname style={[st.author, nightInk]} color={book.author.premiumNameColor} effect={book.author.premiumNameEffect} staff={book.author.staff} usernameColor={book.author.usernameColor}>{book.author.nickname}{writerBadgeLabel(book.author.writerBadges, book.author.purchasedWriterBadges) ? ' · ' + writerBadgeLabel(book.author.writerBadges, book.author.purchasedWriterBadges) : ''}</StyledNickname></Pressable> : null}
                {book?.published && !draft ? <View testID="book-copyright-notice" style={st.copyrightNotice}>
                  <Text style={st.copyrightMark}>©</Text>
                  <Text style={[st.copyrightText, nightInk]}>Bu eser telif hakları kapsamında korunmaktadır.</Text>
                </View> : null}
                <Text style={st.meta}>{[...meta.genres, AGE_LABEL[meta.age] ?? meta.age, meta.lang, meta.completion === 'completed' ? 'Tamamlandı' : 'Devam ediyor'].join(' · ')}</Text>
                <Text style={st.meta}>{chapters.length} bölüm · {stats.words.toLocaleString('tr-TR')} kelime · {stats.minutes} dk</Text>
                {meta.description ? <Text style={[st.desc, nightInk]}>{meta.description}</Text> : null}
                {book && !draft ? <BookEntityShelf characters={book.characters ?? []} locations={book.locations ?? []} night={night} /> : null}

                {chapters.length > 0 ? (
                  <View style={st.cta}>
                    <Pressable testID="book-read" accessibilityRole="button" accessibilityLabel={resumeLabel + (cur ? ', ' + cur.title : '')} disabled={!cur}
                      onPress={startReading} style={({ pressed }) => [st.readBtn, { opacity: !cur ? 0.5 : pressed ? 0.85 : 1 }]}>
                      <Feather name="book-open" size={18} color={W.paper} />
                      <Text style={st.readText}>{resumeLabel}</Text>
                    </Pressable>
                    {book && !draft ? (
                      <Pressable testID="book-save" accessibilityRole="button" accessibilityState={{ selected: saved, disabled: !app.ready, busy: bookmarkBusy }} accessibilityLabel={saved ? 'Kaydı kaldır' : 'Kaydet'}
                        disabled={!app.ready || bookmarkBusy} onPress={bookmark} style={({ pressed }) => [st.saveBtn, saved && st.saveOn, { opacity: !app.ready || bookmarkBusy ? 0.5 : pressed ? 0.7 : 1 }]}>
                        <Feather name="bookmark" size={17} color={saved ? W.paper : W.ink} />
                        <Text style={[st.saveText, saved && { color: W.paper }]}>{bookmarkBusy ? (saved ? 'Kaldırılıyor' : 'Kaydediliyor') : saved ? 'Kaydedildi' : 'Kaydet'}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
                {cur && progressOn && hydrated && lastKnownChapter ? <Text style={st.meta}>Kaldığın yer: {curIdx + 1}. {cur.title}</Text> : null}
                {bookmarkErr || app.storageError ? <Text style={st.err} accessibilityLiveRegion="polite">{bookmarkErr ?? app.storageError}</Text> : null}

                {book && !draft ? (
                  <View style={st.actions}>
                    <Pressable testID="book-like" accessibilityRole="button" accessibilityState={{ selected: !!book.liked, busy: likeBusy }} accessibilityLabel={book.liked ? 'Beğeniyi geri al' : 'Beğen'}
                      disabled={likeBusy} onPress={() => { tap(); void like(); }} style={({ pressed }) => [st.likeBtn, book.liked && st.likeOn, pressed && { opacity: 0.7 }]}>
                      <Feather name="heart" size={16} color={book.liked ? W.paper : W.ink} />
                      <Text style={[st.likeText, book.liked && { color: W.paper }]}>{book.liked ? 'Beğendin' : 'Beğen'} · {compactCount(book.likeCount ?? 0)}</Text>
                    </Pressable>
                    <Pressable testID="book-share" accessibilityRole="button" accessibilityLabel="Kitabı paylaş"
                      onPress={() => { tap(); void shareBook(); }} style={({ pressed }) => [st.saveBtn, { opacity: pressed ? 0.7 : 1 }]}>
                      <Feather name="share-2" size={16} color={W.ink} /><Text style={st.saveText}>Paylaş</Text>
                    </Pressable>
                    <View style={st.stat} accessible accessibilityLabel={(book.readCount ?? 0) + ' okuma'}><Feather name="eye" size={15} color={W.muted} /><Text style={st.meta}>{compactCount(book.readCount ?? 0)}</Text></View>
                    <View style={st.stat} accessible accessibilityLabel={(book.commentCount ?? 0) + ' yorum'}><Feather name="message-circle" size={15} color={W.muted} /><Text style={st.meta}>{compactCount(book.commentCount ?? 0)}</Text></View>
                    {book.canEdit ? <Btn label="Düzenle" icon="edit-3" ghost onPress={() => router.push({ pathname: '/write', params: { book: bookId } })} /> : null}
                  </View>
                ) : null}
                {book?.published && !draft ? (
                  <View style={st.rating} testID="book-rating">
                    <Text style={st.ratingTitle}>Okur puanı</Text>
                    <View style={st.ratingStars} accessibilityRole="radiogroup" accessibilityLabel="Kitaba yıldız puanı ver">
                      {[1, 2, 3, 4, 5].map(value => (
                        <Pressable key={value} testID={`book-rating-${value}`} accessibilityRole="button"
                          accessibilityState={{ selected: bookRating.data?.rating === value, disabled: ratingBusy || book.author.id === userId, busy: ratingBusy }}
                          accessibilityLabel={`${value} yıldız ver`} disabled={ratingBusy || book.author.id === userId}
                          onPress={() => { tap(); void rateBook(value); }} style={({ pressed }) => [st.ratingStar, { opacity: ratingBusy ? 0.5 : pressed ? 0.65 : 1 }]}>
                          <Feather name="star" size={20} color={bookRating.data?.rating != null && bookRating.data.rating >= value ? W.gold : W.muted} />
                        </Pressable>
                      ))}
                      <Text style={st.ratingSummary}>
                        {bookRating.data?.ratingCount ? `${bookRating.data.averageRating.toFixed(1)} · ${compactCount(bookRating.data.ratingCount)} puan` : 'Henüz puan yok'}
                      </Text>
                    </View>
                    {!userId ? <Text style={st.meta}>Puan vermek için giriş yap.</Text> : null}
                    {book.author.id === userId ? <Text style={st.meta}>Yazar kendi kitabına puan veremez.</Text> : null}
                    {ratingErr ? <Text style={st.err} accessibilityLiveRegion="polite">{ratingErr}</Text> : null}
                  </View>
                ) : null}
                {likeErr ? <Text style={st.err}>{likeErr}</Text> : null}
              </View>
              {!reading && book?.canEdit && book.published && !draft ? <BookPromotionRequest bookId={bookId} /> : null}

              {missing ? <Banner testID="resume-missing" icon="info" tone="warn" title="Kaldığın bölüm artık yayında değil" text="Yazar o bölümü kaldırmış ya da taslağa almış. Okunabilir bir bölümden devam ediyorsun." /> : null}
              {positionFailed ? (
                <Banner testID="resume-error" icon="cloud-off" tone="warn" title="Kaldığın yer alınamadı" text={hydrateError ?? 'Okuyabilirsin, ancak konum alınana kadar ilerlemen kaydedilmez; böylece önceki konumun silinmez.'}>
                  <Btn label="Tekrar dene" ghost testID="resume-retry" onPress={() => { setHydrateError(null); setHydrateAttempt(n => n + 1); void pos.refetch(); }} />
                </Banner>
              ) : null}

              {notifTarget && notifTarget.id !== chId ? (
                <Banner testID="notification-chapter" icon="bell" tone="info" title="Bildirimdeki bölüm" text={(chapters.indexOf(notifTarget) + 1) + '. ' + (notifTarget.title || 'Adsız bölüm')}>
                  <Btn label="Bildirimin bölümüne git" testID="notification-chapter-go" icon="book-open" onPress={() => { tap(); if (navigateChapter(notifTarget.id)) setChapterDismissed(true); }} />
                  <Btn label="Burada kal" ghost onPress={() => setChapterDismissed(true)} />
                </Banner>
              ) : null}
              <View onLayout={(e) => { pageY.current = e.nativeEvent.layout.y; }} style={[st.page, { backgroundColor: surface === 'day' ? W.paper : readerColors.paper, borderColor: surface === 'day' ? W.line : readerColors.line }]}>
                <View style={st.pageHead}>
                  <Text style={[st.chTitle, nightInk]}>{cur?.title ?? ''}</Text>
                </View>
                {cur?.image ? <ChapterPhoto image={cur.image} privatePreview={!!draft} /> : null}
              {progressOn ? <SaveLine state={saveState} err={saveErr} onRetry={() => { if (userId && guard()) progressStore.retry(userId, bookId); }} /> : null}
                {discussable && disc.hashError ? <HashErrorBanner text={disc.hashError} onRetry={disc.retryHash} /> : null}
                {discussable && disc.mismatch ? <StaleChapterBanner busy={q.isFetching} onReload={() => { void q.refetch(); void disc.q.refetch(); }} /> : null}
                <View testID="reader-chapter-body" {...swipeHandlers}>
                {positionPending || !cur ? <View style={{ gap: 10 }} accessibilityLabel="Kaldığın yer yükleniyor"><Skeleton h={18} /><Skeleton h={18} /><Skeleton h={18} /></View>
                  : !perChapter[curIdx]?.empty || /<img\b/i.test(cur.html) ? <HtmlView html={cur.html} night={night} fontSize={fontSize} typeface={typeface} lineSpacing={lineSpacing}
                    inkColor={surface === 'day' ? W.ink : readerColors.ink} owner={userId} privatePreview={!!draft} annotate={annotate}
                    onParagraphLongPress={cur && !positionPending ? requestParagraphActions : undefined}
                    focusPath={focusParagraphPath}
                    onFocusParagraph={focusParagraphPath ? scrollToFocusTarget : undefined} />
                  : <Text style={st.meta}>Bu bölümde henüz metin yok.</Text>}
                </View>
                {chapters.length > 1 ? <Text style={st.meta}>Sonraki bölüm için sağa, önceki bölüm için sola kaydır.</Text> : null}
                {chapters.length > 1 && cur ? (
                  <View style={st.nav}>
                    <Btn label="Önceki" testID="authored-prev" icon="chevron-left" ghost disabled={!canSelect || curIdx <= 0} onPress={() => navigateChapter(chapters[curIdx - 1].id)} style={{ flex: 1 }} />
                    <Btn label="Sonraki" testID="authored-next" icon="chevron-right" ghost disabled={!canSelect || curIdx >= chapters.length - 1} onPress={() => navigateChapter(chapters[curIdx + 1].id)} style={{ flex: 1 }} />
                  </View>
                ) : null}
                <CopyProtectionHint />
              </View>
              <DiscussionLive value={live}>
                {discussable && cur ? <ChapterEnd bookId={bookId} chapterId={cur.id} chapterTitle={cur.title} disc={disc} likes={likes} applause={applause} highlights={highlights} onCount={refreshCounts} night={night} focusId={focusComment} onFocusTarget={scrollToFocusTarget}
                  readError={chapterReadError} onRetryRead={() => setChapterReadAttempt(attempt => attempt + 1)}
                  chapterOpen={chapterOpen} setChapterOpen={setChapterOpen} archivedOpen={archivedOpen} setArchivedOpen={setArchivedOpen}
                  openArchived={openArchived} setOpenArchived={setOpenArchived} /> : null}
                {book && !draft ? <BookComments key={bookId} bookId={bookId} focusId={focusComment} onFocusTarget={scrollToFocusTarget} onCount={refreshCounts} /> : null}
              </DiscussionLive>
            </FadeIn>
          )}
      </MagazineScrollView>
      </View>
      <Sheet visible={!!selectedReaderParagraph} onClose={() => setSelectedReaderParagraph(null)} title="Paragraf seçenekleri" testID="paragraph-long-press-menu">
        <SheetRow icon="copy" label="Paragrafı kopyala" testID="paragraph-long-press-copy" onPress={() => { void copySelectedParagraph(); }} />
        {discussable ? <SheetRow icon="image" label="Bültenlerde Fotoğraf Olarak Paylaş" testID="paragraph-long-press-share" onPress={() => {
          if (!userId) {
            setSelectedReaderParagraph(null);
            setShareToast({ text: 'Paylaşmak için giriş yapmalısın.', tone: 'warn', at: Date.now() });
            return;
          }
          if (selectedReaderParagraph && selectedReaderParagraph.text.length > 10_000) {
            setSelectedReaderParagraph(null);
            setShareToast({ text: 'Paragraf, paylaşım için en fazla 10.000 karakter olabilir.', tone: 'warn', at: Date.now() });
            return;
          }
          if (selectedReaderParagraph && cur) {
            setPreviewParagraph({ index: selectedReaderParagraph.index, text: selectedReaderParagraph.text, chapterId: cur.id });
          }
          setSelectedReaderParagraph(null);
        }} /> : null}
        {disc.matched && selectedReaderParagraph && disc.byPath.has(selectedReaderParagraph.path) ? (
          <SheetRow icon="message-circle" label="Bu kısma yorum yap" testID="paragraph-long-press-comment" onPress={openSelectedParagraph} />
        ) : null}
      </Sheet>
      <Sheet visible={!!previewParagraph} onClose={() => setPreviewParagraph(null)} title="Bülten önizlemesi" testID="paragraph-share-preview">
        {previewParagraph && cur ? (
          <View style={{ gap: 12, paddingBottom: 8 }}>
            <ParagraphPhotoCard
              book={book}
              bookTitle={meta?.title ?? book?.title ?? 'Kitap'}
              chapterTitle={cur.title}
              paragraphText={previewParagraph.text}
              deepLink={`/oku?book=${encodeURIComponent(bookId)}&chapter=${encodeURIComponent(cur.id)}&paragraph=${previewParagraph.index}`}
              authorName="Sen"
              interactive={false}
              testID="paragraph-share-preview-card"
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Btn label="Vazgeç" ghost onPress={() => setPreviewParagraph(null)} testID="paragraph-share-cancel" style={{ flex: 1 }} />
              <Btn label="Onayla ve paylaş" icon="send" busy={shareParagraph.isPending} disabled={shareParagraph.isPending}
                onPress={() => { void confirmParagraphShare(); }} testID="paragraph-share-confirm" style={{ flex: 1 }} />
            </View>
          </View>
        ) : null}
      </Sheet>
      <Toast msg={shareToast} />
    </View>
  );
}

function ChapterPhoto({ image, privatePreview }: { image: string; privatePreview: boolean }) {
  const uri = useCoverUri(image, null, privatePreview ? 'private' : 'published');
  if (!uri) return null;
  return <Image source={{ uri }} resizeMode="cover" accessibilityLabel="Yatay bölüm fotoğrafı" testID="reader-chapter-photo"
    style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 14, marginTop: 12, marginBottom: 8, backgroundColor: '#EADFC9' }} />;
}

function SaveLine({ state, err, onRetry }: { state: SaveState; err: string | null; onRetry: () => void }) {
  const W = useWriterPalette();
  const st = useStStyles();
  if (state === 'idle') return null;
  if (state === 'error') return (
    <View style={st.saveLine} accessibilityLiveRegion="polite">
      <Feather name="alert-circle" size={13} color={W.danger} />
      <Text style={[st.saveLineText, { color: W.danger }]}>{err ?? 'Okuma konumu kaydedilemedi.'}</Text>
      <Pressable testID="position-retry" accessibilityRole="button" onPress={() => { tap(); onRetry(); }} hitSlop={8}><Text style={st.retry}>Tekrar dene</Text></Pressable>
    </View>
  );
  return (
    <View style={st.saveLine} accessibilityLiveRegion="polite">
      <Feather name={state === 'saving' ? 'loader' : 'check'} size={13} color={W.muted} />
      <Text style={st.saveLineText}>{state === 'saving' ? 'Kaldığın yer kaydediliyor…' : 'Kaldığın yer kaydedildi'}</Text>
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const W = writerPalette(t);
  return StyleSheet.create({
  wrap: { padding: 16, paddingBottom: Platform.OS === 'web' ? 94 : 60, maxWidth: 720, width: '100%', alignSelf: 'center' },
  empty: { alignItems: 'center', gap: 12, padding: 28, backgroundColor: W.paper, borderRadius: 18 },
  hero: { alignItems: 'center', gap: 8, paddingVertical: 18 },
  title: { fontFamily: F.serifBold, fontSize: 25, color: W.ink, textAlign: 'center', marginTop: 8 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  copyrightNotice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: W.border, borderRadius: 14, backgroundColor: W.paper },
  copyrightText: { fontFamily: F.body, fontSize: 11, color: W.muted },
  copyrightMark: { fontFamily: F.semi, fontSize: 14, color: W.gold },
  author: { fontFamily: F.semi, fontSize: 14, color: W.ink },
  meta: { fontFamily: F.body, fontSize: 12, color: W.muted, textAlign: 'center' },
  desc: { fontFamily: F.body, fontSize: 14, lineHeight: 21, color: W.ink, textAlign: 'center', marginTop: 4, maxWidth: 520 },
  cta: { flexDirection: 'row', gap: 10, marginTop: 10, width: '100%', maxWidth: 420 },
  readBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 52, borderRadius: 26, backgroundColor: W.ink },
  readText: { fontFamily: F.serifBold, fontSize: 18, color: W.paper, letterSpacing: 0.3 },
  saveBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, height: 52, borderRadius: 26, borderWidth: 1.5, borderColor: W.gold, backgroundColor: W.paper },
  saveOn: { backgroundColor: W.gold, borderColor: W.gold },
  saveText: { fontFamily: F.semi, fontSize: 14, color: W.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 14, marginTop: 6 },
  likeBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 38, borderRadius: 19, borderWidth: 1, borderColor: W.border, backgroundColor: W.paper },
  likeOn: { backgroundColor: W.danger, borderColor: W.danger },
  likeText: { fontFamily: F.semi, fontSize: 13, color: W.ink },
  rating: { alignItems: 'center', gap: 4, marginTop: 8 },
  ratingTitle: { fontFamily: F.semi, fontSize: 12, color: W.muted },
  ratingStars: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, flexWrap: 'wrap' },
  ratingStar: { minWidth: 38, minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  ratingSummary: { marginLeft: 6, fontFamily: F.semi, fontSize: 12, color: W.ink },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  err: { fontFamily: F.med, fontSize: 12.5, color: W.danger, textAlign: 'center' },
  toc: { marginTop: 10, backgroundColor: W.paper, borderRadius: 18, borderWidth: 1, borderColor: W.line, paddingVertical: 6, overflow: 'hidden' },
  tocHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
  tocTitle: { flex: 1, fontFamily: F.serifBold, fontSize: 18, color: W.ink },
  tocRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 48, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: W.line },
  tocOn: { backgroundColor: W.ink },
  tocNum: { fontFamily: F.semi, fontSize: 12, color: W.gold, width: 22 },
  tocName: { flex: 1, fontFamily: F.med, fontSize: 14, color: W.ink, paddingVertical: 10 },
  tocMin: { fontFamily: F.body, fontSize: 11.5, color: W.muted },
  nightCard: { backgroundColor: '#2A1F15', borderColor: '#3A2C1F' },
  page: { marginTop: 12, backgroundColor: W.paper, borderRadius: 18, padding: 20, borderWidth: 1, borderColor: W.line },
  pageHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  chTitle: { flex: 1, fontFamily: F.serifBold, fontSize: 20, color: W.ink },
  saveLine: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12, flexWrap: 'wrap' },
  saveLineText: { fontFamily: F.body, fontSize: 11.5, color: W.muted },
  retry: { fontFamily: F.semi, fontSize: 12, color: W.ink, textDecorationLine: 'underline' },
  nav: { flexDirection: 'row', gap: 10, marginTop: 18 },
  });
});

import React, { useMemo, useState } from 'react';
import { Alert, Linking, Pressable, Share, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Feather } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import { randomUUID } from 'expo-crypto';
import { makeStyles } from '@/hooks/useTheme';
import {
  getGetWriterBookQueryKey, getGetWriterSeriesQueryKey, getGetWriterShareRankingQueryKey,
  getGetWriterAudioAccessQueryKey, useGetWriterBook, useGetWriterSeries, useGetWriterShareRanking,
  useGetWriterAudioAccess, useCreateWriterSeries, useSetWriterBookSeries, useRequestWriterBookReview,
  useRecordWriterShareIntent, useImportWriterDocument, useRequestWriterUpload, useCompleteWriterUpload,
  type WriterUploadInputContentType,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { F, tap } from '@/components/ui';
import { Btn, apiError } from '@/components/bulletins/common';
import { scoped } from '@/components/profile/hooks';
import { useCommunity } from '@/context/CommunityContext';
import { useWriterPalette, writerPalette, Banner, type ToastMsg } from '@/components/writer/parts';
import type { WriterBookApi } from '@/components/writer/useWriterBook';
import { BOOK_SHARE_ORIGIN } from '@/lib/book-share';

const THEMES = ['Düşmandan Aşka', 'Arkadaştan Aşka', 'Çocukluk Aşkı', 'Sahte Sevgililik', 'Anlaşmalı Evlilik', 'Zorunlu Yakınlık', 'Huysuz x Neşeli', 'Zıt Kutuplar', 'İkinci Şans', 'Yasak Aşk', 'Gizli Kimlik', 'Seçilmiş Kişi', 'Patron x Çalışan', 'Mafya', 'Kraliyet', 'Kehanet'];
const AUDIO_MIME_BY_EXTENSION: Record<string, WriterUploadInputContentType> = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm', '3gp': 'audio/3gpp',
};
const WRITER_AUDIO_TYPES = new Set<string>(Object.values(AUDIO_MIME_BY_EXTENSION));

export function WriterExtras({ api, chapterId, offline, toast }: { api: WriterBookApi; chapterId: string; offline: boolean; toast: (m: ToastMsg) => void }) {
  const W = useWriterPalette();
  const st = useStyles();
  const qc = useQueryClient();
  const { userId } = useCommunity();
  const owner = userId ?? 'guest';
  const signed = owner !== 'guest';
  const book = api.rec!;
  const document = book.doc;
  const remoteBook = useGetWriterBook(book.id, {
    query: { enabled: signed, queryKey: scoped(getGetWriterBookQueryKey(book.id), owner), staleTime: 30_000 },
    request: { headers: { 'X-Afilli-Actor': owner } },
  });
  const seriesQuery = useGetWriterSeries({
    query: { enabled: signed, queryKey: scoped(getGetWriterSeriesQueryKey(), owner) },
    request: { headers: { 'X-Afilli-Actor': owner } },
  });
  const ranking = useGetWriterShareRanking({
    query: { enabled: signed, queryKey: scoped(getGetWriterShareRankingQueryKey(), owner), staleTime: 60_000 },
    request: { headers: { 'X-Afilli-Actor': owner } },
  });
  const createSeries = useCreateWriterSeries({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const assignSeries = useSetWriterBookSeries({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const requestReview = useRequestWriterBookReview({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const recordShare = useRecordWriterShareIntent({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const importDocument = useImportWriterDocument({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const requestUpload = useRequestWriterUpload({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const completeUpload = useCompleteWriterUpload({ request: { headers: { 'X-Afilli-Actor': owner } } });
  const [seriesName, setSeriesName] = useState('');
  const [customTheme, setCustomTheme] = useState('');
  const [creating, setCreating] = useState(false);
  const [copyrightAccepted, setCopyrightAccepted] = useState(false);
  const [busy, setBusy] = useState('');
  const currentChapter = document.chapters.find(ch => ch.id === chapterId) ?? document.chapters[0];
  const audioId = /^\/api\/writer-audio\/([0-9a-f-]{36})$/i.exec(currentChapter?.music ?? '')?.[1] ?? null;
  const audioAccess = useGetWriterAudioAccess(audioId ?? '', {
    query: { enabled: signed && !!audioId, queryKey: scoped(getGetWriterAudioAccessQueryKey(audioId ?? ''), owner), staleTime: 240_000 },
    request: { headers: { 'X-Afilli-Actor': owner } },
  });
  const themes = document.themes ?? [];
  const assignedSeries = remoteBook.data?.seriesId ?? null;
  const seriesRows = seriesQuery.data ?? [];
  const rank = ranking.data;
  const invalidateSeries = () => void qc.invalidateQueries({ queryKey: scoped(getGetWriterSeriesQueryKey(), owner) });

  const addTheme = (theme: string) => {
    const clean = theme.trim().slice(0, 40);
    if (!clean || themes.includes(clean)) return;
    if (themes.length >= 10) { toast({ text: 'En fazla 10 tema seçebilirsin.', tone: 'warn', at: Date.now() }); return; }
    api.edit(doc => ({ ...doc, themes: [...(doc.themes ?? []), clean] }));
  };
  const toggleSupporterMode = () => api.edit(doc => ({ ...doc, supporterMode: !doc.supporterMode }));
  const setSupporterChapter = async (chapterId: string, isSupporter: boolean) => {
    if (!signed || offline || busy) {
      toast({ text: 'Bölüm görünürlüğünü değiştirmek için çevrimiçi ve çakışmasız olmalısın.', tone: 'warn', at: Date.now() });
      return;
    }
    setBusy(`supporter:${chapterId}`);
    try {
      await api.act(isSupporter ? 'draftChapter' : 'supporterChapter', chapterId);
      toast({ text: isSupporter ? 'Bölüm destekçi erişiminden çıkarıldı; herkese açık yayımlanmadı.' : 'Bölüm destekçi erişimine alındı. Herkese açık yayımlanmadı.', tone: 'ok', at: Date.now() });
    } catch (e) { toast({ text: apiError(e, 'Bölüm görünürlüğü değiştirilemedi.'), tone: 'err', at: Date.now() }); }
    finally { setBusy(''); }
  };

  const onCreateSeries = async () => {
    if (!seriesName.trim() || !signed || offline) return;
    setCreating(true);
    try {
      const created = await createSeries.mutateAsync({ data: { title: seriesName.trim() } });
      await assignSeries.mutateAsync({ id: book.id, data: { seriesId: created.id } });
      setSeriesName('');
      invalidateSeries();
      await qc.invalidateQueries({ queryKey: scoped(getGetWriterBookQueryKey(book.id), owner) });
      toast({ text: 'Seri oluşturuldu ve kitaba eklendi.', tone: 'ok', at: Date.now() });
    } catch (e) { toast({ text: apiError(e, 'Seri kaydedilemedi.'), tone: 'err', at: Date.now() }); }
    finally { setCreating(false); }
  };

  const submitReview = async () => {
    if (!signed || offline || !copyrightAccepted) return;
    setBusy('review');
    try {
      const review = await requestReview.mutateAsync({ id: book.id, data: { copyrightAccepted: true } });
      await qc.invalidateQueries({ queryKey: scoped(getGetWriterBookQueryKey(book.id), owner) });
      toast({ text: `Revizyon ${review.revision} değerlendirmeye gönderildi. Onay, yalnızca bu revizyon için geçerlidir; kitap otomatik yayımlanmaz.`, tone: 'ok', at: Date.now() });
    } catch (e) { toast({ text: apiError(e, 'İnceleme isteği gönderilemedi.'), tone: 'err', at: Date.now() }); }
    finally { setBusy(''); }
  };

  const importFile = async () => {
    if (!signed || offline) { toast({ text: 'Dosya içe aktarmak için çevrimiçi olmalısın.', tone: 'warn', at: Date.now() }); return; }
    const selection = await DocumentPicker.getDocumentAsync({
      type: ['text/plain', 'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      copyToCacheDirectory: true,
    });
    if (selection.canceled || !selection.assets[0]) return;
    setBusy('import');
    try {
      const asset = selection.assets[0];
      const file = new File(asset.uri);
      if (file.size > 8 * 1024 * 1024) throw new Error('TXT, DOCX veya PDF dosyası en fazla 8 MB olabilir.');
      const ext = asset.name.split('.').pop()?.toLowerCase();
      const contentType = asset.mimeType === 'application/pdf' || ext === 'pdf' ? 'application/pdf'
        : asset.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || ext === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : asset.mimeType === 'text/plain' || ext === 'txt' ? 'text/plain' : null;
      if (!contentType) throw new Error('Yalnızca TXT, DOCX veya PDF dosyaları desteklenir.');
      const imported = await importDocument.mutateAsync({
        data: { fileName: selection.assets[0].name, contentType, contentBase64: await file.base64() },
      });
      const safe = imported.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .split(/\r?\n/).map(line => `<p>${line || '<br>'}</p>`).join('');
      const target = api.liveRef.current?.doc.chapters.find(ch => ch.id === chapterId);
      if (target) api.edit(doc => ({ ...doc, chapters: doc.chapters.map(ch => ch.id === target.id ? { ...ch, html: ch.html + safe } : ch) }));
      toast({ text: `${imported.characterCount.toLocaleString('tr-TR')} karakter etkin bölüme eklendi. Taslak senkronizasyonu mevcut kayıt akışında sürüyor.`, tone: 'ok', at: Date.now() });
    } catch (e) { toast({ text: apiError(e, 'Dosya içe aktarılamadı.'), tone: 'err', at: Date.now() }); }
    finally { setBusy(''); }
  };

  const addAudio = async () => {
    if (!signed || offline) { toast({ text: 'Bölüm sesi yüklemek için çevrimiçi olmalısın.', tone: 'warn', at: Date.now() }); return; }
    const result = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
    if (result.canceled || !result.assets[0]) return;
    setBusy('audio');
    try {
      const asset = result.assets[0];
      const file = new File(asset.uri);
      const extension = asset.name.split('.').pop()?.toLowerCase() ?? '';
      const type = asset.mimeType && WRITER_AUDIO_TYPES.has(asset.mimeType)
        ? asset.mimeType as WriterUploadInputContentType : AUDIO_MIME_BY_EXTENSION[extension];
      if (!type) throw new Error('MP3, M4A, AAC, OGG, WAV, WebM veya 3GP biçiminde bir dosya seç.');
      if (file.size > 20 * 1024 * 1024) throw new Error('Bölüm sesi en fazla 20 MB olabilir.');
      const upload = await requestUpload.mutateAsync({ data: { contentType: type, size: file.size } });
      const response = await expoFetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': type }, body: file });
      if (!response.ok) throw new Error('Ses dosyası yüklenemedi.');
      const finished = await completeUpload.mutateAsync({ id: upload.id });
      const target = api.liveRef.current?.doc.chapters.find(ch => ch.id === chapterId);
      if (target) api.edit(doc => ({ ...doc, chapters: doc.chapters.map(ch => ch.id === target.id ? { ...ch, music: finished.url } : ch) }));
      toast({ text: 'Bölüm sesi etkin bölüme bağlandı.', tone: 'ok', at: Date.now() });
    } catch (e) { toast({ text: apiError(e, 'Bölüm sesi yüklenemedi.'), tone: 'err', at: Date.now() }); }
    finally { setBusy(''); }
  };

  const openRewardShare = async (platform: 'instagram' | 'tiktok') => {
    if (!signed || !rank || !document.title.trim()) return;
    const intentId = randomUUID();
    let shareResult: Awaited<ReturnType<typeof Share.share>>;
    try {
      shareResult = await Share.share({ message: `Afilli'de ${document.title} kitabımı keşfet: ${BOOK_SHARE_ORIGIN}/api/share/books/${encodeURIComponent(book.id)}` },
        { dialogTitle: platform === 'instagram' ? 'Instagram paylaşım panelini aç' : 'TikTok paylaşım panelini aç' });
    } catch {
      toast({ text: 'Paylaşım paneli açılamadı; sıralamaya kayıt yapılmadı.', tone: 'err', at: Date.now() });
      return;
    }
    try {
      await recordShare.mutateAsync({ id: book.id, data: { intentId, platform, chapterId: null } });
      void qc.invalidateQueries({ queryKey: scoped(getGetWriterShareRankingQueryKey(), owner) });
      toast({ text: shareResult.action === Share.sharedAction ? 'Paylaşım paneli açıldı. Bir gönderi oluşturup paylaşmak sana kalmış; gönderi doğrulanmaz.' : 'Paylaşım paneli açıldı; gönderi oluşturulmadı, niyet sıralamaya kaydedildi.', tone: 'ok', at: Date.now() });
    } catch (e) { toast({ text: `Paylaşım paneli açıldı, ancak niyet sıralamaya kaydedilemedi: ${apiError(e, 'Daha sonra tekrar dene.')}`, tone: 'err', at: Date.now() }); }
  };

  const publicationLabel = useMemo(() => {
    const state = remoteBook.data?.reviewStatus;
    return state === 'pending' ? 'İnceleniyor' : state === 'approved' ? `Revizyon ${remoteBook.data?.reviewRevision ?? ''} onaylandı`
      : state === 'rejected' ? `Reddedildi${remoteBook.data?.reviewNote ? ` · ${remoteBook.data.reviewNote}` : ''}` : 'Henüz inceleme isteği yok';
  }, [remoteBook.data]);

  return (
    <View style={st.wrap}>
      <View style={st.card}>
        <View style={st.headingLine}><Feather name="hash" size={18} color={W.deep} /><Text style={st.heading}>Temalar</Text></View>
        <Text style={st.help}>Okurların hikâyenin dinamiklerini keşfetmesine yardım et. En fazla 10 tema.</Text>
        <View style={st.chips}>
          {themes.map(theme => <Pressable key={theme} testID={`writer-theme-selected-${theme}`} accessibilityRole="button" accessibilityLabel={`${theme} temasını kaldır`}
            onPress={() => api.edit(doc => ({ ...doc, themes: (doc.themes ?? []).filter(x => x !== theme) }))} style={[st.chip, st.chipOn]}>
            <Text style={st.chipText}>{theme}  ×</Text>
          </Pressable>)}
        </View>
        <View style={st.chips}>{THEMES.filter(theme => !themes.includes(theme)).map(theme => (
          <Pressable key={theme} testID={`writer-theme-add-${theme}`} accessibilityRole="button" onPress={() => addTheme(theme)} style={st.chip}>
            <Text style={st.plus}>＋</Text><Text style={st.chipText}>{theme}</Text>
          </Pressable>
        ))}</View>
        <View style={st.customRow}>
          <TextInput testID="writer-theme-custom" value={customTheme} onChangeText={setCustomTheme} placeholder="Kendi temanı yaz" placeholderTextColor={W.muted} style={st.input} />
          <Pressable testID="writer-theme-custom-add" accessibilityRole="button" onPress={() => { addTheme(customTheme); setCustomTheme(''); }} style={st.addButton}><Feather name="plus" size={20} color={W.paper} /></Pressable>
        </View>
      </View>
      <View style={st.card}>
        <View style={st.headingLine}><Feather name="layers" size={18} color={W.deep} /><Text style={st.heading}>Seri ve isteğe bağlı inceleme</Text></View>
        {seriesQuery.isError ? <Banner icon="cloud-off" tone="warn" title="Seriler alınamadı" text={apiError(seriesQuery.error, 'Bağlantıyı kontrol et.')}><Btn label="Yeniden dene" ghost onPress={() => void seriesQuery.refetch()} /></Banner> : null}
        <Text style={st.label}>Seri ataması</Text>
        {seriesRows.map(series => (
          <Pressable key={series.id} testID={`writer-series-${series.id}`} accessibilityRole="radio" accessibilityState={{ selected: assignedSeries === series.id }}
            onPress={() => void assignSeries.mutateAsync({ id: book.id, data: { seriesId: series.id } }).then(() => qc.invalidateQueries({ queryKey: scoped(getGetWriterBookQueryKey(book.id), owner) })).catch(e => toast({ text: apiError(e, 'Seri atanamadı.'), tone: 'err', at: Date.now() }))}
            style={[st.option, assignedSeries === series.id && st.optionOn]}><Text style={st.optionText}>{series.title}</Text>{assignedSeries === series.id ? <Feather name="check" size={17} color={W.deep} /> : null}</Pressable>
        ))}
        {assignedSeries ? <Btn label="Seri atamasını kaldır" ghost onPress={() => void assignSeries.mutateAsync({ id: book.id, data: { seriesId: null } })
          .then(() => qc.invalidateQueries({ queryKey: scoped(getGetWriterBookQueryKey(book.id), owner) }))
          .catch(e => toast({ text: apiError(e, 'Seri ataması kaldırılamadı.'), tone: 'err', at: Date.now() }))} /> : null}
        <View style={st.customRow}>
          <TextInput testID="writer-series-name" value={seriesName} onChangeText={setSeriesName} placeholder="Yeni seri adı" placeholderTextColor={W.muted} style={st.input} />
          <Pressable testID="writer-series-create" accessibilityRole="button" accessibilityState={{ busy: creating }}
            disabled={creating || !seriesName.trim() || offline || !signed}
            onPress={() => void onCreateSeries()} style={[st.addButton, (creating || !seriesName.trim() || offline || !signed) && { opacity: 0.5 }]}><Feather name="plus" size={20} color={W.paper} /></Pressable>
        </View>
        <Text style={st.label}>İsteğe bağlı kitap incelemesi</Text>
        <Text style={st.help}>{publicationLabel}. İnceleme isteği isteğe bağlıdır; kitap veya bölüm yayınlamak için yönetici onayı beklemen gerekmez.</Text>
        <Pressable testID="writer-copyright-consent" accessibilityRole="checkbox" accessibilityState={{ checked: copyrightAccepted }} onPress={() => setCopyrightAccepted(x => !x)} style={st.consent}>
          <Feather name={copyrightAccepted ? 'check-square' : 'square'} size={22} color={copyrightAccepted ? W.deep : W.muted} />
          <Text style={st.help}>Telif hakları bana aittir; yanlış beyandan doğan sorumluluğu kabul ediyorum.</Text>
        </Pressable>
        <Btn testID="writer-review-request" label="İsteğe bağlı inceleme iste" icon="send" busy={busy === 'review'}
          disabled={!signed || offline || !copyrightAccepted || busy !== ''} onPress={() => void submitReview()} />
      </View>
      <View style={st.card}>
        <View style={st.headingLine}><Feather name="lock" size={18} color={W.deep} /><Text style={st.heading}>Destekçi bölümleri</Text></View>
        <Text style={st.help}>Yazar olarak kendi bölümlerini görebilirsin. Okur erişimi yalnızca aktif, doğrulanmış Web IBAN Premium üyelerine açıktır. Bölümleri herkese açık hâle yalnızca sen getirirsin.</Text>
        <Pressable testID="writer-supporter-mode-toggle" accessibilityRole="switch" accessibilityState={{ checked: !!document.supporterMode }}
          onPress={toggleSupporterMode} style={[st.option, document.supporterMode && st.optionOn]}>
          <Text style={st.optionText}>Destekçi modunu {document.supporterMode ? 'kapat' : 'aç'}</Text><Feather name={document.supporterMode ? 'toggle-right' : 'toggle-left'} size={23} color={W.deep} />
        </Pressable>
        {document.chapters.map((chapter, index) => (
          <Pressable key={chapter.id} testID={`writer-supporter-chapter-${chapter.id}`} accessibilityRole="switch" accessibilityState={{ checked: chapter.status === 'supporter' }}
            disabled={busy !== '' || offline || !signed} onPress={() => void setSupporterChapter(chapter.id, chapter.status === 'supporter')}
            style={[st.chapterToggle, (busy === `supporter:${chapter.id}` || offline || !signed) && { opacity: 0.55 }]}>
            <Text style={st.optionText}>{index + 1}. {chapter.title || 'Başlıksız bölüm'}</Text><Text style={st.status}>{chapter.status === 'supporter' ? 'Destekçiye özel' : chapter.status === 'published' ? 'Herkese açık' : 'Taslak'}</Text></Pressable>
        ))}
      </View>
      <View style={st.card}>
        <View style={st.headingLine}><Feather name="share-2" size={18} color={W.deep} /><Text style={st.heading}>Aylık paylaşım sıralaması</Text></View>
        {ranking.isLoading ? <View style={st.skeleton} /> : ranking.isError ? <View><Text style={st.help}>Sıralama yüklenemedi.</Text><Btn label="Yeniden dene" ghost onPress={() => void ranking.refetch()} /></View>
          : <><Text style={st.help}>Her UTC ayının en çok kullanıcı tarafından başlatılan Instagram/TikTok paylaşım panelini açan ilk üç yazarı 7 günlük Premium kazanır. Paylaşım gönderisi doğrulanmaz.</Text>
            {rank?.items.slice(0, 3).map(item => <View key={item.authorId} style={st.rankRow}><Text style={st.rankNum}>{item.rank}</Text><Text style={st.optionText}>{item.authorName}</Text><Text style={st.status}>{item.shareCount} paylaşım</Text></View>)}
            <Text style={st.status}>Senin sıran: {rank?.ownRank ? `#${rank.ownRank}` : 'henüz sıralamada değil'} · {rank?.ownShareCount ?? 0} paylaşım</Text>
            <View style={st.actions}><Btn testID="writer-share-instagram-reward" label="Instagram panelini aç" icon="instagram" disabled={!signed || offline} onPress={() => void openRewardShare('instagram')} style={{ flex: 1 }} />
              <Btn testID="writer-share-tiktok-reward" label="TikTok panelini aç" icon="video" disabled={!signed || offline} onPress={() => void openRewardShare('tiktok')} style={{ flex: 1 }} /></View>
          </>}
      </View>
      <View style={[st.card, st.actions]}>
        <Btn testID="writer-import-document" label={busy === 'import' ? 'İçe aktarılıyor' : 'TXT / DOCX / PDF içe aktar'} icon="file-plus" busy={busy === 'import'} disabled={!!busy || offline || !signed} onPress={() => void importFile()} style={{ flex: 1 }} />
        <Btn testID="writer-chapter-audio" label={busy === 'audio' ? 'Yükleniyor' : 'Bölüm sesi seç'} icon="music" busy={busy === 'audio'} disabled={!!busy || offline || !signed} onPress={() => void addAudio()} style={{ flex: 1 }} />
        {audioAccess.data?.url ? <Pressable testID="writer-audio-preview" accessibilityRole="button" onPress={() => void Linking.openURL(audioAccess.data!.url).catch(() => Alert.alert('Ses açılamadı', 'Bağlantıyı kontrol edip yeniden dene.'))} style={st.option}><Text style={st.optionText}>Yüklü bölüm sesini dinle</Text><Feather name="play" size={18} color={W.deep} /></Pressable> : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles((t) => {
  const W = writerPalette(t);
  return StyleSheet.create({
    wrap: { gap: 12, marginTop: 14 },
    card: { marginHorizontal: 16, padding: 16, gap: 9, backgroundColor: W.paper, borderWidth: 1, borderColor: W.line, borderRadius: 20 },
    headingLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    heading: { fontFamily: F.serifBold, fontSize: 19, color: W.ink },
    help: { fontFamily: F.body, fontSize: 12, lineHeight: 18, color: W.muted, flexShrink: 1 },
    label: { fontFamily: F.semi, fontSize: 13, color: W.ink, marginTop: 4 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 12, borderWidth: 1, borderColor: W.line, backgroundColor: W.paper },
    chipOn: { backgroundColor: W.soft, borderColor: W.gold },
    chipText: { fontFamily: F.med, fontSize: 12, color: W.ink },
    plus: { color: W.deep, fontFamily: F.semi, fontSize: 14 },
    customRow: { flexDirection: 'row', gap: 8 },
    input: { flex: 1, minHeight: 44, paddingHorizontal: 12, backgroundColor: W.cream, borderWidth: 1, borderColor: W.line, borderRadius: 12, color: W.ink, fontFamily: F.body, fontSize: 14 },
    addButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: W.deep },
    option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: W.line, backgroundColor: W.cream },
    optionOn: { backgroundColor: W.soft, borderColor: W.deep },
    optionText: { flex: 1, fontFamily: F.med, fontSize: 13, color: W.ink },
    consent: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 5 },
    chapterToggle: { gap: 4, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: W.line },
    status: { fontFamily: F.body, fontSize: 11, color: W.muted },
    skeleton: { height: 74, borderRadius: 12, backgroundColor: W.soft },
    rankRow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 36 },
    rankNum: { width: 25, height: 25, borderRadius: 13, textAlign: 'center', textAlignVertical: 'center', backgroundColor: W.soft, color: W.deep, fontFamily: F.semi, fontSize: 13 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  });
});

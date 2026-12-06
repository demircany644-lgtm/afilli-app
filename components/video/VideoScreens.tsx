import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Modal, Platform, Pressable, ScrollView,
  Share, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import type { FlatListProps } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { useVideoPlayer, VideoView, type VideoView as VideoViewType } from 'expo-video';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import {
  completeVideoUpload, createVideoComment, deleteVideoComment, getGetSavedVideosQueryKey, getVideo, recordVideoView,
  getGetVideoCommentsQueryKey, getGetVideoFeedQueryKey, getGetVideoQueryKey, requestVideoUpload,
  reportVideo, sendConversationMessage, setProfileFollow, setVideoLike, setVideoSave,
  useGetSavedVideos, useGetVideo, useGetVideoComments, useGetVideoFeed, useRequestVideoPublishAccess,
  type Conversation, type VideoComment, type VideoFeedItem, type VideoPublishAccessState,
} from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import { useCommunity } from '@/context/CommunityContext';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { actorRequest, compactCount, scoped, useFocusedForeground } from '@/components/profile/hooks';
import { F, tap } from '@/components/ui';
import { writerBadgeLabel } from '@/components/profile/writer-badges';
import { apiError } from '@/components/bulletins/common';

const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const DEEP_LINK = (id: string) => `afilli://video/${encodeURIComponent(id)}`;

export function VideoFeedScreen() {
  const { ready, userId } = useCommunity();
  const active = useFocusedForeground();
  const queryClient = useQueryClient();
  const { videoRevision, videoEventId } = useDirectMessages();
  const insets = useSafeAreaInsets();
  const [cursor, setCursor] = useState<string | undefined>();
  const [rows, setRows] = useState<VideoFeedItem[]>([]);
  const params = cursor ? { cursor } : undefined;
  const feed = useGetVideoFeed(params, {
    query: { enabled: ready && !!userId, queryKey: scoped(getGetVideoFeedQueryKey(params), userId), refetchOnWindowFocus: true },
    request: actorRequest(userId),
  });
  const canUpload = feed.data?.canUpload ?? false;
  const publishAccess = feed.data?.publishAccess ?? {
    id: null, status: 'none' as const, requestedAt: null, decidedAt: null, expiresAt: null, decisionReason: null,
  };
  const nextCursor = feed.data?.nextCursor ?? null;
  const [uploadOpen, setUploadOpen] = useState(false);
  const [accessError, setAccessError] = useState('');
  const requestAccess = useRequestVideoPublishAccess({ request: actorRequest(userId) });
  const [overrides, setOverrides] = useState<Record<string, Partial<VideoFeedItem>>>({});
  const [activeIndex, setActiveIndex] = useState(0);
  const leaveFeed = useCallback(() => router.replace('/'), []);
  const invalidateVideoFeed = useCallback(() => {
    if (!userId) return Promise.resolve();
    const route = getGetVideoFeedQueryKey()[0];
    return queryClient.invalidateQueries({ predicate: (query) => {
      const key = query.queryKey;
      const scope = key[key.length - 1] as { as?: string } | undefined;
      return key[0] === route && scope?.as === userId;
    } });
  }, [queryClient, userId]);
  const submitAccessRequest = useCallback(async () => {
    if (requestAccess.isPending) return;
    setAccessError('');
    try {
      await requestAccess.mutateAsync();
      await invalidateVideoFeed();
    } catch (error) {
      setAccessError(apiError(error, 'Başvurun gönderilemedi. Yeniden dene.'));
    }
  }, [requestAccess, invalidateVideoFeed]);

  useEffect(() => {
    if (!feed.data) return;
    if (!cursor) {
      setRows(feed.data.items);
      const loadedIds = new Set(feed.data.items.map((item) => item.id));
      setOverrides((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !loadedIds.has(id))));
      return;
    }
    setRows((old) => {
      const merged = new Map(old.map((item) => [item.id, item]));
      for (const item of feed.data!.items) merged.set(item.id, item);
      return [...merged.values()];
    });
    const loadedIds = new Set(feed.data.items.map((item) => item.id));
    setOverrides((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !loadedIds.has(id))));
  }, [feed.data, cursor]);
  useEffect(() => {
    if (active) {
      setCursor(undefined);
      void invalidateVideoFeed();
    }
  }, [active, invalidateVideoFeed]);
  useEffect(() => {
    if (!videoRevision || !videoEventId || !userId || !active) return;
    let current = true;
    void getVideo(videoEventId, actorRequest(userId)).then((fresh) => {
      if (!current) return;
      setOverrides((old) => {
        if (!(videoEventId in old)) return old;
        const next = { ...old }; delete next[videoEventId]; return next;
      });
      setRows((old) => {
        const index = old.findIndex((item) => item.id === fresh.id);
        if (index >= 0) {
          const updated = [...old]; updated[index] = fresh; return updated;
        }
        if (!old.length || fresh.createdAt > old[0].createdAt) return [fresh, ...old];
        return old;
      });
    }).catch((error) => {
      if (!current) return;
      if ((error as { status?: number }).status === 404) {
        setRows((old) => old.filter((item) => item.id !== videoEventId));
        setOverrides((old) => {
          if (!(videoEventId in old)) return old;
          const next = { ...old }; delete next[videoEventId]; return next;
        });
      } else void invalidateVideoFeed();
    });
    return () => { current = false; };
  }, [videoRevision, videoEventId, userId, active, invalidateVideoFeed]);

  const loadMore = useCallback(() => {
    if (nextCursor && !feed.isFetching) setCursor(nextCursor);
  }, [nextCursor, feed.isFetching]);
  const renderItem = useCallback(({ item, index }: { item: VideoFeedItem; index: number }) => (
    <VideoCard
      item={{ ...item, ...overrides[item.id] }}
      active={active && index === activeIndex}
      userId={userId}
      onExit={leaveFeed}
      onChange={(patch) => setOverrides((old) => ({ ...old, [item.id]: { ...old[item.id], ...patch } }))}
      onComment={() => router.push({ pathname: '/video/[id]', params: { id: item.id, openComments: '1' } })}
      onShare={() => router.push({ pathname: '/video/[id]', params: { id: item.id, openShare: '1' } })}
      onOpen={() => router.push({ pathname: '/video/[id]', params: { id: item.id } })}
    />
  ), [active, userId, overrides, activeIndex, leaveFeed]);
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 72 });
  const onViewableItemsChanged = useRef<NonNullable<FlatListProps<VideoFeedItem>['onViewableItemsChanged']>>(({ viewableItems }) => {
    const visible = viewableItems.find((entry) => entry.isViewable && entry.index !== null);
    if (visible?.index !== undefined && visible.index !== null) setActiveIndex(visible.index);
  });

  if (ready && !userId) return <SignedOutFeed onBack={leaveFeed} />;
  if (!ready || feed.isLoading && rows.length === 0) return <FeedLoading onBack={leaveFeed} />;
  if (feed.isError && rows.length === 0) return <FeedError onBack={leaveFeed} onRetry={() => void feed.refetch()} />;
  if (!rows.length) return (
    <EmptyFeed canUpload={canUpload} publishAccess={publishAccess}
      requestBusy={requestAccess.isPending} requestError={accessError}
      onSubscribe={() => void submitAccessRequest()} onUpload={() => setUploadOpen(true)} onBack={leaveFeed} />
  );

  return (
    <View style={styles.feedRoot} testID="video-feed">
      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        pagingEnabled
        decelerationRate="fast"
        showsVerticalScrollIndicator={false}
        initialNumToRender={1}
        maxToRenderPerBatch={2}
        windowSize={3}
        onEndReachedThreshold={0.65}
        onEndReached={loadMore}
        viewabilityConfig={viewabilityConfig.current}
        onViewableItemsChanged={onViewableItemsChanged.current}
        onRefresh={() => { setCursor(undefined); setRows([]); void invalidateVideoFeed(); }}
        refreshing={feed.isRefetching && !cursor}
        ListFooterComponent={feed.isFetching && !!cursor ? <FeedPageLoading /> : undefined}
      />
      {canUpload ? (
        <Pressable testID="video-upload-open" accessibilityRole="button" accessibilityLabel="Video paylaş"
          onPress={() => { tap(); setUploadOpen(true); }} style={[styles.uploadFab, { top: Platform.OS === 'web' ? 67 : Math.max(8, insets.top) + 8 }]}>
          <Feather name="plus" size={21} color="#271B17" />
          <Text style={styles.uploadFabText}>Paylaş</Text>
        </Pressable>
      ) : publishAccess.status === 'pending' ? (
        <View testID="video-publish-access-pending" accessibilityRole="summary"
          style={[styles.accessFab, styles.accessFabPending, { top: Platform.OS === 'web' ? 67 : Math.max(8, insets.top) + 8 }]}>
          <Feather name="clock" size={16} color="#FFF8ED" />
          <Text style={styles.accessFabText}>Başvuru bekliyor</Text>
        </View>
      ) : (
        <Pressable testID="video-subscribe" accessibilityRole="button"
          accessibilityLabel={publishAccess.status === 'rejected' || publishAccess.status === 'expired' ? 'Yeniden başvur' : 'Abone ol'}
          disabled={requestAccess.isPending}
          onPress={() => { tap(); void submitAccessRequest(); }}
          style={[styles.accessFab, { top: Platform.OS === 'web' ? 67 : Math.max(8, insets.top) + 8 }]}>
          {requestAccess.isPending ? <ActivityIndicator size="small" color="#271B17" /> : <Feather name="user-plus" size={16} color="#271B17" />}
          <Text style={styles.accessFabText}>{requestAccess.isPending ? 'Gönderiliyor…' : publishAccess.status === 'rejected' || publishAccess.status === 'expired' ? 'Yeniden başvur' : 'Abone ol'}</Text>
        </Pressable>
      )}
      {canUpload && publishAccess.status === 'approved' ? (
        <View testID="video-publish-access-approved" style={[styles.accessApproved, { top: Platform.OS === 'web' ? 115 : Math.max(8, insets.top) + 54 }]}>
          <Feather name="check-circle" size={15} color="#E8C982" />
          <Text style={styles.accessApprovedText}>Videonu paylaşabilirsin</Text>
        </View>
      ) : null}
      {accessError ? <Text testID="video-subscribe-error" accessibilityLiveRegion="polite" style={[styles.accessError, { top: Platform.OS === 'web' ? 116 : Math.max(8, insets.top) + 55 }]}>{accessError}</Text> : null}
      <UploadSheet visible={uploadOpen} onClose={() => setUploadOpen(false)} ownerId={userId} />
    </View>
  );
}

export function VideoDetailScreen({ id, startComments = false, startShare = false }: { id: string; startComments?: boolean; startShare?: boolean }) {
  const { ready, userId } = useCommunity();
  const active = useFocusedForeground();
  const queryClient = useQueryClient();
  const { videoRevision, videoEventId } = useDirectMessages();
  const leaveVideo = useCallback(() => router.canGoBack() ? router.back() : router.replace('/ozel'), []);
  const video = useGetVideo(id, {
    query: { enabled: ready && !!userId && !!id, queryKey: scoped(getGetVideoQueryKey(id), userId), refetchOnWindowFocus: true },
    request: actorRequest(userId),
  });
  const [overrides, setOverrides] = useState<Partial<VideoFeedItem>>({});
  const [openComments, setOpenComments] = useState(startComments);
  const [openShare, setOpenShare] = useState(startShare);
  const item = video.data ? { ...video.data, ...overrides } : undefined;
  useEffect(() => { if (video.data) setOverrides({}); }, [video.data]);
  useEffect(() => {
    if (!videoRevision || !videoEventId || videoEventId !== id || !userId) return;
    void queryClient.invalidateQueries({ queryKey: scoped(getGetVideoQueryKey(id), userId) });
    void queryClient.invalidateQueries({ queryKey: scoped(getGetVideoCommentsQueryKey(id), userId) });
  }, [videoRevision, videoEventId, userId, id, queryClient]);
  if (ready && !userId) return <SignedOutFeed onBack={leaveVideo} title="Paylaşılan videoyu görmek için giriş yap" />;
  if (!ready || video.isLoading) return <FeedLoading onBack={leaveVideo} />;
  if (video.isError || !item) return <FeedError title="Video açılamadı" onBack={leaveVideo} onRetry={() => void video.refetch()} />;
  return (
    <View style={styles.feedRoot} testID="video-detail">
      <VideoCard
        item={item}
        active
        userId={userId}
        standalone
        onExit={leaveVideo}
        onChange={(patch) => setOverrides((old) => ({ ...old, ...patch }))}
        onComment={() => setOpenComments(true)}
        onShare={() => setOpenShare(true)}
        onOpen={() => undefined}
      />
      <CommentsSheet visible={openComments} item={item} userId={userId}
        onCountChange={(commentCount) => setOverrides((old) => ({ ...old, commentCount }))}
        onClose={() => setOpenComments(false)} />
      <ShareSheet visible={openShare} item={item} ownerId={userId} onClose={() => setOpenShare(false)} />
    </View>
  );
}

export function SharedVideoMessage({ video }: { video: NonNullable<import('@workspace/api-client-react').DirectMessage['sharedVideo']> }) {
  const c = useColors();
  return (
    <Pressable testID={`chat-shared-video-${video.id}`} accessibilityRole="link"
      accessibilityLabel={`Paylaşılan video: ${video.caption || video.author.nickname}`}
      onPress={() => { tap(); router.push({ pathname: '/video/[id]', params: { id: video.id } }); }}
      style={({ pressed }) => [styles.sharedVideo, { borderColor: c.border, backgroundColor: c.card }, pressed && { opacity: 0.78 }]}>
      <View style={styles.sharedVideoMark}><Feather name="play" size={17} color={c.primary} /></View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.sharedVideoTitle, { color: c.text }]} numberOfLines={2}>{video.caption || 'Video'}</Text>
        <Text style={[styles.sharedVideoAuthor, { color: c.mutedForeground }]} numberOfLines={1}>{video.author.nickname} · Afilli videosu</Text>
      </View>
      <Feather name="arrow-up-right" size={17} color={c.mutedForeground} />
    </Pressable>
  );
}

function VideoCard({ item, active, userId, standalone, onExit, onChange, onComment, onShare, onOpen }: {
  item: VideoFeedItem; active: boolean; userId: string | null; standalone?: boolean; onExit?: () => void;
  onChange: (patch: Partial<VideoFeedItem>) => void; onComment: () => void; onShare: () => void; onOpen: () => void;
}) {
  const c = useColors();
  const queryClient = useQueryClient();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const player = useVideoPlayer({ uri: item.videoUrl }, (p) => {
    p.loop = true;
    p.muted = false;
    p.timeUpdateEventInterval = 0.2;
  });
  const videoRef = useRef<VideoViewType>(null);
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState('loading');
  const [muted, setMuted] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(item.durationMs ? item.durationMs / 1000 : 0);
  const viewCountedRef = useRef(false);
  const viewRequestRef = useRef(false);
  const lastViewRequestAtRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [busyLike, setBusyLike] = useState(false);
  const [busySave, setBusySave] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const viewportHeight = standalone ? height : height;

  useEffect(() => {
    viewCountedRef.current = false;
    viewRequestRef.current = false;
    lastViewRequestAtRef.current = 0;
  }, [item.id, userId]);

  const trackView = useCallback(() => {
    if (!userId || viewCountedRef.current || viewRequestRef.current || Date.now() - lastViewRequestAtRef.current < 5_000) return;
    viewRequestRef.current = true;
    lastViewRequestAtRef.current = Date.now();
    void recordVideoView(item.id, actorRequest(userId)).then((result) => {
      viewCountedRef.current = true;
      onChangeRef.current({ viewCount: result.viewCount });
    }).catch(() => {
      // Playback should continue if the view counter cannot be reached.
    }).finally(() => { viewRequestRef.current = false; });
  }, [item.id, userId]);

  useEffect(() => {
    if (!active || status === 'error') {
      player.pause();
      setPlaying(false);
    } else if (status === 'readyToPlay') {
      player.play();
    } else {
      setPlaying(false);
    }
    return () => player.pause();
  }, [active, player, item.id, status]);
  useEffect(() => {
    const statusSub = player.addListener('statusChange', (event) => {
      setStatus(event.status);
      if (event.status === 'error') setPlaying(false);
    });
    const timeSub = player.addListener('timeUpdate', (event) => {
      setCurrent(event.currentTime);
      if (player.duration > 0) setDuration(player.duration);
      if (event.currentTime > 0 && player.playing) trackView();
    });
    const playSub = player.addListener('playingChange', (event) => setPlaying(event.isPlaying));
    const muteSub = player.addListener('mutedChange', (event) => setMuted(event.muted));
    return () => { statusSub.remove(); timeSub.remove(); playSub.remove(); muteSub.remove(); };
  }, [player, trackView]);
  useEffect(() => { setReportOpen(false); }, [userId, item.id]);

  const togglePlayback = () => {
    if (status === 'loading' || status === 'idle') return;
    if (status === 'error') { player.replay(); setStatus('loading'); }
    else if (player.playing) player.pause();
    else player.play();
  };
  const toggleLike = async () => {
    if (!userId || busyLike) return;
    setBusyLike(true);
    try {
      const result = await setVideoLike(item.id, { liked: !item.liked }, actorRequest(userId));
      onChange({ liked: result.liked, likeCount: result.likeCount });
    } catch { Alert.alert('Beğeni kaydedilemedi', 'Bağlantını kontrol edip yeniden dene.'); }
    finally { setBusyLike(false); }
  };
  const toggleSave = async () => {
    if (!userId || busySave) return;
    setBusySave(true);
    try {
      const result = await setVideoSave(item.id, { saved: !item.saved }, actorRequest(userId));
      onChange({ saved: result.saved });
      void queryClient.invalidateQueries({ queryKey: scoped(getGetSavedVideosQueryKey(), userId) });
    } catch { Alert.alert('Kaydedilemedi', 'Video değişmeden kaldı. Yeniden deneyebilirsin.'); }
    finally { setBusySave(false); }
  };
  const toggleFollow = async () => {
    if (!userId || followBusy || item.author.id === userId) return;
    setFollowBusy(true);
    try {
      const profile = await setProfileFollow(item.author.id, { following: !item.author.following }, actorRequest(userId));
      onChange({ author: { ...item.author, following: profile.following } });
    } catch { Alert.alert('Takip güncellenemedi', 'Biraz sonra yeniden dene.'); }
    finally { setFollowBusy(false); }
  };
  const shareNative = async () => {
    try { await Share.share({ message: `${item.caption || 'Afilli videosu'}\n${DEEP_LINK(item.id)}`, url: DEEP_LINK(item.id) }); }
    catch { Alert.alert('Paylaşım açılamadı', 'Bu video için paylaşım menüsü açılamadı.'); }
  };

  return (
    <View style={[styles.videoScene, { height: viewportHeight }]}>
      <VideoView ref={videoRef} player={player} style={[StyleSheet.absoluteFill, { width: '100%', height: '100%', backgroundColor: c.background }]} contentFit="contain"
        nativeControls={false} fullscreenOptions={{ enable: true, orientation: 'portrait' }} />
      <Pressable testID={`video-play-surface-${item.id}`} accessibilityRole="button"
        accessibilityLabel={playing ? 'Videoyu duraklat' : 'Videoyu oynat'} onPress={togglePlayback} style={StyleSheet.absoluteFill}>
        {status === 'loading' || status === 'idle' ? (
          <View pointerEvents="none" style={styles.loadingPill}><ActivityIndicator color="#F6E9D7" size="small" /><Text style={styles.loadingText}>Yükleniyor</Text></View>
        ) : null}
        {status === 'error' ? (
          <View style={styles.failedOverlay}>
            <Feather name="alert-circle" size={28} color="#F8E8D3" />
            <Text style={styles.failedText}>Video yüklenemedi</Text>
            <Pressable testID={`video-retry-${item.id}`} accessibilityRole="button" onPress={togglePlayback} style={styles.retryButton}>
              <Text style={styles.retryText}>Yeniden dene</Text>
            </Pressable>
          </View>
        ) : !playing ? (
          <View pointerEvents="none" style={styles.centerPlay}><Feather name="play" size={28} color="#FFF8ED" /></View>
        ) : null}
      </Pressable>

      <View pointerEvents="box-none" style={[styles.topBar, { top: Platform.OS === 'web' ? 66 : Math.max(8, insets.top) + 8 }]}>
        {standalone || onExit ? <Pressable testID={standalone ? 'video-back' : 'video-feed-back'} accessibilityRole="button"
          accessibilityLabel={standalone ? 'Geri' : 'Ana sayfaya dön'} onPress={onExit} style={styles.topIcon}>
          <Feather name="arrow-left" size={22} color="#FFF8ED" />
        </Pressable> : null}
        {!standalone ? <View style={styles.brandLockup}><Text style={styles.brandName}>afilli</Text><Text style={styles.brandSep}>/</Text><Text style={styles.brandSection}>özel</Text></View> : null}
        <View style={styles.topActions}>
          <Pressable testID={`video-mute-${item.id}`} accessibilityRole="button" accessibilityLabel={muted ? 'Sesi aç' : 'Sesi kapat'}
            onPress={() => { player.muted = !player.muted; }} style={styles.topIcon}>
            <Feather name={muted ? 'volume-x' : 'volume-2'} size={18} color="#FFF8ED" />
          </Pressable>
          <Pressable testID={`video-fullscreen-${item.id}`} accessibilityRole="button" accessibilityLabel="Tam ekran aç"
            onPress={() => void videoRef.current?.enterFullscreen()} style={styles.topIcon}>
            <Feather name="maximize" size={18} color="#FFF8ED" />
          </Pressable>
          {item.author.id !== userId ? (
            <Pressable testID={`video-report-open-${item.id}`} accessibilityRole="button" accessibilityLabel="Videoyu bildir"
              onPress={() => { tap(); setReportOpen(true); }} style={styles.topIcon}>
              <Feather name="flag" size={18} color="#FFF8ED" />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View pointerEvents="box-none" style={styles.sideRail}>
        <Pressable testID={`video-like-${item.id}`} accessibilityRole="button" accessibilityLabel={item.liked ? 'Beğeniyi kaldır' : 'Videoyu beğen'}
          accessibilityState={{ selected: item.liked, disabled: busyLike }} disabled={busyLike} onPress={toggleLike} style={styles.action}>
          <Feather name="heart" size={27} color={item.liked ? '#F06D72' : '#FFF8ED'} />
          <Text style={styles.actionCount}>{compactCount(item.likeCount)}</Text>
        </Pressable>
        <Pressable testID={`video-comment-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.commentCount} yorum`}
          onPress={onComment} style={styles.action}>
          <Feather name="message-circle" size={25} color="#FFF8ED" /><Text style={styles.actionCount}>{compactCount(item.commentCount)}</Text>
        </Pressable>
        <Pressable testID={`video-save-${item.id}`} accessibilityRole="button" accessibilityLabel={item.saved ? 'Kaydı kaldır' : 'Videoyu kaydet'}
          accessibilityState={{ selected: item.saved, disabled: busySave }} disabled={busySave} onPress={toggleSave} style={styles.action}>
          <Feather name="bookmark" size={25} color={item.saved ? '#EBC875' : '#FFF8ED'} /><Text style={styles.actionLabel}>{item.saved ? 'Kaydedildi' : 'Kaydet'}</Text>
        </Pressable>
        <Pressable testID={`video-share-${item.id}`} accessibilityRole="button" accessibilityLabel="Videoyu paylaş"
          onPress={onShare} style={styles.action}>
          <Feather name="send" size={23} color="#FFF8ED" /><Text style={styles.actionLabel}>Gönder</Text>
        </Pressable>
        <Pressable testID={`video-native-share-${item.id}`} accessibilityRole="button" accessibilityLabel="Diğer uygulamalarda paylaş"
          onPress={() => void shareNative()} style={styles.actionSmall}>
          <Feather name="share-2" size={20} color="#FFF8ED" />
        </Pressable>
      </View>

      <View style={[styles.captionStack, { bottom: Math.max(12, insets.bottom) + 26 }]} pointerEvents="box-none">
        <View style={styles.creatorRow}>
          <Pressable testID={`video-author-${item.id}`} accessibilityRole="link" accessibilityLabel={`${item.author.nickname} profili`}
            onPress={() => router.push({ pathname: '/people/[id]', params: { id: item.author.id } })} style={styles.creator}>
            {item.author.avatar ? <Image source={{ uri: item.author.avatar }} style={styles.avatar} contentFit="cover" /> :
              <View style={styles.avatarFallback}><Text style={styles.avatarInitial}>{item.author.nickname.slice(0, 1).toLocaleUpperCase('tr-TR')}</Text></View>}
            <View style={{ flexShrink: 1 }}>
              <Text numberOfLines={1} style={styles.creatorName}>{item.author.nickname}</Text>
              {item.author.writerBadges.length ? <Text numberOfLines={1} style={styles.creatorBadge}>{writerBadgeLabel(item.author.writerBadges)}</Text> : null}
            </View>
          </Pressable>
          {item.author.id !== userId ? (
            <Pressable testID={`video-follow-${item.id}`} accessibilityRole="button" accessibilityLabel={item.author.following ? 'Takibi bırak' : 'Yazarı takip et'}
              disabled={followBusy || !userId} onPress={() => void toggleFollow()} style={[styles.followButton, item.author.following && styles.followingButton]}>
              <Text style={[styles.followText, item.author.following && styles.followingText]}>{item.author.following ? 'Takiptesin' : 'Takip et'}</Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel="Video ayrıntısını aç" style={{ maxWidth: '84%' }}>
          {item.caption ? <Text style={styles.caption} numberOfLines={3}>{item.caption}</Text> : null}
        </Pressable>
        <View style={styles.audioLine}>
          <Feather name="music" size={12} color="#F3E9D8" />
          <Text numberOfLines={1} style={styles.audioName}>{item.audioName || 'Afilli · özgün ses'}</Text>
          <Text style={styles.audioDot}>·</Text><Text style={styles.postedAt}>{relativeTime(item.createdAt)}</Text>
        </View>
        <View testID={`video-view-count-${item.id}`} accessibilityRole="text"
          accessibilityLabel={`${compactCount(item.viewCount)} izlenme`} style={styles.viewCount}>
          <Feather name="eye" size={13} color="#F3E9D8" />
          <Text style={styles.viewCountText}>{compactCount(item.viewCount)} izlenme</Text>
        </View>
      </View>
      <View style={styles.progressTrack} pointerEvents="none">
        <View style={[styles.progressFill, { width: `${duration > 0 ? Math.min(100, current / duration * 100) : 0}%` }]} />
      </View>
      <VideoReportSheet visible={reportOpen} item={item} userId={userId} onClose={() => setReportOpen(false)} />
    </View>
  );
}

const VIDEO_REPORT_REASONS = [
  { id: 'spam', label: 'Spam veya yanıltıcı içerik' },
  { id: 'harassment', label: 'Taciz veya nefret söylemi' },
  { id: 'sexual_content', label: 'Uygunsuz cinsel içerik' },
  { id: 'violence', label: 'Şiddet veya tehlikeli davranış' },
  { id: 'copyright', label: 'Telif hakkı ihlali' },
  { id: 'other', label: 'Diğer topluluk kuralı ihlali' },
] as const;

function VideoReportSheet({ visible, item, userId, onClose }: {
  visible: boolean; item: VideoFeedItem; userId: string | null; onClose: () => void;
}) {
  const c = useColors();
  const [reason, setReason] = useState<(typeof VIDEO_REPORT_REASONS)[number]['id']>('spam');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) { setReason('spam'); setDetails(''); setError(''); }
  }, [visible]);
  const submit = async () => {
    if (!userId || busy) return;
    setBusy(true); setError('');
    try {
      const result = await reportVideo(item.id, { reason, details: details.trim() }, actorRequest(userId));
      onClose();
      Alert.alert(result.alreadyReported ? 'Video zaten bildirilmiş' : 'Bildirim alındı',
        result.alreadyReported ? 'Bu video için önceki bildirimin korunuyor; yeni bir kayıt oluşturulmadı.' : 'Video gerekçenle yönetici incelemesine iletildi.');
    } catch {
      setError('Bildirim gönderilemedi. Seçimin ve açıklaman korunuyor; bağlantını kontrol edip yeniden dene.');
    } finally { setBusy(false); }
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalShade}>
        <Pressable accessibilityRole="button" accessibilityLabel="Bildirimi kapat" onPress={onClose} style={StyleSheet.absoluteFill} />
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={0} style={[styles.reportSheet, { backgroundColor: c.background }]}>
          <View style={[styles.sheetHandle, { backgroundColor: c.border }]} />
          <View style={styles.sheetHeader}>
            <View><Text style={[styles.sheetTitle, { color: c.text }]}>Videoyu bildir</Text><Text style={[styles.sheetSub, { color: c.mutedForeground }]}>Yöneticiler bildirimi gizli olarak inceler.</Text></View>
            <Pressable testID="video-report-close" accessibilityRole="button" accessibilityLabel="Kapat" onPress={onClose} style={styles.closeBtn}>
              <Feather name="x" size={20} color={c.text} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.reportContent}>
            {VIDEO_REPORT_REASONS.map((option) => {
              const selected = reason === option.id;
              return (
                <Pressable key={option.id} testID={`video-report-reason-${option.id}`} accessibilityRole="radio"
                  accessibilityState={{ checked: selected }} onPress={() => setReason(option.id)}
                  style={[styles.reportReason, { borderColor: selected ? c.primary : c.border, backgroundColor: selected ? c.card : 'transparent' }]}>
                  <Feather name={selected ? 'check-circle' : 'circle'} size={18} color={selected ? c.primary : c.mutedForeground} />
                  <Text style={[styles.reportReasonText, { color: c.text }]}>{option.label}</Text>
                </Pressable>
              );
            })}
            <TextInput testID="video-report-details" accessibilityLabel="Ek açıklama, isteğe bağlı"
              value={details} onChangeText={(value) => setDetails(value.slice(0, 500))}
              placeholder="İstersen kısa bir açıklama ekle" placeholderTextColor={c.mutedForeground}
              maxLength={500} multiline style={[styles.reportDetails, { color: c.text, backgroundColor: c.card, borderColor: c.border }]} />
            {error ? <Text style={styles.formError} accessibilityLiveRegion="polite">{error}</Text> : null}
            <Pressable testID="video-report-submit" accessibilityRole="button" accessibilityLabel="Bildirimi gönder"
              accessibilityState={{ busy, disabled: busy || !userId }} disabled={busy || !userId} onPress={() => void submit()}
              style={[styles.reportSubmit, { backgroundColor: c.primary, opacity: busy || !userId ? 0.65 : 1 }]}>
              {busy ? <ActivityIndicator size="small" color="#FFF8ED" /> : <Feather name="flag" size={16} color="#FFF8ED" />}
              <Text style={styles.reportSubmitText}>{busy ? 'Gönderiliyor' : 'Bildirimi gönder'}</Text>
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function CommentsSheet({ visible, item, userId, onCountChange, onClose }: {
  visible: boolean; item: VideoFeedItem; userId: string | null; onCountChange: (count: number) => void; onClose: () => void;
}) {
  const c = useColors();
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const params = undefined;
  const comments = useGetVideoComments(item.id, params, {
    query: { enabled: visible, queryKey: scoped(getGetVideoCommentsQueryKey(item.id, params), userId), refetchOnWindowFocus: false },
    request: actorRequest(userId),
  });
  const [localError, setLocalError] = useState('');
  const submit = async () => {
    const clean = body.trim();
    if (!clean || !userId || busy) return;
    setBusy(true); setLocalError('');
    try {
      const result = await createVideoComment(item.id, { clientId: randomUUID(), body: clean }, actorRequest(userId));
      setBody('');
      onCountChange(result.commentCount);
      queryClient.setQueryData(scoped(getGetVideoCommentsQueryKey(item.id, params), userId), (old: { items: VideoComment[]; nextCursor: string | null } | undefined) =>
        old ? { ...old, items: [result.comment, ...old.items] } : { items: [result.comment], nextCursor: null });
      void comments.refetch();
    } catch { setLocalError('Yorum gönderilemedi. Taslağın duruyor; yeniden deneyebilirsin.'); }
    finally { setBusy(false); }
  };
  const remove = (comment: VideoComment) => {
    const doRemove = async () => {
      try {
        await deleteVideoComment(item.id, comment.id, actorRequest(userId));
        onCountChange(Math.max(0, item.commentCount - 1));
        void comments.refetch();
      }
      catch { Alert.alert('Yorum silinemedi', 'Yorum değişmeden kaldı.'); }
    };
    if (Platform.OS === 'web') { if (window.confirm('Bu yorumu silmek istiyor musun?')) void doRemove(); }
    else Alert.alert('Yorum silinsin mi?', 'Bu işlem geri alınamaz.', [{ text: 'Vazgeç', style: 'cancel' }, { text: 'Sil', style: 'destructive', onPress: () => void doRemove() }]);
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalShade}>
        <Pressable accessibilityRole="button" accessibilityLabel="Yorumları kapat" onPress={onClose} style={StyleSheet.absoluteFill} />
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={0} style={[styles.sheet, { backgroundColor: c.background }]}>
          <View style={[styles.sheetHandle, { backgroundColor: c.border }]} />
          <View style={styles.sheetHeader}>
            <View><Text style={[styles.sheetTitle, { color: c.text }]}>Yorumlar</Text><Text style={[styles.sheetSub, { color: c.mutedForeground }]}>{item.commentCount} düşünce</Text></View>
            <Pressable testID="video-comments-close" accessibilityRole="button" accessibilityLabel="Kapat" onPress={onClose} style={styles.closeBtn}>
              <Feather name="x" size={20} color={c.text} />
            </Pressable>
          </View>
          {comments.isLoading ? <View style={{ gap: 14, padding: 20 }}>{[0, 1, 2].map((n) => <View key={n} style={[styles.commentSkeleton, { backgroundColor: c.muted }]} />)}</View>
            : comments.isError ? <View style={styles.sheetState}><Text style={[styles.stateText, { color: c.mutedForeground }]}>Yorumlar şu anda alınamadı.</Text><Pressable onPress={() => void comments.refetch()}><Text style={[styles.stateAction, { color: c.primary }]}>Yeniden dene</Text></Pressable></View>
              : !(comments.data?.items.length) ? <View style={styles.sheetState}><Feather name="message-circle" size={26} color={c.primary} /><Text style={[styles.stateText, { color: c.mutedForeground }]}>İlk cümleyi sen bırak.</Text></View>
                : <FlatList data={comments.data.items} keyExtractor={(comment) => comment.id} keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 12, gap: 18 }}
                  renderItem={({ item: comment }) => <CommentRow comment={comment} own={comment.author.id === userId} onDelete={() => remove(comment)} c={c} />} />}
          {localError ? <Text accessibilityLiveRegion="polite" style={styles.formError}>{localError}</Text> : null}
          <View style={[styles.commentComposer, { borderTopColor: c.border }]}>
            <TextInput testID="video-comment-input" accessibilityLabel="Yorum yaz" value={body} onChangeText={(text) => setBody(text.slice(0, 1000))}
              placeholder="Bir düşünce bırak..." placeholderTextColor={c.mutedForeground} multiline maxLength={1000}
              style={[styles.commentInput, { color: c.text, backgroundColor: c.card, borderColor: c.border }]} />
            <Pressable testID="video-comment-send" accessibilityRole="button" accessibilityLabel="Yorumu gönder" disabled={!body.trim() || busy || !userId}
              onPress={() => void submit()} style={[styles.sendComment, { backgroundColor: body.trim() ? c.primary : c.muted }]}>
              {busy ? <ActivityIndicator size="small" color="#FFF8ED" /> : <Feather name="arrow-up" size={18} color="#FFF8ED" />}
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function CommentRow({ comment, own, onDelete, c }: { comment: VideoComment; own: boolean; onDelete: () => void; c: ReturnType<typeof useColors> }) {
  return (
    <View style={styles.commentRow}>
      {comment.author.avatar ? <Image source={{ uri: comment.author.avatar }} style={styles.commentAvatar} contentFit="cover" /> :
        <View style={[styles.commentAvatar, styles.commentAvatarFallback, { backgroundColor: c.muted }]}><Text style={{ color: c.text, fontFamily: F.semi }}>{comment.author.nickname.slice(0, 1)}</Text></View>}
      <View style={{ flex: 1 }}>
        <View style={styles.commentMeta}><Text style={[styles.commentName, { color: c.text }]}>{comment.author.nickname}</Text><Text style={[styles.commentDate, { color: c.mutedForeground }]}>{relativeTime(comment.createdAt)}</Text></View>
        <Text style={[styles.commentBody, { color: c.text }]}>{comment.body}</Text>
      </View>
      {own ? <Pressable testID={`video-comment-delete-${comment.id}`} accessibilityRole="button" accessibilityLabel="Kendi yorumunu sil" onPress={onDelete} style={styles.deleteComment}>
        <Feather name="trash-2" size={15} color={c.mutedForeground} />
      </Pressable> : null}
    </View>
  );
}

function ShareSheet({ visible, item, ownerId, onClose }: { visible: boolean; item: VideoFeedItem; ownerId: string | null; onClose: () => void }) {
  const c = useColors();
  const { conversations, loading, error, refresh } = useDirectMessages();
  const [sending, setSending] = useState<string | null>(null);
  const [sent, setSent] = useState<string[]>([]);
  const send = async (conversation: Conversation) => {
    if (!ownerId || sending) return;
    setSending(conversation.id);
    try {
      await sendConversationMessage(conversation.id, { clientId: randomUUID(), body: '', sharedVideoId: item.id }, actorRequest(ownerId));
      setSent((old) => [...old, conversation.id]);
      Alert.alert('Video gönderildi', `${conversation.peer.nickname} sohbetine eklendi.`);
    } catch { Alert.alert('Gönderilemedi', 'Sohbet mesajı gönderilmedi. Yeniden deneyebilirsin.'); }
    finally { setSending(null); }
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalShade}>
        <Pressable accessibilityRole="button" accessibilityLabel="Paylaşımı kapat" onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={[styles.shareSheet, { backgroundColor: c.background }]}>
          <View style={[styles.sheetHandle, { backgroundColor: c.border }]} />
          <View style={styles.sheetHeader}>
            <View><Text style={[styles.sheetTitle, { color: c.text }]}>Birine gönder</Text><Text style={[styles.sheetSub, { color: c.mutedForeground }]}>Bu videoyu Afilli içinde paylaş</Text></View>
            <Pressable testID="video-share-close" accessibilityRole="button" accessibilityLabel="Kapat" onPress={onClose} style={styles.closeBtn}><Feather name="x" size={20} color={c.text} /></Pressable>
          </View>
          <View style={[styles.sharePreview, { backgroundColor: c.card, borderColor: c.border }]}>
            <View style={[styles.sharePreviewIcon, { backgroundColor: c.muted }]}><Feather name="play" size={18} color={c.primary} /></View>
            <View style={{ flex: 1 }}><Text style={[styles.sharePreviewTitle, { color: c.text }]} numberOfLines={2}>{item.caption || 'Afilli videosu'}</Text><Text style={[styles.sheetSub, { color: c.mutedForeground }]}>{item.author.nickname}</Text></View>
          </View>
          {loading ? <View style={{ padding: 24 }}><ActivityIndicator color={c.primary} /></View> : error ?
            <View style={styles.sheetState}><Text style={[styles.stateText, { color: c.mutedForeground }]}>Sohbetlerin alınamadı.</Text><Pressable onPress={() => void refresh()}><Text style={[styles.stateAction, { color: c.primary }]}>Yeniden dene</Text></Pressable></View>
            : conversations.length === 0 ? <View style={styles.sheetState}><Feather name="mail" size={25} color={c.primary} /><Text style={[styles.stateText, { color: c.mutedForeground }]}>Henüz paylaşabileceğin bir sohbet yok.</Text></View>
              : <FlatList data={conversations} keyExtractor={(conversation) => conversation.id} contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 26 }}
                renderItem={({ item: conversation }) => <Pressable testID={`video-share-to-${conversation.id}`} accessibilityRole="button"
                  accessibilityLabel={`${conversation.peer.nickname} sohbetine gönder`} onPress={() => void send(conversation)} disabled={!!sending || sent.includes(conversation.id)}
                  style={[styles.conversationRow, { borderBottomColor: c.border }]}>
                  <Avatar name={conversation.peer.nickname} uri={conversation.peer.avatar} size={42} />
                  <View style={{ flex: 1 }}><Text style={[styles.commentName, { color: c.text }]}>{conversation.peer.nickname}</Text><Text style={[styles.sheetSub, { color: c.mutedForeground }]} numberOfLines={1}>{conversation.lastMessage || 'Özel sohbet'}</Text></View>
                  {sending === conversation.id ? <ActivityIndicator color={c.primary} /> : sent.includes(conversation.id) ? <Feather name="check" size={19} color={c.primary} /> : <Feather name="send" size={17} color={c.primary} />}
                </Pressable>} />}
          <Pressable testID="video-share-native" accessibilityRole="button" onPress={() => void Share.share({ message: `${item.caption}\n${DEEP_LINK(item.id)}`, url: DEEP_LINK(item.id) })} style={[styles.nativeShare, { borderColor: c.border }]}>
            <Feather name="share" size={17} color={c.text} /><Text style={[styles.nativeShareText, { color: c.text }]}>Diğer uygulamalarda paylaş</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function uploadVideoWithProgress(url: string, body: Blob, contentType: string, onProgress: (percentage: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    request.setRequestHeader('Content-Type', contentType);
    request.timeout = 10 * 60_000;
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(100, Math.round(event.loaded / event.total * 100)));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new Error('Video yüklenemedi. Bağlantını kontrol edip yeniden dene.'));
    };
    request.onerror = () => reject(new Error('Bağlantı kesildi. Seçtiğin video duruyor; yeniden deneyebilirsin.'));
    request.ontimeout = () => reject(new Error('Video yüklemesi zaman aşımına uğradı. Yeniden deneyebilirsin.'));
    request.onabort = () => reject(new Error('Video yüklemesi durduruldu. Yeniden deneyebilirsin.'));
    request.send(body);
  });
}

function UploadVideoPreview({ uri }: { uri: string }) {
  const c = useColors();
  const player = useVideoPlayer({ uri }, (video) => {
    video.loop = true;
    video.muted = true;
  });
  return (
    <View testID="video-upload-preview" style={[styles.uploadPreview, { backgroundColor: c.card, borderColor: c.border }]}>
      <VideoView player={player} style={styles.uploadPreviewVideo} contentFit="contain" nativeControls />
    </View>
  );
}

function UploadSheet({ visible, onClose, ownerId }: { visible: boolean; onClose: () => void; ownerId: string | null }) {
  const c = useColors();
  const pendingUpload = useRef<(Awaited<ReturnType<typeof requestVideoUpload>> & { uploaded: boolean }) | null>(null);
  const [asset, setAsset] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [caption, setCaption] = useState('');
  const [audioName, setAudioName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [failure, setFailure] = useState('');
  const choose = async () => {
    if (pendingUpload.current?.uploaded) {
      setFailure('Önce mevcut videonun yayın durumunu yeniden dene.');
      return;
    }
    setFailure('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'], allowsEditing: false, quality: 1 });
      if (result.canceled || !result.assets[0]) return;
      const picked = result.assets[0];
      const size = picked.fileSize ?? (Platform.OS === 'web' ? (await (await fetch(picked.uri)).blob()).size : (new File(picked.uri).size || undefined));
      if (!size) throw new Error('Dosya boyutu okunamadı. Başka bir video seç.');
      if (size > MAX_VIDEO_BYTES) throw new Error('Video 100 MiB sınırını aşıyor.');
      const type = picked.mimeType || (picked.uri.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4');
      if (type !== 'video/mp4' && type !== 'video/quicktime') throw new Error('MP4 veya MOV biçiminde bir video seç.');
      setAsset({ ...picked, fileSize: size, mimeType: type });
      pendingUpload.current = null;
    } catch (e) { setFailure(e instanceof Error ? e.message : 'Video seçilemedi.'); }
  };
  const publish = async () => {
    if (!asset || !ownerId || busy) return;
    setBusy(true); setFailure('');
    try {
      const size = asset.fileSize ?? 0;
      if (!size || size > MAX_VIDEO_BYTES) throw new Error('Video 100 MiB sınırını aşıyor veya boyutu okunamadı.');
      const contentType = asset.mimeType === 'video/quicktime' ? 'video/quicktime' : 'video/mp4';
      setProgress(0); setProgressLabel('Yükleme hazırlanıyor');
      if (!pendingUpload.current || (!pendingUpload.current.uploaded && Date.parse(pendingUpload.current.uploadExpiresAt) <= Date.now() + 15_000)) {
        pendingUpload.current = { ...await requestVideoUpload({ contentType, size }, actorRequest(ownerId)), uploaded: false };
      }
      const upload = pendingUpload.current;
      if (!upload.uploaded) {
        setProgressLabel('Video yükleniyor');
        const body = Platform.OS === 'web' ? await (await fetch(asset.uri)).blob() : new File(asset.uri);
        await uploadVideoWithProgress(upload.uploadUrl, body, contentType, setProgress);
        upload.uploaded = true;
      }
      setProgressLabel('Yayın hazırlanıyor');
      let published: Awaited<ReturnType<typeof completeVideoUpload>>;
      try {
        published = await completeVideoUpload(upload.id, {
          caption: caption.trim(), audioName: audioName.trim() || null,
          durationMs: asset.duration && asset.duration > 0 ? Math.round(asset.duration) : null,
        }, actorRequest(ownerId));
      } catch (error) {
        if ([403, 410].includes((error as { status?: number }).status ?? 0)) pendingUpload.current = null;
        throw error;
      }
      onClose();
      pendingUpload.current = null;
      setAsset(null); setCaption(''); setAudioName('');
      router.push({ pathname: '/video/[id]', params: { id: published.id } });
    } catch (e) { setFailure(e instanceof Error ? e.message : 'Video yayımlanamadı.'); }
    finally { setBusy(false); setProgress(0); setProgressLabel(''); }
  };
  const close = () => { if (!busy) { onClose(); setFailure(''); } };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={styles.modalShade}>
        <Pressable accessibilityRole="button" accessibilityLabel="Video yayımlamayı kapat" onPress={close} style={StyleSheet.absoluteFill} />
        <KeyboardAwareScrollViewCompat keyboardShouldPersistTaps="handled" bottomOffset={60}
          style={[styles.uploadSheet, { backgroundColor: c.background }]} contentContainerStyle={styles.uploadSheetContent}>
          <View style={[styles.sheetHandle, { backgroundColor: c.border }]} />
          <View style={styles.sheetHeader}>
            <View><Text style={[styles.sheetTitle, { color: c.text }]}>Kısa videon</Text><Text style={[styles.sheetSub, { color: c.mutedForeground }]}>Okuma masandan bir an paylaş.</Text></View>
            <Pressable testID="video-upload-close" accessibilityRole="button" accessibilityLabel="Kapat" disabled={busy} onPress={close} style={styles.closeBtn}><Feather name="x" size={20} color={c.text} /></Pressable>
          </View>
          <Pressable testID="video-picker" accessibilityRole="button" accessibilityLabel={asset ? 'Başka video seç' : 'Galeriden video seç'} disabled={busy || !!pendingUpload.current?.uploaded} onPress={() => void choose()}
            style={[styles.pickerBox, { borderColor: c.border, backgroundColor: c.card }]}>
            <View style={[styles.pickerIcon, { backgroundColor: c.muted }]}><Feather name={asset ? 'film' : 'video'} size={22} color={c.primary} /></View>
            <View style={{ flex: 1 }}><Text style={[styles.commentName, { color: c.text }]} numberOfLines={1}>{asset?.fileName || 'Galeriden video seç'}</Text>
              <Text style={[styles.sheetSub, { color: c.mutedForeground }]}>{asset ? `${((asset.fileSize ?? 0) / 1024 / 1024).toFixed(1)} MiB · ${formatDuration(asset.duration ?? 0)}` : 'Yalnızca MP4 veya MOV · en fazla 100 MiB'}</Text></View>
            <Feather name="chevron-right" size={18} color={c.mutedForeground} />
          </Pressable>
          {asset ? <UploadVideoPreview uri={asset.uri} /> : null}
          <TextInput testID="video-caption-input" accessibilityLabel="Video açıklaması" value={caption} onChangeText={(text) => setCaption(text.slice(0, 1000))}
            placeholder="Bu anın hikâyesi..." placeholderTextColor={c.mutedForeground} maxLength={1000} multiline
            style={[styles.uploadInput, styles.captionInput, { borderColor: c.border, backgroundColor: c.card, color: c.text }]} />
          <TextInput testID="video-audio-input" accessibilityLabel="Ses veya müzik adı" value={audioName} onChangeText={(text) => setAudioName(text.slice(0, 160))}
            placeholder="Ses / müzik adı (isteğe bağlı)" placeholderTextColor={c.mutedForeground} maxLength={160}
            style={[styles.uploadInput, { borderColor: c.border, backgroundColor: c.card, color: c.text }]} />
          {failure ? <Text testID="video-upload-error" accessibilityLiveRegion="polite" style={styles.formError}>{failure}</Text> : null}
          {busy ? <View style={styles.uploadProgress}>
            <View style={styles.uploadProgressHeading}>
              {progressLabel === 'Video yükleniyor' ? <Text style={[styles.sheetSub, { color: c.mutedForeground }]}>{progressLabel}</Text> :
                <View style={styles.uploadProgressLabel}><ActivityIndicator color={c.primary} /><Text style={[styles.sheetSub, { color: c.mutedForeground }]}>{progressLabel}</Text></View>}
              {progressLabel === 'Video yükleniyor' ? <Text style={[styles.sheetSub, { color: c.primary, fontFamily: 'Inter_700Bold' }]}>{progress}%</Text> : null}
            </View>
            <View style={[styles.uploadProgressTrack, { backgroundColor: c.muted }]}>
              <View style={[styles.uploadProgressFill, { backgroundColor: c.primary, width: `${progress}%` }]} />
            </View>
          </View> : null}
          <Pressable testID="video-publish" accessibilityRole="button" accessibilityLabel={failure ? 'Yeniden dene' : 'Videoyu yayımla'} disabled={!asset || busy || !ownerId}
            onPress={() => void publish()} style={[styles.publishButton, { backgroundColor: asset && !busy ? c.primary : c.muted }]}>
            <Text style={styles.publishText}>{busy ? 'Hazırlanıyor...' : failure ? 'Yeniden dene' : 'Videoyu yayımla'}</Text><Feather name={failure ? 'refresh-cw' : 'arrow-up-right'} size={17} color="#FFF8ED" />
          </Pressable>
          <Text style={[styles.uploadFinePrint, { color: c.mutedForeground }]}>Video 30 gün yayında kalır ve sonra otomatik kaldırılır. Yayınlama yetkisi sunucuda doğrulanır.</Text>
        </KeyboardAwareScrollViewCompat>
      </View>
    </Modal>
  );
}

export function SavedVideoShelf() {
  const { ready, userId } = useCommunity();
  const c = useColors();
  const queryClient = useQueryClient();
  const { videoRevision } = useDirectMessages();
  const params = undefined;
  const saved = useGetSavedVideos(params, {
    query: { enabled: ready && !!userId, queryKey: scoped(getGetSavedVideosQueryKey(params), userId), refetchOnWindowFocus: true },
    request: actorRequest(userId),
  });
  useEffect(() => {
    if (!videoRevision || !userId) return;
    void queryClient.invalidateQueries({ queryKey: scoped(getGetSavedVideosQueryKey(params), userId) });
  }, [videoRevision, userId, queryClient]);
  const items = saved.data?.items ?? [];
  return (
    <View style={styles.savedSection} testID="library-saved-videos">
      <View style={styles.savedHeading}><View><Text style={[styles.savedTitle, { color: c.text }]}>Kaydettiğim videolar</Text><Text style={[styles.savedSub, { color: c.mutedForeground }]}>Kitaplarının yanında, dönüp bakmak için.</Text></View><Feather name="bookmark" size={18} color={c.primary} /></View>
      {saved.isLoading ? <View style={{ paddingHorizontal: 18, gap: 8 }}>{[0, 1].map((i) => <View key={i} style={[styles.savedSkeleton, { backgroundColor: c.muted }]} />)}</View>
        : saved.isError ? <View style={styles.savedEmpty}><Text style={[styles.stateText, { color: c.mutedForeground }]}>Kaydedilen videolar alınamadı.</Text><Pressable testID="library-saved-videos-retry" accessibilityRole="button" onPress={() => void saved.refetch()}><Text style={[styles.stateAction, { color: c.primary }]}>Yeniden dene</Text></Pressable></View>
          : items.length === 0 ? <View style={styles.savedEmpty}><Text style={[styles.stateText, { color: c.mutedForeground }]}>Henüz kaydettiğin bir video yok.</Text></View>
            : <FlatList horizontal showsHorizontalScrollIndicator={false} data={items} keyExtractor={(item) => item.id}
              contentContainerStyle={{ paddingHorizontal: 18, gap: 10 }}
              renderItem={({ item }) => <Pressable testID={`library-video-${item.id}`} accessibilityRole="link" accessibilityLabel={`${item.caption || 'Video'}, videoyu aç`}
                onPress={() => router.push({ pathname: '/video/[id]', params: { id: item.id } })} style={[styles.savedVideoCard, { backgroundColor: c.card, borderColor: c.border }]}>
                <View style={[styles.savedVideoPoster, { backgroundColor: c.muted }]}><Feather name="play" size={20} color={c.primary} /></View>
                <Text style={[styles.savedVideoCaption, { color: c.text }]} numberOfLines={2}>{item.caption || 'Başlıksız video'}</Text>
                <Text style={[styles.savedVideoAuthor, { color: c.mutedForeground }]} numberOfLines={1}>{item.author.nickname}</Text>
              </Pressable>} />}
    </View>
  );
}

function Avatar({ name, uri, size }: { name: string; uri: string | null; size: number }) {
  return uri ? <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} contentFit="cover" />
    : <View style={[styles.avatarFallback, { width: size, height: size, borderRadius: size / 2 }]}><Text style={styles.avatarInitial}>{name.slice(0, 1).toLocaleUpperCase('tr-TR')}</Text></View>;
}

function EmptyFeed({ canUpload, publishAccess, requestBusy, requestError, onSubscribe, onUpload, onBack }: {
  canUpload: boolean; publishAccess: VideoPublishAccessState; requestBusy: boolean; requestError: string;
  onSubscribe: () => void; onUpload: () => void; onBack: () => void;
}) {
  const c = useColors();
  return <View style={[styles.emptyFeed, { backgroundColor: c.background }]} testID="video-feed-empty">
    <ScreenBack onPress={onBack} label="Ana sayfaya dön" />
    <View style={[styles.emptyGlyph, { borderColor: c.border }]}><Feather name="book-open" size={29} color={c.primary} /><View style={[styles.emptyPlay, { backgroundColor: c.background }]}><Feather name="play" size={15} color={c.primary} /></View></View>
    <Text style={[styles.emptyEyebrow, { color: c.primary }]}>AFILLI / KISA VİDEO</Text>
    <Text style={[styles.emptyTitle, { color: c.text }]}>Henüz bir hikâye{'\n'}hareket etmedi.</Text>
    <Text style={[styles.emptyBody, { color: c.mutedForeground }]}>Yazarların ve okurların ilk videoları burada buluşacak.</Text>
    {canUpload ? <>
      {publishAccess.status === 'approved' ? <Text testID="video-publish-access-approved" style={[styles.emptyBody, { color: c.primary }]}>Videonu paylaşabilirsin.</Text> : null}
      <Pressable testID="video-empty-upload" accessibilityRole="button" onPress={onUpload} style={[styles.emptyButton, { backgroundColor: c.primary }]}><Text style={styles.emptyButtonText}>İlk videonu paylaş</Text><Feather name="arrow-up-right" size={16} color="#FFF8ED" /></Pressable>
    </> : publishAccess.status === 'pending' ? (
      <View testID="video-empty-access-pending" style={[styles.emptyAccessState, { borderColor: c.border, backgroundColor: c.card }]}>
        <Feather name="clock" size={16} color={c.primary} />
        <Text style={[styles.emptyAccessText, { color: c.text }]}>Başvurun yönetici incelemesinde.</Text>
      </View>
    ) : <>
      {publishAccess.status === 'expired' ? <Text testID="video-access-expired" style={[styles.emptyBody, { color: c.mutedForeground }]}>30 günlük video paylaşım süren doldu.</Text> : null}
      {publishAccess.status === 'rejected' && publishAccess.decisionReason ? <Text testID="video-access-rejection-reason" style={[styles.emptyBody, { color: c.mutedForeground }]}>{publishAccess.decisionReason}</Text> : null}
      <Pressable testID="video-empty-subscribe" accessibilityRole="button" disabled={requestBusy} onPress={onSubscribe} style={[styles.emptyButton, { backgroundColor: c.primary, opacity: requestBusy ? 0.65 : 1 }]}>
        {requestBusy ? <ActivityIndicator size="small" color="#FFF8ED" /> : <Feather name={publishAccess.status === 'rejected' || publishAccess.status === 'expired' ? 'rotate-cw' : 'user-plus'} size={16} color="#FFF8ED" />}
        <Text style={styles.emptyButtonText}>{requestBusy ? 'Başvuru gönderiliyor…' : publishAccess.status === 'rejected' || publishAccess.status === 'expired' ? 'Yeniden başvur' : 'Abone ol'}</Text>
      </Pressable>
    </>}
    {requestError ? <Text testID="video-subscribe-error" accessibilityLiveRegion="polite" style={[styles.emptyBody, { color: '#B8473D' }]}>{requestError}</Text> : null}
  </View>;
}

function FeedLoading({ onBack }: { onBack?: () => void } = {}) {
  return <View style={styles.feedLoading} testID="video-feed-loading">{onBack ? <ScreenBack onPress={onBack} label="Geri" /> : null}<View style={styles.loadingTop}><View style={styles.skeletonLine} /><View style={styles.skeletonCircle} /></View><View style={styles.loadingBottom}><View style={styles.skeletonLineWide} /><View style={styles.skeletonLineShort} /></View><ActivityIndicator color="#E2C488" /></View>;
}
function FeedPageLoading() { return <View style={styles.pageLoading}><ActivityIndicator color="#E2C488" /></View>; }
function FeedError({ title = 'Akış açılamadı', onRetry, onBack }: { title?: string; onRetry: () => void; onBack?: () => void }) {
  return <View style={styles.feedError} testID="video-feed-error">{onBack ? <ScreenBack onPress={onBack} label="Geri" /> : null}<Feather name="wifi-off" size={27} color="#E5C37C" /><Text style={styles.feedErrorTitle}>{title}</Text><Text style={styles.feedErrorBody}>Video listesi alınamadı. Bağlantını kontrol edip yeniden dene.</Text><Pressable testID="video-feed-retry" accessibilityRole="button" onPress={onRetry} style={styles.retryButton}><Text style={styles.retryText}>Yeniden dene</Text></Pressable></View>;
}
function ScreenBack({ onPress, label }: { onPress: () => void; label: string }) {
  const insets = useSafeAreaInsets();
  return <Pressable testID="video-screen-back" accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={[styles.stateBack, { top: Platform.OS === 'web' ? 66 : Math.max(8, insets.top) + 8 }]}>
    <Feather name="arrow-left" size={21} color="#FFF8ED" />
  </Pressable>;
}
function SignedOutFeed({ onBack, title = 'Afilli videolarını görmek için giriş yap' }: { onBack: () => void; title?: string }) {
  return <View style={styles.feedError} testID="video-sign-in-required">
    <ScreenBack onPress={onBack} label="Geri" />
    <Feather name="lock" size={28} color="#E5C37C" />
    <Text style={styles.feedErrorTitle}>{title}</Text>
    <Text style={styles.feedErrorBody}>Giriş yaptığında videoları izleyebilir, yorum yapabilir ve kaydedebilirsin.</Text>
    <Pressable testID="video-sign-in" accessibilityRole="button" onPress={() => router.push('/sign-in')} style={styles.retryButton}>
      <Text style={styles.retryText}>Giriş yap</Text>
    </Pressable>
  </View>;
}
function relativeTime(date: string) {
  const elapsed = Math.max(0, Date.now() - Date.parse(date));
  if (!Number.isFinite(elapsed)) return '';
  if (elapsed < 60_000) return 'şimdi';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} dk önce`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} sa önce`;
  return `${Math.floor(elapsed / 86_400_000)} gün önce`;
}
function formatDuration(ms: number) {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  feedRoot: { flex: 1, backgroundColor: '#1C1714' },
  videoScene: { width: '100%', overflow: 'hidden', backgroundColor: '#1C1714', justifyContent: 'flex-end' },
  topBar: { position: 'absolute', top: Platform.OS === 'web' ? 66 : 46, left: 18, right: 18, zIndex: 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stateBack: { position: 'absolute', left: 18, zIndex: 5, width: 40, height: 40, borderRadius: 22, backgroundColor: 'rgba(24,18,15,0.52)', alignItems: 'center', justifyContent: 'center' },
  brandLockup: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  brandName: { color: '#FFF8ED', fontFamily: F.serifBold, fontSize: 24, letterSpacing: -0.8 },
  brandSep: { color: '#E8C982', fontSize: 14, fontFamily: F.med },
  brandSection: { color: '#F0E3CF', fontFamily: F.body, fontSize: 13, letterSpacing: 1.4 },
  topActions: { flexDirection: 'row', gap: 8 },
  topIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 22, backgroundColor: 'rgba(24,18,15,0.36)' },
  sideRail: { position: 'absolute', right: 13, bottom: 143, zIndex: 2, alignItems: 'center', gap: 17 },
  action: { width: 47, alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 3 },
  actionSmall: { width: 42, height: 40, alignItems: 'center', justifyContent: 'center' },
  actionCount: { fontFamily: F.semi, color: '#FFF8ED', fontSize: 12, textShadowColor: 'rgba(0,0,0,0.45)', textShadowRadius: 5 },
  actionLabel: { fontFamily: F.med, color: '#FFF8ED', fontSize: 10, textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 4 },
  captionStack: { position: 'absolute', left: 18, right: 70, bottom: 34, zIndex: 2, gap: 9 },
  creatorRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  creator: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '72%' },
  avatar: { width: 37, height: 37, borderRadius: 20, borderWidth: 1, borderColor: 'rgba(255,248,237,0.75)' },
  avatarFallback: { width: 37, height: 37, borderRadius: 20, borderWidth: 1, borderColor: 'rgba(255,248,237,0.65)', backgroundColor: '#7D6758', alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { color: '#FFF8ED', fontFamily: F.semi, fontSize: 15 },
  creatorName: { fontFamily: F.semi, fontSize: 14, color: '#FFF8ED', textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 5 },
  creatorBadge: { color: '#E9CD8C', fontFamily: F.med, fontSize: 10, marginTop: 1 },
  followButton: { borderColor: 'rgba(255,248,237,0.85)', borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  followingButton: { backgroundColor: 'rgba(255,248,237,0.14)', borderColor: 'rgba(255,248,237,0.4)' },
  followText: { color: '#FFF8ED', fontFamily: F.semi, fontSize: 11 },
  followingText: { color: '#F2E5D4' },
  caption: { color: '#FFF8ED', fontFamily: F.body, fontSize: 14, lineHeight: 19, textShadowColor: 'rgba(0,0,0,0.55)', textShadowRadius: 6 },
  audioLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  audioName: { color: '#F3E9D8', fontFamily: F.med, fontSize: 11, maxWidth: 170 },
  audioDot: { color: '#F3E9D8', fontSize: 12 },
  postedAt: { color: '#F3E9D8', fontFamily: F.body, fontSize: 10 },
  viewCount: { alignSelf: 'flex-start', marginTop: 6, flexDirection: 'row', alignItems: 'center', gap: 5 },
  viewCountText: { color: '#F3E9D8', fontFamily: F.med, fontSize: 11 },
  progressTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 2, backgroundColor: 'rgba(255,248,237,0.3)', zIndex: 3 },
  progressFill: { height: 2, backgroundColor: '#E7C982' },
  centerPlay: { position: 'absolute', left: '50%', top: '50%', marginLeft: -31, marginTop: -31, width: 62, height: 62, borderRadius: 34, backgroundColor: 'rgba(24,18,15,0.5)', borderWidth: 1, borderColor: 'rgba(255,248,237,0.55)', alignItems: 'center', justifyContent: 'center', paddingLeft: 3 },
  loadingPill: { position: 'absolute', top: '50%', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, backgroundColor: 'rgba(26,19,16,0.6)' },
  loadingText: { color: '#F6E9D7', fontFamily: F.med, fontSize: 12 },
  failedOverlay: { position: 'absolute', top: '42%', alignSelf: 'center', alignItems: 'center', gap: 9, padding: 20, borderRadius: 18, backgroundColor: 'rgba(24,18,15,0.62)' },
  failedText: { color: '#F8E8D3', fontFamily: F.semi, fontSize: 14 },
  retryButton: { marginTop: 4, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: '#E8C982' },
  retryText: { color: '#F8E8D3', fontFamily: F.semi, fontSize: 12 },
  uploadFab: { position: 'absolute', top: Platform.OS === 'web' ? 67 : 46, right: 18, zIndex: 5, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#E8C982', borderRadius: 22, paddingHorizontal: 13, paddingVertical: 9 },
  uploadFabText: { color: '#271B17', fontFamily: F.semi, fontSize: 12 },
  accessFab: { position: 'absolute', right: 18, zIndex: 5, minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: '#E8C982', borderRadius: 22, paddingHorizontal: 13, paddingVertical: 9 },
  accessFabPending: { backgroundColor: 'rgba(34,27,23,0.84)', borderWidth: 1, borderColor: 'rgba(255,248,237,0.56)' },
  accessFabText: { color: '#271B17', fontFamily: F.semi, fontSize: 12 },
  accessApproved: { position: 'absolute', right: 18, zIndex: 5, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 18, paddingHorizontal: 11, paddingVertical: 7, backgroundColor: 'rgba(28,23,20,0.82)' },
  accessApprovedText: { color: '#FFF8ED', fontFamily: F.semi, fontSize: 11 },
  accessError: { position: 'absolute', left: 18, right: 18, zIndex: 5, color: '#FFF8ED', backgroundColor: 'rgba(28,23,20,0.88)', borderRadius: 10, padding: 9, fontFamily: F.med, fontSize: 12 },
  emptyFeed: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 30 },
  emptyGlyph: { width: 78, height: 78, borderWidth: 1, borderRadius: 25, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-7deg' }] },
  emptyPlay: { position: 'absolute', right: -8, bottom: -4, width: 31, height: 31, borderRadius: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#DCCCAA' },
  emptyEyebrow: { marginTop: 28, fontFamily: F.semi, fontSize: 10, letterSpacing: 2.3 },
  emptyTitle: { marginTop: 12, textAlign: 'center', fontFamily: F.serifBold, fontSize: 31, lineHeight: 37, letterSpacing: -0.4 },
  emptyBody: { maxWidth: 260, marginTop: 12, textAlign: 'center', fontFamily: F.body, fontSize: 14, lineHeight: 21 },
  emptyButton: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 18, paddingVertical: 13, borderRadius: 22, marginTop: 24 },
  emptyButtonText: { color: '#FFF8ED', fontFamily: F.semi, fontSize: 13 },
  emptyAccessState: { maxWidth: 300, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 11, marginTop: 22 },
  emptyAccessText: { fontFamily: F.semi, fontSize: 12 },
  feedLoading: { flex: 1, justifyContent: 'space-between', padding: 22, paddingTop: 70, paddingBottom: 48, backgroundColor: '#1C1714' },
  loadingTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  skeletonLine: { height: 16, width: 78, borderRadius: 8, backgroundColor: 'rgba(255,248,237,0.13)' },
  skeletonCircle: { width: 38, height: 38, borderRadius: 20, backgroundColor: 'rgba(255,248,237,0.13)' },
  loadingBottom: { gap: 12 },
  skeletonLineWide: { height: 17, width: '70%', borderRadius: 8, backgroundColor: 'rgba(255,248,237,0.13)' },
  skeletonLineShort: { height: 13, width: '46%', borderRadius: 8, backgroundColor: 'rgba(255,248,237,0.1)' },
  pageLoading: { height: 80, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1C1714' },
  feedError: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 30, backgroundColor: '#211B18', gap: 11 },
  feedErrorTitle: { color: '#F6E9D7', fontFamily: F.serifBold, fontSize: 23 },
  feedErrorBody: { maxWidth: 280, textAlign: 'center', color: '#C8B8A4', fontFamily: F.body, fontSize: 13, lineHeight: 19 },
  modalShade: { flex: 1, backgroundColor: 'rgba(20,14,11,0.58)', justifyContent: 'flex-end' },
  sheet: { height: '78%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 10 },
  reportSheet: { maxHeight: '90%', minHeight: '64%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 10 },
  reportContent: { paddingHorizontal: 18, paddingBottom: Platform.OS === 'web' ? 34 : 24, gap: 8 },
  reportReason: { minHeight: 44, borderWidth: 1, borderRadius: 13, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  reportReasonText: { flex: 1, fontFamily: F.med, fontSize: 13 },
  reportDetails: { minHeight: 82, maxHeight: 130, borderWidth: 1, borderRadius: 13, paddingHorizontal: 12, paddingVertical: 10, textAlignVertical: 'top', fontFamily: F.body, fontSize: 13, marginTop: 4 },
  reportSubmit: { minHeight: 47, borderRadius: 24, marginTop: 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  reportSubmitText: { color: '#FFF8ED', fontFamily: F.semi, fontSize: 13 },
  shareSheet: { height: '78%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 10 },
  uploadSheet: { maxHeight: '92%', minHeight: '68%', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 10, paddingBottom: Platform.OS === 'web' ? 34 : 24 },
  uploadSheetContent: { flexGrow: 1 },
  sheetHandle: { alignSelf: 'center', width: 38, height: 4, borderRadius: 3, marginBottom: 15 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingBottom: 12 },
  sheetTitle: { fontFamily: F.serifBold, fontSize: 22 },
  sheetSub: { fontFamily: F.body, fontSize: 12, marginTop: 3 },
  closeBtn: { minWidth: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  commentSkeleton: { height: 46, borderRadius: 12, opacity: 0.5 },
  sheetState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 24 },
  stateText: { textAlign: 'center', fontFamily: F.body, fontSize: 13, lineHeight: 19 },
  stateAction: { fontFamily: F.semi, fontSize: 13, padding: 8 },
  commentComposer: { flexDirection: 'row', alignItems: 'flex-end', gap: 9, paddingHorizontal: 15, paddingTop: 11, paddingBottom: Platform.OS === 'web' ? 28 : 15, borderTopWidth: StyleSheet.hairlineWidth },
  commentInput: { flex: 1, minHeight: 43, maxHeight: 100, borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, fontFamily: F.body, fontSize: 14 },
  sendComment: { width: 40, height: 40, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 1 },
  formError: { color: '#B8473D', fontFamily: F.med, fontSize: 12, paddingHorizontal: 18, paddingBottom: 4 },
  commentRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  commentAvatar: { width: 34, height: 34, borderRadius: 18 },
  commentAvatarFallback: { alignItems: 'center', justifyContent: 'center' },
  commentMeta: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  commentName: { fontFamily: F.semi, fontSize: 13 },
  commentDate: { fontFamily: F.body, fontSize: 10 },
  commentBody: { fontFamily: F.body, fontSize: 13, lineHeight: 19, marginTop: 4 },
  deleteComment: { padding: 7 },
  sharePreview: { marginHorizontal: 18, marginBottom: 7, padding: 10, borderWidth: 1, borderRadius: 15, flexDirection: 'row', alignItems: 'center', gap: 11 },
  sharePreviewIcon: { width: 49, height: 55, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  sharePreviewTitle: { fontFamily: F.semi, fontSize: 13, lineHeight: 18 },
  conversationRow: { minHeight: 65, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  nativeShare: { marginHorizontal: 18, marginBottom: 18, borderTopWidth: StyleSheet.hairlineWidth, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  nativeShareText: { fontFamily: F.med, fontSize: 13 },
  pickerBox: { minHeight: 78, borderWidth: 1, borderRadius: 16, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  pickerIcon: { width: 46, height: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  uploadPreview: { height: 168, borderWidth: 1, borderRadius: 16, overflow: 'hidden', marginBottom: 12 },
  uploadPreviewVideo: { width: '100%', height: '100%' },
  uploadInput: { borderWidth: 1, borderRadius: 13, paddingHorizontal: 14, paddingVertical: 12, fontFamily: F.body, fontSize: 14, marginBottom: 11 },
  captionInput: { minHeight: 86, textAlignVertical: 'top' },
  uploadProgress: { gap: 8, paddingVertical: 8 },
  uploadProgressHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  uploadProgressLabel: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  uploadProgressTrack: { height: 5, borderRadius: 3, overflow: 'hidden' },
  uploadProgressFill: { height: '100%', borderRadius: 3 },
  publishButton: { minHeight: 48, borderRadius: 25, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, marginTop: 5 },
  publishText: { color: '#FFF8ED', fontFamily: F.semi, fontSize: 14 },
  uploadFinePrint: { fontFamily: F.body, fontSize: 10, lineHeight: 15, textAlign: 'center', paddingHorizontal: 12, paddingTop: 9 },
  sharedVideo: { minWidth: 190, maxWidth: 280, borderWidth: 1, borderRadius: 14, padding: 9, flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 4 },
  sharedVideoMark: { width: 37, height: 42, borderRadius: 8, backgroundColor: 'rgba(184,137,58,0.12)', alignItems: 'center', justifyContent: 'center' },
  sharedVideoTitle: { fontFamily: F.semi, fontSize: 12, lineHeight: 16 },
  sharedVideoAuthor: { fontFamily: F.body, fontSize: 10, marginTop: 4 },
  savedSection: { marginTop: 14, marginBottom: 22 },
  savedHeading: { marginHorizontal: 18, marginBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  savedTitle: { fontFamily: F.serifBold, fontSize: 21 },
  savedSub: { fontFamily: F.body, fontSize: 11, marginTop: 2 },
  savedSkeleton: { height: 65, borderRadius: 12, opacity: 0.5 },
  savedEmpty: { marginHorizontal: 18, minHeight: 65, borderRadius: 14, borderWidth: 1, borderStyle: 'dashed', borderColor: '#D9C7A8', alignItems: 'center', justifyContent: 'center', padding: 12, gap: 3 },
  savedVideoCard: { width: 128, borderRadius: 13, borderWidth: 1, padding: 8 },
  savedVideoPoster: { height: 86, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  savedVideoCaption: { fontFamily: F.semi, fontSize: 11, lineHeight: 15, marginTop: 7 },
  savedVideoAuthor: { fontFamily: F.body, fontSize: 10, marginTop: 3 },
});

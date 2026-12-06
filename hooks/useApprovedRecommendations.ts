import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { fetch as expoFetch } from 'expo/fetch';
import { getGetPromotedBooksQueryKey, getPromotedBookEvents, useGetPromotedBooks } from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { selectCurrentRecommendations } from '@/lib/approved-recommendations';

/** Both recommendation surfaces use this exact feed and account-scoped cache. No catalog fallback. */
export function useApprovedRecommendations(enabled = true) {
  const { ready, userId } = useCommunity();
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  const qc = useQueryClient();
  const [active, setActive] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const [streamError, setStreamError] = useState(false);
  const [, tick] = useState(0);
  const live = enabled && ready && focused && active;
  const previousLive = useRef(false);
  const verifiedSince = useRef(Date.now());
  // On returning to a screen, do not expose a previous session's cached approval.
  if (live && !previousLive.current) verifiedSince.current = Date.now();
  previousLive.current = live;
  const key = scoped([...getGetPromotedBooksQueryKey(), 'admin-approved-v2'], userId);
  const query = useGetPromotedBooks({ request: { ...actorRequest(userId), cache: 'no-store' }, query: {
    enabled: live, queryKey: key, staleTime: 0, gcTime: 0, retry: false,
    refetchOnMount: 'always', refetchInterval: live ? 5_000 : false,
  } });

  useEffect(() => {
    const update = () => setActive(AppState.currentState === 'active'
      && (Platform.OS !== 'web' || typeof document === 'undefined' || document.visibilityState !== 'hidden'));
    const sub = AppState.addEventListener('change', update);
    if (Platform.OS === 'web' && typeof document !== 'undefined') document.addEventListener('visibilitychange', update);
    return () => {
      sub.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    if (!live) return;
    let stopped = false;
    let controller: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let revision = 0;
    const refresh = async () => {
      const mine = ++revision;
      await qc.cancelQueries({ queryKey: key, exact: true });
      if (stopped || mine !== revision) return;
      qc.setQueryData(key, [], { updatedAt: 0 });
      await qc.invalidateQueries({ queryKey: key, exact: true });
    };
    const connect = async () => {
      controller = new AbortController();
      const arm = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => controller?.abort(), 35_000);
      };
      try {
        arm();
        const response = await getPromotedBookEvents({ ...actorRequest(userId), signal: controller.signal,
          cache: 'no-store', headers: { Accept: 'text/event-stream' },
          fetcher: expoFetch as typeof globalThis.fetch, responseType: 'response' }) as unknown as Response;
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Öneriler canlı bağlantısı kurulamadı.');
        if (!stopped) setStreamError(false);
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let buffer = '';
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) throw new Error('Öneriler bağlantısı kapandı.');
          arm();
          buffer += decoder.decode(value, { stream: true }).replace(/\r/g, '');
          let boundary: number;
          while ((boundary = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            if (frame.includes('event: change')) void refresh();
          }
          if (buffer.length > 8192) throw new Error('Geçersiz öneri olayı.');
        }
      } catch (error) {
        if (!stopped) {
          console.warn('Öneriler canlı bağlantısı kesildi:', error instanceof Error ? error.message : 'Bilinmeyen bağlantı hatası');
          // Fail closed, including on a network loss: never display stale approvals.
          await qc.cancelQueries({ queryKey: key, exact: true });
          if (!stopped) {
            setStreamError(true);
            qc.setQueryData(key, [], { updatedAt: 0 });
          }
        }
      } finally {
        clearTimeout(watchdog);
        controller?.abort();
        if (!stopped) retry = setTimeout(() => void connect(), 2_000);
      }
    };
    void connect();
    return () => { stopped = true; controller?.abort(); clearTimeout(retry); clearTimeout(watchdog); };
  }, [live, userId, qc]);

  const verified = live && query.isFetchedAfterMount && query.dataUpdatedAt >= verifiedSince.current && !query.isError;
  const items = selectCurrentRecommendations(query.data, verified);
  const nextExpiry = Math.min(...items.map(book => new Date(book.recommendationExpiresAt!).getTime()));
  useEffect(() => {
    if (!live || !Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => tick(n => n + 1), Math.min(2_147_483_647, Math.max(1, nextExpiry - Date.now() + 1)));
    return () => clearTimeout(timer);
  }, [live, nextExpiry]);
  const isError = query.isError || (live && streamError && !verified);
  return { ...query, items, isError, isLoading: live && !isError && !verified };
}

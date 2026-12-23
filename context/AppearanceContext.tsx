import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { io, type Socket } from 'socket.io-client';
import { getUserTheme, syncUserTheme } from '@workspace/api-client-react';
import { makeThemeSettings, normalizeThemeSettings, type AccountThemeSettings, type ThemeColorSet, type ThemeMode } from '@workspace/afilli-theme';
import { APPEARANCE_KEY, COLOR_THEMES, type ColorThemeId, DEFAULT_PREFS, MAX_VOLUME, clampVolume, createLatestWriter, defaultModeForTheme, normalizeThemeColors, parsePrefs, type AppearancePrefs, type ThemeId } from '@/lib/appearancePrefs';
import { useAuth } from './AuthContext';

export { MAX_VOLUME };
export type { ThemeId };
export type { ThemeColorSet, ThemeMode };
export { COLOR_THEMES };
export const THEME_NAMES: Record<ThemeId, string> = {
  classic: 'Klasik Krem', lava: 'Alev / Lav - 3D Canlı',
  ...(Object.fromEntries(COLOR_THEMES.map((t) => [t.id, t.label])) as Record<ColorThemeId, string>),
};

export type SoundState = 'off' | 'loading' | 'playing' | 'blocked' | 'error';

type Ctx = AppearancePrefs & {
  themeSettings: AccountThemeSettings;
  syncStatus: 'saved' | 'pending' | 'offline' | 'error';
  isLava: boolean;
  ready: boolean;              // stored prefs hydrated (or read failed)
  loadError: string | null;
  saveError: string | null;
  retrySave: () => void;
  setTheme: (t: ThemeId) => void;
  setMode: (mode: ThemeMode) => void;
  setThemeColors: (colors: Partial<ThemeColorSet>) => void;
  setSound: (on: boolean) => void;
  setVolume: (v: number) => void;
  active: boolean;             // app foregrounded / tab visible
  reduceMotion: boolean;
  lowPower: boolean | null;    // null = cannot detect on this device/build
  soundState: SoundState;
  soundError: string | null;
  retrySound: () => void;
};
const AppearanceContext = createContext<Ctx | null>(null);
const DEVICE_PREFS_KEY = 'afilli.appearance.device.v2';
const GUEST_THEME_KEY = 'afilli.appearance.guest.v2';
const ACCOUNT_THEME_PREFIX = 'afilli.appearance.account.v2:';
type ThemeCache = { settings: AccountThemeSettings; baseVersion: number; pending: boolean };
type ThemeWrite = { ownerId: string | null; cache: ThemeCache };
const themeStorageKey = (ownerId: string | null) => ownerId
  ? `${ACCOUNT_THEME_PREFIX}${encodeURIComponent(ownerId)}`
  : GUEST_THEME_KEY;
function parseThemeCache(raw: string | null): ThemeCache | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ThemeCache>;
    if (!value.settings || typeof value.settings !== 'object') return null;
    const settings = normalizeThemeSettings(value.settings);
    const baseVersion = Number.isSafeInteger(value.baseVersion) && Number(value.baseVersion) >= 0
      ? Number(value.baseVersion) : settings.version;
    return { settings, baseVersion, pending: value.pending === true };
  } catch { return null; }
}

// Optional native module: a stale dev binary without expo-battery must not crash.
type BatteryMod = typeof import('expo-battery');
function loadBattery(): BatteryMod | null {
  if (Platform.OS === 'web') return null;
  try { return require('expo-battery') as BatteryMod; } catch { return null; }
}

const CRACKLE = require('@/assets/sounds/flame-crackle.wav');

export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const auth = useAuth();
  const ownerRef = useRef<string | null>(auth.userId);
  ownerRef.current = auth.userId;
  const [prefs, setPrefs] = useState<AppearancePrefs>(DEFAULT_PREFS);
  const [themeSettings, setThemeSettings] = useState<AccountThemeSettings>(() => makeThemeSettings('classic'));
  const [readyForOwner, setReadyForOwner] = useState<string | null | undefined>(undefined);
  const ready = auth.isLoaded && readyForOwner === auth.userId;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const latest = useRef(prefs);
  latest.current = prefs;
  const themeRef = useRef(themeSettings);
  themeRef.current = themeSettings;
  const settingsOwnerRef = useRef<string | null>(auth.userId);
  const pendingTheme = useRef<{ ownerId: string; cache: ThemeCache } | null>(null);
  const syncing = useRef(false);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const [syncStatus, setSyncStatus] = useState<Ctx['syncStatus']>('saved');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const themeWriter = useRef(createLatestWriter<ThemeWrite>(
    ({ ownerId, cache }) => AsyncStorage.setItem(themeStorageKey(ownerId), JSON.stringify(cache)),
    (e) => { if (mounted.current) setSaveError(e ? 'Tema ayarı bu cihazda kaydedilemedi.' : null); },
  )).current;
  const deviceWriter = useRef(createLatestWriter<Pick<AppearancePrefs, 'sound' | 'volume'>>(
    (devicePrefs) => AsyncStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(devicePrefs)),
    (e) => { if (mounted.current) setSaveError(e ? 'Görünüm ayarı kaydedilemedi.' : null); },
  )).current;

  const applySettings = useCallback((settings: AccountThemeSettings, ownerId: string | null) => {
    if (ownerRef.current !== ownerId) return;
    if (settingsOwnerRef.current === ownerId && settings.version < themeRef.current.version) return;
    settingsOwnerRef.current = ownerId;
    themeRef.current = settings;
    setThemeSettings(settings);
    const next = { ...latest.current, theme: settings.themeId, mode: settings.mode, colors: settings.colors };
    latest.current = next;
    setPrefs(next);
  }, []);

  useEffect(() => {
    if (!auth.isLoaded) return;
    const ownerId = auth.userId;
    ownerRef.current = ownerId;
    let active = true;
    setReadyForOwner(undefined);
    setLoadError(null);
    setSyncStatus('saved');
    pendingTheme.current = null;
    const hydrate = async () => {
      let cached: ThemeCache | null = null;
      try {
        const [deviceRaw, localRaw, legacyRaw] = await Promise.all([
          AsyncStorage.getItem(DEVICE_PREFS_KEY),
          AsyncStorage.getItem(themeStorageKey(ownerId)),
          ownerId ? Promise.resolve(null) : AsyncStorage.getItem(APPEARANCE_KEY),
        ]);
        if (!active) return;
        const legacyPrefs = parsePrefs(legacyRaw);
        const deviceValues = deviceRaw ? JSON.parse(deviceRaw) as Partial<AppearancePrefs> : legacyPrefs;
        const nextPrefs = {
          ...latest.current,
          sound: typeof deviceValues.sound === 'boolean' ? deviceValues.sound : DEFAULT_PREFS.sound,
          volume: clampVolume(deviceValues.volume),
        };
        latest.current = nextPrefs;
        setPrefs(nextPrefs);
        cached = parseThemeCache(localRaw);
        if (!cached && !ownerId && legacyRaw) {
          cached = {
            settings: makeThemeSettings(legacyPrefs.theme, legacyPrefs.mode, 0, new Date(0).toISOString(), legacyPrefs.colors),
            baseVersion: 0,
            pending: false,
          };
        }
        const initial = cached?.settings ?? makeThemeSettings('classic');
        applySettings(initial, ownerId);
      } catch {
        if (active) setLoadError('Kayıtlı görünüm ayarı okunamadı.');
      }
      if (!active) return;
      if (!ownerId) {
        setReadyForOwner(null);
        return;
      }
      if (auth.offline) {
        setSyncStatus(cached?.pending ? 'offline' : 'saved');
        setReadyForOwner(ownerId);
        return;
      }
      try {
        const remote = normalizeThemeSettings(await getUserTheme());
        if (!active) return;
        if (cached?.pending && remote.version === cached.baseVersion) {
          pendingTheme.current = { ownerId, cache: cached };
          applySettings(cached.settings, ownerId);
          setSyncStatus('pending');
          void flushRef.current();
        } else {
          pendingTheme.current = null;
          applySettings(remote, ownerId);
          setSyncStatus('saved');
          void themeWriter.save({ ownerId, cache: { settings: remote, baseVersion: remote.version, pending: false } });
        }
      } catch {
        if (!active) return;
        setSyncStatus(cached?.pending ? 'offline' : 'saved');
      } finally {
        if (active) setReadyForOwner(ownerId);
      }
    };
    void hydrate();
    return () => { active = false; };
  }, [auth.isLoaded, auth.offline, auth.userId, applySettings, themeWriter]);

  flushRef.current = async () => {
    if (syncing.current || auth.offline) return;
    syncing.current = true;
    try {
      while (pendingTheme.current && pendingTheme.current.ownerId === ownerRef.current && !auth.offline) {
        const item = pendingTheme.current;
        const settings = item.cache.settings;
        try {
          const saved = normalizeThemeSettings(await syncUserTheme({
            themeId: settings.themeId, mode: settings.mode, colors: settings.colors,
            expectedVersion: item.cache.baseVersion,
          }));
          if (item.ownerId !== ownerRef.current) return;
          const newest = pendingTheme.current;
          if (newest && newest.ownerId === item.ownerId) {
            const isStillLatest = newest.cache.settings.themeId === settings.themeId
              && newest.cache.settings.mode === settings.mode
              && JSON.stringify(newest.cache.settings.colors) === JSON.stringify(settings.colors);
            if (isStillLatest) pendingTheme.current = null;
            else {
              newest.cache = { ...newest.cache, baseVersion: saved.version, settings: { ...newest.cache.settings, version: saved.version } };
              pendingTheme.current = newest;
            }
          }
          if (!pendingTheme.current) {
            applySettings(saved, item.ownerId);
            setSyncStatus('saved');
            await themeWriter.save({ ownerId: item.ownerId, cache: { settings: saved, baseVersion: saved.version, pending: false } });
          } else {
            setSyncStatus('pending');
            await themeWriter.save({ ownerId: item.ownerId, cache: pendingTheme.current.cache });
          }
        } catch {
          try {
            const remote = normalizeThemeSettings(await getUserTheme());
            if (item.ownerId !== ownerRef.current) return;
            const newest = pendingTheme.current;
            if (remote.version !== item.cache.baseVersion) {
              pendingTheme.current = null;
              applySettings(remote, item.ownerId);
              setSyncStatus('saved');
              await themeWriter.save({ ownerId: item.ownerId, cache: { settings: remote, baseVersion: remote.version, pending: false } });
              continue;
            }
            if (newest?.ownerId === item.ownerId) {
              newest.cache = { ...newest.cache, baseVersion: remote.version, settings: { ...newest.cache.settings, version: remote.version } };
              pendingTheme.current = newest;
              await themeWriter.save({ ownerId: item.ownerId, cache: newest.cache });
            }
            break;
          } catch {
            if (pendingTheme.current?.ownerId === item.ownerId) {
              setSyncStatus('offline');
              await themeWriter.save({ ownerId: item.ownerId, cache: pendingTheme.current.cache });
            }
            break;
          }
        }
      }
    } finally {
      syncing.current = false;
    }
  };

  const saveTheme = useCallback((next: AccountThemeSettings) => {
    const ownerId = ownerRef.current;
    const existing = pendingTheme.current;
    const baseVersion = existing?.ownerId === ownerId ? existing.cache.baseVersion : themeRef.current.version;
    const cache: ThemeCache = { settings: next, baseVersion, pending: !!ownerId };
    applySettings(next, ownerId);
    void themeWriter.save({ ownerId, cache });
    if (ownerId) {
      pendingTheme.current = { ownerId, cache };
      setSyncStatus(auth.offline ? 'offline' : 'pending');
      void flushRef.current();
    } else {
      setSyncStatus('saved');
    }
  }, [applySettings, auth.offline, themeWriter]);

  const updateDevice = useCallback((patch: Partial<Pick<AppearancePrefs, 'sound' | 'volume'>>) => {
    const next = { ...latest.current, ...patch, volume: clampVolume(patch.volume ?? latest.current.volume) };
    latest.current = next;
    setPrefs(next);
    void deviceWriter.save({ sound: next.sound, volume: next.volume });
  }, [deviceWriter]);

  const setTheme = useCallback((themeId: ThemeId) => {
    const current = themeRef.current;
    saveTheme(makeThemeSettings(themeId, defaultModeForTheme(themeId), current.version, current.updatedAt));
  }, [saveTheme]);
  const setMode = useCallback((mode: ThemeMode) => {
    const current = themeRef.current;
    if (mode === current.mode) return;
    saveTheme(makeThemeSettings(current.themeId, mode, current.version, current.updatedAt));
  }, [saveTheme]);
  const setThemeColors = useCallback((colors: Partial<ThemeColorSet>) => {
    const current = themeRef.current;
    saveTheme({ ...current, colors: normalizeThemeColors({ ...current.colors, ...colors }, current.colors) });
  }, [saveTheme]);
  const retrySave = useCallback(() => {
    if (pendingTheme.current) void flushRef.current();
    else void themeWriter.save({ ownerId: ownerRef.current, cache: { settings: themeRef.current, baseVersion: themeRef.current.version, pending: false } });
    void deviceWriter.save({ sound: latest.current.sound, volume: latest.current.volume });
  }, [deviceWriter, themeWriter]);

  useEffect(() => {
    const ownerId = auth.userId;
    if (!ownerId || !auth.isLoaded) return;
    let active = true;
    let socket: Socket | null = null;
    void (async () => {
      const token = Platform.OS === 'web' ? null : await auth.getToken();
      if (!active) return;
      const domain = (process.env.EXPO_PUBLIC_DOMAIN ?? '').trim();
      const origin = Platform.OS === 'web' && typeof window !== 'undefined'
        ? window.location.origin
        : domain ? `https://${domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}` : '';
      if (!origin || (Platform.OS !== 'web' && !token)) return;
      socket = io(origin, {
        path: '/api/theme-socket.io',
        withCredentials: true,
        auth: token ? { token } : undefined,
        transports: ['websocket', 'polling'],
        reconnection: true,
      });
      socket.on('connect', () => {
        void (async () => {
          try {
            const remote = normalizeThemeSettings(await getUserTheme());
            if (!active || ownerRef.current !== ownerId) return;
            const pending = pendingTheme.current;
            if (pending?.ownerId === ownerId && pending.cache.baseVersion === remote.version) {
              void flushRef.current();
            } else if (remote.version >= themeRef.current.version) {
              pendingTheme.current = null;
              applySettings(remote, ownerId);
              setSyncStatus('saved');
              void themeWriter.save({ ownerId, cache: { settings: remote, baseVersion: remote.version, pending: false } });
            }
          } catch { /* connection and API retry on the next reconnect */ }
        })();
      });
      socket.on('theme:updated', (event: { userId?: string; themeSettings?: unknown }) => {
        if (!active || event?.userId !== ownerId || !event.themeSettings) return;
        const remote = normalizeThemeSettings(event.themeSettings);
        if (remote.version < themeRef.current.version) return;
        if (pendingTheme.current?.ownerId === ownerId && remote.version > pendingTheme.current.cache.baseVersion) {
          pendingTheme.current = null;
        }
        applySettings(remote, ownerId);
        setSyncStatus('saved');
        void themeWriter.save({ ownerId, cache: { settings: remote, baseVersion: remote.version, pending: false } });
      });
    })();
    return () => {
      active = false;
      socket?.disconnect();
    };
  }, [auth.getToken, auth.isLoaded, auth.userId, applySettings, themeWriter]);

  const [active, setActive] = useState(true);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    let onVis: (() => void) | null = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      onVis = () => setActive(document.visibilityState !== 'hidden');
      document.addEventListener('visibilitychange', onVis);
    }
    return () => { sub.remove(); if (onVis) document.removeEventListener('visibilitychange', onVis); };
  }, []);

  const [reduceMotion, setReduce] = useState(false);
  useEffect(() => {
    let on = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (on) setReduce(v); }).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => { if (on) setReduce(v); });
    return () => { on = false; sub.remove(); };
  }, []);

  const [lowPower, setLowPower] = useState<boolean | null>(null);
  useEffect(() => {
    const B = loadBattery();
    if (!B) return;
    let on = true;
    let sub: { remove: () => void } | null = null;
    (async () => {
      try {
        if (!(await B.isAvailableAsync()) || !on) return;
        const v = await B.isLowPowerModeEnabledAsync();
        if (!on) return;
        setLowPower(v);
        const s = B.addLowPowerModeListener(({ lowPowerMode }) => { if (on) setLowPower(lowPowerMode); });
        if (on) sub = s; else s.remove();
      } catch { /* native module missing in this binary: stays undetected (null) */ }
    })();
    return () => { on = false; sub?.remove(); };
  }, []);

  // Sound: one quiet looping player. No global audio-mode changes, so other
  // features (e.g. recording) keep their own session configuration.
  const player = useAudioPlayer(CRACKLE);
  const status = useAudioPlayerStatus(player);
  const isLava = prefs.theme === 'lava';
  const wantSound = isLava && prefs.sound && active;
  const [rejected, setRejected] = useState<string | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tryPlay = useCallback(() => {
    setRejected(null);
    try {
      player.loop = true;
      player.volume = clampVolume(latest.current.volume);
      const r = player.play() as unknown;
      if (r && typeof (r as Promise<void>).catch === 'function') {
        (r as Promise<void>).catch((e: unknown) => { if (mounted.current) setRejected(String((e as Error)?.name ?? 'blocked')); });
      }
      if (Platform.OS === 'web') {
        // Fallback for builds whose play() swallows the autoplay rejection.
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          try { if (mounted.current && !player.playing) setRejected('blocked'); } catch { /* ignore */ }
        }, 1500);
      }
    } catch (e) { setRejected(String((e as Error)?.message ?? 'error')); }
  }, [player]);

  useEffect(() => {
    if (wantSound) tryPlay();
    else {
      try { player.pause(); } catch { /* ignore */ }
      setRejected(null);
    }
    return () => { if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; } };
  }, [wantSound, player, tryPlay]);
  useEffect(() => { try { player.volume = clampVolume(prefs.volume); } catch { /* ignore */ } }, [prefs.volume, player]);

  const statusError = (status as { error?: string | null }).error ?? null;
  const soundState: SoundState = !wantSound ? 'off'
    : status.playing ? 'playing'
    : statusError ? 'error'
    : rejected ? 'blocked'
    : 'loading';

  const value = useMemo<Ctx>(() => ({
    ...prefs, themeSettings, syncStatus, isLava, ready, loadError, saveError, retrySave, active, reduceMotion, lowPower,
    soundState, soundError: soundState === 'error' ? statusError : null,
    setTheme, setMode, setThemeColors,
    setSound: (s) => updateDevice({ sound: s }),
    setVolume: (v) => updateDevice({ volume: v }),
    retrySound: tryPlay,
  }), [prefs, themeSettings, syncStatus, isLava, ready, loadError, saveError, retrySave, active, reduceMotion, lowPower, soundState, statusError, setTheme, setMode, setThemeColors, updateDevice, tryPlay]);

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppearance() {
  const c = useContext(AppearanceContext);
  if (!c) throw new Error('useAppearance must be used inside AppearanceProvider');
  return c;
}

/** Safe outside the provider (e.g. startup ErrorFallback): returns null. */
export function useOptionalAppearance() {
  return useContext(AppearanceContext);
}

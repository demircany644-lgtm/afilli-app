import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, ImageBackground, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as Linking from 'expo-linking';
import { Feather } from '@expo/vector-icons';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import {
  getGetOkeyOnlinePlayersQueryKey,
  getGetOkeyTableQueryKey,
  getGetOkeyTablesQueryKey,
  useAutoPlayTimedOkeyTurn,
  useDiscardOkeyTile,
  useDrawOkeyTile,
  useGetOkeyTable,
  useJoinOkeyTable,
  useLeaveOkeyTable,
  type OkeyColor,
  type OkeyTableState,
  type OkeyTile,
} from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { mediaUrl } from '@/components/bulletins/common';
import { useTheme } from '@/hooks/useTheme';
import { getHomePalette } from '@/lib/homeLuxuryPalette';
import { getOkeyBackgroundVariant, getOkeyTileWidth } from '@/lib/okey-layout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const colorNames: Record<OkeyColor, string> = { red: 'Kırmızı', blue: 'Mavi', black: 'Siyah', yellow: 'Sarı' };
type OkeyLocalChat = { id: string; userId: string; nickname: string; text: string; sentAt: number; kind: 'user' | 'system' };
const formatTurnTime = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
const isConflictError = (error: unknown) => typeof error === 'object' && error !== null
  && 'status' in error && Number(error.status) === 409;

function initials(name: string) {
  return name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toLocaleUpperCase('tr-TR');
}

function OtherPlayer({ player, seat, side, palette }: {
  player?: OkeyTableState['players'][number];
  seat: number;
  side: 'top' | 'left' | 'right';
  palette: ReturnType<typeof getHomePalette>;
}) {
  if (!player) return null;
  const visibleTileCount = Math.min(player.tileCount, 14);
  const rowSizes = side === 'top'
    ? [visibleTileCount]
    : [Math.ceil(visibleTileCount / 2), Math.floor(visibleTileCount / 2)];
  const sideStyle = side === 'top' ? styles.otherPlayer_top : side === 'left' ? styles.otherPlayer_left : styles.otherPlayer_right;
  return (
    <View testID={`okey-player-seat-${seat}`} style={[styles.otherPlayer, sideStyle]}>
      <View style={[styles.otherAvatar, { borderColor: palette.goldLight, backgroundColor: palette.wineRaised }]}>
        {player.avatar
          ? <Image source={{ uri: mediaUrl(player.avatar) }} style={styles.avatarImage} accessibilityLabel={`${player.nickname} profil fotoğrafı`} />
          : <Text style={[styles.avatarInitials, { color: palette.cream }]}>{initials(player.nickname)}</Text>}
        <View style={[styles.presenceDot, styles.opponentPresenceDot, { backgroundColor: player.isOnline ? '#71c96b' : '#8b8981', borderColor: '#160e0b' }]} />
      </View>
      <View style={[styles.otherPlayerBadge, { borderColor: palette.goldDark, backgroundColor: '#160e0beF' }]}>
        <View style={styles.otherPlayerMeta}>
          <Text numberOfLines={1} style={[styles.seatName, { color: palette.cream }]}>{player.nickname}</Text>
          <Text style={[styles.seatMeta, { color: player.isOnline ? '#9be08f' : palette.creamMuted }]}>{player.isOnline ? 'Çevrimiçi' : 'Çevrimdışı'}</Text>
        </View>
      </View>
      <View style={[styles.backRack, side === 'top' ? styles.backRackTop : styles.backRackSide]} accessibilityLabel={`${player.nickname} taşları kapalı`}>
        {rowSizes.map((rowSize, row) => <View key={row} style={[styles.backRackRow, side !== 'top' && styles.backRackColumn]}>
          {Array.from({ length: rowSize }, (_, index) => <View key={index} style={[styles.tileBack, { borderColor: palette.goldDark }]}><View style={[styles.tileBackMark, { borderColor: palette.goldDark }]} /></View>)}
        </View>)}
      </View>
    </View>
  );
}

function TileButton({ tile, selected, onPress, width, interactive = true }: {
  tile: OkeyTile;
  selected: boolean;
  onPress: () => void;
  width: number;
  interactive?: boolean;
}) {
  const palette = getHomePalette(useTheme());
  const color = tile.isFalseJoker ? palette.wineGlow
    : tile.color === 'red' ? palette.wineGlow
      : tile.color === 'blue' ? palette.wineRaised
        : tile.color === 'yellow' ? palette.gold : palette.creamMuted;
  const label = tile.isFalseJoker ? 'Sahte okey' : `${colorNames[tile.color]} ${tile.number}`;
  const tileStyle = [styles.tileButton, {
    width,
    height: Math.round(width * 1.34),
    borderColor: selected ? palette.goldLight : palette.goldDark,
    backgroundColor: palette.cream,
    transform: [{ translateY: selected ? -7 : 0 }],
  }];
  const face = (
    <>
      <Text style={[styles.tileNumber, { color }]}>{tile.isFalseJoker ? 'O' : tile.number}</Text>
      <View style={[styles.tileMark, { backgroundColor: color }]} />
    </>
  );
  if (!interactive) return <View testID={`display-okey-tile-${tile.id}`} accessibilityLabel={label} style={tileStyle}>{face}</View>;
  return (
    <Pressable testID={`button-okey-tile-${tile.id}`} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ selected }} onPress={onPress} style={tileStyle}>
      {face}
    </Pressable>
  );
}

export default function OkeyTableScreen() {
  const { id: rawId, inviteToken: rawInvite } = useLocalSearchParams<{ id?: string | string[]; inviteToken?: string | string[] }>();
  const id = Array.isArray(rawId) ? rawId[0] ?? '' : rawId ?? '';
  const inviteToken = Array.isArray(rawInvite) ? rawInvite[0] : rawInvite;
  const { userId, isSignedIn, offline, getToken } = useAuth();
  const palette = getHomePalette(useTheme());
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const queryClient = useQueryClient();
  const tableKey = getGetOkeyTableQueryKey(id);
  const tableQuery = useGetOkeyTable(id, { query: {
    enabled: !!id && isSignedIn && !offline,
    queryKey: tableKey,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
    refetchInterval: 12_000,
    refetchIntervalInBackground: false,
  } });
  const joinTable = useJoinOkeyTable();
  const drawTile = useDrawOkeyTile();
  const discardTile = useDiscardOkeyTile();
  const autoPlayTurn = useAutoPlayTimedOkeyTurn();
  const leaveTable = useLeaveOkeyTable();
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [roomMenuOpen, setRoomMenuOpen] = useState(false);
  const [chat, setChat] = useState<OkeyLocalChat[]>([]);
  const [chatText, setChatText] = useState('');
  const [chatError, setChatError] = useState('');
  const [socketState, setSocketState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [clockNow, setClockNow] = useState(Date.now());
  const [autoPlayRetryAt, setAutoPlayRetryAt] = useState(0);
  const socketRef = useRef<Socket | null>(null);
  const autoPlayAttemptRef = useRef('');
  const table = tableQuery.data;
  const myPlayer = table?.players.find((player) => player.isCurrentUser);
  const isMyTurn = !!myPlayer && table?.status === 'playing' && table.turnSeat === myPlayer.seat;
  const turnSecondsLeft = table?.status === 'playing' && table.turnDeadlineAt
    ? Math.max(0, Math.ceil((Date.parse(table.turnDeadlineAt) - clockNow) / 1000))
    : table?.status === 'playing' ? 60 : 0;
  const canDraw = isMyTurn && turnSecondsLeft > 0 && table?.phase === 'draw';
  const canDiscard = isMyTurn && turnSecondsLeft > 0 && table?.phase === 'discard';
  const canChat = table?.status === 'waiting' || table?.status === 'playing';
  const selectedTile = table?.myHand.find((tile) => tile.id === selectedTileId);
  const seatMap = useMemo(() => new Map((table?.players ?? []).map((player) => [player.seat, player])), [table?.players]);
  const tileWidth = getOkeyTileWidth(width);
  const backgroundVariant = getOkeyBackgroundVariant(width, height);
  const tableBackground = backgroundVariant === 'wide'
    ? require('../../assets/images/okey-room-background.jpg')
    : require('../../assets/images/okey-table-background-mobile.jpg');
  const webTop = Platform.OS === 'web' ? Math.max(insets.top, 8) : insets.top;
  const webBottom = Platform.OS === 'web' ? Math.max(insets.bottom, 12) : insets.bottom;

  const refreshTable = () => {
    void queryClient.invalidateQueries({ queryKey: tableKey });
    void queryClient.invalidateQueries({ queryKey: getGetOkeyTablesQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getGetOkeyOnlinePlayersQueryKey() });
  };

  useEffect(() => {
    if (!id || !myPlayer || !userId || !isSignedIn || offline) {
      setSocketState('disconnected');
      return;
    }
    let active = true;
    let socket: Socket | null = null;
    void getToken().then((token) => {
      if (!active || (!token && Platform.OS !== 'web')) {
        if (active) setSocketState('disconnected');
        return;
      }
      const domain = process.env.EXPO_PUBLIC_DOMAIN;
      if (!domain) {
        setSocketState('disconnected');
        return;
      }
      socket = io(`https://${domain}`, {
        path: '/api/okey-socket.io',
        auth: token ? { token } : {},
        withCredentials: true,
        transports: ['websocket', 'polling'],
        reconnection: true,
      });
      socketRef.current = socket;
      const rejoinTable = () => {
        setSocketState('connecting');
        setChatError('');
        socket?.timeout(5000).emit('okey:join', { gameId: id }, (error: Error | null, ack: { ok?: boolean; error?: string } | undefined) => {
          if (!active) return;
          setSocketState(!error && ack?.ok ? 'connected' : 'disconnected');
          if (error || !ack?.ok) setChatError(ack?.error ?? 'Masa sohbetine bağlanılamadı. Yeniden bağlanıyor…');
          if (!error && ack?.ok) refreshTable();
        });
      };
      const onChanged = (event: { gameId?: string }) => {
        if (!event.gameId || event.gameId === id) refreshTable();
      };
      const onPlayerLeft = (event: { gameId?: string }) => {
        if (event.gameId !== id) return;
        setNotice('Bir oyuncu masadan ayrıldı.');
        refreshTable();
      };
      const onChat = (payload: unknown) => {
        const event = payload as {
          gameId?: string;
          message?: { id?: string; userId?: string; nickname?: string; text?: string; sentAt?: number | string; kind?: string };
          id?: string; userId?: string; nickname?: string; text?: string; sentAt?: number | string; kind?: string;
        };
        if (event.gameId && event.gameId !== id) return;
        const message = event.message ?? event;
        const text = message.text;
        if (typeof text !== 'string') return;
        const kind: OkeyLocalChat['kind'] = message.kind === 'system' ? 'system' : 'user';
        const sentAt = typeof message.sentAt === 'number' ? message.sentAt : Date.parse(String(message.sentAt ?? ''));
        setChat((current) => [...current, {
          id: String(message.id ?? `${Date.now()}-${current.length}`),
          userId: String(message.userId ?? ''),
          nickname: String(message.nickname ?? ''),
          text,
          sentAt: Number.isFinite(sentAt) ? sentAt : Date.now(),
          kind,
        }].slice(-80));
      };
      const onChatClear = (event?: { gameId?: string } | string) => {
        const gameId = typeof event === 'string' ? event : event?.gameId;
        if (!gameId || gameId === id) setChat((current) => current.filter((message) => message.kind === 'system'));
      };
      socket.on('connect', rejoinTable);
      socket.on('disconnect', () => { if (active) setSocketState('disconnected'); });
      socket.on('connect_error', () => {
        if (!active) return;
        setSocketState('disconnected');
        setChatError('Canlı bağlantı kurulamadı. Bağlantı yeniden deneniyor…');
      });
      socket.on('okey:changed', onChanged);
      socket.on('okey:playerLeft', onPlayerLeft);
      socket.on('okey:presence:changed', refreshTable);
      socket.on('okey:chat', onChat);
      socket.on('okey:chat:clear', onChatClear);
    }).catch(() => {
      if (active) setSocketState('disconnected');
    });
    return () => {
      active = false;
      socket?.emit('okey:leave', { gameId: id });
      socket?.disconnect();
      socketRef.current = null;
    };
  }, [getToken, id, isSignedIn, myPlayer?.userId, offline, queryClient, userId]);

  useEffect(() => {
    if (table?.status !== 'playing' || !table.turnDeadlineAt) return;
    setClockNow(Date.now());
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [table?.status, table?.turnDeadlineAt]);

  useEffect(() => {
    if (!id || !myPlayer || table?.status !== 'playing' || !table.turnDeadlineAt || turnSecondsLeft > 0
      || autoPlayTurn.isPending || clockNow < autoPlayRetryAt) return;
    const attemptKey = `${id}:${table.version}:${table.turnDeadlineAt}`;
    if (autoPlayAttemptRef.current === attemptKey) return;
    autoPlayAttemptRef.current = attemptKey;
    autoPlayTurn.mutate({ id }, {
      onSuccess: (state) => {
        autoPlayAttemptRef.current = '';
        setAutoPlayRetryAt(0);
        setNotice('');
        queryClient.setQueryData(tableKey, state);
        void queryClient.invalidateQueries({ queryKey: tableKey });
        void queryClient.invalidateQueries({ queryKey: getGetOkeyTablesQueryKey() });
      },
      onError: (error) => {
        autoPlayAttemptRef.current = '';
        setAutoPlayRetryAt(Date.now() + 3000);
        if (!isConflictError(error)) setNotice('Süre doldu. Otomatik hamle bağlantı kurulunca yeniden denenecek.');
        void queryClient.invalidateQueries({ queryKey: tableKey });
      },
    });
  }, [autoPlayRetryAt, autoPlayTurn.isPending, clockNow, id, queryClient, table?.status,
    table?.turnDeadlineAt, table?.version, tableKey, turnSecondsLeft, myPlayer?.userId]);

  const join = () => {
    if (!id || table?.status !== 'waiting' || table.players.length >= 4) return;
    setNotice('');
    joinTable.mutate({ id, data: inviteToken ? { inviteToken } : undefined }, {
      onSuccess: (state) => {
        queryClient.setQueryData(tableKey, state);
        refreshTable();
      },
      onError: () => setNotice('Bu masaya katılınamadı. Masa dolmuş veya oyun başlamış olabilir.'),
    });
  };

  const draw = (source: 'wall' | 'discard') => {
    if (!table || !canDraw) return;
    setNotice('');
    drawTile.mutate({ id, data: { expectedVersion: table.version, source } }, {
      onSuccess: (state) => {
        queryClient.setQueryData(tableKey, state);
        setSelectedTileId(null);
      },
      onError: () => {
        setNotice('Masa güncellendi. Son durumu yeniden yüklüyorum.');
        refreshTable();
      },
    });
  };

  const discard = () => {
    if (!table || !selectedTile || !canDiscard) return;
    setNotice('');
    discardTile.mutate({ id, data: { expectedVersion: table.version, tileId: selectedTile.id } }, {
      onSuccess: (state) => {
        queryClient.setQueryData(tableKey, state);
        setSelectedTileId(null);
      },
      onError: () => {
        setNotice('Masa güncellendi. Son durumu yeniden yüklüyorum.');
        refreshTable();
      },
    });
  };

  const leave = () => {
    if (!id) return;
    leaveTable.mutate({ id }, {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: getGetOkeyTablesQueryKey() });
        router.replace('/okey');
      },
      onError: () => setNotice('Masadan ayrılamadım. Yeniden dene.'),
    });
  };

  const shareInvite = async () => {
    if (!inviteToken) return;
    const inviteUrl = Linking.createURL(`/okey/${encodeURIComponent(id)}?inviteToken=${encodeURIComponent(inviteToken)}`);
    try {
      await Share.share({ message: `AFİLLİ Okey masama katıl: ${inviteUrl}`, url: inviteUrl, title: 'Okey daveti' });
    } catch {
      setNotice('Davet bağlantısı paylaşılamadı. Yeniden dene.');
    }
  };

  const newestDiscard = table?.discards.at(-1);
  const actionBusy = joinTable.isPending || drawTile.isPending || discardTile.isPending || autoPlayTurn.isPending || leaveTable.isPending;
  const onlineCount = table?.players.filter((player) => player.isOnline).length ?? 0;
  const relativeSeat = (offset: number) => (myPlayer?.seat ?? 0) + offset & 3;
  const topPlayer = seatMap.get(relativeSeat(2));
  const leftPlayer = seatMap.get(relativeSeat(3));
  const rightPlayer = seatMap.get(relativeSeat(1));
  const handCut = Math.ceil((table?.myHand.length ?? 0) / 2);
  const handRows = table ? [table.myHand.slice(0, handCut), table.myHand.slice(handCut)] : [[], []];

  const sendChat = () => {
    const text = chatText.trim();
    const socket = socketRef.current;
    if (!text) return;
    if (!socket?.connected || !myPlayer) {
      setChatError('Masa sohbeti bağlantısı hazır değil. Birazdan yeniden dene.');
      return;
    }
    socket.timeout(5000).emit('okey:chat:send', { gameId: id, text }, (error: Error | null, ack: { ok?: boolean; error?: string } | undefined) => {
      if (error) setChatError('Mesaj gönderilemedi. Bağlantını kontrol et.');
      else if (ack?.ok === false) setChatError(ack.error ?? 'Mesaj gönderilemedi.');
      else {
        setChatText('');
        setChatError('');
      }
    });
  };

  return (
    <ImageBackground testID="screen-okey-table" source={tableBackground} resizeMode="cover" style={styles.page}>
      <View style={[styles.screenScrim, { paddingTop: webTop + 5, paddingBottom: webBottom + 7 }]}>
        <View style={styles.header}>
          <Pressable testID="button-back-okey-lobby" accessibilityRole="button" accessibilityLabel="Açık masalara dön" onPress={() => router.replace('/okey')} style={styles.headerButton}>
            <Feather name="arrow-left" size={20} color={palette.cream} />
          </Pressable>
          <View style={styles.headerCopy}>
            <Text accessibilityRole="header" style={[styles.title, { color: palette.goldLight }]}>AFİLLİ OKEY</Text>
          </View>
          <Pressable testID="button-open-okey-roster" accessibilityRole="button" accessibilityLabel={`${onlineCount} çevrimiçi oyuncu listesini aç`}
            accessibilityState={{ expanded: rosterOpen }} onPress={() => { setRosterOpen((value) => !value); setRoomMenuOpen(false); }}
            style={[styles.liveBadge, { borderColor: palette.goldDark }]}>
            <View style={[styles.liveDot, { backgroundColor: socketState === 'connected' ? '#71c96b' : palette.gold }]} />
            <Feather name="users" size={13} color={palette.cream} />
            <Text style={[styles.liveText, { color: palette.cream }]}>Oyuncu</Text>
          </Pressable>
          <Pressable testID="button-open-okey-room-menu" accessibilityRole="button" accessibilityLabel="Masa seçenekleri"
            accessibilityState={{ expanded: roomMenuOpen }} onPress={() => { setRoomMenuOpen((value) => !value); setRosterOpen(false); }}
            style={styles.headerButton}>
            <Feather name="settings" size={19} color={palette.cream} />
          </Pressable>
        </View>

        {table && rosterOpen && <View testID="region-okey-online-roster" style={[styles.headerPopover, styles.rosterPopover, { borderColor: palette.goldDark, backgroundColor: '#10272af2' }]}>
          <Text style={[styles.popoverTitle, { color: palette.goldLight }]}>OYUNCULAR</Text>
          {table.players.length ? table.players.map((player) => <View key={player.userId} style={styles.rosterRow}>
            <View style={[styles.rosterDot, { backgroundColor: player.isOnline ? '#71c96b' : '#8b8981' }]} />
            <Text numberOfLines={1} style={[styles.rosterName, { color: palette.cream }]}>{player.nickname}{player.isCurrentUser ? ' · SEN' : ''}</Text>
            <Text style={[styles.rosterState, { color: player.isOnline ? '#9be08f' : palette.creamMuted }]}>{player.isOnline ? 'Açık' : 'Kapalı'}</Text>
          </View>) : <Text style={[styles.smallText, { color: palette.creamMuted }]}>Oyuncu listesi boş.</Text>}
        </View>}
        {roomMenuOpen && <View style={[styles.headerPopover, styles.roomMenuPopover, { borderColor: palette.goldDark, backgroundColor: '#10272af2' }]}>
          {inviteToken ? <Pressable testID="button-menu-share-okey-invite" accessibilityRole="button" onPress={() => { setRoomMenuOpen(false); void shareInvite(); }} style={styles.menuRow}>
            <Feather name="share-2" size={15} color={palette.goldLight} /><Text style={[styles.menuText, { color: palette.cream }]}>Davet bağlantısını paylaş</Text>
          </Pressable> : null}
          <Pressable testID="button-menu-leave-okey" accessibilityRole="button" onPress={() => { setRoomMenuOpen(false); setConfirmLeave(true); }} style={styles.menuRow}>
            <Feather name="log-out" size={15} color={palette.goldLight} /><Text style={[styles.menuText, { color: palette.cream }]}>Masadan çık</Text>
          </Pressable>
        </View>}

        {notice ? (
          <View testID="status-okey-table-notice" accessibilityRole="alert" style={[styles.notice, { borderColor: palette.gold, backgroundColor: '#160e0bd9' }]}>
            <Text style={[styles.bodyText, { color: palette.cream }]}>{notice}</Text>
            <Pressable testID="button-dismiss-okey-table-notice" accessibilityRole="button" accessibilityLabel="Bildirimi kapat" onPress={() => setNotice('')}>
              <Feather name="x" size={17} color={palette.gold} />
            </Pressable>
          </View>
        ) : null}

        {tableQuery.isLoading ? <View style={styles.loadingArea}><ActivityIndicator color={palette.goldLight} size="large" /><Text style={[styles.smallText, { color: palette.cream }]}>Masa açılıyor…</Text></View> :
          tableQuery.isError || !table ? (
            <View testID="state-okey-table-error" style={[styles.errorPanel, { borderColor: palette.goldDark }]}>
              <Feather name="alert-circle" size={25} color={palette.gold} />
              <Text style={[styles.bodyText, { color: palette.cream }]}>Masa durumu yüklenemedi.</Text>
              <Pressable testID="button-retry-okey-table" accessibilityRole="button" onPress={() => void tableQuery.refetch()} style={[styles.secondaryButton, { borderColor: palette.goldDark }]}>
                <Text style={[styles.buttonText, { color: palette.goldLight }]}>Yeniden dene</Text>
              </Pressable>
              {inviteToken ? <Pressable testID="button-join-invited-okey-table" accessibilityRole="button" disabled={actionBusy} onPress={join}
                style={[styles.primaryButton, { backgroundColor: palette.wineRaised, opacity: actionBusy ? 0.6 : 1 }]}>
                <Text style={[styles.buttonText, { color: palette.cream }]}>Davetli masaya katıl</Text>
              </Pressable> : null}
            </View>
          ) : (
            <>
              <View style={styles.tableStage} testID="region-game-table">
                <Text testID="text-okey-table-status" style={[styles.tableStatus, { color: palette.cream }]}>
                  {table.status === 'waiting' ? 'Oyuncu bekleniyor' : table.status === 'playing' ? `${isMyTurn ? 'SIRA SENDE' : 'Oyun devam ediyor'} · ${formatTurnTime(turnSecondsLeft)}` : table.status === 'finished' ? 'El tamamlandı' : 'Masa kapandı'}
                </Text>
                <OtherPlayer player={topPlayer} seat={relativeSeat(2)} side="top" palette={palette} />
                <OtherPlayer player={leftPlayer} seat={relativeSeat(3)} side="left" palette={palette} />
                <OtherPlayer player={rightPlayer} seat={relativeSeat(1)} side="right" palette={palette} />

                <View style={styles.centerBoard}>
                  <View style={styles.feltBrand}><Text style={[styles.brandCrown, { color: palette.goldLight }]}>♛</Text><Text style={[styles.brandName, { color: palette.goldLight }]}>AFİLLİ{"\n"}OKEY</Text></View>
                  {table.status === 'playing' ? (
                    <>
                      <View style={styles.indicators}>
                        <View style={styles.indicatorCell}>
                          <Text style={[styles.tileLabel, { color: palette.creamMuted }]}>GÖSTERGE</Text>
                          {table.indicator && <TileButton tile={table.indicator} selected={false} onPress={() => undefined} width={34} interactive={false} />}
                        </View>
                        <View style={styles.indicatorCell}>
                          <Text style={[styles.tileLabel, { color: palette.creamMuted }]}>OKEY</Text>
                          {table.okeyFace && <View style={[styles.okeyFace, { borderColor: palette.goldDark, backgroundColor: palette.cream }]}>
                            <Text style={[styles.tileNumber, { color: palette.wineGlow }]}>{table.okeyFace.number}</Text>
                          </View>}
                        </View>
                        <View style={styles.indicatorCell}>
                          <Text style={[styles.tileLabel, { color: palette.creamMuted }]}>SON ATILAN</Text>
                          {newestDiscard ? <TileButton tile={newestDiscard.tile} selected={false} onPress={() => undefined} width={34} interactive={false} /> : <Text style={[styles.smallText, { color: palette.creamMuted }]}>—</Text>}
                        </View>
                      </View>
                    </>
                  ) : table.status === 'waiting' ? (
                    myPlayer ? (
                      <View testID="status-okey-waiting-players" style={[styles.waitingStatus, { borderColor: palette.goldDark, backgroundColor: '#10272a99' }]}>
                        <Feather name="users" size={14} color={palette.goldLight} />
                        <Text style={[styles.smallText, { color: palette.cream }]}>{table.players.length}/4 oyuncu · Oyun bekleniyor</Text>
                      </View>
                    ) : (
                      <View style={styles.waitingCenter}>
                        <Text style={[styles.sectionTitle, { color: palette.cream }]}>Masaya katıl</Text>
                        <Text style={[styles.smallText, { color: palette.creamMuted }]}>{table.players.length}/4 oyuncu · arkadaşların katıldığında oyun başlar</Text>
                        <Pressable testID="button-join-okey-room" accessibilityRole="button" disabled={actionBusy || table.players.length >= 4} onPress={join}
                          style={[styles.primaryButton, { backgroundColor: palette.wineRaised, opacity: actionBusy || table.players.length >= 4 ? 0.55 : 1 }]}>
                          {joinTable.isPending ? <ActivityIndicator size="small" color={palette.cream} /> : <Feather name="log-in" size={16} color={palette.cream} />}
                          <Text style={[styles.buttonText, { color: palette.cream }]}>{table.players.length >= 4 ? 'Masa dolu' : 'Masaya katıl'}</Text>
                        </Pressable>
                        {table.visibility === 'invite' && inviteToken ? <Pressable testID="button-share-okey-invite" accessibilityRole="button" onPress={() => void shareInvite()} style={styles.shareInviteButton}>
                          <Feather name="share-2" size={14} color={palette.goldLight} /><Text style={[styles.smallText, { color: palette.goldLight }]}>Davet bağlantısını paylaş</Text>
                        </Pressable> : null}
                      </View>
                    )
                  ) : (
                    <View testID="state-okey-result" style={styles.waitingCenter}>
                      <Feather name={table.winnerUserId ? 'award' : 'info'} size={24} color={palette.goldLight} />
                      <Text style={[styles.sectionTitle, { color: palette.cream }]}>{table.winnerUserId ? 'El tamamlandı' : 'Bu masa sona erdi'}</Text>
                      {table.scores.map((score) => <Text key={score.userId} style={[styles.smallText, { color: palette.creamMuted }]}>{score.nickname}: {score.points} puan</Text>)}
                    </View>
                  )}
                </View>

                <View style={[styles.ownRack, { borderColor: palette.goldDark, backgroundColor: '#603b24' }]} testID="region-okey-hand">
                  {table.myHand.length > 0 ? <View style={styles.handRows} testID="region-okey-two-row-hand">
                    {handRows.map((row, rowIndex) => <View key={rowIndex} style={styles.handRow}>
                      {row.map((tile) => <TileButton key={tile.id} tile={tile} selected={selectedTileId === tile.id} width={tileWidth}
                        onPress={() => setSelectedTileId((current) => current === tile.id ? null : tile.id)} />)}
                    </View>)}
                  </View> : <Text style={[styles.handEmpty, { color: palette.creamMuted }]}>Oyun başladığında taşların burada görünür.</Text>}
                  <View style={styles.ownPlayer}>
                    <View style={[styles.ownAvatar, { borderColor: palette.goldLight, backgroundColor: palette.wineRaised }]}>
                      {myPlayer?.avatar ? <Image source={{ uri: mediaUrl(myPlayer.avatar) }} style={styles.avatarImage} /> : <Text style={[styles.avatarInitials, { color: palette.cream }]}>{myPlayer ? initials(myPlayer.nickname) : '•'}</Text>}
                    </View>
                    <View style={[styles.presenceDot, { backgroundColor: myPlayer?.isOnline ? '#71c96b' : '#8b8981', borderColor: '#160e0b' }]} />
                    <View style={styles.ownPlayerMeta}>
                      <Text numberOfLines={1} style={[styles.ownPlayerName, { color: palette.cream }]}>{myPlayer?.nickname ?? 'Elindeki taşlar'}</Text>
                      <Text style={[styles.seatMeta, { color: palette.creamMuted }]}>{myPlayer ? `${table.myHand.length} taş · ${isMyTurn ? 'Sıra sende' : 'Sıra bekleniyor'}` : 'Taşlar sana özel görünür'}</Text>
                    </View>
                    {table.status === 'playing' && <Text style={[styles.tileCount, { color: palette.goldLight }]}>{table.myHand.length}</Text>}
                  </View>
                </View>
              </View>

              <View style={[styles.bottomToolbar, { borderColor: palette.goldDark }]}>
                {canChat && myPlayer ? <Pressable testID="button-open-okey-chat" accessibilityRole="button" accessibilityLabel="Masa sohbetini aç" hitSlop={8}
                  onPress={() => { setChatError(''); setChatOpen(true); }} style={styles.toolbarButton}>
                  <Feather name="message-circle" size={19} color={palette.goldLight} /><Text style={[styles.toolbarLabel, { color: palette.cream }]}>Sohbet{chat.length ? ` · ${chat.length}` : ''}</Text>
                </Pressable> : null}
                {table.status === 'playing' && myPlayer ? <>
                  <Pressable testID="button-draw-wall" accessibilityRole="button" accessibilityLabel={`Taş çek, kalan ${table.drawCount}`}
                    disabled={!canDraw || actionBusy} onPress={() => draw('wall')} style={[styles.toolbarButton, { opacity: canDraw && !actionBusy ? 1 : 0.48 }]}>
                    <Feather name="layers" size={19} color={palette.goldLight} /><Text style={[styles.toolbarLabel, { color: palette.cream }]}>Taş çek</Text>
                  </Pressable>
                  <Pressable testID="button-draw-discard" accessibilityRole="button" accessibilityLabel="Son atılan taşı al"
                    disabled={!canDraw || actionBusy || !newestDiscard} onPress={() => draw('discard')}
                    style={[styles.toolbarButton, { opacity: canDraw && !actionBusy && newestDiscard ? 1 : 0.48 }]}>
                    <Feather name="corner-up-left" size={18} color={palette.goldLight} /><Text style={[styles.toolbarLabel, { color: palette.cream }]}>Son taşı al</Text>
                  </Pressable>
                  <Pressable testID="button-discard-okey-tile" accessibilityRole="button" accessibilityLabel="Seçili taşı bırak"
                    disabled={!canDiscard || !selectedTile || actionBusy} onPress={discard}
                    style={[styles.toolbarButton, { opacity: canDiscard && selectedTile && !actionBusy ? 1 : 0.48 }]}>
                    {discardTile.isPending ? <ActivityIndicator size="small" color={palette.goldLight} /> : <Feather name="arrow-down" size={19} color={palette.goldLight} />}
                    <Text style={[styles.toolbarLabel, { color: palette.cream }]}>Taşı bırak</Text>
                  </Pressable>
                </> : (
                  <Pressable testID="button-open-okey-roster-toolbar" accessibilityRole="button" accessibilityLabel="Masa oyuncularını göster"
                    accessibilityState={{ expanded: rosterOpen }} hitSlop={8}
                    onPress={() => { setRosterOpen((value) => !value); setRoomMenuOpen(false); }} style={styles.toolbarButton}>
                    <Feather name="users" size={19} color={palette.goldLight} /><Text style={[styles.toolbarLabel, { color: palette.cream }]}>Oyuncular</Text>
                  </Pressable>
                )}
                {myPlayer && table.status === 'waiting' && inviteToken ? <Pressable testID="button-share-okey-invite-toolbar" accessibilityRole="button"
                  accessibilityLabel="Davet bağlantısını paylaş" onPress={() => void shareInvite()} style={styles.toolbarButton}>
                  <Feather name="share-2" size={19} color={palette.goldLight} /><Text style={[styles.toolbarLabel, { color: palette.cream }]}>Davet et</Text>
                </Pressable> : null}
                {myPlayer ? <Pressable testID="button-request-leave-okey" accessibilityRole="button" accessibilityLabel="Masadan çık"
                  hitSlop={8} onPress={() => setConfirmLeave(true)} style={styles.toolbarButton}>
                  <Feather name="log-out" size={19} color={palette.goldLight} /><Text style={[styles.toolbarLabel, { color: palette.cream }]}>Çıkış</Text>
                </Pressable> : null}
              </View>
            </>
          )}
      </View>

      <Modal transparent animationType="slide" visible={chatOpen} onRequestClose={() => setChatOpen(false)} statusBarTranslucent>
        <View style={styles.chatModalScrim}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Sohbeti kapat" onPress={() => setChatOpen(false)} />
          <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={0} style={[styles.chatSheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <View style={[styles.chatHeader, { borderColor: palette.goldDark }]}>
              <View><Text style={[styles.kicker, { color: palette.goldLight }]}>MASA SOHBETİ</Text><Text style={[styles.sectionTitle, { color: palette.cream }]}>Oyuncularla konuş</Text></View>
              <Pressable testID="button-close-okey-chat" accessibilityRole="button" accessibilityLabel="Sohbeti kapat" onPress={() => setChatOpen(false)}><Feather name="x" size={21} color={palette.cream} /></Pressable>
            </View>
            <FlatList
              testID="list-okey-chat"
              inverted
              data={[...chat].reverse()}
              keyExtractor={(message) => message.id}
              contentContainerStyle={styles.chatList}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              ListEmptyComponent={<View style={styles.chatEmpty}><Feather name="message-circle" size={20} color={palette.gold} /><Text style={[styles.smallText, { color: palette.creamMuted }]}>Sohbet henüz başlamadı.</Text></View>}
              renderItem={({ item }) => <View testID={`message-okey-chat-${item.id}`} style={[styles.chatMessage, item.kind === 'system' ? styles.chatSystemMessage : null]}>
                {item.kind === 'system' ? <Text style={[styles.chatBody, styles.chatSystemText]}>{item.text}</Text> : <>
                  <Text style={[styles.chatNickname, { color: palette.goldLight }]}>{item.nickname || 'Oyuncu'}</Text>
                  <Text style={[styles.chatBody, { color: palette.cream }]}>{item.text}</Text>
                </>}
              </View>}
            />
            {chatError ? <Text accessibilityRole="alert" style={[styles.chatError, { color: palette.cream }]}>{chatError}</Text> : null}
            <View style={[styles.chatComposer, { borderColor: palette.goldDark }]}>
              <TextInput testID="input-okey-chat" accessibilityLabel="Sohbet mesajı" placeholder={socketState === 'connected' ? 'Mesajını yaz…' : 'Bağlantı bekleniyor'} placeholderTextColor={palette.creamMuted}
                value={chatText} onChangeText={setChatText} maxLength={240} editable={socketState === 'connected' && !!myPlayer && canChat} onSubmitEditing={sendChat}
                style={[styles.chatInput, { color: palette.cream, borderColor: palette.goldDark }]} />
              <Pressable testID="button-send-okey-chat" accessibilityRole="button" accessibilityLabel="Mesajı gönder" disabled={!chatText.trim() || socketState !== 'connected' || !myPlayer || !canChat} onPress={sendChat}
                style={[styles.chatSend, { backgroundColor: palette.wineRaised, opacity: chatText.trim() && socketState === 'connected' && myPlayer && canChat ? 1 : 0.45 }]}>
                <Feather name="send" size={17} color={palette.cream} />
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>

      <Modal transparent animationType="fade" visible={confirmLeave} onRequestClose={() => setConfirmLeave(false)}>
        <View style={styles.confirmScrim}>
          <View style={[styles.confirmPanel, { borderColor: palette.goldDark }]}>
            <Feather name="log-out" size={23} color={palette.goldLight} />
            <Text style={[styles.sectionTitle, { color: palette.cream }]}>Masadan çıkılsın mı?</Text>
            <Text style={[styles.smallText, { color: palette.creamMuted }]}>Canlı oyundan çıkmak bu eli yarıda bırakır.</Text>
            <View style={styles.confirmActions}>
              <Pressable testID="button-cancel-leave-okey" accessibilityRole="button" onPress={() => setConfirmLeave(false)} style={[styles.secondaryButton, { borderColor: palette.goldDark }]}>
                <Text style={[styles.buttonText, { color: palette.goldLight }]}>Masada kal</Text>
              </Pressable>
              <Pressable testID="button-confirm-leave-okey" accessibilityRole="button" disabled={leaveTable.isPending} onPress={leave}
                style={[styles.primaryButton, { backgroundColor: palette.wineRaised, opacity: leaveTable.isPending ? 0.6 : 1 }]}>
                <Text style={[styles.buttonText, { color: palette.cream }]}>Çıkışı onayla</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#112e31' },
  screenScrim: { flex: 1, paddingHorizontal: 10, backgroundColor: '#0617191c' },
  header: { zIndex: 8, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 7 },
  headerButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#d9bb8055', borderRadius: 20, backgroundColor: '#160e0b9c' },
  headerCopy: { flex: 1, minWidth: 0 },
  kicker: { fontFamily: 'Inter_700Bold', fontSize: 9, letterSpacing: 1.8 },
  title: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 17, lineHeight: 22, letterSpacing: 0.5 },
  bodyText: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  smallText: { fontFamily: 'Inter_400Regular', fontSize: 10, lineHeight: 15, textAlign: 'center' },
  liveBadge: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, borderWidth: 1, borderRadius: 21, backgroundColor: '#160e0bba' },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  liveText: { fontFamily: 'Inter_600SemiBold', fontSize: 9 },
  headerPopover: { position: 'absolute', zIndex: 12, top: 46, maxWidth: 260, minWidth: 190, padding: 10, borderWidth: 1, borderRadius: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.35, shadowRadius: 10, elevation: 12 },
  rosterPopover: { right: 48, gap: 7 },
  roomMenuPopover: { right: 0, gap: 3 },
  popoverTitle: { paddingHorizontal: 4, fontFamily: 'Inter_700Bold', fontSize: 8, letterSpacing: 1.5 },
  rosterRow: { minHeight: 30, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
  rosterDot: { width: 7, height: 7, borderRadius: 4 },
  rosterName: { flex: 1, minWidth: 0, fontFamily: 'Inter_600SemiBold', fontSize: 10 },
  rosterState: { fontFamily: 'Inter_400Regular', fontSize: 8 },
  menuRow: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 7 },
  menuText: { fontFamily: 'Inter_600SemiBold', fontSize: 10 },
  notice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4, padding: 9, borderWidth: 1, borderRadius: 11 },
  loadingArea: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  errorPanel: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, marginVertical: 25, padding: 18, borderWidth: 1, borderRadius: 16, backgroundColor: '#10272add' },
  sectionTitle: { marginTop: 3, fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 18, lineHeight: 24, textAlign: 'center' },
  primaryButton: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 10 },
  secondaryButton: { minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderRadius: 10, backgroundColor: '#10272ad9' },
  buttonText: { fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  tableStage: { flex: 1, minHeight: 0, position: 'relative', justifyContent: 'flex-end' },
  tableStatus: { position: 'absolute', zIndex: 5, top: 2, alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: '#160e0bba', fontFamily: 'Inter_700Bold', fontSize: 9, letterSpacing: 0.7 },
  otherPlayer: { position: 'absolute', zIndex: 3, alignItems: 'center', maxWidth: 270 },
  otherPlayer_top: { top: '8%', alignSelf: 'center' },
  otherPlayer_left: { left: -3, top: '24%', maxWidth: 104 },
  otherPlayer_right: { right: -3, top: '24%', maxWidth: 104 },
  otherPlayerBadge: { minWidth: 84, maxWidth: 126, alignItems: 'center', justifyContent: 'center', marginTop: -5, paddingHorizontal: 9, paddingVertical: 4, borderWidth: 1, borderRadius: 18 },
  otherAvatar: { width: 54, height: 54, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 2, borderRadius: 27 },
  opponentPresenceDot: { right: 1, bottom: 2, width: 11, height: 11 },
  avatarImage: { width: '100%', height: '100%' },
  avatarInitials: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 10 },
  presenceDot: { position: 'absolute', right: 2, bottom: 4, zIndex: 2, width: 9, height: 9, borderWidth: 2, borderRadius: 5 },
  otherPlayerMeta: { minWidth: 0, alignItems: 'center' },
  seatName: { maxWidth: 112, fontFamily: 'Inter_600SemiBold', fontSize: 9, textAlign: 'center' },
  seatMeta: { fontFamily: 'Inter_400Regular', fontSize: 8 },
  backRack: { marginTop: 3, padding: 3, borderWidth: 1, borderColor: '#8b552155', borderRadius: 6, backgroundColor: '#452817bb' },
  backRackTop: { flexDirection: 'row', alignItems: 'center' },
  backRackSide: { flexDirection: 'row', alignItems: 'stretch', gap: 2 },
  backRackRow: { flexDirection: 'row', gap: 2 },
  backRackColumn: { flexDirection: 'column' },
  tileBack: { width: 13, height: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 3, backgroundColor: '#d9c59e' },
  tileBackMark: { width: 7, height: 13, borderWidth: 1, borderRadius: 3, opacity: 0.75 },
  centerBoard: { flex: 1, minHeight: 0, alignItems: 'center', justifyContent: 'center', gap: 9, paddingTop: 50, paddingBottom: 8 },
  feltBrand: { alignItems: 'center', marginBottom: 2, opacity: 0.92 },
  brandCrown: { fontSize: 17, lineHeight: 18 },
  brandName: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 15, lineHeight: 16, letterSpacing: 2, textAlign: 'center' },
  indicators: { flexDirection: 'row', justifyContent: 'center', gap: 18, padding: 8, borderWidth: 1, borderColor: '#d9bb8045', borderRadius: 12, backgroundColor: '#0b2927a6' },
  indicatorCell: { alignItems: 'center', gap: 4 },
  tileLabel: { fontFamily: 'Inter_700Bold', fontSize: 7, letterSpacing: 0.7 },
  okeyFace: { width: 34, height: 45, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 5 },
  tileButton: { position: 'relative', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 5, elevation: 2, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 2 },
  tileNumber: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 17 },
  tileMark: { position: 'absolute', right: 4, bottom: 4, width: 4, height: 4, borderRadius: 3 },
  waitingCenter: { alignItems: 'center', gap: 7, maxWidth: 270, padding: 10, borderWidth: 1, borderColor: '#d9bb8045', borderRadius: 13, backgroundColor: '#10272ad9' },
  waitingStatus: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, paddingVertical: 7, borderWidth: 1, borderRadius: 16 },
  shareInviteButton: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 9, borderWidth: 1, borderColor: '#d9bb8055', borderRadius: 9 },
  ownRack: { zIndex: 4, alignSelf: 'center', width: '100%', maxWidth: 390, paddingHorizontal: 7, paddingTop: 7, paddingBottom: 5, borderWidth: 1, borderTopLeftRadius: 11, borderTopRightRadius: 11, borderBottomLeftRadius: 16, borderBottomRightRadius: 16, shadowColor: '#000', shadowOffset: { width: 0, height: -2 }, shadowOpacity: 0.4, shadowRadius: 6, elevation: 5 },
  ownPlayer: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 150, maxWidth: '85%', marginTop: 5, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: '#d9bb805c', borderRadius: 20, backgroundColor: '#160e0be8' },
  ownAvatar: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 1, borderRadius: 16 },
  ownPlayerMeta: { flex: 1, minWidth: 0 },
  ownPlayerName: { fontFamily: 'Inter_600SemiBold', fontSize: 10 },
  tileCount: { fontFamily: 'Inter_700Bold', fontSize: 10 },
  handRows: { alignItems: 'center', gap: 3, paddingTop: 1 },
  handRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 3 },
  handEmpty: { paddingVertical: 12, fontFamily: 'Inter_400Regular', fontSize: 10, textAlign: 'center' },
  bottomToolbar: { minHeight: 66, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', gap: 1, marginTop: 6, paddingHorizontal: 4, paddingVertical: 5, borderWidth: 1, borderRadius: 21, backgroundColor: '#160e0beF' },
  toolbarButton: { flex: 1, minWidth: 0, minHeight: 48, alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 12 },
  toolbarLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 7.5, textAlign: 'center' },
  chatModalScrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0009' },
  chatSheet: { width: '100%', height: '78%', maxHeight: '86%', paddingHorizontal: 15, borderTopWidth: 1, borderColor: '#b89555', borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: '#10272af7' },
  chatHeader: { minHeight: 66, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1 },
  chatList: { flexGrow: 1, justifyContent: 'flex-end', gap: 8, paddingVertical: 12 },
  chatEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, transform: [{ scaleY: -1 }] },
  chatMessage: { maxWidth: '90%', alignSelf: 'flex-start', gap: 3, padding: 10, borderWidth: 1, borderColor: '#ffffff1e', borderRadius: 12, backgroundColor: '#ffffff12' },
  chatSystemMessage: { alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 6, borderColor: '#d9bb8055', borderRadius: 20, backgroundColor: '#0a1c1dcc' },
  chatSystemText: { color: '#d6c390', fontSize: 10, textAlign: 'center' },
  chatNickname: { fontFamily: 'Inter_600SemiBold', fontSize: 10 },
  chatBody: { fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18 },
  chatError: { paddingVertical: 5, fontFamily: 'Inter_400Regular', fontSize: 10 },
  chatComposer: { minHeight: 51, flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 7, borderTopWidth: 1 },
  chatInput: { flex: 1, minWidth: 0, minHeight: 40, paddingHorizontal: 12, borderWidth: 1, borderRadius: 20, backgroundColor: '#ffffff0e', fontFamily: 'Inter_400Regular', fontSize: 12 },
  chatSend: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 21 },
  confirmScrim: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20, backgroundColor: '#000a' },
  confirmPanel: { width: '100%', maxWidth: 420, alignItems: 'center', gap: 11, padding: 20, borderWidth: 1, borderRadius: 16, backgroundColor: '#10272af7' },
  confirmActions: { width: '100%', flexDirection: 'row', justifyContent: 'center', gap: 9, marginTop: 4 },
});

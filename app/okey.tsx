import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import {
  getGetOkeyAccessQueryKey,
  getGetOkeyScoresQueryKey,
  getGetOkeyOnlinePlayersQueryKey,
  getGetOkeyTablesQueryKey,
  useCreateOkeyTable,
  useGetOkeyAccess,
  useGetOkeyOnlinePlayers,
  useGetOkeyScores,
  useGetOkeyTables,
  useJoinOkeyTable,
  useQuickJoinOkeyTable,
} from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { mediaUrl } from '@/components/bulletins/common';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OKEY_LOBBY_PALETTE as palette } from '@/lib/okeyLobbyPalette';
import { getOkeyVipExpiryWarningDate } from '@/lib/okey-vip-expiry';

type GameMode = 'single' | 'pairs';
type LobbyTab = 'open' | 'scores';

function playerInitials(name: string) {
  return name.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toLocaleUpperCase('tr-TR');
}

function PlayerAvatar({ name, avatar, online, size = 42 }: {
  name: string;
  avatar: string | null;
  online?: boolean;
  size?: number;
}) {
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, borderColor: palette.borderStrong, backgroundColor: palette.wine }]}>
      {avatar
        ? <Image source={{ uri: mediaUrl(avatar) }} style={styles.avatarImage} accessibilityLabel={`${name} profil fotoğrafı`} />
        : <Text style={[styles.avatarInitials, { color: palette.cream, fontSize: Math.max(11, size * 0.32) }]}>{playerInitials(name)}</Text>}
      {online !== undefined && <View style={[styles.presenceDot, { backgroundColor: online ? palette.online : palette.muted, borderColor: palette.card }]} />}
    </View>
  );
}

function LobbySeat({ player, seat }: {
  player?: { userId: string; nickname: string; avatar: string | null; isOnline: boolean };
  seat: number;
}) {
  return (
    <View
      testID={`okey-seat-${seat}`}
      accessibilityLabel={player ? `Koltuk ${seat + 1}: ${player.nickname}, ${player.isOnline ? 'çevrimiçi' : 'çevrimdışı'}` : `Koltuk ${seat + 1}: boş`}
      style={[styles.seat, { borderColor: player ? palette.borderStrong : `${palette.gold}99`, backgroundColor: player ? palette.card : `${palette.backgroundDeep}55` }]}
    >
      {player
        ? <PlayerAvatar name={player.nickname} avatar={player.avatar} online={player.isOnline} size={34} />
        : <Feather name="plus" size={14} color={palette.gold} />}
      <Text numberOfLines={1} style={[styles.seatName, { color: palette.muted }]}>{player?.nickname ?? 'Boş'}</Text>
    </View>
  );
}

export default function OkeyLobbyScreen() {
  const { isLoaded, userId, isSignedIn, offline, getToken } = useAuth();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<GameMode>('single');
  const [visibility, setVisibility] = useState<'public' | 'invite'>('public');
  const [activeTab, setActiveTab] = useState<LobbyTab>('open');
  const [notice, setNotice] = useState('');
  const [socketState, setSocketState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const okeyAccessQuery = useGetOkeyAccess({ query: {
    queryKey: [...getGetOkeyAccessQueryKey(), { as: userId ?? 'guest' }],
    enabled: isLoaded && isSignedIn && !offline,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
  } });
  const tablesQuery = useGetOkeyTables({ query: {
    queryKey: getGetOkeyTablesQueryKey(),
    enabled: isLoaded && isSignedIn && !offline,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  } });
  const onlineQuery = useGetOkeyOnlinePlayers({ query: {
    queryKey: getGetOkeyOnlinePlayersQueryKey(),
    enabled: isLoaded && isSignedIn && !offline,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  } });
  const scoresQuery = useGetOkeyScores({ query: {
    queryKey: [...getGetOkeyScoresQueryKey(), { as: userId ?? 'guest' }],
    enabled: isLoaded && isSignedIn && !offline,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  } });
  const createTable = useCreateOkeyTable();
  const quickJoin = useQuickJoinOkeyTable();
  const joinTable = useJoinOkeyTable();
  const busy = createTable.isPending || quickJoin.isPending || joinTable.isPending;
  const webTop = Platform.OS === 'web' ? Math.max(insets.top, 8) : insets.top;
  const webBottom = Platform.OS === 'web' ? Math.max(insets.bottom, 12) : insets.bottom;

  useEffect(() => {
    if (!userId || !isSignedIn || offline) {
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
        setNotice('Anlık bağlantı adresi bulunamadı. Masalar yenilenerek gösterilecek.');
        return;
      }
      socket = io(`https://${domain}`, {
        path: '/api/okey-socket.io',
        auth: token ? { token } : {},
        withCredentials: true,
        transports: ['websocket', 'polling'],
        reconnection: true,
      });
      const refreshLobby = () => {
        void queryClient.invalidateQueries({ queryKey: getGetOkeyTablesQueryKey() });
        void queryClient.invalidateQueries({ queryKey: getGetOkeyOnlinePlayersQueryKey() });
      };
      const joinLobby = () => {
        setSocketState('connecting');
        socket?.timeout(5000).emit('okey:lobby:join', {}, (error: Error | null, ack: { ok?: boolean } | undefined) => {
          if (!active) return;
          setSocketState(!error && ack?.ok ? 'connected' : 'disconnected');
          if (!error && ack?.ok) refreshLobby();
        });
      };
      socket.on('connect', joinLobby);
      socket.on('disconnect', () => { if (active) setSocketState('disconnected'); });
      socket.on('connect_error', () => { if (active) setSocketState('disconnected'); });
      socket.on('okey:lobby:changed', refreshLobby);
      socket.on('okey:presence:changed', refreshLobby);
    }).catch(() => {
      if (active) setSocketState('disconnected');
    });
    return () => {
      active = false;
      if (socket?.connected) socket.emit('okey:lobby:leave', {});
      socket?.disconnect();
    };
  }, [getToken, isSignedIn, offline, queryClient, userId]);

  const openTables = (tablesQuery.data?.items ?? []).filter((table) => table.mode === mode);
  const onlinePlayers = onlineQuery.data?.items ?? [];
  const scoreRows = scoresQuery.data?.items ?? [];
  const vipExpiryDate = getOkeyVipExpiryWarningDate(
    okeyAccessQuery.data?.isVip ?? false,
    okeyAccessQuery.data?.vipExpiresAt ?? null,
  );
  const invalidateLobby = () => {
    void queryClient.invalidateQueries({ queryKey: getGetOkeyTablesQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getGetOkeyOnlinePlayersQueryKey() });
  };
  const openTable = (id: string) => router.push({ pathname: '/okey/[id]', params: { id } });

  const create = () => {
    setNotice('');
    createTable.mutate({ data: { mode, visibility } }, {
      onSuccess: (result) => {
        invalidateLobby();
        router.push({
          pathname: '/okey/[id]',
          params: { id: result.state.id, ...(visibility === 'invite' ? { inviteToken: result.inviteToken } : {}) },
        });
      },
      onError: () => setNotice('Masa oluşturulamadı. Bağlantını kontrol edip yeniden dene.'),
    });
  };
  const quickMatch = () => {
    setNotice('');
    quickJoin.mutate({ data: { mode } }, {
      onSuccess: (result) => {
        invalidateLobby();
        openTable(result.state.id);
      },
      onError: () => setNotice('Uygun masa bulunamadı. Birazdan yeniden dene.'),
    });
  };
  const join = (id: string) => {
    setNotice('');
    joinTable.mutate({ id }, {
      onSuccess: (table) => {
        invalidateLobby();
        openTable(table.id);
      },
      onError: () => setNotice('Bu masa dolmuş veya artık katılıma açık değil.'),
    });
  };

  if (!isLoaded || !userId) {
    return (
      <View style={[styles.centered, { flex: 1, backgroundColor: palette.background }]}>
        <Text style={[styles.bodyText, { color: palette.muted }]}>{isLoaded ? 'Okey oynamak için giriş yap.' : 'Oturum kontrol ediliyor…'}</Text>
        {isLoaded && !userId ? <Pressable testID="button-okey-sign-in" accessibilityRole="button" onPress={() => router.push('/sign-in')}
          style={[styles.primaryButton, { marginTop: 14, backgroundColor: palette.wine }]}>
          <Text style={[styles.buttonText, { color: palette.cream }]}>Giriş yap</Text>
        </Pressable> : null}
      </View>
    );
  }

  return (
    <View testID="screen-okey-lobby" style={[styles.page, { backgroundColor: palette.background }]}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: webTop + 10, paddingBottom: webBottom + 28, maxWidth: width >= 900 ? 860 : 620 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.panel, styles.setupPanel, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.kicker, { color: palette.gold }]}>MASANI KUR</Text>
              <Text accessibilityRole="header" style={[styles.title, { color: palette.cream }]}>Nasıl oynayalım?</Text>
            </View>
            <Text style={[styles.stepCount, { color: palette.goldLight }]}>01 <Text style={[styles.stepTotal, { color: palette.muted }]}>/ 02</Text></Text>
          </View>

          <View style={styles.modeList}>
            <Pressable testID="button-mode-single" accessibilityRole="button" accessibilityState={{ selected: mode === 'single' }} onPress={() => setMode('single')}
              style={[styles.modeCard, { borderColor: mode === 'single' ? palette.cream : palette.border, backgroundColor: palette.cardRaised }, mode === 'single' && styles.selectedModeCard]}>
              <View style={[styles.modeIconBox, { borderColor: palette.border }]}>
                <Feather name="star" size={21} color={palette.goldLight} />
              </View>
              <View style={styles.modeCopy}>
                <Text style={[styles.modeTitle, { color: palette.cream }]}>Tek Okey</Text>
                <Text style={[styles.smallText, { color: palette.muted }]}>Herkes kendi adına oynar</Text>
              </View>
              <View style={[styles.radioOuter, { borderColor: mode === 'single' ? palette.cream : palette.border }]}>
                {mode === 'single' ? <View style={[styles.radioInner, { backgroundColor: palette.cream }]} /> : null}
              </View>
            </Pressable>
            <Pressable testID="button-mode-pairs" accessibilityRole="button" accessibilityState={{ selected: mode === 'pairs' }} onPress={() => setMode('pairs')}
              style={[styles.modeCard, { borderColor: mode === 'pairs' ? palette.cream : palette.border, backgroundColor: palette.cardRaised }, mode === 'pairs' && styles.selectedModeCard]}>
              <View style={[styles.modeIconBox, { borderColor: palette.border }]}>
                <Feather name="users" size={21} color={palette.goldLight} />
              </View>
              <View style={styles.modeCopy}>
                <Text style={[styles.modeTitle, { color: palette.cream }]}>Eşli Okey</Text>
                <Text style={[styles.smallText, { color: palette.muted }]}>Yan yana, aynı takımda</Text>
              </View>
              <View style={[styles.radioOuter, { borderColor: mode === 'pairs' ? palette.cream : palette.border }]}>
                {mode === 'pairs' ? <View style={[styles.radioInner, { backgroundColor: palette.cream }]} /> : null}
              </View>
            </Pressable>
          </View>

          <View style={[styles.divider, { backgroundColor: palette.border }]} />

          <View style={styles.visibilityHeading}>
            <View style={[styles.visibilityIcon, { backgroundColor: palette.cardRaised }]}>
              <Feather name="eye" size={17} color={palette.goldLight} />
            </View>
            <View style={styles.modeCopy}>
              <Text style={[styles.modeTitle, { color: palette.cream }]}>Masa kimlere açık?</Text>
              <Text style={[styles.smallText, { color: palette.muted }]}>İstediğin zaman arkadaşını davet et</Text>
            </View>
          </View>

          <View style={[styles.visibilitySwitch, { borderColor: palette.border, backgroundColor: palette.cardRaised }]}>
            <Pressable testID="button-visibility-public" accessibilityRole="button" accessibilityState={{ selected: visibility === 'public' }}
              onPress={() => setVisibility('public')} style={[styles.visibilityOption, visibility === 'public' && { backgroundColor: palette.gold }]}>
              <Text style={[styles.buttonText, { color: visibility === 'public' ? palette.backgroundDeep : palette.muted }]}>Açık</Text>
            </Pressable>
            <Pressable testID="button-visibility-invite" accessibilityRole="button" accessibilityState={{ selected: visibility === 'invite' }}
              onPress={() => setVisibility('invite')} style={[styles.visibilityOption, visibility === 'invite' && { backgroundColor: palette.gold }]}>
              <Feather name="lock" size={15} color={visibility === 'invite' ? palette.backgroundDeep : palette.muted} />
              <Text style={[styles.buttonText, { color: visibility === 'invite' ? palette.backgroundDeep : palette.muted }]}>Davetli</Text>
            </Pressable>
          </View>

          <Pressable testID="button-create-okey-table" accessibilityRole="button" disabled={busy} onPress={create}
            style={[styles.primaryButton, { backgroundColor: palette.wine, opacity: busy ? 0.6 : 1 }]}>
            {createTable.isPending ? <ActivityIndicator size="small" color={palette.cream} /> : <Feather name="plus" size={18} color={palette.cream} />}
            <Text style={[styles.buttonText, { color: palette.cream }]}>{createTable.isPending ? 'Masa hazırlanıyor…' : visibility === 'invite' ? 'Davetli masa oluştur' : 'Açık masa oluştur'}</Text>
            <Feather name="arrow-right" size={18} color={palette.cream} />
          </Pressable>
          <Pressable testID="button-quick-join-okey" accessibilityRole="button" disabled={busy} onPress={quickMatch}
            style={[styles.secondaryButton, { borderColor: palette.border }]}>
            {quickJoin.isPending ? <ActivityIndicator size="small" color={palette.cream} /> : <Feather name="shuffle" size={16} color={palette.cream} />}
            <Text style={[styles.buttonText, { color: palette.cream }]}>{quickJoin.isPending ? 'Masa aranıyor…' : 'Rastgele masaya katıl'}</Text>
          </Pressable>
          <View style={styles.disclaimer}>
            <Feather name="help-circle" size={15} color={palette.muted} />
            <Text style={[styles.smallText, { color: palette.muted }]}>Puanlar yalnızca oyun içindir; para veya ödül içermez.</Text>
          </View>
        </View>

        {vipExpiryDate ? (
          <View
            testID="notice-okey-vip-expiring"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[styles.notice, { borderColor: palette.gold, backgroundColor: palette.card }]}
          >
            <Feather name="clock" size={16} color={palette.gold} />
            <Text style={[styles.bodyText, { color: palette.cream, flex: 1 }]}>
              Okey VIP üyeliğin {vipExpiryDate.toLocaleDateString('tr-TR')} tarihinde sona erecek. Tüm lig erişiminin devam etmesi için üyeliğini yenile.
            </Text>
          </View>
        ) : null}

        {notice ? (
          <View testID="status-okey-notice" accessibilityRole="alert" style={[styles.notice, { borderColor: palette.gold, backgroundColor: palette.card }]}>
            <Text style={[styles.bodyText, { color: palette.cream }]}>{notice}</Text>
            <Pressable testID="button-dismiss-okey-notice" accessibilityRole="button" accessibilityLabel="Bildirimi kapat" onPress={() => setNotice('')}>
              <Feather name="x" size={18} color={palette.gold} />
            </Pressable>
          </View>
        ) : null}

        <View style={[styles.panel, styles.lobbyPanel, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.kicker, { color: palette.gold }]}>AFİLLİ’DE ŞİMDİ</Text>
              <Text accessibilityRole="header" style={[styles.sectionTitle, { color: palette.cream }]}>Bir masaya otur</Text>
            </View>
            <View testID="status-okey-socket" accessibilityLabel={socketState === 'connected' ? 'Canlı bağlantı açık' : 'Canlı bağlantı bekleniyor'}
              style={[styles.openBadge, { borderColor: palette.border }]}>
              <View style={[styles.liveDot, { backgroundColor: socketState === 'connected' ? palette.online : palette.gold }]} />
              <Text style={[styles.liveText, { color: palette.goldLight }]}>AÇIK</Text>
            </View>
          </View>
          <View style={[styles.tabs, { borderBottomColor: palette.border }]}>
            <Pressable testID="tab-open-tables" accessibilityRole="tab" accessibilityState={{ selected: activeTab === 'open' }} onPress={() => setActiveTab('open')}
              style={[styles.tab, activeTab === 'open' && { borderBottomColor: palette.cream }]}>
              <Text style={[styles.tabText, { color: activeTab === 'open' ? palette.cream : palette.muted }]}>Açık Masalar</Text>
            </Pressable>
            <Pressable testID="tab-okey-scores" accessibilityRole="tab" accessibilityState={{ selected: activeTab === 'scores' }} onPress={() => setActiveTab('scores')}
              style={[styles.tab, styles.scoreTab, activeTab === 'scores' && { borderBottomColor: palette.cream }]}>
              <Text numberOfLines={1} style={[styles.tabText, { color: activeTab === 'scores' ? palette.cream : palette.muted }]}>Puan Tablosu / Oyun Puan Sistemi</Text>
            </Pressable>
          </View>
          {activeTab === 'open' ? (
            tablesQuery.isLoading ? <ActivityIndicator color={palette.goldLight} style={styles.loading} /> :
              tablesQuery.isError ? (
                <Pressable testID="button-retry-okey-tables" accessibilityRole="button" onPress={() => void tablesQuery.refetch()} style={styles.emptyState}>
                  <Feather name="refresh-cw" size={20} color={palette.gold} />
                  <Text style={[styles.bodyText, { color: palette.muted }]}>Masalar yüklenemedi. Yeniden dene.</Text>
                </Pressable>
              ) : openTables.length === 0 ? (
                <View testID="state-empty-okey-tables" style={styles.emptyState}>
                  <Feather name="users" size={24} color={palette.gold} />
                  <Text style={[styles.bodyText, { color: palette.muted }]}>{mode === 'single' ? 'Tekli' : 'Çiftli'} Okey için açık masa yok.</Text>
                  <Text style={[styles.smallText, { color: palette.muted }]}>İlk masayı sen oluşturabilirsin.</Text>
                </View>
              ) : openTables.map((table) => {
                const bySeat = new Map(table.players.map((player) => [player.seat, player]));
                return (
                  <View key={table.id} testID={`card-okey-table-${table.id}`} style={[styles.roomCard, { borderColor: palette.border }]}>
                    <View style={styles.roomTopline}>
                      <Text style={[styles.roomTitle, { color: palette.cream }]}>{table.mode === 'single' ? 'Tek Okey' : 'Eşli Okey'}</Text>
                      <Text style={[styles.smallText, { color: palette.muted }]}>{table.playerCount}/4 oyuncu</Text>
                    </View>
                    <View style={styles.seatRow}>
                      {[0, 1, 2, 3].map((seat) => <LobbySeat key={seat} seat={seat} player={bySeat.get(seat)} />)}
                    </View>
                    <Pressable testID={`button-join-okey-table-${table.id}`} accessibilityRole="button" disabled={joinTable.isPending}
                      onPress={() => join(table.id)} style={[styles.joinButton, { backgroundColor: palette.wine, opacity: joinTable.isPending ? 0.6 : 1 }]}>
                      <Text style={[styles.buttonText, { color: palette.cream }]}>Katıl</Text>
                      <Feather name="arrow-right" size={17} color={palette.cream} />
                    </Pressable>
                  </View>
                );
              })
          ) : (
            <View testID="panel-okey-scores" style={styles.scoreList}>
              {scoresQuery.isLoading ? <ActivityIndicator color={palette.goldLight} style={styles.loading} /> :
                scoresQuery.isError ? (
                  <Pressable testID="button-retry-okey-scores" accessibilityRole="button" onPress={() => void scoresQuery.refetch()} style={styles.emptyState}>
                    <Feather name="refresh-cw" size={20} color={palette.gold} />
                    <Text style={[styles.bodyText, { color: palette.muted }]}>Puanlar yüklenemedi. Yeniden dene.</Text>
                  </Pressable>
                ) : scoreRows.length === 0 ? (
                  <View testID="state-empty-okey-scores" style={styles.emptyState}>
                    <Feather name="award" size={23} color={palette.gold} />
                    <Text style={[styles.bodyText, { color: palette.cream }]}>Puan tablosu henüz boş.</Text>
                    <Text style={[styles.smallText, { color: palette.muted }]}>İlk tamamlanan oyunlardan sonra puanlar burada görünür.</Text>
                  </View>
                ) : (
                  <>
                    {scoreRows.slice(0, 8).map((score, index) => (
                      <View key={score.userId} testID={`row-okey-score-${score.userId}`} style={[styles.scoreRow, { borderBottomColor: palette.border }]}>
                        <Text style={[styles.scoreRank, { color: palette.gold }]}>{String(index + 1).padStart(2, '0')}</Text>
                        <View style={styles.scoreName}>
                          <Text numberOfLines={1} style={[styles.roomTitle, { color: palette.cream }]}>{score.nickname}</Text>
                          <Text style={[styles.smallText, { color: palette.muted }]}>{score.wins} galibiyet · {score.losses} el</Text>
                        </View>
                        <Text style={[styles.count, { color: palette.goldLight }]}>{score.points} puan</Text>
                      </View>
                    ))}
                    {scoresQuery.data?.mine ? (
                      <View testID="summary-my-okey-score" style={[styles.myScore, { borderColor: palette.border }]}>
                        <Text style={[styles.smallText, { color: palette.muted }]}>Senin toplamın</Text>
                        <Text style={[styles.roomTitle, { color: palette.goldLight }]}>{scoresQuery.data.mine.points} puan</Text>
                      </View>
                    ) : null}
                  </>
                )}
            </View>
          )}
        </View>

        <View style={[styles.panel, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={[styles.kicker, { color: palette.gold }]}>SALONDAKİLER</Text>
              <Text accessibilityRole="header" style={[styles.sectionTitle, { color: palette.cream }]}>Online oyuncular</Text>
            </View>
            <Text style={[styles.count, { color: palette.goldLight }]}>{onlinePlayers.length}</Text>
          </View>
          {onlineQuery.isLoading ? <ActivityIndicator color={palette.goldLight} style={styles.loading} /> :
            onlineQuery.isError ? (
              <Pressable testID="button-retry-okey-online" accessibilityRole="button" onPress={() => void onlineQuery.refetch()} style={styles.emptyState}>
                <Feather name="refresh-cw" size={20} color={palette.gold} />
                <Text style={[styles.bodyText, { color: palette.muted }]}>Oyuncu listesi yüklenemedi. Yeniden dene.</Text>
              </Pressable>
            ) : onlinePlayers.length === 0 ? (
              <View testID="state-empty-okey-online" style={styles.emptyState}>
                <Feather name="user" size={22} color={palette.gold} />
                <Text style={[styles.bodyText, { color: palette.muted }]}>Şu anda salonda online oyuncu yok.</Text>
              </View>
            ) : onlinePlayers.map((player) => (
              <View key={player.userId} testID={`row-okey-online-${player.userId}`} style={[styles.onlineRow, { borderColor: palette.border }]}>
                <PlayerAvatar name={player.nickname} avatar={player.avatar} size={40} />
                <Text numberOfLines={1} style={[styles.onlineName, { color: palette.cream }]}>{player.nickname}</Text>
                <View style={styles.onlineStatus}><View style={[styles.liveDot, { backgroundColor: palette.online }]} /><Text style={[styles.smallText, { color: palette.muted }]}>Çevrimiçi</Text></View>
              </View>
            ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { width: '100%', alignSelf: 'center', paddingHorizontal: 16, gap: 14 },
  centered: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  kicker: { fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 2 },
  title: { marginTop: 6, fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 26, lineHeight: 33 },
  bodyText: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  smallText: { fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 16 },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  liveText: { fontFamily: 'Inter_600SemiBold', fontSize: 10 },
  notice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12, borderWidth: 1, borderRadius: 12 },
  panel: { padding: 18, borderWidth: 1, borderRadius: 4, gap: 12 },
  setupPanel: { paddingTop: 24, paddingBottom: 20 },
  lobbyPanel: { paddingTop: 22, paddingBottom: 14 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  stepCount: { fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 17 },
  stepTotal: { fontFamily: 'Inter_400Regular', fontSize: 11 },
  modeList: { gap: 9, marginTop: 6 },
  modeCard: { minHeight: 74, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderRadius: 3 },
  selectedModeCard: { borderLeftWidth: 4 },
  modeIconBox: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 3 },
  modeCopy: { flex: 1, minWidth: 0, gap: 3 },
  modeTitle: { fontFamily: 'Inter_700Bold', fontSize: 13, lineHeight: 18 },
  radioOuter: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 9 },
  radioInner: { width: 9, height: 9, borderRadius: 5 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 3 },
  visibilityHeading: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 2 },
  visibilityIcon: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 3 },
  visibilitySwitch: { minHeight: 54, flexDirection: 'row', padding: 3, borderWidth: 1, borderRadius: 3 },
  visibilityOption: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderRadius: 2 },
  primaryButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 12, borderRadius: 3 },
  secondaryButton: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 12, borderWidth: 1, borderRadius: 3 },
  buttonText: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  disclaimer: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, marginTop: 2 },
  openBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 6, borderWidth: 1, borderRadius: 2 },
  sectionTitle: { marginTop: 5, fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 23, lineHeight: 30 },
  count: { fontFamily: 'Inter_700Bold', fontSize: 12 },
  tabs: { flexDirection: 'row', alignItems: 'stretch', gap: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { minHeight: 42, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  scoreTab: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  tabText: { fontFamily: 'Inter_500Medium', fontSize: 11 },
  scoreList: { gap: 0 },
  scoreRow: { minHeight: 57, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  scoreRank: { width: 24, fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 14 },
  scoreName: { flex: 1, gap: 2 },
  myScore: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 11, borderWidth: 1, borderRadius: 3, marginTop: 11 },
  loading: { paddingVertical: 22 },
  emptyState: { minHeight: 90, alignItems: 'center', justifyContent: 'center', gap: 7, padding: 15 },
  roomCard: { padding: 12, borderWidth: 1, borderRadius: 3, gap: 10 },
  roomTopline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  roomTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  seatRow: { flexDirection: 'row', gap: 5 },
  seat: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 7, borderWidth: 1, borderStyle: 'dashed', borderRadius: 10 },
  seatName: { maxWidth: '100%', fontFamily: 'Inter_400Regular', fontSize: 9 },
  joinButton: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 3 },
  onlineRow: { minHeight: 55, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  onlineName: { flex: 1, fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  onlineStatus: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  avatar: { position: 'relative', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 1 },
  avatarImage: { width: '100%', height: '100%' },
  avatarInitials: { fontFamily: 'PlayfairDisplay_600SemiBold' },
  presenceDot: { position: 'absolute', right: 0, bottom: 0, width: 10, height: 10, borderWidth: 2, borderRadius: 5 },
});

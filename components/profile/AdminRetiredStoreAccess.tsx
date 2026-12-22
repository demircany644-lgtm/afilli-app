import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import {
  getGetAdminRetiredStoreAccessQueryKey,
  useGetAdminRetiredStoreAccess,
  type AdminRetiredStoreAccessItem,
} from '@workspace/api-client-react';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { Notice, StateCard } from '@/components/profile/kit';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { apiError } from '@/components/bulletins/common';

const PAGE_SIZE = 25;
const dateText = (value: string) => new Date(value).toLocaleString('tr-TR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

export function AdminRetiredStoreAccess({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const styles = useStyles();
  const [offset, setOffset] = useState(0);
  const params = { offset };
  const list = useGetAdminRetiredStoreAccess(params, {
    request: actorRequest(userId),
    query: {
      enabled: !!userId && live,
      staleTime: 15_000,
      refetchOnMount: 'always',
      refetchInterval: live ? 30_000 : false,
      queryKey: scoped(getGetAdminRetiredStoreAccessQueryKey(params), userId),
    },
  });

  if (list.isLoading && !list.data) {
    return <View style={styles.state}><ActivityIndicator color={P.gold} /></View>;
  }
  if (list.isError && !list.data) {
    return <View style={styles.wrap}>
      <StateCard
        icon="wifi-off"
        title="Mağaza erişim kayıtları yüklenemedi"
        text={apiError(list.error, 'Bağlantı yok, tekrar dene.')}
        action={{ label: 'Tekrar dene', testID: 'admin-retired-store-access-retry', onPress: () => void list.refetch() }}
      />
    </View>;
  }
  if (!list.data) return null;

  const page = list.data;
  const from = page.total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + PAGE_SIZE, page.total);

  return (
    <View style={styles.wrap} testID="admin-retired-store-access">
      {list.isError ? <Notice tone="error" text={apiError(list.error, 'Kayıtlar güncellenemedi. Gösterilen bilgiler son başarılı yanıttan.')} /> : null}
      <View style={[styles.summary, { borderColor: P.border, backgroundColor: P.card }]}>
        <View style={styles.summaryHeading}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: P.text }]}>Premium erişim kaynağı</Text>
            <Text style={[styles.help, { color: P.muted }]}>Mağaza iptalleri Web IBAN onaylarından ayrı gösterilir.</Text>
          </View>
          <Pressable
            testID="admin-retired-store-access-refresh"
            accessibilityRole="button"
            accessibilityLabel="Mağaza erişim kayıtlarını yenile"
            hitSlop={8}
            onPress={() => void list.refetch()}
            style={styles.refresh}
          >
            {list.isFetching
              ? <ActivityIndicator size="small" color={P.gold} />
              : <Feather name="refresh-cw" size={16} color={P.gold} />}
          </Pressable>
        </View>
        <View style={styles.counts}>
          <View style={[styles.countCard, { borderColor: P.border }]}>
            <Text style={[styles.count, { color: P.danger }]}>{page.affectedAccountCount.toLocaleString('tr-TR')}</Text>
            <Text style={[styles.help, { color: P.text }]}>Mağaza erişimi iptal edilen hesap</Text>
          </View>
          <View style={[styles.countCard, { borderColor: P.border }]}>
            <Text style={[styles.count, { color: P.gold }]}>{page.webIbanGrantAccountCount.toLocaleString('tr-TR')}</Text>
            <Text style={[styles.help, { color: P.text }]}>Web IBAN ile onaylanan hesap</Text>
          </View>
        </View>
      </View>

      {page.items.length ? (
        <View style={[styles.list, { borderColor: P.border, backgroundColor: P.card }]}>
          {page.items.map((item) => <AccessRecord key={`${item.accessType}:${item.recordId}`} item={item} />)}
        </View>
      ) : (
        <StateCard
          testID="admin-retired-store-access-empty"
          icon="archive"
          title="Erişim kaydı yok"
          text="Mağaza kaynaklı iptal veya onaylanmış Web IBAN Premium kaydı bulunmuyor."
        />
      )}

      {page.total > 0 ? (
        <View style={styles.pager}>
          <Pressable
            testID="admin-retired-store-access-prev"
            accessibilityRole="button"
            accessibilityLabel="Önceki kayıtlar"
            accessibilityState={{ disabled: offset === 0 || list.isFetching }}
            disabled={offset === 0 || list.isFetching}
            onPress={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            style={[styles.pageButton, { borderColor: P.border, opacity: offset === 0 || list.isFetching ? 0.4 : 1 }]}
          >
            <Text style={[styles.help, { color: P.text }]}>Önceki</Text>
          </Pressable>
          <Text style={[styles.pageText, { color: P.muted }]}>{from}–{to} / {page.total}</Text>
          <Pressable
            testID="admin-retired-store-access-next"
            accessibilityRole="button"
            accessibilityLabel="Sonraki kayıtlar"
            accessibilityState={{ disabled: page.nextOffset === null || list.isFetching }}
            disabled={page.nextOffset === null || list.isFetching}
            onPress={() => page.nextOffset !== null && setOffset(page.nextOffset)}
            style={[styles.pageButton, { borderColor: P.border, opacity: page.nextOffset === null || list.isFetching ? 0.4 : 1 }]}
          >
            <Text style={[styles.help, { color: P.text }]}>Sonraki</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function AccessRecord({ item }: { item: AdminRetiredStoreAccessItem }) {
  const { magazine: P } = useTheme();
  const styles = useStyles();
  const storeRevoked = item.accessType === 'store_revoked';

  return (
    <View testID={`admin-retired-store-access-${item.accessType}-${item.recordId}`} style={[styles.row, { borderColor: P.border }]}>
      <View style={styles.recordHeading}>
        <Text style={[styles.title, { color: P.text, flex: 1 }]}>
          {storeRevoked ? 'Mağaza Premium erişimi iptal edildi' : 'Web IBAN Premium onayı'}
        </Text>
        <View style={[styles.badge, { borderColor: storeRevoked ? P.danger : P.gold }]}>
          <Text style={[styles.badgeText, { color: storeRevoked ? P.danger : P.gold }]}>
            {storeRevoked ? 'MAĞAZA · İPTAL' : 'WEB IBAN · ONAYLI'}
          </Text>
        </View>
      </View>
      <Text style={[styles.help, { color: P.text }]}>{item.nickname} · Hesap: {item.userId}</Text>
      <Text style={[styles.help, { color: P.muted }]}>Plan: {item.planName ?? 'Afilli Premium'} · Kayıt: {dateText(item.recordedAt)}</Text>
      <Text selectable style={[styles.identifier, { color: P.muted }]}>Kayıt kimliği: {item.recordId}</Text>
      {storeRevoked ? (
        <View style={[styles.identifiers, { borderTopColor: P.border }]}>
          <Identifier label="Paket" value={item.packageIdentifier} />
          <Identifier label="Ürün ID" value={item.productId} />
          <Identifier label="Ürün kodu" value={item.productIdentifier} />
          <Identifier label="Mağaza işlem kimliği" value={item.storeTransactionId} />
          <Identifier label="İlk mağaza işlem kimliği" value={item.storeOriginalTransactionId} />
          <Identifier label="Son mağaza olayı" value={item.lastStoreEventId} />
          <Identifier label="Erişimin kaldırıldığı tarih" value={item.revokedAt ? dateText(item.revokedAt) : null} />
        </View>
      ) : (
        <Text style={[styles.help, { color: P.muted }]}>Bu kayıt Web IBAN dekont onayıdır; mağaza satın alma kimliği içermez.</Text>
      )}
    </View>
  );
}

function Identifier({ label, value }: { label: string; value: string | null }) {
  const { magazine: P } = useTheme();
  const styles = useStyles();
  return (
    <Text selectable style={[styles.identifier, { color: P.muted }]}>
      {label}: {value ?? 'Kayıtlı değil'}
    </Text>
  );
}

const useStyles = makeStyles(({ magazine: P }) => StyleSheet.create({
  wrap: { gap: 10, paddingHorizontal: 18 },
  state: { paddingVertical: 20, alignItems: 'center' },
  summary: { gap: 12, padding: 14, borderWidth: 1, borderRadius: 16 },
  summaryHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontFamily: 'System', fontSize: 14, fontWeight: '700' },
  help: { fontFamily: 'System', fontSize: 12, lineHeight: 17 },
  refresh: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  counts: { flexDirection: 'row', gap: 8 },
  countCard: { flex: 1, minWidth: 0, gap: 4, padding: 10, borderWidth: 1, borderRadius: 12 },
  count: { fontFamily: 'System', fontSize: 24, fontWeight: '700' },
  list: { borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  row: { gap: 5, padding: 12, borderTopWidth: StyleSheet.hairlineWidth },
  recordHeading: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' },
  badge: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontFamily: 'System', fontSize: 9, fontWeight: '700' },
  identifier: { fontFamily: 'System', fontSize: 11, lineHeight: 16 },
  identifiers: { gap: 3, marginTop: 5, paddingTop: 7, borderTopWidth: StyleSheet.hairlineWidth },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pageButton: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 10, borderWidth: 1, borderRadius: 10 },
  pageText: { fontFamily: 'System', fontSize: 12 },
}));

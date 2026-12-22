import { Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { getGetAdminBookRemovalHealthQueryKey, useGetAdminBookRemovalHealth } from '@workspace/api-client-react';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';

const labels = {
  healthy: 'Bekleyen kaldırma kaydı yok.',
  pending: 'Kayıtlar sıradaki arka plan kontrolünü bekliyor.',
  warning: 'Kaldırma kayıtlarında gecikme veya işlemci hatası var.',
  critical: 'Uzun süren gecikme veya tekrarlayan işlem hatası var. Sunucu kayıtları incelenmeli.',
};

export function BookRemovalHealthCard({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const health = useGetAdminBookRemovalHealth({
    request: actorRequest(userId),
    query: {
      queryKey: scoped(getGetAdminBookRemovalHealthQueryKey(), userId),
      enabled: live && !!userId, staleTime: 0, gcTime: 0, retry: false,
      refetchInterval: live ? 15_000 : false, refetchIntervalInBackground: false,
      refetchOnMount: 'always', refetchOnWindowFocus: 'always',
    },
  });
  const data = health.data;
  const alarm = health.isError || data?.status === 'warning' || data?.status === 'critical';
  return (
    <View testID="admin-book-removal-health" style={[styles.card, { backgroundColor: P.card, borderColor: alarm ? P.danger : P.border }]}>
      <Text style={[styles.title, { color: P.text }]}>Planlı kaldırma kayıtları</Text>
      {health.isError ? <>
        <Text accessibilityRole="alert" style={[styles.text, { color: P.danger }]} testID="admin-book-removal-health-error">
          Kaldırma kayıtlarının durumu doğrulanamadı. Güncel durum bilinmiyor; önceki sonuç sağlıklı kabul edilmemeli.
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Kaldırma durumunu yeniden kontrol et"
          testID="admin-book-removal-health-retry" onPress={() => { void health.refetch(); }} style={styles.retry}>
          <Text style={[styles.text, { color: P.text }]}>Yeniden kontrol et</Text>
        </Pressable>
      </> : health.isFetching || !data ? (
        <Text style={[styles.text, { color: P.muted }]}>Kontrol ediliyor…</Text>
      ) : <>
        <Text testID="admin-book-removal-health-status" accessibilityRole={alarm ? 'alert' : undefined}
          accessibilityLiveRegion="polite" style={[styles.text, { color: alarm ? P.danger : P.text }]}>{labels[data.status]}</Text>
        <Text testID="admin-book-removal-health-pending" style={[styles.text, { color: P.text }]}>Bekleyen kayıt: {data.pendingCount}</Text>
        <Text testID="admin-book-removal-health-delay" style={[styles.text, { color: P.text }]}>
          En eski gecikme: {Math.floor(data.oldestDelaySeconds / 60)} dk {data.oldestDelaySeconds % 60} sn
        </Text>
        {data.oldestScheduledAt ? <Text style={[styles.text, { color: P.muted }]}>İlgili plan zamanı: {new Date(data.oldestScheduledAt).toLocaleString('tr-TR')}</Text> : null}
        <Text style={[styles.text, { color: P.muted }]}>Art arda işlem hatası: {data.workerConsecutiveFailures}</Text>
        {data.workerRunning ? <Text style={[styles.text, { color: P.muted }]}>İşlemci çalışıyor.</Text> : null}
        <Text style={[styles.text, { color: P.muted }]}>Son başarılı işlemci kontrolü: {data.workerLastSuccessAt ? new Date(data.workerLastSuccessAt).toLocaleString('tr-TR') : 'Henüz kayıt yok'}</Text>
        {data.workerFailureSince ? <Text style={[styles.text, { color: P.danger }]}>Hataların başlangıcı: {new Date(data.workerFailureSince).toLocaleString('tr-TR')}</Text> : null}
        <Text style={[styles.text, { color: P.muted }]}>Son durum kontrolü: {new Date(data.checkedAt).toLocaleString('tr-TR')}</Text>
        <Text style={[styles.note, { color: P.muted }]}>Bekleyen sayısı tüm sistemi, işlemci bilgileri bu API sunucusunu gösterir. {data.warningAfterSeconds} sn gecikmede uyarı, {data.criticalAfterSeconds} sn gecikmede veya 3 ardışık hatada kritik uyarı verilir.</Text>
      </>}
      <Text style={[styles.note, { color: P.muted }]}>Kitaplar planlanan anda erişim filtresiyle gizlenir. Burada izlenen, kaldırma geçmişi kaydının tamamlanmasıdır.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 18, borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  title: { fontFamily: 'Inter_600SemiBold', fontSize: 15 },
  text: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 20 },
  note: { fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18 },
  retry: { minHeight: 44, justifyContent: 'center' },
});

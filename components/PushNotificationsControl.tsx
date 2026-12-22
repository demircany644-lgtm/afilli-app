import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useCommunity } from '@/context/CommunityContext';
import { registerNativePush, type PushSetupResult } from '@/lib/push-notifications';
import { apiError } from '@/components/bulletins/common';

export function PushNotificationsControl() {
  const c = useColors();
  const { userId } = useCommunity();
  const [result, setResult] = useState<PushSetupResult | 'checking'>('checking');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const refresh = useCallback(async (prompt: boolean) => {
    if (!userId || Platform.OS === 'web') return;
    setBusy(true);
    setMessage('');
    try {
      const next = await registerNativePush(userId, prompt);
      setResult(next);
      if (next === 'denied') {
        setMessage(Platform.OS === 'android'
          ? 'İzin kapalı. Ayarlar > Uygulamalar > Afilli > Bildirimler bölümünden aç.'
          : 'İzin kapalı. Ayarlar > Bildirimler > Afilli bölümünden aç.');
      } else if (next === 'permission-needed') {
        setMessage('Bildirim izni verilmedi. İstersen yeniden deneyebilirsin.');
      } else if (next === 'unavailable') {
        setMessage('Push hizmeti yapılandırılmamış veya önizleme sürümünde uzaktan bildirim desteklenmiyor. Güncel uygulama sürümünü kullan.');
      } else if (prompt) {
        setMessage('Bu cihazda Afilli bildirimleri açıldı.');
      }
    } catch (error) {
      const raw = error instanceof Error ? error.message : '';
      setResult('unavailable');
      setMessage(/expo go|remote notifications|development build|push token/i.test(raw)
        ? 'Uzaktan bildirimler Expo Go önizlemesinde kullanılamaz. Güncel Android/iOS uygulama sürümünde deneyebilirsin.'
        : apiError(error, 'Bildirim kaydı tamamlanamadı. Yeniden dene.'));
    } finally {
      setBusy(false);
    }
  }, [userId]);

  useEffect(() => {
    if (userId) void refresh(false);
  }, [refresh, userId]);

  if (!userId || Platform.OS === 'web') return null;
  const enabled = result === 'enabled';
  return (
    <View style={{ marginHorizontal: 20, marginBottom: 14, padding: 13, borderRadius: 14, borderWidth: 1,
      borderColor: c.border, backgroundColor: c.secondary }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <Feather name={enabled ? 'bell' : 'bell-off'} size={17} color={enabled ? c.primary : c.mutedForeground} />
        <Text style={{ flex: 1, color: c.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>
          {enabled ? 'Bu cihazda bildirimler açık' : 'Cihaz bildirimleri'}
        </Text>
        {!enabled && result !== 'denied' && (
          <Pressable
            testID="button-enable-native-push"
            accessibilityRole="button"
            accessibilityLabel="Bildirimleri aç"
            disabled={busy}
            onPress={() => void refresh(true)}
            style={({ pressed }) => ({ borderRadius: 999, borderWidth: 1, borderColor: c.border, paddingHorizontal: 12, paddingVertical: 7, opacity: busy ? 0.5 : pressed ? 0.7 : 1 })}
          >
            <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>
              {busy ? 'Açılıyor…' : 'Aç'}
            </Text>
          </Pressable>
        )}
      </View>
      {message ? <Text accessibilityLiveRegion="polite" style={{ marginTop: 7, marginLeft: 26, color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 16 }}>{message}</Text> : null}
    </View>
  );
}

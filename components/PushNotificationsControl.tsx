import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, Pressable, Switch, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useCommunity } from '@/context/CommunityContext';
import {
  disableNativePush, enableNativePush, getNativePushDeviceId, registerNativePush, type PushSetupResult,
} from '@/lib/push-notifications';
import { apiError } from '@/components/bulletins/common';
import { actorRequest } from '@/components/profile/hooks';
import {
  getPushNotificationPreferences, getPushSubscriptions, removePushDevice, sendPushTestNotification,
  updatePushNotificationPreferences, type PushDeviceSummary, type PushNotificationPreferences,
} from '@workspace/api-client-react';

const PREFERENCE_ROWS: { key: keyof PushNotificationPreferences; label: string }[] = [
  { key: 'allPushEnabled', label: 'Tüm push bildirimleri' },
  { key: 'booksEnabled', label: 'Yeni kitaplar' },
  { key: 'chaptersEnabled', label: 'Yeni bölümler' },
  { key: 'commentsEnabled', label: 'Yorumlar ve yanıtlar' },
  { key: 'likesEnabled', label: 'Beğeniler' },
  { key: 'followsEnabled', label: 'Yeni takipçiler' },
  { key: 'messagesEnabled', label: 'Özel mesajlar' },
  { key: 'systemEnabled', label: 'Sistem ve yönetici duyuruları' },
  { key: 'soundEnabled', label: 'Sesli bildirim' },
  { key: 'showMessageContent', label: 'Mesaj içeriğini göster' },
];

export function PushNotificationsControl() {
  const c = useColors();
  const { userId } = useCommunity();
  const deviceOwnerRef = useRef(userId);
  deviceOwnerRef.current = userId;
  const [result, setResult] = useState<PushSetupResult | 'checking'>('checking');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [devices, setDevices] = useState<PushDeviceSummary[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);
  const [currentDeviceId, setCurrentDeviceId] = useState<string | null>(null);
  const [deviceMessage, setDeviceMessage] = useState('');
  const [preferences, setPreferences] = useState<PushNotificationPreferences | null>(null);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferencesBusy, setPreferencesBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);

  const refreshDevices = useCallback(async () => {
    if (!userId) return;
    const ownerId = userId;
    setDevicesLoading(true);
    setDeviceMessage('');
    try {
      const [response, activeDeviceId] = await Promise.all([
        getPushSubscriptions({ headers: actorRequest(ownerId).headers }),
        getNativePushDeviceId(),
      ]);
      if (deviceOwnerRef.current !== ownerId) return;
      setDevices(response.devices);
      setCurrentDeviceId(activeDeviceId);
      setDeviceMessage('');
    } catch (error) {
      if (deviceOwnerRef.current === ownerId) {
        setDeviceMessage(apiError(error, 'Bağlı bildirim cihazları alınamadı.'));
      }
    } finally {
      if (deviceOwnerRef.current === ownerId) setDevicesLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    setDevices([]);
    setCurrentDeviceId(null);
    setDeviceMessage('');
    if (userId) void refreshDevices();
  }, [refreshDevices, userId]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setPreferences(null);
    setMessage('');
    void getPushNotificationPreferences({ headers: actorRequest(userId).headers })
      .then((value) => { if (active) setPreferences(value); })
      .catch((error) => { if (active) setMessage(apiError(error, 'Bildirim tercihleri alınamadı.')); });
    return () => { active = false; };
  }, [userId]);

  const updatePreference = async (key: keyof PushNotificationPreferences, value: boolean) => {
    if (!userId || !preferences || preferencesBusy) return;
    setPreferencesBusy(true);
    try {
      const saved = await updatePushNotificationPreferences({ ...preferences, [key]: value }, {
        headers: actorRequest(userId).headers,
      });
      setPreferences(saved);
      setMessage('Bildirim tercihleri kaydedildi.');
    } catch (error) {
      setMessage(apiError(error, 'Bildirim tercihi kaydedilemedi.'));
    } finally {
      setPreferencesBusy(false);
    }
  };

  const sendTest = async () => {
    if (!userId || testBusy) return;
    setTestBusy(true);
    try {
      await sendPushTestNotification({ headers: actorRequest(userId).headers });
      setMessage('Test bildirimi cihazlarına sıraya alındı.');
    } catch (error) {
      setMessage(apiError(error, 'Test bildirimi gönderilemedi.'));
    } finally {
      setTestBusy(false);
    }
  };

  const refresh = useCallback(async (prompt: boolean) => {
    if (!userId || Platform.OS === 'web') return;
    setBusy(true);
    setMessage('');
    try {
      const next = prompt ? await enableNativePush(userId) : await registerNativePush(userId, false);
      setResult(next);
      if (next === 'denied') {
        setMessage(Platform.OS === 'android'
          ? 'İzin kapalı. Ayarlar > Uygulamalar > Afilli > Bildirimler bölümünden aç.'
          : 'İzin kapalı. Ayarlar > Bildirimler > Afilli bölümünden aç.');
      } else if (next === 'permission-needed') {
        setMessage('Bildirim izni verilmedi. İstersen yeniden deneyebilirsin.');
      } else if (next === 'disabled') {
        setMessage('Anlık bildirimler kapalı. Uygulama içi bildirim kutusu ve okunmamış işareti açık kalır.');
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
      void refreshDevices();
    }
  }, [refreshDevices, userId]);

  useEffect(() => {
    if (userId) void refresh(false);
  }, [refresh, userId]);

  useEffect(() => {
    if (!userId || Platform.OS === 'web') return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh(false);
    });
    return () => subscription.remove();
  }, [refresh, userId]);

  if (!userId || Platform.OS === 'web') return null;
  const enabled = result === 'enabled';
  const openSettings = async () => {
    try { await Linking.openSettings(); }
    catch { setMessage('Telefon ayarları açılamadı. Ayarlar uygulamasından Afilli bildirim iznini aç.'); }
  };
  const disable = async () => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await disableNativePush(userId);
      setResult('disabled');
      setMessage('Anlık bildirimler kapalı. Uygulama içi bildirim kutusu ve okunmamış işareti açık kalır.');
    } catch (error) {
      setMessage(apiError(error, 'Anlık bildirimler kapatılamadı. Yeniden dene.'));
    } finally {
      setBusy(false);
    }
  };
  const removeDevice = async (device: PushDeviceSummary) => {
    if (!userId || removingDeviceId) return;
    const ownerId = userId;
    setRemovingDeviceId(device.deviceId);
    setDeviceMessage('');
    try {
      if (device.deviceId === currentDeviceId) {
        await disableNativePush(ownerId);
        if (deviceOwnerRef.current !== ownerId) return;
        setResult('disabled');
      } else {
        await removePushDevice(device.deviceId, { headers: actorRequest(ownerId).headers });
      }
      await refreshDevices();
      if (deviceOwnerRef.current === ownerId) setDeviceMessage('Cihaz kaldırıldı.');
    } catch (error) {
      if (deviceOwnerRef.current === ownerId) {
        setDeviceMessage(apiError(error, 'Cihaz kaldırılamadı. Yeniden dene.'));
      }
    } finally {
      if (deviceOwnerRef.current === ownerId) setRemovingDeviceId(null);
    }
  };
  return (
    <View style={{ marginHorizontal: 20, marginBottom: 14, padding: 13, borderRadius: 14, borderWidth: 1,
      borderColor: c.border, backgroundColor: c.secondary }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <Feather name={enabled ? 'bell' : 'bell-off'} size={17} color={enabled ? c.primary : c.mutedForeground} />
        <Text style={{ flex: 1, color: c.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>
          {enabled ? 'Bu cihazda anlık bildirimler açık' : result === 'disabled' ? 'Anlık bildirimler kapalı' : 'Cihaz bildirimleri'}
        </Text>
        {enabled ? (
          <Pressable
            testID="button-disable-native-push"
            accessibilityRole="button"
            accessibilityLabel="Anlık bildirimleri kapat"
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            onPress={() => void disable()}
            style={({ pressed }) => ({ borderRadius: 999, borderWidth: 1, borderColor: c.border, paddingHorizontal: 12, paddingVertical: 7, opacity: busy ? 0.5 : pressed ? 0.7 : 1 })}
          >
            <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>
              {busy ? 'Kapatılıyor…' : 'Kapat'}
            </Text>
          </Pressable>
        ) : result !== 'denied' && (
          <Pressable
            testID="button-enable-native-push"
            accessibilityRole="button"
            accessibilityLabel="Anlık bildirimleri aç"
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            onPress={() => void refresh(true)}
            style={({ pressed }) => ({ borderRadius: 999, borderWidth: 1, borderColor: c.border, paddingHorizontal: 12, paddingVertical: 7, opacity: busy ? 0.5 : pressed ? 0.7 : 1 })}
          >
            <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>
              {busy ? 'Açılıyor…' : 'Aç'}
            </Text>
          </Pressable>
        )}
        {!enabled && result !== 'disabled' && result !== 'denied' && (
          <Pressable
            testID="button-disable-native-push"
            accessibilityRole="button"
            accessibilityLabel="Anlık bildirimleri kapat"
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            onPress={() => void disable()}
            style={({ pressed }) => ({ borderRadius: 999, borderWidth: 1, borderColor: c.border, paddingHorizontal: 12, paddingVertical: 7, opacity: busy ? 0.5 : pressed ? 0.7 : 1 })}
          >
            <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>
              {busy ? 'Kapatılıyor…' : 'Kapat'}
            </Text>
          </Pressable>
        )}
        {result === 'denied' && (
          <Pressable
            testID="button-native-push-settings"
            accessibilityRole="button"
            accessibilityLabel="Bildirim ayarlarını aç"
            onPress={() => void openSettings()}
            style={({ pressed }) => ({ borderRadius: 999, borderWidth: 1, borderColor: c.border, paddingHorizontal: 12, paddingVertical: 7, opacity: pressed ? 0.7 : 1 })}
          >
            <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>Ayarlar</Text>
          </Pressable>
        )}
      </View>
      {message ? <Text accessibilityLiveRegion="polite" style={{ marginTop: 7, marginLeft: 26, color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 16 }}>{message}</Text> : null}
      <Pressable testID="button-native-push-test" accessibilityRole="button" disabled={testBusy}
        onPress={() => void sendTest()} style={{ marginTop: 8, marginLeft: 26, paddingVertical: 4, opacity: testBusy ? 0.6 : 1 }}>
        <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>
          {testBusy ? 'Test bildirimi sıraya alınıyor…' : 'Test bildirimi gönder'}
        </Text>
      </Pressable>
      <Pressable
        testID="button-native-push-preferences"
        accessibilityRole="button"
        accessibilityState={{ expanded: preferencesOpen }}
        onPress={() => setPreferencesOpen((open) => !open)}
        style={{ marginTop: 9, marginLeft: 26, paddingVertical: 4 }}
      >
        <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>
          {preferencesOpen ? 'Bildirim türlerini gizle' : 'Bildirim türlerini ayarla'}
        </Text>
      </Pressable>
      {preferencesOpen && preferences ? (
        <View style={{ marginTop: 4, marginLeft: 26, gap: 3 }}>
          {PREFERENCE_ROWS.map(({ key, label }) => (
            <View key={key} style={{ minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ flex: 1, color: c.foreground, fontFamily: 'Inter_400Regular', fontSize: 11 }}>{label}</Text>
              <Switch
                testID={`switch-native-push-${key}`}
                value={preferences[key]}
                disabled={preferencesBusy || (key === 'showMessageContent' && !preferences.messagesEnabled)}
                onValueChange={(value) => void updatePreference(key, value)}
                trackColor={{ false: c.border, true: c.primary }}
              />
            </View>
          ))}
        </View>
      ) : null}
      <View style={{ marginTop: 12, marginLeft: 26, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10 }}>
        <Text style={{ color: c.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>Bağlı bildirim cihazları</Text>
        {devicesLoading && !devices.length ? (
          <Text style={{ marginTop: 6, color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11 }}>Cihazlar yükleniyor…</Text>
        ) : devices.length ? devices.map((device) => {
          const isCurrent = device.deviceId === currentDeviceId;
          const platformLabel = device.platform === 'expo' ? 'Afilli mobil uygulaması' : 'Web tarayıcısı';
          const deviceLabel = device.deviceName || platformLabel;
          return (
            <View key={device.deviceId} testID={`push-device-${device.deviceId}`}
              style={{ marginTop: 8, padding: 9, borderRadius: 10, borderWidth: 1, borderColor: c.border, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>{deviceLabel}</Text>
                <Text style={{ marginTop: 2, color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10 }}>
                  {platformLabel}{isCurrent ? ' · Bu cihaz' : ''}
                </Text>
              </View>
              <Pressable
                testID={`button-remove-push-device-${device.deviceId}`}
                accessibilityRole="button"
                accessibilityLabel={`${deviceLabel} cihazını kaldır`}
                accessibilityState={{ busy: removingDeviceId === device.deviceId, disabled: removingDeviceId !== null }}
                disabled={removingDeviceId !== null}
                onPress={() => void removeDevice(device)}
                style={({ pressed }) => ({ borderRadius: 999, borderWidth: 1, borderColor: c.border, paddingHorizontal: 10, paddingVertical: 7, opacity: removingDeviceId !== null ? 0.5 : pressed ? 0.7 : 1 })}
              >
                <Text style={{ color: c.primary, fontFamily: 'Inter_600SemiBold', fontSize: 10 }}>
                  {removingDeviceId === device.deviceId ? 'Kaldırılıyor…' : 'Kaldır'}
                </Text>
              </Pressable>
            </View>
          );
        }) : (
          deviceMessage ? null : (
            <Text style={{ marginTop: 6, color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11 }}>
              {devicesLoading ? 'Cihazlar yükleniyor…' : 'Aktif bildirim cihazı yok.'}
            </Text>
          )
        )}
        {deviceMessage ? <Text accessibilityLiveRegion="polite" style={{ marginTop: 6, color: c.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10 }}>{deviceMessage}</Text> : null}
      </View>
    </View>
  );
}

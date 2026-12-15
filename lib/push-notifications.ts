import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';
import {
  getPushNotificationConfig, registerPushSubscription, removePushSubscription,
} from '@workspace/api-client-react';
import { actorRequest } from '@/components/profile/hooks';

const DEVICE_KEY = 'afilli_push_device_v1';
type DeviceIdentity = { deviceId: string; deviceSecret: string };
export type PushSetupResult = 'enabled' | 'permission-needed' | 'denied' | 'unavailable';
export { safeNativePushPath } from './native-push-routing';

async function deviceIdentity(): Promise<DeviceIdentity> {
  const raw = await SecureStore.getItemAsync(DEVICE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as DeviceIdentity;
      if (parsed.deviceId && parsed.deviceSecret) return parsed;
    } catch { /* Replace malformed local state with a fresh device identity. */ }
  }
  const created = { deviceId: randomUUID(), deviceSecret: `${randomUUID()}${randomUUID()}` };
  await SecureStore.setItemAsync(DEVICE_KEY, JSON.stringify(created));
  return created;
}

async function ensureAndroidChannel() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('afilli-updates', {
    name: 'Afilli bildirimleri',
    importance: Notifications.AndroidImportance.DEFAULT,
    vibrationPattern: [0],
    sound: null,
    enableVibrate: false,
    showBadge: true,
  });
}

export async function registerNativePush(userId: string, requestPermission: boolean): Promise<PushSetupResult> {
  if (Platform.OS === 'web') return 'unavailable';
  await ensureAndroidChannel();
  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && requestPermission && permission.canAskAgain) {
    permission = await Notifications.requestPermissionsAsync();
  }
  if (!permission.granted) return permission.canAskAgain ? 'permission-needed' : 'denied';

  const config = await getPushNotificationConfig({ headers: actorRequest(userId).headers });
  if (!config.expoProjectId) return 'unavailable';
  const token = await Notifications.getExpoPushTokenAsync({ projectId: config.expoProjectId });
  const identity = await deviceIdentity();
  await registerPushSubscription({
    ...identity,
    platform: 'expo',
    expoPushToken: token.data,
  }, { headers: actorRequest(userId).headers });
  return 'enabled';
}

export async function unregisterNativePush(userId: string) {
  if (Platform.OS === 'web') return;
  try {
    const raw = await SecureStore.getItemAsync(DEVICE_KEY);
    if (!raw) return;
    let identity: DeviceIdentity;
    try { identity = JSON.parse(raw) as DeviceIdentity; } catch { return; }
    if (!identity.deviceId || !identity.deviceSecret) return;
    await removePushSubscription(identity.deviceId, { deviceSecret: identity.deviceSecret }, {
      headers: actorRequest(userId).headers,
    });
  } finally {
    await Notifications.dismissAllNotificationsAsync().catch(() => {});
  }
}

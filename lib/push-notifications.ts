import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import {
  getPushNotificationConfig, registerPushSubscription, removePushSubscription,
} from '@workspace/api-client-react';
import { actorRequest } from '@/components/profile/hooks';
import { resolveExpoProjectId } from './native-push-routing';

const DEVICE_KEY = 'afilli_push_device_v1';
export type NativePushDeviceIdentity = { deviceId: string; deviceSecret: string };
export type PushSetupResult = 'enabled' | 'permission-needed' | 'denied' | 'unavailable';
export { safeNativePushPath } from './native-push-routing';
let nativePushQueue: Promise<unknown> = Promise.resolve();
const pausedPushOwners = new Set<string>();

function serializeNativePush<T>(operation: () => Promise<T>): Promise<T> {
  const next = nativePushQueue.then(operation, operation);
  nativePushQueue = next.then(() => undefined, () => undefined);
  return next;
}

export function pauseNativePush(userId: string) {
  pausedPushOwners.add(userId);
}

export function resumeNativePush(userId: string) {
  pausedPushOwners.delete(userId);
}

async function savedDeviceIdentity(): Promise<NativePushDeviceIdentity | null> {
  const raw = await SecureStore.getItemAsync(DEVICE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as NativePushDeviceIdentity;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.deviceId)
        && typeof parsed.deviceSecret === 'string' && parsed.deviceSecret.length >= 64 && parsed.deviceSecret.length <= 128) {
        return parsed;
      }
    } catch { /* Replace malformed local state with a fresh device identity. */ }
  }
  return null;
}

async function deviceIdentity(): Promise<NativePushDeviceIdentity> {
  const saved = await savedDeviceIdentity();
  if (saved) return saved;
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

export function registerNativePush(userId: string, requestPermission: boolean): Promise<PushSetupResult> {
  return serializeNativePush(() => registerNativePushNow(userId, requestPermission));
}

async function registerNativePushNow(userId: string, requestPermission: boolean): Promise<PushSetupResult> {
  if (Platform.OS === 'web') return 'unavailable';
  if (pausedPushOwners.has(userId)) return 'unavailable';
  await ensureAndroidChannel();
  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && requestPermission && permission.canAskAgain) {
    permission = await Notifications.requestPermissionsAsync();
  }
  if (!permission.granted) return permission.canAskAgain ? 'permission-needed' : 'denied';

  const config = await getPushNotificationConfig({ headers: actorRequest(userId).headers });
  const projectId = resolveExpoProjectId(
    Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId,
    config.expoProjectId,
  );
  if (!projectId || pausedPushOwners.has(userId)) return 'unavailable';
  const token = await Notifications.getExpoPushTokenAsync({ projectId });
  const identity = await deviceIdentity();
  if (pausedPushOwners.has(userId)) return 'unavailable';
  await registerPushSubscription({
    ...identity,
    platform: 'expo',
    expoPushToken: token.data,
  }, { headers: actorRequest(userId).headers });
  return 'enabled';
}

export async function getNativePushLogoutIdentity(): Promise<NativePushDeviceIdentity | null> {
  if (Platform.OS === 'web') return null;
  return savedDeviceIdentity();
}

export function unregisterNativePush(userId: string, identity?: NativePushDeviceIdentity): Promise<void> {
  return serializeNativePush(async () => {
    if (Platform.OS === 'web') return;
    const device = identity ?? await deviceIdentity();
    try {
      await removePushSubscription(device.deviceId, { deviceSecret: device.deviceSecret }, {
        headers: actorRequest(userId).headers,
      });
    } finally {
      await Notifications.dismissAllNotificationsAsync().catch(() => {});
    }
  });
}

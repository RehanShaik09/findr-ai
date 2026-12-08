import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';
export { buildFcmPushPayload, type FcmPushPayload } from '../shared/engine';

export interface UserDeviceDocPayload {
  deviceId: string;
  token: string;
  platform: 'web' | 'ios' | 'android';
}

/**
 * Validates and constructs a device registration document matching the strict
 * `users/{uid}/devices/{deviceId}` schema in firestore.rules and firebase-blueprint.json.
 */
export function buildUserDevicePayload(params: {
  token: string;
  platform?: 'web' | 'ios' | 'android';
}): UserDeviceDocPayload {
  const cleanToken = params.token.trim();
  if (!cleanToken || cleanToken.length < 20 || cleanToken.length > 512) {
    throw new Error('Invalid FCM registration token (must be 20–512 characters).');
  }
  const safeSuffix = cleanToken.slice(0, 24).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeSuffix) {
    throw new Error('Invalid FCM registration token format.');
  }
  return {
    deviceId: `dev_${safeSuffix}`,
    token: cleanToken,
    platform: params.platform ?? 'web',
  };
}

/**
 * Checks whether the current browser environment supports Web Push / Firebase Cloud Messaging.
 */
export function isFcmSupportedInBrowser(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
}

/**
 * Registers an owner-only device push token under `users/{uid}/devices/{deviceId}`
 * when a VAPID key and FCM token are provisioned. Never exposes tokens to other users.
 */
export async function registerUserFcmToken(params: {
  uid: string;
  token: string;
  platform?: 'web' | 'ios' | 'android';
}): Promise<void> {
  const payload = buildUserDevicePayload({
    token: params.token,
    platform: params.platform,
  });
  await setDoc(doc(db, 'users', params.uid, 'devices', payload.deviceId), {
    deviceId: payload.deviceId,
    token: payload.token,
    platform: payload.platform,
    updatedAt: serverTimestamp(),
  });
}

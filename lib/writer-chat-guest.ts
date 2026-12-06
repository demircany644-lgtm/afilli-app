import * as SecureStore from 'expo-secure-store';
import { customFetch } from '@workspace/api-client-react';

const STORE_KEY = 'afilli_writer_chat_guest_v1';

export type WriterChatGuestSession = {
  userId: string;
  nickname: string;
  token: string;
  expiresAt: string;
};

function parseSession(value: unknown): WriterChatGuestSession | null {
  if (!value || typeof value !== 'object') return null;
  const session = value as Partial<WriterChatGuestSession>;
  return typeof session.userId === 'string' && session.userId.startsWith('guest_')
    && typeof session.nickname === 'string' && typeof session.token === 'string'
    && /^[A-Za-z0-9_-]{43}$/.test(session.token)
    && typeof session.expiresAt === 'string'
    ? session as WriterChatGuestSession : null;
}

export async function getWriterChatGuestSession(): Promise<WriterChatGuestSession> {
  let saved: WriterChatGuestSession | null = null;
  try { saved = parseSession(JSON.parse(await SecureStore.getItemAsync(STORE_KEY) ?? 'null')); }
  catch { await SecureStore.deleteItemAsync(STORE_KEY); }
  const headers: Record<string, string> = { 'X-Afilli-Client': 'native' };
  if (saved) headers['X-Afilli-Chat-Guest'] = saved.token;
  const session = parseSession(await customFetch('/api/community-chat/guest-session', {
    method: 'POST',
    headers,
    responseType: 'json',
  }));
  if (!session) throw new Error('Misafir sohbet oturumu alınamadı.');
  await SecureStore.setItemAsync(STORE_KEY, JSON.stringify(session));
  return session;
}

export async function clearWriterChatGuestSession() {
  await SecureStore.deleteItemAsync(STORE_KEY);
}

import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import { pickImage, prepareInlineImage } from '@/lib/writer-media';
import type { LocalImage } from '@/lib/writer-store';
import type { VisualStoryMediaUploadInput, VisualStoryMediaUpload } from '@workspace/api-client-react';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function pickVisualStoryImage(): Promise<{ image: LocalImage } | { error: string } | { cancelled: true }> {
  const picked = await pickImage('gallery');
  if (!picked.ok) {
    if (picked.reason === 'cancel') return { cancelled: true };
    return { error: picked.message ?? 'Görsel açılamadı.' };
  }
  try {
    const image = await prepareInlineImage(picked.uri, picked.width, picked.height);
    if (image.size > MAX_IMAGE_BYTES) return { error: 'Görsel 10 MB sınırını aşıyor.' };
    return { image };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Görsel hazırlanamadı.' };
  }
}

export async function uploadVisualStoryImage(
  image: LocalImage,
  purpose: VisualStoryMediaUploadInput['purpose'],
  requestUpload: (input: { data: VisualStoryMediaUploadInput }) => Promise<VisualStoryMediaUpload>,
  completeUpload: (input: { id: string }) => Promise<{ id: string; url: string }>,
): Promise<{ id: string; url: string }> {
  const contentType = image.mimeType;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType) || image.size > MAX_IMAGE_BYTES) {
    throw new Error('Bu görsel türü veya boyutu desteklenmiyor.');
  }
  const upload = await requestUpload({ data: { purpose, contentType, size: image.size } });
  if (!upload.uploadUrl) throw new Error('Güvenli görsel yükleme bağlantısı alınamadı.');
  const body = Platform.OS === 'web' ? await (await fetch(image.uri)).blob() : new File(image.uri);
  const response = await expoFetch(upload.uploadUrl, {
    method: 'PUT',
    credentials: 'omit',
    headers: { 'Content-Type': contentType },
    body,
  });
  if (!response.ok) throw new Error('Görsel yüklenemedi. Taslak cihazda saklı; tekrar deneyebilirsin.');
  return completeUpload({ id: upload.id });
}

export async function uploadVisualStoryReceipt(image: LocalImage, uploadUrl: string): Promise<void> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType) || image.size > 5 * 1024 * 1024) {
    throw new Error('Dekont görseli en fazla 5 MB olmalı.');
  }
  const body = Platform.OS === 'web' ? await (await fetch(image.uri)).blob() : new File(image.uri);
  const response = await expoFetch(uploadUrl, {
    method: 'PUT',
    credentials: 'omit',
    headers: { 'Content-Type': image.mimeType },
    body,
  });
  if (!response.ok) throw new Error('Dekont yüklenemedi. Yeniden deneyebilirsin.');
}

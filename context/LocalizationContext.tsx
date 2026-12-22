import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useTranslateTextBatch } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { deviceLanguage, splitTranslationText, type SupportedLanguage } from '@workspace/reader-core';

type PendingTranslation = {
  key: string;
  text: string;
  ownerId: string;
  language: SupportedLanguage;
  resolve: (value: string) => void;
};
type LocalizationValue = {
  language: SupportedLanguage;
  isRightToLeft: boolean;
  consent: boolean;
  translateText: (text: string) => Promise<string>;
};

const DEFAULT_LOCALIZATION: LocalizationValue = {
  language: 'tr', isRightToLeft: false, consent: false,
  translateText: async text => text,
};
const LocalizationContext = createContext<LocalizationValue>(DEFAULT_LOCALIZATION);

export function LocalizationProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const mutation = useTranslateTextBatch();
  const language = (auth.preferredLanguage ?? deviceLanguage()) as SupportedLanguage;
  const consent = auth.translationConsent;
  const ownerId = auth.userId ?? '';
  const cache = useRef(new Map<string, string>());
  const pending = useRef(new Map<string, PendingTranslation[]>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => void>(() => {});
  const authStateRef = useRef({ ownerId, consent });
  authStateRef.current = { ownerId, consent };

  const flush = useCallback(async () => {
    const entries = [...pending.current.entries()];
    if (!entries.length) return;
    const first = entries[0][1][0];
    const batch: PendingTranslation[] = [];
    const batchWaiters = new Map<string, PendingTranslation[]>();
    let totalChars = 0;
    for (const [key, requests] of entries) {
      const item = requests[0];
      if (item.ownerId !== first.ownerId || item.language !== first.language) continue;
      if (batch.length >= 24 || totalChars + item.text.length > 16_000) break;
      batch.push(item);
      batchWaiters.set(key, requests);
      totalChars += item.text.length;
      pending.current.delete(key);
    }
    if (!batch.length) return;
    if (!consent || ownerId !== first.ownerId) {
      for (const item of batch) for (const request of batchWaiters.get(item.key) ?? []) request.resolve(item.text);
      return;
    }
    try {
      const response = await mutation.mutateAsync({
        data: {
          targetLanguage: first.language,
          items: batch.map((item, index) => ({ id: String(index), text: item.text })),
        },
      });
      if (!authStateRef.current.consent || authStateRef.current.ownerId !== first.ownerId) {
        for (const item of batch) for (const request of batchWaiters.get(item.key) ?? []) request.resolve(item.text);
        return;
      }
      for (let index = 0; index < batch.length; index++) {
        const item = batch[index];
        const text = response.items.find(result => result.id === String(index))?.text ?? item.text;
        cache.current.set(item.key, text);
        for (const request of batchWaiters.get(item.key) ?? []) request.resolve(text);
      }
    } catch {
      for (const item of batch) {
        for (const request of batchWaiters.get(item.key) ?? []) request.resolve(item.text);
      }
    } finally {
      if (pending.current.size && timer.current === null) {
        timer.current = setTimeout(() => {
          timer.current = null;
          flushRef.current();
        }, 20);
      }
    }
  }, [consent, mutation, ownerId]);
  flushRef.current = () => { void flush(); };

  const translateText = useCallback(async (text: string) => {
    if (!text || !ownerId || !consent) return text;
    const key = `${ownerId}:${language}:${text}`;
    const known = cache.current.get(key);
    if (known !== undefined) return known;
    const parts = splitTranslationText(text);
    const translated = await Promise.all(parts.map(part => {
      const partKey = `${ownerId}:${language}:${part}`;
      const cached = cache.current.get(partKey);
      if (cached !== undefined) return Promise.resolve(cached);
      return new Promise<string>((resolve) => {
        const request: PendingTranslation = { key: partKey, text: part, ownerId, language, resolve };
        const duplicate = pending.current.get(partKey);
        if (duplicate) duplicate.push(request);
        else pending.current.set(partKey, [request]);
        if (timer.current === null) {
          timer.current = setTimeout(() => {
            timer.current = null;
            flushRef.current();
          }, 45);
        }
      });
    }));
    const result = translated.join('');
    cache.current.set(key, result);
    return result;
  }, [consent, language, ownerId]);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
    for (const requests of pending.current.values()) {
      for (const request of requests) request.resolve(request.text);
    }
    pending.current.clear();
    cache.current.clear();
  }, [ownerId]);
  useEffect(() => {
    if (consent) return;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    for (const requests of pending.current.values()) {
      for (const request of requests) request.resolve(request.text);
    }
    pending.current.clear();
    cache.current.clear();
  }, [consent, ownerId]);

  const value = useMemo(() => ({
    language, consent, translateText,
    isRightToLeft: ['ar', 'fa', 'he', 'ur'].includes(language),
  }), [consent, language, translateText]);
  return <LocalizationContext.Provider value={value}>{children}</LocalizationContext.Provider>;
}

export function useLocalization() {
  return useContext(LocalizationContext);
}

import React, { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { AFILLI_CHAT_URL } from '@/lib/writer-chat';
import { StateCard } from '@/components/profile/kit';
import { useColors } from '@/hooks/useColors';

export function WriterChatFrame() {
  const c = useColors();
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (loaded) return;
    const timeout = window.setTimeout(() => setFailed(true), 25000);
    return () => window.clearTimeout(timeout);
  }, [attempt, loaded]);
  if (failed) return <StateCard icon="wifi-off" title="AFILLI sohbeti açılamadı"
    text="Bağlantını kontrol edip AFILLI ana sayfasını yeniden yükle."
    action={{ label: 'Tekrar dene', testID: 'writer-chat-retry', onPress: () => {
      setLoaded(false); setFailed(false); setAttempt(n => n + 1);
    } }} />;
  return (
    <div style={{ position: 'relative', display: 'flex', flex: 1, minHeight: 0 }} aria-label="AFILLI sohbeti">
      <iframe
        key={attempt}
        title="AFILLI sohbeti"
        src={AFILLI_CHAT_URL}
        allow="autoplay; camera; microphone; clipboard-read; clipboard-write; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }}
      />
      {!loaded ? <div role="status" aria-label="AFILLI sohbeti yükleniyor" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: c.background }}>
          <ActivityIndicator color={c.brown} />
        </div> : null}
    </div>
  );
}

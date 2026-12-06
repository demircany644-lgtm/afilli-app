import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { useCommunity } from '@/context/CommunityContext';
import { useAuth } from '@/context/AuthContext';
import { StateCard } from '@/components/profile/kit';
import { getWriterChatGuestSession, type WriterChatGuestSession } from '@/lib/writer-chat-guest';
import { setWriterChatGuestCredential } from '@/components/profile/hooks';
import { CommunityChatScreen } from './community-chat';

export default function WriterChat() {
  const auth = useAuth();
  const { ready, userId } = useCommunity();
  const [guest, setGuest] = useState<WriterChatGuestSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credentialReady, setCredentialReady] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!auth.isLoaded || !ready || userId || Platform.OS !== 'android') {
      setGuest(null);
      setError(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    getWriterChatGuestSession().then(session => {
      if (active) setGuest(session);
    }).catch(() => {
      if (active) setError('Misafir sohbet oturumu açılamadı. İnternetini kontrol edip yeniden dene.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [auth.isLoaded, ready, userId, attempt]);

  useEffect(() => {
    if (guest && !userId && Platform.OS === 'android') {
      setWriterChatGuestCredential({ userId: guest.userId, token: guest.token });
      setCredentialReady(true);
    } else {
      setWriterChatGuestCredential(null);
      setCredentialReady(true);
    }
    return () => setWriterChatGuestCredential(null);
  }, [guest, userId]);

  if (Platform.OS !== 'android') {
    return <View style={{ flex: 1 }}><StateCard icon="smartphone" title="Yazar Sohbeti Android için"
      text="Yazar Sohbeti Afilli’nin Android uygulamasından açılır." /></View>;
  }
  if (!auth.isLoaded || !ready || loading || (!userId && guest && !credentialReady)) {
    return <View testID="writer-chat-loading" style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator /></View>;
  }
  if (error && !userId) {
    return <View style={{ flex: 1 }}><StateCard icon="wifi-off" title="Yazar Sohbeti açılamadı" text={error}
      action={{ label: 'Tekrar dene', testID: 'writer-chat-retry', onPress: () => setAttempt(value => value + 1) }} /></View>;
  }
  if (!userId && !guest) {
    return <View testID="writer-chat-loading" style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator /></View>;
  }
  return <CommunityChatScreen writerOnly guestSession={guest} />;
}

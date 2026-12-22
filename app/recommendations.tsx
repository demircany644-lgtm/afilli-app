import React from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/hooks/useTheme';
import { F, webBottom } from '@/components/ui';
import { BookResultRow } from '@/components/discovery/parts';
import { Skeleton, StateCard } from '@/components/profile/kit';
import { useApprovedRecommendations } from '@/hooks/useApprovedRecommendations';

export default function Recommendations() {
  const { magazine: P } = useTheme();
  const insets = useSafeAreaInsets();
  const feed = useApprovedRecommendations();
  return <View style={{ flex: 1, backgroundColor: P.background }} testID="approved-recommendations-page">
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18,
      paddingTop: (Platform.OS === 'web' ? 67 : insets.top) + 8, paddingBottom: 14 }}>
      <Pressable testID="recommendations-back" accessibilityRole="button" accessibilityLabel="Geri"
        hitSlop={12} onPress={() => router.canGoBack() ? router.back() : router.replace('/')}>
        <Feather name="chevron-left" size={25} color={P.text} />
      </Pressable>
      <Text accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: 23, color: P.text }}>Afilli Önerileri</Text>
    </View>
    <ScrollView contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, webBottom) + 24,
      width: '100%', maxWidth: 640, alignSelf: 'center' }}>
      {feed.isLoading ? <View style={{ paddingHorizontal: 18, gap: 12 }} accessibilityLabel="Öneriler yükleniyor">
        {[0, 1, 2].map(i => <Skeleton key={i} w="100%" h={100} r={16} />)}
      </View> : feed.isError ? <StateCard testID="recommendations-error" icon="wifi-off" title="Öneriler doğrulanamadı"
        text="Güncel yönetici onayları alınamadı. Eski öneriler gösterilmiyor."
        action={{ label: 'Tekrar dene', testID: 'recommendations-retry', onPress: () => void feed.refetch() }} />
        : feed.items.length ? feed.items.map(book => <BookResultRow key={book.id} card={book} testID={'recommended-result-' + book.id} />)
          : <StateCard testID="recommendations-empty" icon="book" title="Henüz onaylı öneri yok"
            text="Yöneticinin onayladığı kitaplar burada listelenecek." />}
    </ScrollView>
  </View>;
}

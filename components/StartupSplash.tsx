import { Image, StyleSheet, View } from 'react-native';
import { HOME_LUXURY } from '@/lib/homeLuxuryPalette';

/** Local asset: opening text is available even before custom fonts finish loading. */
export function StartupSplash() {
  return (
    <View testID="startup-splash" style={styles.screen} accessible accessibilityLabel="Afilli Kitabevi">
      <Image source={require('../assets/images/splash-wordmark.png')} style={styles.wordmark} resizeMode="contain" />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: HOME_LUXURY.background },
  wordmark: { width: 260, height: 260, maxWidth: '85%' },
});

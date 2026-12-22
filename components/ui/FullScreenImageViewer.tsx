import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type ActiveImage = { uri: string; alt: string; key?: string };
type ViewerContextValue = {
  openImage: (uri: string, alt: string, key?: string) => void;
  closeImage: (key?: string) => void;
};

const ViewerContext = createContext<ViewerContextValue>({
  openImage: () => undefined,
  closeImage: () => undefined,
});

export function useImageViewer() {
  return useContext(ViewerContext);
}

export function ImageViewerProvider({ children }: { children: React.ReactNode }) {
  const [image, setImage] = useState<ActiveImage | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const insets = useSafeAreaInsets();

  const openImage = useCallback((uri: string, alt: string, key?: string) => {
    if (!uri) return;
    setLoading(true);
    setFailed(false);
    setImage({ uri, alt, key });
  }, []);
  const closeImage = useCallback((key?: string) => {
    setImage((current) => !key || current?.key === key ? null : current);
  }, []);

  useEffect(() => {
    if (!image || Platform.OS !== 'web') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeImage(image.key);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [image, closeImage]);

  return (
    <ViewerContext.Provider value={{ openImage, closeImage }}>
      {children}
      <Modal
        visible={!!image}
        transparent={false}
        animationType="fade"
        presentationStyle="fullScreen"
        onRequestClose={() => closeImage(image?.key)}
        statusBarTranslucent
      >
        {image ? (
          <View
            testID="fullscreen-image-viewer"
            accessibilityViewIsModal
            style={[
              styles.screen,
              {
                backgroundColor: '#000',
                paddingTop: Platform.OS === 'web' ? 12 : insets.top,
                paddingBottom: Platform.OS === 'web' ? 12 : insets.bottom,
              },
            ]}
          >
            <Pressable
              testID="fullscreen-image-close"
              accessibilityRole="button"
              accessibilityLabel="Görseli kapat"
              hitSlop={8}
              onPress={() => closeImage(image.key)}
              style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.72 : 1 }]}
            >
              <Feather name="x" size={23} color="#fff" />
            </Pressable>
            {failed ? (
              <Text accessibilityRole="alert" style={styles.error}>Görsel açılamadı.</Text>
            ) : (
              <>
                <Image
                  source={{ uri: image.uri }}
                  contentFit="contain"
                  cachePolicy="none"
                  accessibilityLabel={image.alt}
                  onLoad={() => setLoading(false)}
                  onError={() => { setLoading(false); setFailed(true); }}
                  style={styles.image}
                />
                {loading ? <ActivityIndicator accessibilityLabel="Görsel yükleniyor" color="#fff" style={styles.loading} /> : null}
              </>
            )}
          </View>
        ) : null}
      </Modal>
    </ViewerContext.Provider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center' },
  closeButton: {
    position: 'absolute',
    top: Platform.OS === 'web' ? 10 : 8,
    left: 12,
    zIndex: 2,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.4)',
  },
  image: { flex: 1, width: '100%', maxWidth: 1400 },
  loading: { position: 'absolute' },
  error: { color: '#fff', fontSize: 15, textAlign: 'center', padding: 24 },
});

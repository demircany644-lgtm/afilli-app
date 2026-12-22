import React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { TopBar } from '@/components/bulletins/TopBar';
import { VisualStoryComments } from '@/components/visual-story/VisualStoryComments';
import { useColors } from '@/hooks/useColors';

export default function VisualStoryCommentsRoute() {
  const colors = useColors();
  const { sceneId } = useLocalSearchParams<{ sceneId: string }>();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <TopBar title="Yorumlar" backTo="/" />
      {sceneId ? <VisualStoryComments sceneId={sceneId} /> : null}
    </View>
  );
}

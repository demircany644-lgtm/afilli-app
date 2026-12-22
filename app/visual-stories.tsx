import React from 'react';
import { View } from 'react-native';
import { TopBar } from '@/components/bulletins/TopBar';
import { VisualStoryDiscovery } from '@/components/visual-story/VisualStoryDiscovery';
import { useColors } from '@/hooks/useColors';

export default function VisualStoriesRoute() {
  const colors = useColors();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <TopBar title="Görsel Hikâyeler" backTo="/" />
      <VisualStoryDiscovery />
    </View>
  );
}

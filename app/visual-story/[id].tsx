import React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { TopBar } from '@/components/bulletins/TopBar';
import { VisualStoryReader } from '@/components/visual-story/VisualStoryReader';
import { useColors } from '@/hooks/useColors';

export default function VisualStoryReaderRoute() {
  const colors = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <TopBar title="Görsel Hikâye" backTo="/visual-stories" />
      {id ? <VisualStoryReader id={id} /> : null}
    </View>
  );
}

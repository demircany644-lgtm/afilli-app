import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { VisualStoryEditor } from '@/components/visual-story/VisualStoryEditor';

export default function VisualStoryEditorRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return id ? <VisualStoryEditor id={id} /> : null;
}

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { VideoDetailScreen } from '@/components/video/VideoScreens';

export default function VideoRoute() {
  const { id: raw, openComments, openShare } = useLocalSearchParams<{ id: string; openComments?: string; openShare?: string }>();
  const id = typeof raw === 'string' ? raw : '';
  return <VideoDetailScreen key={id} id={id} startComments={openComments === '1'} startShare={openShare === '1'} />;
}

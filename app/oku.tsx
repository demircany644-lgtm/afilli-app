import React from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';

export default function ParagraphDeepLink() {
  const { book, chapter, paragraph, request } = useLocalSearchParams<{
    book?: string;
    chapter?: string;
    paragraph?: string;
    request?: string;
  }>();
  const bookId = String(book ?? '');
  const chapterId = String(chapter ?? '');
  const paragraphIndex = String(paragraph ?? '');
  if (!bookId || !chapterId || !/^\d+$/.test(paragraphIndex)) return <Redirect href="/bultenler" />;
  return (
    <Redirect
      href={{
        pathname: '/authored-book/[id]',
        params: {
          id: bookId,
          paragraphChapter: chapterId,
          paragraphIndex,
          paragraphRequest: String(request ?? `${bookId}:${chapterId}:${paragraphIndex}`),
        },
      } as never}
    />
  );
}

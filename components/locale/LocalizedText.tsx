import React, { useEffect, useState } from 'react';
import { Text as NativeText } from 'react-native';
import type { TextProps } from 'react-native';
import { useLocalization } from '@/context/LocalizationContext';

function flattenText(children: React.ReactNode): string | null {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children) && children.every(child => typeof child === 'string' || typeof child === 'number')) {
    return children.map(String).join('');
  }
  return null;
}

export function LocalizedText({ children, onLongPress, accessibilityHint, ...props }: TextProps) {
  const { language, consent, translateText } = useLocalization();
  const source = flattenText(children);
  const [translation, setTranslation] = useState<{ source: string; language: string; text: string } | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);

  useEffect(() => {
    setShowOriginal(false);
    if (!source || !consent) {
      setTranslation(null);
      return;
    }
    let active = true;
    setTranslation({ source, language, text: source });
    void translateText(source).then(text => {
      if (active) setTranslation({ source, language, text });
    });
    return () => { active = false; };
  }, [consent, language, source, translateText]);

  const translated = !!source && !!translation && translation.source === source
    && translation.language === language && translation.text !== source;
  const renderedText = source && translation?.source === source && translation.language === language
    ? (showOriginal ? source : translation.text)
    : children;
  return (
    <NativeText
      {...props}
      accessibilityHint={translated ? accessibilityHint ?? 'Çevrilmiş metin. Kaynak metni görmek için basılı tut.' : accessibilityHint}
      onLongPress={onLongPress ?? (translated ? () => setShowOriginal(value => !value) : undefined)}
    >
      {renderedText}
    </NativeText>
  );
}

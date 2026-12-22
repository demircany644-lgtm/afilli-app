import React, { forwardRef, useEffect, useState } from 'react';
import { TextInput as NativeTextInput } from 'react-native';
import type { TextInputProps } from 'react-native';
import { useLocalization } from '@/context/LocalizationContext';

export type LocalizedTextInputRef = React.ElementRef<typeof NativeTextInput>;

export const LocalizedTextInput = forwardRef<React.ElementRef<typeof NativeTextInput>, TextInputProps>(function LocalizedTextInput(
  { placeholder, ...props }, ref,
) {
  const { language, consent, translateText } = useLocalization();
  const [displayPlaceholder, setDisplayPlaceholder] = useState<string | undefined>(placeholder);
  useEffect(() => {
    let active = true;
    if (!placeholder || !consent) {
      setDisplayPlaceholder(placeholder);
      return () => { active = false; };
    }
    setDisplayPlaceholder(placeholder);
    void translateText(placeholder).then(text => {
      if (active) setDisplayPlaceholder(text);
    });
    return () => { active = false; };
  }, [consent, language, placeholder, translateText]);
  return <NativeTextInput {...props} ref={ref} placeholder={displayPlaceholder} />;
});

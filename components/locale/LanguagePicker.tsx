import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';
import { Sheet } from '@/components/bulletins/common';
import { SUPPORTED_LANGUAGES, localeLanguageName, type SupportedLanguage } from '@workspace/reader-core';

export function LanguagePicker({
  value, displayLanguage, onChange, testID = 'language-picker', disabled = false,
}: {
  value: string;
  displayLanguage: string;
  onChange: (languageCode: SupportedLanguage) => void;
  testID?: string;
  disabled?: boolean;
}) {
  const { magazine: P } = useTheme();
  const [open, setOpen] = useState(false);
  const selectedName = localeLanguageName(value, displayLanguage);
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`Görüntüleme dili: ${selectedName}`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          minHeight: 52, borderWidth: 1, borderColor: P.border, borderRadius: 14,
          backgroundColor: P.card, paddingHorizontal: 14, flexDirection: 'row',
          alignItems: 'center', justifyContent: 'space-between', opacity: disabled ? 0.55 : pressed ? 0.8 : 1,
        })}
      >
        <View>
          <Text style={{ color: P.muted, fontFamily: F.med, fontSize: 11 }}>Görüntüleme dili</Text>
          <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 15, marginTop: 2 }}>{selectedName}</Text>
        </View>
        <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 13 }}>{value.toUpperCase()}</Text>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title="Görüntüleme dilini seç" testID={`${testID}-sheet`}>
        {SUPPORTED_LANGUAGES.map(language => {
          const name = localeLanguageName(language, displayLanguage);
          return (
            <Pressable
              key={language}
              testID={`${testID}-option-${language}`}
              accessibilityRole="radio"
              accessibilityState={{ selected: value === language, checked: value === language }}
              accessibilityLabel={name}
              onPress={() => { onChange(language); setOpen(false); }}
              style={({ pressed }) => ({
                minHeight: 46, paddingHorizontal: 10, flexDirection: 'row',
                alignItems: 'center', justifyContent: 'space-between',
                borderBottomWidth: 1, borderBottomColor: P.border, opacity: pressed ? 0.65 : 1,
              })}
            >
              <Text style={{ color: P.text, fontFamily: F.med, fontSize: 14 }}>{name}</Text>
              <Text style={{ color: value === language ? P.gold : P.muted, fontFamily: F.semi, fontSize: 12 }}>
                {value === language ? 'Seçili' : language.toUpperCase()}
              </Text>
            </Pressable>
          );
        })}
      </Sheet>
    </>
  );
}

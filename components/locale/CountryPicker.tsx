import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';
import { Sheet } from '@/components/bulletins/common';
import { SUPPORTED_COUNTRIES, localeRegionName } from '@workspace/reader-core';

export function CountryPicker({
  value, language, onChange, testID = 'country-picker', disabled = false,
}: {
  value: string;
  language: string;
  onChange: (countryCode: string) => void;
  testID?: string;
  disabled?: boolean;
}) {
  const { magazine: P } = useTheme();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const countries = useMemo(() => SUPPORTED_COUNTRIES
    .map(code => ({ code, label: localeRegionName(code, language) }))
    .sort((a, b) => a.label.localeCompare(b.label, language))
    .filter(country => `${country.label} ${country.code}`.toLocaleLowerCase(language)
      .includes(search.trim().toLocaleLowerCase(language))), [language, search]);

  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={value ? `Ülke: ${localeRegionName(value, language)}` : 'Ülke seç'}
        disabled={disabled}
        onPress={() => { setSearch(''); setOpen(true); }}
        style={({ pressed }) => ({
          minHeight: 52, borderWidth: 1, borderColor: P.border, borderRadius: 14,
          backgroundColor: P.card, paddingHorizontal: 14, flexDirection: 'row',
          alignItems: 'center', justifyContent: 'space-between', opacity: disabled ? 0.55 : pressed ? 0.8 : 1,
        })}
      >
        <View>
          <Text style={{ color: P.muted, fontFamily: F.med, fontSize: 11 }}>Ülke</Text>
          <Text style={{ color: P.text, fontFamily: F.semi, fontSize: 15, marginTop: 2 }}>
            {value ? localeRegionName(value, language) : 'Ülke seç'}
          </Text>
        </View>
        <Text style={{ color: P.gold, fontFamily: F.semi, fontSize: 13 }}>{value || 'Seç'}</Text>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title="Ülkeni seç" testID={`${testID}-sheet`}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Ülke ara"
          placeholderTextColor={P.muted}
          autoCorrect={false}
          accessibilityLabel="Ülke ara"
          testID={`${testID}-search`}
          style={{
            minHeight: 46, borderWidth: 1, borderColor: P.border, borderRadius: 12,
            backgroundColor: P.input, color: P.text, paddingHorizontal: 12,
            fontFamily: F.body, fontSize: 15, marginBottom: 8,
          }}
        />
        {countries.map(country => (
          <Pressable
            key={country.code}
            testID={`${testID}-option-${country.code}`}
            accessibilityRole="radio"
            accessibilityState={{ selected: value === country.code, checked: value === country.code }}
            accessibilityLabel={country.label}
            onPress={() => { onChange(country.code); setOpen(false); }}
            style={({ pressed }) => ({
              minHeight: 46, paddingHorizontal: 10, flexDirection: 'row',
              alignItems: 'center', justifyContent: 'space-between',
              borderBottomWidth: 1, borderBottomColor: P.border, opacity: pressed ? 0.65 : 1,
            })}
          >
            <Text style={{ color: P.text, fontFamily: F.med, fontSize: 14 }}>{country.label}</Text>
            <Text style={{ color: value === country.code ? P.gold : P.muted, fontFamily: F.semi, fontSize: 12 }}>
              {value === country.code ? 'Seçili' : country.code}
            </Text>
          </Pressable>
        ))}
        {!countries.length ? <Text style={{ color: P.muted, fontFamily: F.body, padding: 14 }}>Ülke bulunamadı.</Text> : null}
      </Sheet>
    </>
  );
}

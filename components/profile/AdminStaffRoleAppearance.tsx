import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminCommunityChatStaffRolesQueryKey,
  useGetAdminCommunityChatStaffRoles,
  useUpdateAdminCommunityChatStaffRoles,
  type StaffRoleAppearance,
} from '@workspace/api-client-react';
import { useTheme } from '@/hooks/useTheme';
import { autoCorrectStaffBadgeTextColor, readableForeground } from '@/lib/community-chat-contrast';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { apiError } from '@/components/bulletins/common';
import { FoilButton, Notice, SectionLabel, StateCard, useKitStyles } from '@/components/profile/kit';

const ROLE_ORDER = ['superadmin', 'management', 'admin', 'operator', 'master', 'vip'];
const HEX = /^#[0-9A-F]{6}$/i;

function normalizeRoleBadgeColors(items: StaffRoleAppearance[]) {
  return items.map((item) => ({
    ...item,
    badgeTextColor: autoCorrectStaffBadgeTextColor(item.badgeTextColor, item.color),
  }));
}

function contrastRatio(textColor: string, backgroundColor: string) {
  if (!HEX.test(textColor) || !HEX.test(backgroundColor)) return 0;
  const luminance = (value: string) => {
    const channels = value.slice(1).match(/.{2}/g)!.map((part) => {
      const channel = Number.parseInt(part, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const first = luminance(textColor), second = luminance(backgroundColor);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function labelColorInput(label: string) {
  return {
    accessibilityLabel: label,
    autoCapitalize: 'characters' as const,
    autoCorrect: false,
    maxLength: 7,
    placeholder: '#A1B2C3',
  };
}

export function AdminStaffRoleAppearance({ userId }: { userId: string }) {
  const { magazine: P } = useTheme();
  const k = useKitStyles();
  const qc = useQueryClient();
  const queryKey = scoped(getGetAdminCommunityChatStaffRolesQueryKey(), userId);
  const settings = useGetAdminCommunityChatStaffRoles({
    request: actorRequest(userId),
    query: { queryKey, enabled: !!userId, retry: false },
  });
  const saveMutation = useUpdateAdminCommunityChatStaffRoles({ request: actorRequest(userId) });
  const [draft, setDraft] = useState<StaffRoleAppearance[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!settings.data?.items) return;
    const normalized = normalizeRoleBadgeColors(settings.data.items);
    const corrected = normalized.some((item, index) => item.badgeTextColor !== settings.data?.items[index]?.badgeTextColor);
    setDraft(normalized);
    if (corrected) setNotice('Kontrastı düşük rozet yazıları otomatik olarak siyah veya beyaz seçildi. Kaydetmeden önce tüm kademeler doğrulanır.');
  }, [settings.data?.items]);

  const orderedDraft = useMemo(
    () => [...draft].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)),
    [draft],
  );
  const hasInvalidColor = orderedDraft.some((item) => !HEX.test(item.color) || !HEX.test(item.badgeTextColor));
  const hasLowContrast = orderedDraft.some((item) => contrastRatio(item.badgeTextColor, item.color) < 4.5);
  const changed = JSON.stringify(orderedDraft.map(({ role, color, badgeTextColor }) => ({ role, color, badgeTextColor })))
    !== JSON.stringify((settings.data?.items ?? []).map(({ role, color, badgeTextColor }) => ({ role, color, badgeTextColor })));
  const hasCompleteRoleSet = orderedDraft.length === ROLE_ORDER.length
    && ROLE_ORDER.every((role) => orderedDraft.some((item) => item.role === role));

  const update = (role: StaffRoleAppearance['role'], key: 'color' | 'badgeTextColor', value: string) => {
    setDraft((items) => items.map((item) => {
      if (item.role !== role) return item;
      const updated = { ...item, [key]: value.toUpperCase() };
      return { ...updated, badgeTextColor: autoCorrectStaffBadgeTextColor(updated.badgeTextColor, updated.color) };
    }));
    setError('');
    setNotice('');
  };

  const save = async () => {
    setError('');
    setNotice('');
    if (!hasCompleteRoleSet || hasLowContrast || hasInvalidColor) {
      setError('Altı kademenin tamamı için en az 4,5:1 rozet kontrastı doğrulanmalı.');
      return;
    }
    try {
      const saved = await saveMutation.mutateAsync({
        data: { items: orderedDraft.map(({ role, color, badgeTextColor }) => ({ role, color, badgeTextColor })) },
      });
      setDraft(saved.items);
      qc.setQueryData(queryKey, saved);
      await qc.invalidateQueries({ queryKey: getGetAdminCommunityChatStaffRolesQueryKey() });
      setNotice('Kademe renkleri kaydedildi.');
    } catch (reason) {
      setError(apiError(reason, 'Kademe renkleri kaydedilemedi.'));
    }
  };

  if (settings.isLoading && !settings.data) return <StateCard icon="loader" title="Kademe renkleri yükleniyor" text="Sunucu ayarları alınıyor." testID="admin-staff-role-colors-loading" />;
  if (settings.isError && !settings.data) return <StateCard icon="wifi-off" title="Renkler yüklenemedi" text={apiError(settings.error, 'Bağlantıyı kontrol et.')} action={{ label: 'Tekrar dene', testID: 'admin-staff-role-colors-retry', onPress: () => { void settings.refetch(); } }} />;

  return <View style={{ gap: 12, paddingHorizontal: 18 }} testID="admin-staff-role-appearance">
    <SectionLabel>Yönetici kademelerinin renkleri</SectionLabel>
    <Text style={{ color: P.muted, fontSize: 12, lineHeight: 18 }}>
      Kullanıcı adının rengi sunucudan gelir. Kademe adları ve rol ayrıntıları yalnızca yöneticilere görünür.
    </Text>
    {orderedDraft.map((item) => {
      const contrast = contrastRatio(item.badgeTextColor, item.color);
      return <View key={item.role} style={[k.card, { gap: 10 }]} testID={`staff-role-color-${item.role}`}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text style={[k.label, { flex: 1 }]}>{item.label}</Text>
          <View style={{ borderRadius: 12, backgroundColor: item.color, paddingHorizontal: 10, paddingVertical: 5 }}>
            <Text style={{ color: item.badgeTextColor, fontSize: 11, fontWeight: '700' }}>{item.label}</Text>
          </View>
        </View>
        <Text style={k.label}>Kullanıcı adı rengi · #RRGGBB</Text>
        <TextInput {...labelColorInput(`${item.label} kullanıcı adı rengi`)} value={item.color}
          placeholderTextColor={P.muted} onChangeText={(value) => update(item.role, 'color', value)} style={k.input} />
        <Text style={k.label}>Yönetici rozeti yazısı · {contrast.toFixed(1)}:1</Text>
        <TextInput {...labelColorInput(`${item.label} rozet yazısı rengi`)} value={item.badgeTextColor}
          placeholderTextColor={P.muted} onChangeText={(value) => update(item.role, 'badgeTextColor', value)} style={k.input} />
        <View style={{ gap: 8 }} accessibilityLabel={`${item.label} sohbet ve profil renk önizlemesi`}>
          <Text style={[k.label, { color: P.muted }]}>Sohbet ve profil önizlemesi · etkin tema</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <View testID={`staff-role-chat-preview-${item.role}`} style={{ flexGrow: 1, flexBasis: 150, gap: 5, borderRadius: 12, borderWidth: 1, borderColor: P.border, backgroundColor: P.card, padding: 10 }}>
              <Text style={{ color: P.muted, fontSize: 10, fontWeight: '700' }}>Sohbet</Text>
              <View style={{ borderRadius: 10, backgroundColor: P.card, paddingHorizontal: 10, paddingVertical: 8 }}>
                <Text style={{ color: P.text, fontSize: 12 }}>
                  <Text style={{ color: readableForeground(item.color, P.card, P.text), fontWeight: '700' }}>Afilli Okuru</Text>
                  <Text style={{ color: item.badgeTextColor, backgroundColor: item.color, fontSize: 9, fontWeight: '700' }}>{` ${item.label} `}</Text>
                </Text>
                <Text style={{ color: P.text, fontSize: 11, marginTop: 3 }}>Bugün yeni bir bölüm yayımlandı.</Text>
              </View>
            </View>
            <View testID={`staff-role-profile-preview-${item.role}`} style={{ flexGrow: 1, flexBasis: 150, gap: 5, borderRadius: 12, borderWidth: 1, borderColor: P.border, backgroundColor: P.card, padding: 10 }}>
              <Text style={{ color: P.muted, fontSize: 10, fontWeight: '700' }}>Profil</Text>
              <View style={{ alignItems: 'center', gap: 5, borderRadius: 10, backgroundColor: P.card, padding: 10 }}>
                <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: P.input, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: P.text, fontSize: 10, fontWeight: '700' }}>A</Text>
                </View>
                <Text style={{ color: readableForeground(item.color, P.card, P.text), fontSize: 12, fontWeight: '700', textAlign: 'center' }}>Afilli Okuru</Text>
                <Text style={{ color: item.badgeTextColor, backgroundColor: item.color, fontSize: 9, fontWeight: '700' }}>{` ${item.label} `}</Text>
              </View>
            </View>
          </View>
        </View>
      </View>;
    })}
    {hasInvalidColor ? <Notice tone="error" text="Her renk #RRGGBB biçiminde olmalı." testID="admin-staff-role-colors-invalid" /> : null}
    {!hasInvalidColor && hasLowContrast ? <Notice tone="error" text="Rozet yazısı ile kademe rengi arasında en az 4,5:1 kontrast olmalı." testID="admin-staff-role-colors-contrast" /> : null}
    {error ? <Notice tone="error" text={error} testID="admin-staff-role-colors-error" /> : null}
    {notice ? <Notice tone="info" text={notice} testID="admin-staff-role-colors-saved" /> : null}
    <FoilButton label="Renkleri kaydet" icon="check" testID="button-save-staff-role-colors" busy={saveMutation.isPending}
      disabled={!changed || !hasCompleteRoleSet || hasInvalidColor || hasLowContrast} onPress={() => void save()} style={{ flex: 0, minHeight: 48 }} />
  </View>;
}

import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useCommunity } from '@/context/CommunityContext';
import { F, tap } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { MarbleBackground, Notice, SectionLabel, TopBar, useKitStyles, FoilButton } from '@/components/profile/kit';
import { actorRequest, scoped, goBack, useFocusedForeground, withIdentity } from '@/components/profile/hooks';
import { StyledNickname } from '@/components/profile/StyledNickname';
import {
  useGetPremiumConfig, getGetPremiumConfigQueryKey, useGetMyPremium, getGetMyPremiumQueryKey,
  useGetMyProfile, getGetMyProfileQueryKey,
  useGetMyWriterPopularityHistory, getGetMyWriterPopularityHistoryQueryKey,
  useGetWalletMe, getGetWalletMeQueryKey, useGetWalletCatalog, getGetWalletCatalogQueryKey,
  useCreatePremiumApplication, useVerifyPremiumPurchase, useRestorePremiumPurchase, useUpdatePremiumPreferences,
  useGetPremiumFeatures, getGetPremiumFeaturesQueryKey, useGetMyPremiumFeatureRequests,
  getGetMyPremiumFeatureRequestsQueryKey, useCreatePremiumFeatureRequest, useUpdatePremiumFeatureEntitlement,
  type PremiumPreferencesInput, type PremiumFeatureId,
} from '@workspace/api-client-react';
import { useTheme } from '@/hooks/useTheme';
import { purchasesSdk, type StorePackage } from '@/lib/revenuecat';

const BADGES = [
  { key: 'successful', name: 'Afilli Başarılı Yazar', rule: 'En az 1 yayımlanmış kitap ve toplam 10.000 okuma.', icon: 'book-open' as const },
  { key: 'master', name: 'Afilli Usta Yazar', rule: 'En az 3 yayımlanmış kitap ve toplam 50.000 okuma.', icon: 'award' as const },
  { key: 'popular', name: 'Afilli Popüler Yazar', rule: 'Son 30 günde en çok okunan ilk 10 yazar arasında olmak.', icon: 'trending-up' as const },
];
const OPTIONS: { key: keyof PremiumPreferencesInput; featureId: PremiumFeatureId; title: string; choices: string[] }[] = [
  { key: 'profileFrame', featureId: 'profile_frame', title: 'Profil çerçevesi', choices: ['classic', 'gold', 'rose', 'midnight'] },
  { key: 'profileBackground', featureId: 'profile_background', title: 'Profil arka planı', choices: ['classic', 'linen', 'wine', 'starlight'] },
  { key: 'chatEffect', featureId: 'chat_effect', title: 'Sohbet efekti', choices: ['none', 'gold', 'rose', 'violet'] },
  { key: 'storeDesign', featureId: 'store_design', title: 'Mağaza görünümü', choices: ['classic', 'gold', 'wine', 'night'] },
  { key: 'usernameColor', featureId: 'username_color', title: 'Kullanıcı adı rengi', choices: ['default', 'gold', 'wine', 'rose', 'violet'] },
  { key: 'usernameEffect', featureId: 'username_effect', title: 'Kullanıcı adı efekti', choices: ['none', 'gold', 'rose', 'violet'] },
];
const LABELS: Record<string, string> = { classic: 'Klasik', default: 'Varsayılan', gold: 'Altın', rose: 'Gül', midnight: 'Gece', linen: 'Keten', wine: 'Bordo', starlight: 'Yıldızlı', none: 'Kapalı', violet: 'Menekşe', night: 'Gece' };
const packageKey = (item: { packageIdentifier: string; productIdentifier: string; platform: string }) =>
  `${item.platform}:${item.packageIdentifier}:${item.productIdentifier}`;
const snapshotDateLabel = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
};

function WriterBadgeProgress({ badgeKey, publishedBookCount, lifetimeReadCount, textColor, mutedColor, fillColor, trackColor, borderColor, panelColor }: {
  badgeKey: 'successful' | 'master';
  publishedBookCount: number;
  lifetimeReadCount: number;
  textColor: string;
  mutedColor: string;
  fillColor: string;
  trackColor: string;
  borderColor: string;
  panelColor: string;
}) {
  const bookGoal = badgeKey === 'successful' ? 1 : 3;
  const readGoal = badgeKey === 'successful' ? 10_000 : 50_000;
  const rows = [
    { label: 'Yayımlanmış kitap', value: publishedBookCount, goal: bookGoal },
    { label: 'Toplam geçerli okuma', value: lifetimeReadCount, goal: readGoal },
  ];
  return (
    <View testID={`writer-${badgeKey}-progress`} style={[s.badgeProgress, { backgroundColor: panelColor, borderColor }]}>
      {rows.map((row) => <View key={row.label} style={{ gap: 4 }}>
        <View style={s.badgeProgressRow}>
          <Text style={[s.meta, { color: mutedColor }]}>{row.label}</Text>
          <Text style={[s.meta, { color: textColor }]}>{row.value.toLocaleString('tr-TR')} / {row.goal.toLocaleString('tr-TR')}</Text>
        </View>
        <View style={[s.badgeProgressTrack, { backgroundColor: trackColor }]}>
          <View style={[s.badgeProgressFill, { width: `${Math.min(100, row.value / row.goal * 100)}%`, backgroundColor: fillColor }]} />
        </View>
      </View>)}
      <Text style={[s.meta, { color: mutedColor }]}>Taslak/gizli kitaplar ve kendi okumaların hesaba katılmaz.</Text>
    </View>
  );
}

function PremiumScreen() {
  const { magazine: P, social: S } = useTheme();
  const k = useKitStyles();
  const { ready, userId } = useCommunity();
  const focusedForeground = useFocusedForeground();
  const qc = useQueryClient();
  const config = useGetPremiumConfig({ query: {
    enabled: ready && !!userId,
    queryKey: scoped(getGetPremiumConfigQueryKey(), userId),
  }, request: actorRequest(userId) });
  const account = useGetMyPremium({ query: { enabled: ready && !!userId, queryKey: scoped(getGetMyPremiumQueryKey(), userId), staleTime: 0, refetchOnMount: 'always', refetchInterval: 20_000 }, request: actorRequest(userId) });
  const myProfile = useGetMyProfile({ query: {
    enabled: ready && !!userId,
    queryKey: scoped(getGetMyProfileQueryKey(), userId),
    staleTime: 0, refetchOnMount: 'always', refetchInterval: 30_000,
  }, request: actorRequest(userId) });
  const ownProfile = myProfile.data?.id === userId ? myProfile.data : undefined;
  const popularityHistory = useGetMyWriterPopularityHistory({ query: {
    enabled: ready && !!userId,
    queryKey: scoped(getGetMyWriterPopularityHistoryQueryKey(), userId),
    staleTime: 60 * 60_000, refetchOnMount: 'always',
  }, request: actorRequest(userId) });
  const features = useGetPremiumFeatures({ query: {
    enabled: ready && !!userId, queryKey: scoped(getGetPremiumFeaturesQueryKey(), userId), staleTime: 60_000,
  }, request: actorRequest(userId) });
  const featureAccount = useGetMyPremiumFeatureRequests({ query: {
    enabled: ready && !!userId, queryKey: scoped(getGetMyPremiumFeatureRequestsQueryKey(), userId),
    staleTime: 0, refetchOnMount: 'always', refetchInterval: 20_000,
  }, request: actorRequest(userId) });
  const wallet = useGetWalletMe({ offset: 0 }, { request: actorRequest(userId), query: {
    enabled: ready && !!userId, queryKey: scoped(getGetWalletMeQueryKey({ offset: 0 }), userId),
    staleTime: 0, refetchOnMount: false, refetchOnReconnect: true, retry: 1,
    refetchInterval: focusedForeground ? 30_000 : false,
  } });
  // Read-only ownership lookup preserves previously acquired appearance rights.
  // No balances, prices or transaction controls are rendered by this screen.
  useEffect(() => {
    if (focusedForeground && ready && userId) {
      void Promise.all([wallet.refetch(), account.refetch()]);
    }
  }, [focusedForeground, ready, userId, wallet.refetch, account.refetch]);
  const walletCatalog = useGetWalletCatalog({ request: actorRequest(userId), query: {
    enabled: ready && !!userId, queryKey: scoped(getGetWalletCatalogQueryKey(), userId), staleTime: 60_000,
  } });
  const create = useCreatePremiumApplication({ request: actorRequest(userId) });
  const createFeatureRequest = useCreatePremiumFeatureRequest({ request: actorRequest(userId) });
  const updateFeatureEntitlement = useUpdatePremiumFeatureEntitlement({ request: actorRequest(userId) });
  const verify = useVerifyPremiumPurchase({ request: actorRequest(userId) });
  const restore = useRestorePremiumPurchase({ request: actorRequest(userId) });
  const update = useUpdatePremiumPreferences({ request: actorRequest(userId) });
  const [selected, setSelected] = useState('');
  const [selectedFeatureIds, setSelectedFeatureIds] = useState<PremiumFeatureId[]>([]);
  const [previewValues, setPreviewValues] = useState<Partial<Record<PremiumFeatureId, string>>>({});
  const [products, setProducts] = useState<StorePackage[]>([]);
  const [sdkMessage, setSdkMessage] = useState('');
  const [busyPurchase, setBusyPurchase] = useState(false);
  const [busyRestore, setBusyRestore] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const currentApp = account.data?.application;
  const billingActive = config.data?.billingEnabled === true;
  const freeAccess = config.data?.billingEnabled === false;
  const premiumActive = !!account.data?.active;
  const activePaidPremium = premiumActive && ['paid', 'coin'].includes(account.data?.source ?? '');
  const entitlements = featureAccount.data?.entitlements ?? [];
  const entitlementById = new Map(entitlements.map((item) => [item.featureId, item]));
  const hasFeature = (id: PremiumFeatureId) => {
    if (freeAccess) return true;
    const owned = entitlementById.get(id);
    return owned ? owned.enabled && (owned.source === 'free' || premiumActive) : premiumActive;
  };
  const ownedItems = new Set(wallet.data?.ownedItems ?? []);
  const hasGrantedFeature = (id: PremiumFeatureId) => {
    const entitlement = entitlementById.get(id);
    return entitlement ? entitlement.enabled && (entitlement.source === 'free' || premiumActive) : premiumActive;
  };
  const walletOption = (featureId: PremiumFeatureId, value: string) =>
    walletCatalog.data?.items.find((item) => item.category === featureId && item.styleValue === value);
  const canUseOption = (featureId: PremiumFeatureId, value: string) => {
    const item = walletOption(featureId, value);
    return !!item && (item.price === 0 || ownedItems.has(item.id) || hasGrantedFeature(featureId));
  };
  const openFeatureRequest = featureAccount.data?.requests.find((request) => ['pending', 'payment_pending'].includes(request.status));
  const packages = config.data?.packages ?? [];
  const previewColor = (token: string) => token === 'gold' ? P.gold
    : token === 'wine' ? S.foilDeep
      : token === 'rose' ? S.igPink
        : token === 'violet' ? S.igPurple
          : token === 'linen' ? P.card
            : ['starlight', 'night', 'midnight'].includes(token) ? P.border
              : token === 'none' ? P.muted : P.input;
  const platform = Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : null;
  const publicKey = platform === 'ios' ? config.data?.iosPublicKey : platform === 'android' ? config.data?.androidPublicKey : null;

  useEffect(() => {
    if (!ready || !userId) return;
    if (!config.data?.billingEnabled) {
      setProducts([]);
      setSdkMessage('Ödemeler geçici olarak kapalı.');
      return;
    }
    if (!platform) { setSdkMessage('Satın alma yalnızca iOS ve Android uygulamalarında kullanılabilir.'); return; }
    if (!config.data?.configured || !publicKey) { setSdkMessage(config.data?.message || 'Satın alma kurulumu henüz tamamlanmamış.'); return; }
    let live = true;
    void (async () => {
      try {
        const sdk = await purchasesSdk(publicKey, userId);
        const offerings = await sdk.getOfferings();
        if (!live) return;
        setProducts(offerings.current?.availablePackages ?? []);
        setSdkMessage(offerings.current ? '' : 'Şu anda satın alınabilir bir plan bulunmuyor.');
      } catch {
        if (live) setSdkMessage('Mağaza bağlantısı kurulamadı. Uygulama içi satın alma bu cihazda kullanılamıyor.');
      }
    })();
    return () => { live = false; };
  }, [ready, userId, platform, config.data?.billingEnabled, config.data?.configured, config.data?.message, publicKey]);

  const packageRows = useMemo(() => packages.map((item) => {
    const match = products.find((p) => p.identifier === item.packageIdentifier && p.product.identifier === item.productIdentifier);
    return { item, match };
  }), [packages, products]);
  const selectedRow = packageRows.find((p) => packageKey(p.item) === selected);
  const canApply = billingActive && !!selectedRow && !!platform && selectedRow.item.platform === platform;
  const canRequestFeatures = selectedFeatureIds.length > 0 && !openFeatureRequest
    && billingActive
    && (activePaidPremium || canApply && (!currentApp || currentApp.status === 'rejected' || currentApp.status === 'expired'
      || currentApp.status === 'active' && account.data?.source === 'free'));
  const matchingPaidPackage = currentApp?.status === 'paid_approved'
    ? packageRows.find((p) => p.item.packageIdentifier === currentApp.packageIdentifier
      && p.item.productIdentifier === currentApp.productIdentifier && p.item.platform === platform)?.match
    : undefined;
  const preferences = account.data?.preferences;

  const apply = async () => {
    if (!canApply || !selectedRow || !platform) return;
    setError(''); setMessage('');
    try {
      const result = await create.mutateAsync({ data: {
        packageIdentifier: selectedRow.item.packageIdentifier,
        productIdentifier: selectedRow.item.productIdentifier,
        platform,
      } });
      await qc.invalidateQueries({ queryKey: scoped(getGetMyPremiumQueryKey(), userId) });
      setMessage(result.status === 'paid_approved' ? 'Başvurun onaylandı. Satın alma adımına geçebilirsin.' : 'Başvurun alındı. Yönetici değerlendirmesini bekliyor.');
    } catch (e) { setError(apiError(e, 'Başvuru gönderilemedi. Yeniden deneyebilirsin.')); }
  };

  const purchase = async () => {
    if (!currentApp || currentApp.status !== 'paid_approved' || !matchingPaidPackage || !publicKey || !userId) return;
    setBusyPurchase(true); setError(''); setMessage('');
    try {
      const sdk = await purchasesSdk(publicKey, userId);
      await sdk.purchasePackage(matchingPaidPackage);
      const result = await verify.mutateAsync({ id: currentApp.id });
      qc.setQueryData(scoped(getGetMyPremiumQueryKey(), userId), result);
      setMessage(result.active ? 'Premium hesabın etkinleştirildi.' : 'Satın alma alındı; sunucu doğrulaması henüz Premium erişimini etkinleştirmedi.');
    } catch (e) { setError(apiError(e, 'Satın alma tamamlanamadı. Daha sonra yeniden deneyebilirsin.')); }
    finally { setBusyPurchase(false); }
  };

  const restorePurchase = async () => {
    if (!publicKey || !userId) return;
    setBusyRestore(true); setError(''); setMessage('');
    try {
      const sdk = await purchasesSdk(publicKey, userId);
      await sdk.restorePurchases();
      const result = await restore.mutateAsync();
      qc.setQueryData(scoped(getGetMyPremiumQueryKey(), userId), result);
      setMessage(result.active ? 'Etkin Premium satın alımın geri yüklendi.' : 'Mağazada etkin bir Premium satın alımı bulunamadı.');
    } catch (e) { setError(apiError(e, 'Satın alımlar geri yüklenemedi. Daha sonra yeniden deneyebilirsin.')); }
    finally { setBusyRestore(false); }
  };

  const savePreference = async (key: keyof PremiumPreferencesInput, value: string) => {
    const option = OPTIONS.find((item) => item.key === key);
    if (!preferences || !option || !canUseOption(option.featureId, value)) return;
    const next = { ...preferences, [key]: value } as PremiumPreferencesInput;
    setError(''); setMessage('');
    try {
      const saved = await update.mutateAsync({ data: next });
      qc.setQueryData(scoped(getGetMyPremiumQueryKey(), userId), (old: typeof account.data | undefined) => old ? { ...old, preferences: saved } : old);
    } catch (e) { setError(apiError(e, 'Görünüm tercihi kaydedilemedi.')); }
  };

  const submitFeatureRequest = async () => {
    if (!canRequestFeatures || selectedFeatureIds.length === 0) return;
    setError(''); setMessage('');
    try {
      await createFeatureRequest.mutateAsync({ data: {
        featureIds: selectedFeatureIds,
        ...(activePaidPremium || !selectedRow || !platform ? {} : {
          packageIdentifier: selectedRow.item.packageIdentifier,
          productIdentifier: selectedRow.item.productIdentifier,
          platform,
        }),
      } });
      setSelectedFeatureIds([]);
      await qc.invalidateQueries({ queryKey: scoped(getGetMyPremiumFeatureRequestsQueryKey(), userId) });
      setMessage('Özellik talebin yönetici incelemesine gönderildi.');
    } catch (e) { setError(apiError(e, 'Özellik talebi gönderilemedi. Yeniden deneyebilirsin.')); }
  };

  const toggleEntitlement = async (featureId: PremiumFeatureId, enabled: boolean) => {
    setError(''); setMessage('');
    try {
      await updateFeatureEntitlement.mutateAsync({ featureId, data: { enabled } });
      await qc.invalidateQueries({ queryKey: scoped(getGetMyPremiumFeatureRequestsQueryKey(), userId) });
      await qc.invalidateQueries({ queryKey: scoped(getGetMyPremiumQueryKey(), userId) });
      setMessage(enabled ? 'Özellik etkinleştirildi.' : 'Özellik kapatıldı. Sahipliğin hesabında korunuyor.');
    } catch (e) { setError(apiError(e, 'Özellik durumu kaydedilemedi.')); }
  };

  const statusTitle = freeAccess ? 'Ücretsiz erişim etkin' : premiumActive ? 'Premium hesabın etkin' : currentApp?.status === 'pending' ? 'Başvurun inceleniyor' : currentApp?.status === 'paid_approved' ? 'Satın alma adımı hazır' : currentApp?.status === 'rejected' ? 'Başvuru sonuçlandı' : currentApp?.status === 'expired' ? 'Premium süren sona erdi' : 'Afilli Premium';

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <ScrollView contentContainerStyle={{ paddingBottom: 48 }}>
        <TopBar back title="Abonelikler" />
        <View style={s.hero}>
          <View style={s.heroMark}><Feather name="feather" size={22} color={P.onAccent} /></View>
          <Text style={[s.eyebrow, { color: P.gold }]}>OKUR VE YAZAR İÇİN</Text>
          <Text style={[s.title, { color: P.text }]}>Afilli’de sana ait bir iz.</Text>
          <Text style={[s.copy, { color: P.muted }]}>Profilini, mağazanı ve sohbetlerini kendi tonunla düzenle. Yazar başarıları ise okur ilgisiyle otomatik belirlenir.</Text>
        </View>
        {!ready || (userId && account.isLoading) ? <View style={s.loading}>{[0, 1, 2].map(i => <View key={i} style={[s.skeleton, { backgroundColor: P.input }]} />)}</View>
          : !userId ? <Notice text="Premium başvurusu ve hesap durumu için giriş yapman gerekiyor." />
          : account.isError ? <Notice tone="error" text={apiError(account.error, 'Premium hesabı yüklenemedi.')} action={{ label: 'Tekrar dene', onPress: () => void account.refetch() }} />
          : <View style={[s.statusCard, { backgroundColor: P.card, borderColor: P.gold }]}>
            <View style={s.statusHead}><Feather name={premiumActive ? 'check-circle' : 'clock'} size={20} color={P.gold} /><Text style={[s.statusTitle, { color: P.text }]}>{statusTitle}</Text></View>
            {currentApp ? <Text style={[s.meta, { color: P.muted }]}>{currentApp.planName} · {new Date(currentApp.createdAt).toLocaleDateString('tr-TR')}</Text> : <Text style={[s.meta, { color: P.muted }]}>Henüz Premium başvurusu yok.</Text>}
            {currentApp?.status === 'pending' ? <Text style={[s.note, { color: P.muted }]}>Başvurun değerlendiriliyor. Onaylandığında burada yeni bir durum göreceksin.</Text> : null}
            {currentApp?.status === 'paid_approved' ? <Text style={[s.note, { color: P.muted }]}>Ödeme adımı yönetici onayından sonra açıldı. Premium yalnızca sunucu doğrulamasıyla etkinleşir.</Text> : null}
            {currentApp?.status === 'rejected' ? <Text style={[s.note, { color: P.muted }]}>Başvurun onaylanmadı. Yeni başvuru için mevcut durumunu yöneticiyle görüşebilirsin.</Text> : null}
            {premiumActive && account.data?.expiresAt ? <>
              <Text style={[s.meta, { color: P.muted }]}>Bitiş: {new Date(account.data.expiresAt).toLocaleDateString('tr-TR')}</Text>
              <Text testID="premium-expiry-reminder-note" style={[s.note, { color: P.muted }]}>Süren dolmadan 3 gün önce Bildirimler bölümüne hatırlatma gönderilir.</Text>
            </> : null}
            {currentApp?.status === 'paid_approved' ? (
              matchingPaidPackage ? <FoilButton label={busyPurchase ? 'Satın alma doğrulanıyor…' : 'Satın al'} icon="credit-card" testID="premium-purchase" busy={busyPurchase} onPress={() => void purchase()} style={{ flex: 0, marginTop: 12 }} />
                : <Notice text={sdkMessage || 'Bu başvuruya ait eşleşen güncel mağaza teklifi bulunamadı; satın alma kullanılamıyor.'} />
            ) : null}
            {currentApp && ['paid_approved', 'active', 'expired'].includes(currentApp.status) && publicKey ? (
              <FoilButton label={busyRestore ? 'Satın alımlar aranıyor…' : 'Satın alımları geri yükle'} icon="rotate-ccw" testID="premium-restore" busy={busyRestore} onPress={() => void restorePurchase()} style={{ flex: 0, marginTop: 8 }} />
            ) : null}
          </View>}
        {error ? <Notice tone="error" text={error} /> : null}
        {message ? <Notice text={message} /> : null}
        {freeAccess ? <View style={{ paddingHorizontal: 20, marginBottom: 8 }}>
          <Notice text="Gerçek para, abonelik ve mağaza ödemeleri kapalı. Mevcut görünüm hakların hesabında korunur." />
        </View> : null}
        {billingActive ? <>
        <SectionLabel>Planlar</SectionLabel>
        {config.isLoading ? <View style={s.loading}>{[0, 1].map(i => <View key={i} style={[s.skeleton, { backgroundColor: P.input }]} />)}</View>
          : config.isError ? <Notice tone="error" text={apiError(config.error, 'Plan bilgileri yüklenemedi.')} action={{ label: 'Tekrar dene', onPress: () => void config.refetch() }} />
          : packages.length === 0 ? <Notice text={config.data?.message || 'Şu anda başvuruya açık bir plan bulunmuyor.'} />
          : <View style={s.planList}>{packageRows.map(({ item, match }) => {
            const key = packageKey(item);
            const selectedPlan = selected === key;
            const available = !!platform && item.platform === platform && !!match;
            const canChangePackage = !currentApp || ['rejected', 'expired'].includes(currentApp.status)
              || currentApp.status === 'active' && account.data?.source === 'free';
            return (
              <Pressable key={key} testID={'premium-plan-' + key} accessibilityRole="radio" accessibilityState={{ selected: selectedPlan, disabled: !available || !canChangePackage }} disabled={!available || !canChangePackage}
                onPress={() => { tap(); setSelected(key); }} style={[s.plan, { backgroundColor: P.card, borderColor: selectedPlan ? P.gold : P.border, opacity: available ? 1 : 0.62 }]}>
                <View style={[s.radio, { borderColor: selectedPlan ? P.gold : P.border }]}>{selectedPlan ? <View style={[s.radioDot, { backgroundColor: P.gold }]} /> : null}</View>
                <View style={{ flex: 1, gap: 4 }}><Text style={[s.planName, { color: P.text }]}>{item.productName}</Text><Text style={[s.meta, { color: P.muted }]}>{item.platform === 'ios' ? 'iOS' : 'Android'} · {match?.product.priceString ?? (platform !== item.platform ? 'Bu cihazla uyumlu değil' : 'Güncel mağaza teklifi bulunamadı')}</Text></View>
                {selectedPlan ? <Feather name="check" size={18} color={P.gold} /> : null}
              </Pressable>
            );
          })}</View>}
        {config.data?.configured && !platform ? <Notice text="Planlar ve başvurular görüntülenebilir; satın alma iOS veya Android uygulamasında yapılabilir." /> : null}
        {config.data && !config.data.configured ? <Notice text={config.data.message || 'Satın alma kurulumu tamamlanmamış.'} /> : null}
        </> : null}
        <SectionLabel>Abonelik özellikleri</SectionLabel>
        {billingActive ? <Notice text={activePaidPremium ? 'Etkin Premium üyeliğinle özellik talebin onaylandığında ek ödeme gerekmez.' : 'Bir veya daha fazla özelliği seç. Ücretli taleplerde yönetici onayından sonra mevcut RevenueCat planı kullanılır.'} /> : null}
        {features.isLoading ? <View style={s.loading}>{[0, 1, 2].map(i => <View key={i} style={[s.skeleton, { backgroundColor: P.input }]} />)}</View>
          : features.isError ? <Notice tone="error" text={apiError(features.error, 'Özellikler yüklenemedi.')} action={{ label: 'Tekrar dene', onPress: () => void features.refetch() }} />
          : <View style={s.featureList}>{(features.data?.items ?? []).map((feature) => {
            const selectedFeature = selectedFeatureIds.includes(feature.id);
            const entitlement = entitlementById.get(feature.id);
            const active = hasFeature(feature.id);
            const canToggle = !!entitlement && (entitlement.source === 'free' || premiumActive) || premiumActive;
            const previewOption = feature.options.find((option) => option.value === previewValues[feature.id]) ?? feature.options[0];
            const sampleColor = previewColor(previewOption?.previewToken ?? 'default');
            return (
              <View key={feature.id} testID={'premium-feature-' + feature.id} style={[s.featureCard, { backgroundColor: P.card, borderColor: selectedFeature ? P.gold : P.border }]}>
                <Pressable accessibilityRole={billingActive ? 'checkbox' : undefined} accessibilityState={{ checked: selectedFeature, disabled: !billingActive || !!entitlement || premiumActive }}
                  disabled={!billingActive || !!entitlement || premiumActive} testID={'premium-feature-select-' + feature.id}
                  onPress={() => setSelectedFeatureIds((current) => current.includes(feature.id)
                    ? current.filter((id) => id !== feature.id) : [...current, feature.id])}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={[s.featureMark, { borderColor: selectedFeature || active ? P.gold : P.border, backgroundColor: selectedFeature || active ? P.gold : P.card }]}>
                    <Feather name={selectedFeature || active ? 'check' : 'plus'} size={15} color={selectedFeature || active ? P.onAccent : P.muted} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.planName, { color: P.text }]}>{feature.title}</Text>
                    <Text style={[s.meta, { color: P.muted }]}>{feature.description}</Text>
                  </View>
                  {freeAccess ? <Text style={[s.featureStatus, { color: P.gold }]}>Ücretsiz</Text> : entitlement ? <Text style={[s.featureStatus, { color: active ? P.gold : P.muted }]}>
                    {active ? 'Etkin' : entitlement.source === 'paid' && !premiumActive ? 'Premium gerekli' : 'Kapalı'}
                  </Text> : null}
                </Pressable>
                <View style={[s.featureSample, { borderColor: P.border, backgroundColor: P.background }]}>
                  {feature.id === 'profile_frame' ? <>
                    <View style={[s.sampleAvatar, { borderColor: sampleColor }]}><Feather name="user" size={17} color={P.muted} /></View>
                    <Text style={[s.sampleCaption, { color: P.muted }]}>Profil fotoğrafı çerçevesi</Text>
                  </> : feature.id === 'profile_background' ? <>
                    <View style={[s.sampleBackground, { backgroundColor: sampleColor, borderColor: P.border }]}><Text style={[s.sampleCaption, { color: P.text }]}>Profil ön izlemesi</Text></View>
                  </> : feature.id === 'chat_effect' ? <>
                    <View style={[s.sampleBubble, { borderColor: sampleColor, backgroundColor: P.card }]}><Text style={[s.sampleCaption, { color: P.text }]}>Merhaba, Afilli!</Text></View>
                    <Text style={[s.sampleCaption, { color: P.muted }]}>Sohbet balonu efekti</Text>
                  </> : feature.id === 'store_design' ? <>
                    <View style={[s.sampleStore, { borderColor: sampleColor, backgroundColor: P.card }]}><Feather name="shopping-bag" size={15} color={sampleColor} /><Text style={[s.sampleCaption, { color: P.text }]}>Mağaza görünümü</Text></View>
                  </> : <>
                    <StyledNickname style={s.sampleName} color={feature.id === 'username_color' ? previewOption?.value : 'default'}
                      effect={feature.id === 'username_effect' ? previewOption?.value : 'none'}>Afilli</StyledNickname>
                    <Text style={[s.sampleCaption, { color: P.muted }]}>Örnek kullanıcı adı</Text>
                  </>}
                </View>
                <View style={s.previewRow}>
                  {feature.options.map((option) => {
                    const selectedPreview = previewOption?.value === option.value;
                    return <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ selected: selectedPreview }}
                      testID={`premium-preview-${feature.id}-${option.value}`}
                      onPress={() => setPreviewValues((current) => ({ ...current, [feature.id]: option.value }))}
                      style={[s.previewChoice, selectedPreview && { borderColor: P.gold, backgroundColor: P.input }]}>
                      <View style={[s.previewSwatch, { backgroundColor: previewColor(option.previewToken), borderColor: P.border }]} />
                      <Text style={[s.previewLabel, { color: selectedPreview ? P.text : P.muted }]}>{option.label}</Text>
                    </Pressable>;
                  })}
                </View>
                {canToggle && billingActive ? <Pressable testID={'premium-feature-toggle-' + feature.id} accessibilityRole="switch"
                  accessibilityState={{ checked: entitlement?.enabled ?? true, disabled: updateFeatureEntitlement.isPending }}
                  disabled={updateFeatureEntitlement.isPending}
                  onPress={() => void toggleEntitlement(feature.id, !(entitlement?.enabled ?? true))}
                  style={[s.featureToggle, { borderColor: (entitlement?.enabled ?? true) ? P.gold : P.border }]}>
                  <Feather name={(entitlement?.enabled ?? true) ? 'eye' : 'eye-off'} size={15} color={(entitlement?.enabled ?? true) ? P.gold : P.muted} />
                  <Text style={[s.featureToggleText, { color: (entitlement?.enabled ?? true) ? P.gold : P.muted }]}>{(entitlement?.enabled ?? true) ? 'Özelliği kapat' : 'Özelliği etkinleştir'}</Text>
                </Pressable> : null}
              </View>
            );
          })}</View>}
        {billingActive && selectedFeatureIds.length > 0 ? <View style={{ paddingHorizontal: 20, marginTop: 8 }}>
          <FoilButton label={createFeatureRequest.isPending ? 'Talep gönderiliyor…' : `Talep gönder · ${selectedFeatureIds.length} özellik`}
            icon="send" testID="premium-feature-request-submit" busy={createFeatureRequest.isPending}
            disabled={!canRequestFeatures} onPress={() => void submitFeatureRequest()} style={{ flex: 0 }} />
          {!canRequestFeatures && !openFeatureRequest ? <Text style={[s.note, { color: P.muted, marginTop: 7 }]}>Ücretli talep için mevcut mağaza planlarından birini seç.</Text> : null}
        </View> : null}
        {featureAccount.data?.requests.length ? <>
          <SectionLabel>Özellik taleplerim</SectionLabel>
          <View style={s.requestList}>
            {featureAccount.data.requests.slice(0, 8).map((request) => {
              const names = request.featureIds.map((id) => features.data?.items.find((item) => item.id === id)?.title ?? id);
              const status = request.status === 'pending' ? 'Beklemede'
                : request.status === 'payment_pending' ? 'Ödeme Bekleniyor'
                  : request.status === 'approved' ? 'Onaylandı' : 'Reddedildi';
              return <View key={request.id} testID={'premium-feature-request-' + request.id}
                style={[s.requestCard, { backgroundColor: P.card, borderColor: P.border }]}>
                <View style={s.statusHead}><Feather name={request.status === 'approved' ? 'check-circle' : request.status === 'rejected' ? 'x-circle' : 'clock'} size={17} color={P.gold} />
                  <Text style={[s.planName, { color: P.text, flex: 1 }]}>{status}</Text>
                  <Text style={[s.meta, { color: P.muted }]}>{new Date(request.createdAt).toLocaleDateString('tr-TR')}</Text>
                </View>
                <Text style={[s.meta, { color: P.muted }]}>{names.join(' · ')}{request.planName ? ` · ${request.planName}` : ''}</Text>
                {request.status === 'payment_pending' ? <Text style={[s.note, { color: P.gold }]}>Ödeme, yönetici onayından sonra mevcut Premium planıyla tamamlanır.</Text> : null}
              </View>;
            })}
          </View>
        </> : null}
        {billingActive && (!currentApp || ['rejected', 'expired'].includes(currentApp.status)) ? <View style={{ paddingHorizontal: 20, marginTop: 12 }}>
          <FoilButton label={create.isPending ? 'Başvuru gönderiliyor…' : 'Premium için başvur'} icon="arrow-right" testID="premium-apply" busy={create.isPending} disabled={!userId || !canApply} onPress={() => void apply()} style={{ flex: 0 }} />
        </View> : null}
        {wallet.isError ? <View style={{ paddingHorizontal: 20, marginTop: 8 }}>
          <Notice tone="error"
            text={wallet.data
              ? 'Görünüm hakların yenilenemedi. Son doğrulanmış bilgiler korunuyor.'
              : 'Görünüm hakların doğrulanamadı; seçenekleri sunucudan yükleyince güncelleyeceğiz.'}
            action={{ label: 'Tekrar dene', onPress: () => void wallet.refetch() }} />
        </View> : null}
        <SectionLabel>Görünüm tercihleri</SectionLabel>
        {preferences ? OPTIONS.map((option) => (
            <View key={option.key} style={[s.preference, { backgroundColor: P.card, borderColor: P.border }]}>
              <Text style={[s.planName, { color: P.text }]}>{option.title}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 7, paddingTop: 9 }}>
                {option.choices.filter((choice) => preferences[option.key] === choice || canUseOption(option.featureId, choice)).map((choice) => {
                  const selectedChoice = preferences[option.key] === choice;
                  return <Pressable key={choice} testID={`premium-pref-${option.key}-${choice}`} accessibilityRole="radio"
                    accessibilityState={{ selected: selectedChoice }} onPress={() => {
                      if (selectedChoice) return;
                      void savePreference(option.key, choice);
                    }}
                    style={[s.choice, { borderColor: selectedChoice ? P.gold : P.border, backgroundColor: selectedChoice ? P.input : P.card }]}>
                    <Text style={[s.choiceText, { color: selectedChoice ? P.text : P.muted }]}>
                      {LABELS[choice] ?? choice}
                    </Text>
                  </Pressable>;
                })}
              </ScrollView>
              {update.isPending ? <ActivityIndicator size="small" color={P.gold} style={{ alignSelf: 'flex-start', marginTop: 8 }} /> : null}
            </View>
          )) : <Notice text="Görünüm tercihleri yükleniyor…" />}
        {(walletCatalog.data?.items ?? []).some((item) => item.category === 'writer_badge' && ownedItems.has(item.id)) ? <SectionLabel>Yazar rozetlerin</SectionLabel> : null}
        {(walletCatalog.data?.items ?? []).filter((item) => item.category === 'writer_badge' && ownedItems.has(item.id)).map((item) => {
          const badgeIcon = item.id.endsWith('_popular') ? 'trending-up' : item.id.endsWith('_master') ? 'award' : 'edit-3';
          return <View key={item.id} testID={`premium-owned-badge-${item.id}`} style={[s.badge, { backgroundColor: P.card, borderColor: P.border }]}>
            <View style={[s.badgeIcon, { backgroundColor: P.input }]}><Feather name={badgeIcon} size={17} color={P.gold} /></View>
            <View style={{ flex: 1 }}>
              <Text style={[s.planName, { color: P.text }]}>{item.name}</Text>
              <Text style={[s.meta, { color: P.muted }]}>{item.description}</Text>
              <Text style={[s.featureStatus, { color: P.gold }]}>Hesabında</Text>
            </View>
          </View>;
        })}
        <SectionLabel>Yazar başarıları</SectionLabel>
        <Text style={[s.note, { color: P.muted, marginHorizontal: 20, marginTop: -5, marginBottom: 10 }]}>Bu rozetler sistem tarafından otomatik verilir. Başvuru veya manuel onay gerekmez.</Text>
        {BADGES.map((badge) => {
          const progressBadgeKey = badge.key === 'successful' || badge.key === 'master' ? badge.key : null;
          const publishedBookCount = ownProfile?.publishedBookCount;
          const lifetimeReadCount = ownProfile?.lifetimeReadCount;
          const hasProgress = !!progressBadgeKey && typeof publishedBookCount === 'number' && typeof lifetimeReadCount === 'number';
          const progressUnavailable = !!progressBadgeKey && !!userId && (myProfile.isError
            || !!ownProfile && (typeof publishedBookCount !== 'number' || typeof lifetimeReadCount !== 'number'));
          return <View key={badge.name} style={[s.badge, { backgroundColor: P.card, borderColor: P.border }]}>
            <View style={[s.badgeIcon, { backgroundColor: P.input }]}><Feather name={badge.icon} size={17} color={P.gold} /></View>
            <View style={{ flex: 1 }}>
              <Text style={[s.planName, { color: P.text }]}>{badge.name}</Text>
              <Text style={[s.meta, { color: P.muted }]}>{badge.rule}</Text>
              {hasProgress && progressBadgeKey ? <WriterBadgeProgress badgeKey={progressBadgeKey}
                publishedBookCount={publishedBookCount ?? 0} lifetimeReadCount={lifetimeReadCount ?? 0}
                textColor={P.text} mutedColor={P.muted} fillColor={P.gold} trackColor={P.border}
                borderColor={P.border} panelColor={P.input} /> : progressUnavailable
                  ? <Text testID={`writer-${badge.key}-progress-error`} style={[s.meta, { color: P.muted, marginTop: 6 }]}>İlerleme bilgisi şu an yüklenemedi.</Text>
                  : null}
              {badge.key === 'popular' && ownProfile && ownProfile.popularReadCount !== null ? <Text testID="popular-writer-progress" style={[s.meta, { color: P.gold, marginTop: 5 }]}>
                Son 30 gündeki geçerli okuma sayın: {ownProfile.popularReadCount.toLocaleString('tr-TR')}. {ownProfile.popularReadRank !== null && ownProfile.writerBadges.includes('popular') ? `Şu anda ${ownProfile.popularReadRank}. sıradasın.` : 'Şu anda ilk 10 dışında görünüyorsun.'}
              </Text> : badge.key === 'popular' && userId && (myProfile.isError || ownProfile?.popularReadCount === null) ? <Text testID="popular-writer-progress-error" style={[s.meta, { color: P.muted, marginTop: 5 }]}>30 günlük okuma sayısı şu an yüklenemedi.</Text> : null}
              {badge.key === 'popular' && ownProfile ? <View testID="writer-popularity-history" style={{ marginTop: 11, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: P.border, backgroundColor: P.input }}>
                <Text style={[s.meta, { color: P.text, fontFamily: F.semi, marginBottom: 6 }]}>Günlük sıralama geçmişi</Text>
                {popularityHistory.isLoading ? <ActivityIndicator size="small" color={P.gold} style={{ alignSelf: 'flex-start', marginVertical: 4 }} /> :
                  popularityHistory.isError ? <View style={{ gap: 5 }}>
                    <Text style={[s.meta, { color: P.muted }]}>Geçmiş şu an yüklenemedi.</Text>
                    <Pressable accessibilityRole="button" onPress={() => void popularityHistory.refetch()}><Text style={[s.meta, { color: P.gold }]}>Yeniden dene</Text></Pressable>
                  </View> :
                    popularityHistory.data?.items.length ? <View style={{ gap: 6 }}>
                      {popularityHistory.data.items.slice(0, 14).map((item) => <View key={item.date} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={[s.meta, { color: P.muted, width: 54 }]}>{snapshotDateLabel(item.date)}</Text>
                        <Text style={[s.meta, { color: item.rank !== null ? P.gold : P.muted, flex: 1 }]}>{item.rank !== null ? `${item.rank}. sıra` : 'İlk 10 dışında'}</Text>
                        <Text style={[s.meta, { color: P.muted }]}>{item.recentReadCount.toLocaleString('tr-TR')} okuma</Text>
                      </View>)}
                    </View> : <Text style={[s.meta, { color: P.muted }]}>Henüz ilk 100 içinde olduğun günlük bir kayıt yok. Kayıt oluştuğunda burada görünecek.</Text>}
              </View> : null}
            </View>
          </View>;
        })}
        <Pressable testID="premium-back" accessibilityRole="button" onPress={() => goBack('/')} style={s.backLink}><Text style={[s.linkText, { color: P.gold }]}>Afilli’ye dön</Text></Pressable>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  hero: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 20, alignItems: 'flex-start' },
  heroMark: { width: 46, height: 46, borderRadius: 15, backgroundColor: '#8F2435', alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  eyebrow: { fontFamily: F.semi, fontSize: 11, letterSpacing: 1.7, marginBottom: 7 },
  title: { fontFamily: F.serifBold, fontSize: 30, lineHeight: 37, maxWidth: 340 },
  copy: { fontFamily: F.body, fontSize: 15, lineHeight: 22, marginTop: 9, maxWidth: 440 },
  loading: { paddingHorizontal: 20, gap: 10 },
  skeleton: { height: 68, borderRadius: 16, opacity: 0.65 },
  statusCard: { marginHorizontal: 20, marginBottom: 12, borderWidth: 1, borderRadius: 18, padding: 16, gap: 9 },
  statusHead: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  statusTitle: { fontFamily: F.semi, fontSize: 17, flex: 1 },
  planList: { paddingHorizontal: 20, gap: 9 },
  plan: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 76, borderWidth: 1, borderRadius: 16, padding: 14 },
  radio: { width: 21, height: 21, borderRadius: 11, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 11, height: 11, borderRadius: 6 },
  planName: { fontFamily: F.semi, fontSize: 15 },
  meta: { fontFamily: F.body, fontSize: 12, lineHeight: 17 },
  note: { fontFamily: F.body, fontSize: 13, lineHeight: 19 },
  featureList: { paddingHorizontal: 20, gap: 9 },
  featureCard: { borderWidth: 1, borderRadius: 16, padding: 13, gap: 10 },
  featureMark: { width: 25, height: 25, borderRadius: 13, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  featureStatus: { fontFamily: F.semi, fontSize: 11 },
  featureSample: { minHeight: 68, borderWidth: 1, borderRadius: 12, padding: 10, alignItems: 'center', justifyContent: 'center', gap: 6 },
  sampleAvatar: { width: 36, height: 36, borderRadius: 18, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  sampleBackground: { width: '100%', minHeight: 46, borderRadius: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  sampleBubble: { alignSelf: 'flex-end', borderWidth: 2, borderRadius: 14, borderTopRightRadius: 4, paddingHorizontal: 12, paddingVertical: 8 },
  sampleStore: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 13, paddingVertical: 8 },
  sampleName: { fontFamily: F.serifBold, fontSize: 19 },
  sampleCaption: { fontFamily: F.body, fontSize: 11 },
  previewRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingLeft: 35 },
  previewChoice: { alignItems: 'center', gap: 4, minWidth: 48, paddingHorizontal: 5, paddingVertical: 5, borderWidth: 1, borderColor: 'transparent', borderRadius: 9 },
  previewSwatch: { width: 22, height: 22, borderRadius: 7, borderWidth: 1 },
  previewLabel: { fontFamily: F.body, fontSize: 9 },
  featureToggle: { flexDirection: 'row', alignSelf: 'flex-end', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7 },
  featureToggleText: { fontFamily: F.semi, fontSize: 11 },
  requestList: { paddingHorizontal: 20, gap: 8 },
  requestCard: { borderWidth: 1, borderRadius: 15, padding: 13, gap: 7 },
  preference: { marginHorizontal: 20, marginBottom: 9, borderWidth: 1, borderRadius: 16, padding: 14 },
  choice: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 11, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 4 },
  choiceText: { fontFamily: F.med, fontSize: 12 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 20, marginBottom: 8, borderRadius: 15, borderWidth: 1, padding: 13 },
  badgeIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  badgeProgress: { marginTop: 9, padding: 9, gap: 8, borderWidth: 1, borderRadius: 11 },
  badgeProgressRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  badgeProgressTrack: { height: 5, borderRadius: 3, overflow: 'hidden' },
  badgeProgressFill: { height: '100%', borderRadius: 3 },
  backLink: { alignSelf: 'center', padding: 18, marginTop: 4 },
  linkText: { fontFamily: F.semi, fontSize: 14 },
});

export default withIdentity(PremiumScreen);

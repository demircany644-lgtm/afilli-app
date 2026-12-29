import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'wouter';
import { unregisterWebPushSubscription } from '@/components/push-notifications';
import { useQueryClient } from '@tanstack/react-query';
import {
  Award, BookOpen, Crown, Feather, Instagram, LogOut, Newspaper, Share2, Shield, Users, UserRound, Eye, EyeOff, Settings,
} from 'lucide-react';
import {
  getGetAccountSessionQueryKey,
  getGetCommunityChatMembershipQueryKey,
  getGetMyProfileQueryKey,
  getGetProfileConnectionsQueryKey,
  getGetProfileContentQueryKey,
  getGetReaderProfileQueryKey,
  getGetSocialSettingsQueryKey,
  useGetCommunityChatMembership,
  useGetMyProfile,
  useGetProfileConnections,
  useGetProfileContent,
  useGetReaderProfile,
  useGetSocialSettings,
  useLogoutAccount,
  useSetProfileFollow,
  useUpdateMyVisibility,
} from '@workspace/api-client-react';
import type { Bulletin, CommunityChatMembershipResponse, GetProfileConnectionsKind, GetProfileContentTab, ReaderProfile } from '@workspace/api-client-react';
import { useToast } from '@/hooks/use-toast';
import { Avatar, BookCard, Cover, Empty, ErrorBox, errMsg, fmtNum, imgSrc, timeAgo, useSession } from '@/lib/afilli';
import { cn } from '@/lib/utils';
import { BulletinPost } from '@/pages/bulletins';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useImageViewer } from '@/components/image-viewer';
import { ChatSalonMembershipDialog } from '@/components/chat-salon-membership';
import { readableForeground } from '@/lib/chat-contrast';

const socialPattern = /^https:\/\/www\.instagram\.com\/[a-z0-9_.]{1,30}\/$/;
const WRITER_BADGES: Record<string, string> = {
  successful: 'Afilli Başarılı Yazar',
  master: 'Afilli Usta Yazar',
  popular: 'Afilli Popüler Yazar',
};
const PURCHASED_BADGES: Record<string, string> = {
  writer: 'Yazar Rozeti',
  master: 'Usta Yazar',
  popular: 'Popüler Yazar',
};
const ACCOUNT_ROLE_LABEL: Record<string, string> = {
  user: 'Kullanıcı', vip: 'VIP yetkisi', master: 'Master yetkisi',
  operator: 'Operatör', admin: 'Yönetici', management: 'Yönetim', superadmin: 'Süper yönetici',
};
const PROFILE_FRAME_COLORS: Record<string, string> = {
  gold: '#C9A24B',
  rose: '#B86678',
  midnight: '#69657F',
};
const PROFILE_BACKGROUNDS: Record<string, string> = {
  linen: 'linear-gradient(135deg, #F3E6D4, #D8C6A7 55%, #F9F2E5)',
  wine: 'linear-gradient(135deg, #541727, #8A2D46 55%, #2F1020)',
  starlight: 'linear-gradient(135deg, #171726, #38314C 55%, #676184)',
};
const PROFILE_COVER_TINTS: Record<string, string> = {
  linen: 'linear-gradient(135deg, rgba(243,230,212,.20), rgba(216,198,167,.20))',
  wine: 'linear-gradient(135deg, rgba(84,23,39,.20), rgba(47,16,32,.20))',
  starlight: 'linear-gradient(135deg, rgba(23,23,38,.18), rgba(56,49,76,.18))',
};

function viewerKey(base: readonly unknown[], viewerId: string | undefined) {
  return [...base, 'viewer', viewerId ?? 'guest'];
}

function OfficialSocial() {
  const q = useGetSocialSettings({ query: { queryKey: getGetSocialSettingsQueryKey(), staleTime: 0, refetchOnWindowFocus: true } });
  const url = q.data?.instagramUrl;
  if (!url || !socialPattern.test(url)) return null;
  return <a data-testid="link-official-instagram" aria-label="Afilli Instagram hesabı" href={url} target="_blank" rel="noreferrer" className="grid h-9 w-9 place-items-center rounded-full border border-primary/30 text-primary hover:bg-primary/10"><Instagram className="h-4 w-4" /></a>;
}

function Header({ profile, actions, purchaseOptions }: { profile: ReaderProfile; actions?: ReactNode; purchaseOptions?: ReactNode }) {
  const cover = imgSrc(profile.cover);
  const { openImage } = useImageViewer();
  const profileBackground = profile.premiumPreferences?.profileBackground ?? 'classic';
  const profileFrame = profile.premiumPreferences?.profileFrame ?? 'classic';
  const frameColor = PROFILE_FRAME_COLORS[profileFrame];
  const premiumNameColors: Record<string, string> = { gold: 'hsl(var(--gold))', wine: 'hsl(var(--primary))', rose: '#bd7382', violet: '#786d92' };
  const effectColors: Record<string, string> = { gold: 'hsl(var(--gold))', rose: '#bd7382', violet: '#786d92' };
  const nameColor = profile.staff?.color
    ? readableForeground(profile.staff.color, '#1d0008', '#F9F7F7')
    : profile.usernameColor ?? premiumNameColors[profile.premiumNameColor ?? ''] ?? undefined;
  const nameEffect = profile.premium && profile.premiumNameEffect && profile.premiumNameEffect !== 'none'
    ? effectColors[profile.premiumNameEffect] : undefined;
  const writerBadges = profile.writerBadges ?? [];
  const purchasedBadges = profile.purchasedWriterBadges ?? [];
  return (
    <section className="relative">
      <div
        className={`relative h-56 overflow-hidden border-y border-primary/30 sm:h-72 ${cover ? 'cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2' : ''}`}
        role={cover ? 'button' : undefined}
        tabIndex={cover ? 0 : undefined}
        aria-label={cover ? `${profile.nickname} profil kapak fotoğrafını tam ekran aç` : undefined}
        data-testid={cover ? 'button-profile-cover-fullscreen' : undefined}
        onClick={cover ? (event) => openImage(cover, `${profile.nickname} profil kapak fotoğrafı`, undefined, event.currentTarget) : undefined}
        onKeyDown={cover ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openImage(cover, `${profile.nickname} profil kapak fotoğrafı`, undefined, event.currentTarget);
          }
        } : undefined}
      >
        {cover ? <img src={cover} alt="" className="h-full w-full object-cover opacity-85" /> : <div className="silk h-full w-full" />}
        {!cover && PROFILE_BACKGROUNDS[profileBackground] && <div data-testid="profile-cover-background" className="absolute inset-0" style={{ background: PROFILE_BACKGROUNDS[profileBackground] }} />}
        {cover && PROFILE_COVER_TINTS[profileBackground] && <div aria-hidden="true" data-testid="profile-cover-tint" className="absolute inset-0" style={{ background: PROFILE_COVER_TINTS[profileBackground] }} />}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/20 to-transparent" />
      </div>
      <div className="relative z-10 mx-auto max-w-5xl px-4 text-center sm:px-6">
        <div className="-mt-16 flex flex-col items-center gap-3 sm:-mt-20">
          <div data-testid="profile-avatar-frame" className={cn('shrink-0 rounded-full border-2 border-primary/60 bg-background p-1 shadow-[0_0_28px_rgba(217,166,78,0.28)]', frameColor && 'border-2')} style={frameColor ? { borderColor: frameColor } : undefined}>
            <Avatar name={profile.nickname} src={profile.avatar} size={120} className="ring-4 ring-background" />
          </div>
          <div className="min-w-0">
            <h1 data-testid="text-profile-name" className="font-display break-words text-3xl sm:text-4xl" style={{ ...(nameColor ? { color: nameColor } : {}), ...(nameEffect ? { textShadow: `0 1px 8px ${nameEffect}88` } : {}) }}>
              {profile.staff?.label && profile.staff.badgeTextColor ? <span data-testid="badge-profile-staff-role" className="mr-1 text-xs align-middle" style={{ color: profile.staff.badgeTextColor, backgroundColor: profile.staff.color }}>{profile.staff.label}</span> : null}{profile.nickname}
            </h1>
            <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-muted-foreground">
              <span data-testid="text-profile-handle">@{profile.handle}</span>
              {profile.online && <span data-testid="status-profile-online" className="inline-flex items-center gap-1.5 text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />Çevrimiçi</span>}
              {!profile.online && profile.lastSeen && <span data-testid="text-profile-last-seen">Son görülme {timeAgo(profile.lastSeen)}</span>}
              {profile.typing && <span data-testid="status-profile-typing" className="text-primary">Yazıyor…</span>}
              <OfficialSocial />
            </div>
          </div>
          {actions && <div className="flex w-full flex-wrap justify-center gap-2">{actions}</div>}
        </div>
        {(profile.premium || profile.popular || profile.isAdmin || profile.okeyLeague || writerBadges.length > 0 || purchasedBadges.length > 0) && (
          <div className="mt-4 flex flex-wrap justify-center gap-2" data-testid="profile-achievements">
            {profile.premium && <span data-testid="badge-profile-premium" className="inline-flex items-center gap-1.5 rounded-full border border-primary/50 bg-primary/10 px-3 py-1 text-xs text-primary"><Award className="h-3.5 w-3.5" />Afilli Premium</span>}
            {profile.popular && <span className="rounded-full border border-primary/40 px-3 py-1 text-xs text-primary">Çok Okunan Yazar</span>}
            {profile.isAdmin && <span className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground">Afilli ekibi</span>}
            {profile.okeyLeague && <span data-testid="badge-profile-okey-league" className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-3 py-1 text-xs text-emerald-200">Okey {profile.okeyLeague.name} · {fmtNum(profile.okeyLeague.points)} puan · #{fmtNum(profile.okeyLeague.rank)}</span>}
            {writerBadges.map((badge) => <span key={badge} className="rounded-full border border-primary/30 px-3 py-1 text-xs">{WRITER_BADGES[badge] ?? badge}</span>)}
            {purchasedBadges.map((badge) => <span key={badge} className="rounded-full bg-primary/15 px-3 py-1 text-xs text-primary">{PURCHASED_BADGES[badge] ?? badge}</span>)}
          </div>
        )}
        {profile.quote && <blockquote data-testid="text-profile-quote" className="mx-auto mt-5 max-w-2xl border-l-2 border-primary pl-4 text-left font-display text-lg italic text-foreground/85">{profile.quote}</blockquote>}
        {profile.bio && <p data-testid="text-profile-bio" className="mx-auto mt-3 max-w-2xl whitespace-pre-line text-sm leading-relaxed text-foreground/75">{profile.bio}</p>}
        {profile.isMe && purchaseOptions}
        <div className="mt-6 grid grid-cols-3 overflow-hidden rounded-2xl border border-primary/55 bg-gradient-to-b from-[#410014]/90 to-[#1d0008]/95 py-2 shadow-[0_0_22px_rgba(217,166,78,0.1)]">
          <Stat value={profile.bookCount} label="Kitap" icon={<BookOpen className="h-4 w-4" />} />
          <ConnectionStat id={profile.id} kind="followers" value={profile.followersCount} />
          <ConnectionStat id={profile.id} kind="following" value={profile.followingCount} />
        </div>
      </div>
    </section>
  );
}

type ProfileProductKey = 'afilli_premium' | 'writer_badge_writer' | 'writer_badge_master';
type ProfilePurchaseChoice = ProfileProductKey | 'vip_membership';
const profilePrice = (price: number | undefined) => price && price > 0
  ? new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 0 }).format(price)
  : 'Fiyat bekleniyor';

function ProfilePurchaseOptions({ profile, data, loading, failed }: {
  profile: ReaderProfile;
  data?: CommunityChatMembershipResponse;
  loading: boolean;
  failed: boolean;
}) {
  const { user } = useSession();
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [selected, setSelected] = useState<ProfilePurchaseChoice | null>(() => {
    const purchase = new URLSearchParams(window.location.search).get('purchase');
    return ['afilli_premium', 'vip_membership', 'writer_badge_writer', 'writer_badge_master'].includes(purchase ?? '')
      ? purchase as ProfilePurchaseChoice
      : null;
  });
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('purchase')) return;
    url.searchParams.delete('purchase');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);
  const vipPlan = data?.plans.find((plan) => plan.enabled && plan.tier === 'vip');
  const vipActive = !!data?.membership;
  const writerOwned = (profile.purchasedWriterBadges ?? []).includes('writer');
  const masterOwned = (profile.purchasedWriterBadges ?? []).includes('master');
  const options: Array<{
    key: ProfilePurchaseChoice;
    title: string;
    icon: ReactNode;
    price: string;
    status: string;
    owned: boolean;
  }> = [
    {
      key: 'afilli_premium',
      title: 'Afilli Premium Üyelik',
      icon: <Award className="h-5 w-5" />,
      price: profilePrice(data?.profilePrices.afilliPremiumTry),
      status: profile.premium ? 'Hesabında etkin' : '30 günlük üyelik',
      owned: profile.premium,
    },
    {
      key: 'vip_membership',
      title: 'VIP Üyelik',
      icon: <Crown className="h-5 w-5" />,
      price: profilePrice(vipPlan?.priceTry),
      status: vipActive ? `Sohbet ${data?.membership?.tier.toUpperCase()} etkin` : vipPlan ? `${vipPlan.durationDays} günlük sohbet üyeliği` : 'Paket bekleniyor',
      owned: vipActive,
    },
    {
      key: 'writer_badge_writer',
      title: 'Yazar Rozeti',
      icon: <Feather className="h-5 w-5" />,
      price: profilePrice(data?.profilePrices.writerBadgeTry),
      status: writerOwned ? 'Hesabında var' : 'Kalıcı profil rozeti',
      owned: writerOwned,
    },
    {
      key: 'writer_badge_master',
      title: 'Usta Yazar Rozeti',
      icon: <Shield className="h-5 w-5" />,
      price: profilePrice(data?.profilePrices.masterWriterBadgeTry),
      status: masterOwned ? 'Hesabında var' : 'Kalıcı profil rozeti',
      owned: masterOwned,
    },
  ];
  const close = () => {
    setSelected(null);
    void qc.invalidateQueries({ queryKey: getGetCommunityChatMembershipQueryKey() });
    void qc.invalidateQueries({ queryKey: getGetMyProfileQueryKey() });
    void qc.invalidateQueries({ queryKey: viewerKey(getGetReaderProfileQueryKey(profile.id), user?.id) });
  };
  const open = (choice: ProfilePurchaseChoice) => {
    if (loading) {
      toast({ title: 'Ürün bilgileri yükleniyor', description: 'Birazdan tekrar deneyebilirsin.' });
      return;
    }
    if (!data || failed) {
      toast({ title: 'Ürün bilgileri alınamadı', description: 'Daha sonra tekrar dene.', variant: 'destructive' });
      return;
    }
    if (options.find((option) => option.key === choice)?.owned) {
      if (choice === 'afilli_premium' || choice === 'vip_membership') setLocation('/premium');
      return;
    }
    setSelected(choice);
  };
  return <>
    <section className="mt-5" aria-labelledby="profile-purchase-options-title" data-testid="profile-purchase-options">
      <div className="rounded-[22px] border border-primary/70 bg-gradient-to-b from-[#410014]/95 to-[#1d0008]/95 p-2 shadow-[0_0_24px_rgba(217,166,78,0.14)]">
        <h2 id="profile-purchase-options-title" className="mb-2 text-center text-[9px] font-bold uppercase tracking-[0.18em] text-primary">Üyelikler ve yazar rozetleri</h2>
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 9rem), 1fr))' }}>
        {options.map((option) => {
          const ownedWithoutManagement = option.owned && option.key !== 'afilli_premium' && option.key !== 'vip_membership';
          const priceStatus = failed ? 'Fiyat bilgisi alınamadı' : loading ? 'Fiyat bilgisi yükleniyor' : `Fiyat: ${option.price}`;
          const accessibleName = option.owned
            ? `${option.title}. ${option.status}. ${priceStatus}. ${ownedWithoutManagement ? 'Etkin.' : 'Yönet.'}`
            : `${option.title}. ${option.status}. ${priceStatus}. IBAN ve dekont ile satın al.`;
          return <button
            key={option.key}
            type="button"
            onClick={() => { if (!ownedWithoutManagement) open(option.key); }}
            aria-label={accessibleName}
            aria-disabled={ownedWithoutManagement || undefined}
            data-testid={`profile-purchase-${option.key}`}
            className={cn('flex min-h-48 min-w-0 flex-col items-center justify-start gap-2 rounded-[15px] border border-primary/45 bg-[#28000c]/90 px-2 py-3 text-center transition hover:border-primary hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:min-h-52 sm:px-3', ownedWithoutManagement && 'cursor-default opacity-80')}
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-primary/60 bg-primary/10 text-primary">{option.icon}</span>
            <span className="w-full break-words font-display text-sm leading-5 [overflow-wrap:anywhere]">{option.title}</span>
            <span className="w-full break-words text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">{option.status}</span>
            <span className="w-full break-words text-sm font-semibold leading-5 [overflow-wrap:anywhere]">{priceStatus}</span>
            <span className={cn('mt-auto w-full whitespace-normal break-words rounded-full border px-2 py-1.5 text-xs font-bold uppercase leading-4 tracking-wide', option.owned ? 'border-primary/50 bg-primary/10 text-primary' : 'border-primary bg-primary text-primary-foreground')}>
              {ownedWithoutManagement ? 'Etkin' : option.owned ? 'Yönet' : 'Satın Al'}
            </span>
          </button>;
        })}
        </div>
      </div>
    </section>
    {selected && data && <ChatSalonMembershipDialog
      data={data}
      initialPurpose={selected === 'vip_membership' ? 'membership' : 'profile_product'}
      {...(selected === 'vip_membership'
        ? { initialTier: 'vip' as const }
        : { initialProfileProductKey: selected })}
      onClose={close}
    />}
  </>;
}

function Stat({ value, label, icon }: { value: number | string; label: string; icon?: ReactNode }) {
  return <div className="flex min-w-0 flex-col items-center justify-center border-r border-primary/30 px-1 py-2 last:border-r-0 sm:px-3" data-testid={`stat-profile-${label.toLowerCase().replaceAll(' ', '-')}`}>
    <div className="mb-0.5 text-primary">{icon}</div>
    <div className="font-display text-lg leading-5 text-primary sm:text-xl">{typeof value === 'number' ? fmtNum(value) : value}</div>
    <div className="text-[9px] uppercase tracking-wider text-muted-foreground sm:text-[10px]">{label}</div>
  </div>;
}

function ConnectionStat({ id, kind, value }: { id: string; kind: GetProfileConnectionsKind; value: number }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} data-testid={`button-profile-${kind}`} aria-label={`${fmtNum(value)} ${kind === 'followers' ? 'takipçi' : 'takip'}, listeyi aç`} className="flex min-w-0 flex-col items-center justify-center border-r border-primary/30 px-1 py-2 text-center last:border-r-0 hover:bg-primary/5 sm:px-3">
      {kind === 'followers' ? <Users className="mb-0.5 h-4 w-4 text-primary" /> : <UserRound className="mb-0.5 h-4 w-4 text-primary" />}
      <div className="font-display text-lg leading-5 text-primary sm:text-xl">{fmtNum(value)}</div><div className="text-[9px] uppercase tracking-wider text-muted-foreground sm:text-[10px]">{kind === 'followers' ? 'Takipçi' : 'Takip'}</div>
    </button>
    {open && <ConnectionsDialog id={id} kind={kind} onClose={() => setOpen(false)} />}
  </>;
}

function ConnectionsDialog({ id, kind, onClose }: { id: string; kind: GetProfileConnectionsKind; onClose: () => void }) {
  const { user } = useSession();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  useEffect(() => { setCursors([undefined]); }, [id, kind, user?.id]);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[82dvh] max-w-md overflow-y-auto">
      <DialogHeader><DialogTitle className="font-display text-2xl">{kind === 'followers' ? 'Takipçiler' : 'Takip edilenler'}</DialogTitle></DialogHeader>
      <div className="divide-y divide-border">
        {cursors.map((cursor, index) => <ConnectionPage key={`${kind}-${cursor ?? 'first'}-${user?.id ?? 'guest'}`} id={id} kind={kind} cursor={cursor} last={index === cursors.length - 1} onNext={(next) => setCursors((old) => [...old, next])} />)}
      </div>
    </DialogContent>
  </Dialog>;
}

function ConnectionPage({ id, kind, cursor, last, onNext }: { id: string; kind: GetProfileConnectionsKind; cursor?: string; last: boolean; onNext: (cursor: string) => void }) {
  const { user } = useSession();
  const params = cursor ? { kind, cursor } : { kind };
  const q = useGetProfileConnections(id, params, { query: { enabled: !!id, queryKey: viewerKey(getGetProfileConnectionsQueryKey(id, params), user?.id) } });
  if (q.isLoading) return <div role="status" aria-label="Liste yükleniyor" className="space-y-3 py-2">{[0, 1, 2].map((n) => <div key={n} className="h-12 animate-pulse rounded-lg bg-muted" />)}</div>;
  if (q.isError || !q.data) return <ErrorBox text="Liste yüklenemedi." onRetry={() => q.refetch()} />;
  return <>
    {!q.data.items.length && !cursor ? <Empty title={kind === 'followers' ? 'Henüz takipçi yok' : 'Henüz kimse takip edilmiyor'} /> : null}
    <div className="divide-y divide-border">{q.data.items.map((person) => <Link key={person.id} href={`/profil/${person.id}`} data-testid={`link-connection-${person.id}`} className="flex items-center gap-3 py-3 hover:text-primary">
      <Avatar name={person.nickname} src={person.avatar} size={40} /><span className="min-w-0 flex-1 truncate font-medium" data-testid={`text-connection-name-${person.id}`}>{person.nickname}</span>
    </Link>)}</div>
    {last && q.data.nextCursor && <button type="button" onClick={() => onNext(q.data!.nextCursor!)} data-testid={`button-connections-more-${kind}`} className="mt-3 w-full rounded-full border border-border py-2 text-sm hover:border-primary">Daha fazla göster</button>}
  </>;
}

function Content({ id, isMe }: { id: string; isMe: boolean }) {
  const { user } = useSession();
  type ProfileContentTab = Extract<GetProfileContentTab, 'books' | 'bulletins'>;
  const [tab, setTab] = useState<ProfileContentTab>('books');
  const [pages, setPages] = useState<Record<ProfileContentTab, (string | undefined)[]>>({ books: [undefined], bulletins: [undefined] });
  const tabs: [ProfileContentTab, string][] = [['books', 'Eserler'], ['bulletins', 'Bültenler']];
  const cursorPages = pages[tab];
  const rulesReturnPath = isMe ? '/profil' : `/profil/${id}`;
  return <div className="mx-auto mt-8 max-w-5xl px-4 sm:px-6">
    <nav aria-label="Profil bölümleri" className="grid grid-cols-3 gap-2">
      <div role="tablist" aria-label="Profil içerikleri" className="col-span-2 grid grid-cols-2 gap-2">
        {tabs.map(([key, label]) => {
          const Icon = key === 'books' ? BookOpen : Newspaper;
          return <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} data-testid={`button-tab-${key}`} className={cn('flex min-h-[58px] min-w-0 items-center justify-center gap-1.5 rounded-xl border bg-gradient-to-b from-[#410014]/90 to-[#1d0008]/95 px-1.5 text-[10px] font-semibold transition sm:gap-2 sm:px-3 sm:text-xs', tab === key ? 'border-primary text-primary shadow-[0_0_18px_rgba(217,166,78,0.12)]' : 'border-primary/30 text-muted-foreground hover:border-primary/70 hover:text-foreground')}><Icon className="h-4 w-4 shrink-0" /><span className="truncate">{label}</span></button>;
        })}
      </div>
      <Link href={`/afilli-rules?from=${encodeURIComponent(rulesReturnPath)}`} data-testid="button-tab-afilli-rules" className="flex min-h-[58px] min-w-0 items-center justify-center gap-1.5 rounded-xl border border-primary/30 bg-gradient-to-b from-[#410014]/90 to-[#1d0008]/95 px-1.5 text-center text-[10px] font-semibold text-muted-foreground transition hover:border-primary/70 hover:text-foreground sm:gap-2 sm:px-3 sm:text-xs">
        <Shield className="h-4 w-4 shrink-0" /><span className="truncate">Afilli Kuralları</span>
      </Link>
    </nav>
    <div className="mt-6 space-y-6">{cursorPages.map((cursor, index) => <ContentPage key={`${tab}-${cursor ?? 'first'}-${user?.id ?? 'guest'}`} id={id} tab={tab} cursor={cursor} viewerId={user?.id} isMe={isMe} first={index === 0} last={index === cursorPages.length - 1} onNext={(next) => setPages((old) => ({ ...old, [tab]: [...old[tab], next] }))} />)}</div>
  </div>;
}

function ContentPage({ id, tab, cursor, viewerId, isMe, first, last, onNext }: { id: string; tab: Extract<GetProfileContentTab, 'books' | 'bulletins'>; cursor?: string; viewerId?: string; isMe: boolean; first: boolean; last: boolean; onNext: (cursor: string) => void }) {
  const qc = useQueryClient();
  const params = cursor ? { tab, cursor } : { tab };
  const q = useGetProfileContent(id, params, { query: { enabled: !!id, queryKey: viewerKey(getGetProfileContentQueryKey(id, params), viewerId) } });
  const [postUpdates, setPostUpdates] = useState<Record<string, Bulletin>>({});
  if (q.isLoading) return tab === 'books' ? <div role="status" aria-label="Kitaplar yükleniyor" className="grid grid-cols-2 gap-5 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="aspect-[2/3] animate-pulse rounded bg-muted" />)}</div> : <div role="status" aria-label="Bültenler yükleniyor" className="h-36 animate-pulse rounded-xl bg-muted" />;
  if (q.isError || !q.data) return <ErrorBox text="Profil içeriği yüklenemedi." onRetry={() => q.refetch()} />;
  const books = q.data.books;
  const bulletins = q.data.bulletins;
  const isBookTab = tab === 'books';
  const isEmpty = isBookTab ? books.length === 0 : bulletins.length === 0;
  return <>
    {isEmpty && first ? <Empty title={isBookTab ? (isMe ? 'Rafın seni bekliyor' : 'Henüz yayımlanmış eser yok') : 'Henüz bülten yok'} text={isBookTab && isMe ? 'Yayımladığın kitaplar burada görünecek.' : undefined} /> : null}
    {isBookTab && books.length > 0 && <div className="grid grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-4 lg:grid-cols-5">{books.map((book) => <Link key={book.id} href={book.bookType === 'visual_story' ? (!book.isPublic && isMe ? `/yazar/gorsel-hikaye/${book.id}` : `/gorsel-hikaye/${book.id}`) : (!book.isPublic && isMe ? `/yazar/kitap/${book.id}` : `/kitap/${book.id}`)} data-testid={`card-profile-book-${book.id}`} className="group">
      <div className="relative"><Cover title={book.title} author={book.author.nickname} url={book.cover}
        className={book.bookType === 'visual_story' ? 'aspect-[16/9]' : undefined} /><span className="absolute left-2 top-2 rounded-full border border-border bg-background/90 px-2 py-1 text-[10px] text-muted-foreground">{book.bookType === 'visual_story' ? 'Görsel hikâye' : book.isPublic ? 'Yayımlanmış' : 'Gizli'}</span></div>
      <div className="mt-2 line-clamp-2 font-display group-hover:text-primary">{book.title}</div><div className="text-xs text-muted-foreground">{book.author.nickname}{book.genre ? ` · ${book.genre}` : ''}</div><div className="text-xs text-muted-foreground">{fmtNum(book.readCount)} okuma</div>
    </Link>)}</div>}
    {!isBookTab && bulletins.length > 0 && <div className="space-y-4">{bulletins.map((bulletin, i) => <BulletinPost key={bulletin.id} b={postUpdates[bulletin.id] ?? bulletin} i={i} onUpdated={(next) => setPostUpdates((old) => ({ ...old, [next.id]: next }))} onDeleted={() => { void qc.invalidateQueries({ queryKey: q.queryKey }); }} onOpenLightbox={(url) => window.open(url, '_blank', 'noopener,noreferrer')} />)}</div>}
    {last && q.data.nextCursor && <button type="button" onClick={() => onNext(q.data!.nextCursor!)} data-testid={`button-profile-more-${tab}`} className="w-full rounded-full border border-border py-2.5 text-sm hover:border-primary">Daha fazla göster</button>}
  </>;
}

function ProfileSkeleton() {
  return <div role="status" aria-label="Profil yükleniyor"><div className="h-48 animate-pulse bg-muted sm:h-56" /><div className="mx-auto max-w-5xl px-6"><div className="-mt-12 h-28 w-28 animate-pulse rounded-full bg-muted" /><div className="mt-4 h-8 w-48 animate-pulse rounded bg-muted" /><div className="mt-8 h-16 animate-pulse rounded bg-muted" /></div></div>;
}

function AdminVisibility({ profile, viewerId }: { profile: ReaderProfile; viewerId: string }) {
  const qc = useQueryClient();
  const mutation = useUpdateMyVisibility();
  const [error, setError] = useState('');
  if (!profile.isMe || !profile.isAdmin) return null;
  const ready = profile.onlineVisible !== undefined && profile.onlineVisible !== null;
  const toggle = () => {
    if (!ready || mutation.isPending) return;
    setError('');
    mutation.mutate({ data: { visible: !profile.onlineVisible } }, {
      onSuccess: (updated) => {
        qc.setQueryData(viewerKey(getGetMyProfileQueryKey(), viewerId), updated);
        void qc.invalidateQueries({ queryKey: getGetMyProfileQueryKey() });
      },
      onError: (e) => setError(errMsg(e, 'Görünürlük ayarı kaydedilemedi.')),
    });
  };
  return <section className="mx-auto mt-6 max-w-5xl px-4 sm:px-6">
    <button type="button" role="switch" aria-checked={profile.onlineVisible === true} onClick={toggle} disabled={!ready || mutation.isPending} data-testid="profile-online-visibility" className="flex w-full items-center gap-3 rounded-xl border border-border bg-card/60 p-4 text-left disabled:opacity-60">
      {profile.onlineVisible ? <Eye className="h-5 w-5 text-primary" /> : <EyeOff className="h-5 w-5 text-muted-foreground" />}
      <span className="flex-1"><span className="block font-semibold">Çevrimiçi görün</span><span className="text-xs text-muted-foreground">{ready ? 'Diğer okurların çevrimiçi durumunu görmesini yönet.' : 'Tercih yükleniyor.'}</span></span>
      <span className={cn('h-6 w-11 rounded-full p-1 transition-colors', profile.onlineVisible ? 'bg-primary' : 'bg-muted')}><span className={cn('block h-4 w-4 rounded-full bg-background transition-transform', profile.onlineVisible && 'translate-x-5')} /></span>
    </button>
    {error && <div role="alert" className="mt-2 flex items-center justify-between rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}<button type="button" onClick={toggle} data-testid="button-visibility-retry" className="underline">Tekrar dene</button></div>}
  </section>;
}

export function MyProfilePage() {
  const { user, isLoading } = useSession();
  const qc = useQueryClient();
  const [, nav] = useLocation();
  const me = useGetMyProfile({ query: { enabled: !!user, queryKey: viewerKey(getGetMyProfileQueryKey(), user?.id) } });
  const chatMembership = useGetCommunityChatMembership({
    query: { enabled: !!user, queryKey: viewerKey(getGetCommunityChatMembershipQueryKey(), user?.id), retry: false },
  });
  const logout = useLogoutAccount();
  const { toast } = useToast();
  if (isLoading || (user && me.isLoading)) return <ProfileSkeleton />;
  if (!user) return <div className="mx-auto max-w-md px-6 pt-20"><Empty title="Salonun kapısındasın" text="Profilini ve okuma geçmişini görmek için giriş yap."><Link href="/giris" data-testid="link-profile-login" className="rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-primary-foreground">Giriş yap</Link></Empty></div>;
  if (me.isError || !me.data || me.data.id !== user.id) return <div className="mx-auto max-w-3xl px-6 pt-16"><ErrorBox text="Profil yüklenemedi." onRetry={() => me.refetch()} /></div>;
  const activeSub = chatMembership.data?.membership ?? null;
  const scheduledSub = chatMembership.data?.scheduledMembership ?? null;
  const pendingSub = chatMembership.data?.payments.find(
    (p) => p.purpose === 'membership' && ['awaiting_payment', 'awaiting_receipt', 'under_review'].includes(p.status),
  ) ?? null;
  const fmtDate = (iso: string) => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short' }).format(new Date(iso));
  const doLogout = async () => {
    try { await unregisterWebPushSubscription({ bestEffort: true }); } catch { /* Log out even if this browser is offline. */ }
    logout.mutate({}, { onSettled: () => {
      void qc.invalidateQueries({ queryKey: getGetAccountSessionQueryKey() });
      void qc.invalidateQueries({ queryKey: getGetMyProfileQueryKey() });
      nav('/');
    } });
  };
  const shareProfile = async () => {
    const url = `${window.location.origin}/profil/${encodeURIComponent(user.id)}`;
    try {
      if (navigator.share) await navigator.share({ title: `${me.data.nickname} · Afilli`, text: `${me.data.nickname} profilini Afilli’de görüntüle`, url });
      else {
        await navigator.clipboard.writeText(url);
        toast({ title: 'Profil bağlantısı kopyalandı' });
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      toast({ title: 'Profil paylaşılamadı', description: 'Bağlantıyı daha sonra tekrar paylaş.', variant: 'destructive' });
    }
  };
  return <div>
    <Header profile={me.data} purchaseOptions={<ProfilePurchaseOptions profile={me.data} data={chatMembership.data} loading={chatMembership.isLoading} failed={chatMembership.isError} />} actions={<div className="flex flex-wrap gap-2">
      <Link href="/profil/ayarlar" data-testid="link-account-settings" className="inline-flex items-center gap-2 rounded-full border border-primary/50 px-4 py-2 text-sm text-primary hover:bg-primary/10"><Settings className="h-4 w-4" />Hesap ayarları</Link>
      <Link href="/profil/duzenle" data-testid="link-profile-edit" className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Profili düzenle</Link>
      <button type="button" onClick={() => void shareProfile()} data-testid="button-profile-share" aria-label="Profilini paylaş" className="inline-flex items-center gap-2 rounded-full border border-primary/50 px-4 py-2 text-sm text-primary hover:bg-primary/10"><Share2 className="h-4 w-4" />Paylaş</button>
      {user.role && ['admin', 'management', 'superadmin'].includes(user.role) && <Link href="/yonetim" data-testid="link-profile-admin" className="flex items-center gap-2 rounded-full border border-primary/50 px-4 py-2 text-sm text-primary"><Shield className="h-4 w-4" />Yönetim</Link>}
      <button onClick={doLogout} disabled={logout.isPending} data-testid="button-logout" aria-label={logout.isPending ? 'Çıkılıyor' : 'Çıkış yap'} title="Çıkış yap" className="grid h-10 w-10 place-items-center rounded-full border border-border text-muted-foreground hover:border-destructive hover:text-destructive"><LogOut className="h-4 w-4" /></button>
    </div>} />
    <section className="mx-auto mt-3 max-w-5xl px-4 sm:px-6" data-testid="card-profile-subscription">
      <div className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-primary/35 bg-card/60 px-3 py-2">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-foreground">
            {activeSub ? `${activeSub.planName} · Sohbet ${activeSub.tier.toUpperCase()}`
              : scheduledSub ? `${scheduledSub.planName} · Başlamadı`
                : pendingSub ? 'Ödeme onayı bekleniyor'
                  : chatMembership.isError ? 'Abonelik durumu alınamadı' : 'Aktif abonelik yok'}
          </div>
          <div className="truncate text-[10px] text-muted-foreground">
            {activeSub ? `Sona erer ${fmtDate(activeSub.expiresAt)}`
              : scheduledSub ? `Başlangıç ${fmtDate(scheduledSub.startsAt)}`
                : pendingSub ? `${pendingSub.planName ?? 'Sohbet paketi'} · ${pendingSub.referenceCode}`
                  : chatMembership.isError ? 'Durumu yenileyebilir veya paketleri açabilirsin.' : 'VIP ve Premium seçenekleri'}
          </div>
          <div className="text-[9px] text-muted-foreground/80" data-testid="profile-account-role">Hesap rolü: {ACCOUNT_ROLE_LABEL[user.role ?? 'user'] ?? 'Kullanıcı'}</div>
        </div>
        <Link href="/premium" data-testid="link-profile-subscriptions" className="shrink-0 rounded-full border border-primary/45 px-3 py-1.5 text-[10px] font-semibold text-primary hover:bg-primary/10">
          {activeSub ? 'Yönet' : 'Paketler'}
        </Link>
      </div>
    </section>
    <AdminVisibility profile={me.data} viewerId={user.id} />
    <Content id={me.data.id} isMe />
  </div>;
}

export function UserProfilePage() {
  const { id = '' } = useParams<{ id: string }>();
  const { user } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const p = useGetReaderProfile(id, { query: { enabled: !!id, queryKey: viewerKey(getGetReaderProfileQueryKey(id), user?.id) } });
  const chatMembership = useGetCommunityChatMembership({
    query: { enabled: !!user && !!p.data?.isMe, queryKey: viewerKey(getGetCommunityChatMembershipQueryKey(), user?.id), retry: false },
  });
  const follow = useSetProfileFollow();
  if (p.isLoading) return <ProfileSkeleton />;
  if (p.isError || !p.data) return <div className="mx-auto max-w-3xl px-6 pt-16"><ErrorBox text="Bu profil bulunamadı." onRetry={() => p.refetch()} /></div>;
  const toggle = () => {
    if (!user) { toast({ title: 'Önce giriş yap', description: 'Takip etmek için hesabınla giriş yapmalısın.' }); return; }
    const following = !p.data!.following;
    follow.mutate({ id, data: { following } }, {
      onSuccess: (updated) => {
        qc.setQueryData(viewerKey(getGetReaderProfileQueryKey(id), user.id), updated);
        void qc.invalidateQueries({ queryKey: viewerKey(getGetReaderProfileQueryKey(id), user.id) });
      },
      onError: (error) => toast({ title: errMsg(error), variant: 'destructive' }),
    });
  };
  return <div>
    <Header profile={p.data} purchaseOptions={p.data.isMe ? <ProfilePurchaseOptions profile={p.data} data={chatMembership.data} loading={chatMembership.isLoading} failed={chatMembership.isError} /> : undefined} actions={p.data.isMe ? <Link href="/profil/duzenle" data-testid="link-profile-edit" className="rounded-full border border-border px-4 py-2 text-sm">Profili düzenle</Link> : <button type="button" onClick={toggle} disabled={follow.isPending} data-testid="button-follow" className={cn('rounded-full px-6 py-2.5 text-sm font-semibold transition-all active:scale-95 disabled:opacity-60', p.data.following ? 'border border-primary text-primary hover:bg-primary/10' : 'bg-primary text-primary-foreground hover:brightness-110')}>{follow.isPending ? 'Kaydediliyor…' : p.data.following ? 'Takip ediliyor' : 'Takip et'}</button>} />
    <Content id={id} isMe={p.data.isMe} />
  </div>;
}

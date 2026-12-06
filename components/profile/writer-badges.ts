import type { PurchasedWriterBadge, WriterAchievement } from '@workspace/api-client-react';

const ACHIEVEMENT_BADGE_NAMES: Record<WriterAchievement, string> = {
  successful: 'Afilli Başarılı Yazar',
  master: 'Afilli Usta Yazar',
  popular: 'Afilli Popüler Yazar',
};
const PURCHASED_BADGE_NAMES: Record<PurchasedWriterBadge, string> = {
  writer: 'Yazar Rozeti',
  master: 'Usta Yazar',
  popular: 'Popüler Yazar',
};

export function purchasedWriterBadgeLabel(badges?: PurchasedWriterBadge[] | null) {
  return (badges ?? []).map((badge) => PURCHASED_BADGE_NAMES[badge]).join(' · ');
}

export function writerBadgeLabel(achievements?: WriterAchievement[] | null, purchased?: PurchasedWriterBadge[] | null) {
  return [
    ...(achievements ?? []).map((badge) => ACHIEVEMENT_BADGE_NAMES[badge]),
    purchasedWriterBadgeLabel(purchased),
  ].filter(Boolean).join(' · ');
}

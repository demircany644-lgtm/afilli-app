function luminance(hex: string) {
  const channels = hex.slice(1).match(/.{2}/g)?.map((value) => {
    const channel = Number.parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) ?? [0, 0, 0];
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

const VALID_HEX_COLOR = /^#[0-9a-f]{6}$/i;
const BADGE_TEXT_BLACK = '#000000';
const BADGE_TEXT_WHITE = '#FFFFFF';

export function contrastRatio(a: string, b: string) {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export function autoCorrectStaffBadgeTextColor(preferred: string, background: string) {
  if (!VALID_HEX_COLOR.test(preferred) || !VALID_HEX_COLOR.test(background)) return preferred;
  if (contrastRatio(preferred, background) >= 4.5) return preferred;
  return contrastRatio(BADGE_TEXT_WHITE, background) >= contrastRatio(BADGE_TEXT_BLACK, background)
    ? BADGE_TEXT_WHITE
    : BADGE_TEXT_BLACK;
}

export function readableForeground(preferred: string | null | undefined, background: string, fallback?: string) {
  const valid = (color: string | null | undefined): color is string => !!color && /^#[0-9a-f]{6}$/i.test(color);
  if (valid(preferred) && contrastRatio(preferred, background) >= 4.5) return preferred;
  if (valid(fallback) && contrastRatio(fallback, background) >= 4.5) return fallback;
  return contrastRatio('#FFFFFF', background) >= contrastRatio('#16151A', background) ? '#FFFFFF' : '#16151A';
}

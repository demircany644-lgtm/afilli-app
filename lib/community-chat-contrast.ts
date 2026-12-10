function luminance(hex: string) {
  const channels = hex.slice(1).match(/.{2}/g)?.map((value) => {
    const channel = Number.parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) ?? [0, 0, 0];
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(a: string, b: string) {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export function readableForeground(preferred: string | null | undefined, background: string, fallback?: string) {
  const valid = (color: string | null | undefined): color is string => !!color && /^#[0-9a-f]{6}$/i.test(color);
  if (valid(preferred) && contrastRatio(preferred, background) >= 4.5) return preferred;
  if (valid(fallback) && contrastRatio(fallback, background) >= 4.5) return fallback;
  return contrastRatio('#FFFFFF', background) >= contrastRatio('#16151A', background) ? '#FFFFFF' : '#16151A';
}

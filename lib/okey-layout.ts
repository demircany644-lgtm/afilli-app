export type OkeyBackgroundVariant = 'wide' | 'portrait';

export function getOkeyBackgroundVariant(width: number, height: number): OkeyBackgroundVariant {
  return height > 0 && width / height >= 0.7 ? 'wide' : 'portrait';
}

export function getOkeyTileWidth(width: number) {
  return Math.max(26, Math.min(42, Math.floor((width - 70) / 8)));
}

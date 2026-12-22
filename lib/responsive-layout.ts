export const TABLET_CONTENT_MAX_WIDTH = 1120;
export const TABLET_LAYOUT_MIN_WIDTH = 768;

/**
 * Keep the native administration menu easy to tap at phone widths and denser
 * on tablets without forcing horizontal scrolling.
 */
export function getAdminMenuColumnCount(width: number) {
  if (!Number.isFinite(width) || width < 360) return 1;
  if (width < 600) return 2;
  if (width < 900) return 3;
  return 4;
}

/**
 * Keep ordinary screens readable on wide tablets while preserving true
 * full-bleed chat and video experiences.
 */
export function getResponsiveContentFrame(width: number, fullBleed = false) {
  const useTabletFrame = width >= TABLET_LAYOUT_MIN_WIDTH && !fullBleed;
  const maxWidth = useTabletFrame ? TABLET_CONTENT_MAX_WIDTH : undefined;

  return {
    width: maxWidth ? Math.min(width, maxWidth) : width,
    maxWidth,
    centered: Boolean(maxWidth),
  };
}

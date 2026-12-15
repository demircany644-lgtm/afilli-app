export const TABLET_CONTENT_MAX_WIDTH = 1120;
export const TABLET_LAYOUT_MIN_WIDTH = 768;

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

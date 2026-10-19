// Budget the entire canvas, including all split panes.
export type PreviewQuality = 'performance' | 'high';
export const MAX_EDITOR_PIXELS = 1920 * 1080;
export const MAX_HIGH_QUALITY_PIXELS = 2560 * 1440;
export function editorPixelRatio(width: number, height: number, deviceRatio: number, splats = false, quality: PreviewQuality = 'performance') {
  const high = quality === 'high', budget = high ? MAX_HIGH_QUALITY_PIXELS : MAX_EDITOR_PIXELS;
  return Math.min(deviceRatio || 1, high ? 2 : splats ? 1 : 1.5, Math.sqrt(budget / Math.max(1, width * height)));
}

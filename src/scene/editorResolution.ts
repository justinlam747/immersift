// Editing has a fixed pixel budget; owned guide exports choose their own size.
export const MAX_EDITOR_PIXELS = 1920 * 1080;
export function editorPixelRatio(width: number, height: number, deviceRatio: number, splats = false) {
  return Math.min(deviceRatio || 1, splats ? 1 : 1.5, Math.sqrt(MAX_EDITOR_PIXELS / Math.max(1, width * height)));
}

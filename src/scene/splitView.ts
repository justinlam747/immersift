import { cameraPreviewFrame, SHOT_ASPECT } from './shotCamera';

export const MIN_POV_RATIO = .3;
export const MAX_POV_RATIO = .7;
export const clampPovRatio = (ratio: number) => Math.max(MIN_POV_RATIO, Math.min(MAX_POV_RATIO, ratio));
export interface ViewPane { x: number; y: number; width: number; height: number }

export function visibleEditorSize(width: number, height: number, overlays: readonly ViewPane[]) {
  let visibleWidth = width, visibleHeight = height;
  for (const pane of overlays) {
    if (pane.width <= 0 || pane.height <= 0) continue;
    if (pane.x > 0 && pane.x + pane.width >= width - 1 && pane.y <= 1 && pane.y + pane.height >= height - 1) {
      visibleWidth = Math.min(visibleWidth, pane.x);
    } else if (pane.y > 0 && pane.y + pane.height >= height - 1 && pane.x <= 12 && pane.x + pane.width >= width - 12) {
      visibleHeight = Math.min(visibleHeight, pane.y);
    }
  }
  return { width: visibleWidth, height: visibleHeight };
}

export function splitViewPanes(width: number, height: number, povRatio: number) {
  // The entrance can temporarily pass the resize limits as the camera slides in.
  const edge = Math.round(width * Math.max(0, Math.min(1, povRatio)));
  return { pov: { x: 0, y: 0, width: edge, height }, camera: { x: edge, y: 0, width: width - edge, height } };
}

export function cameraFrameInPane(pane: ViewPane, scale = 1, offsetX = 0, offsetY = 0, aspect = SHOT_ASPECT) {
  const frame = cameraPreviewFrame(pane.width, pane.height, scale, offsetX, offsetY, aspect);
  return { ...frame, x: frame.x + pane.x, y: frame.y + pane.y };
}

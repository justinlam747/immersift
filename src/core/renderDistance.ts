export const DEFAULT_RENDER_DISTANCE = 60;
export const MIN_RENDER_DISTANCE = 10;
export const MAX_RENDER_DISTANCE = 2000;
export const RENDER_DISTANCE_STORAGE = 'immersift-render-distance';

export function validRenderDistance(value: number) {
  return Number.isFinite(value) && value >= MIN_RENDER_DISTANCE && value <= MAX_RENDER_DISTANCE;
}

export function restoreRenderDistance() {
  try {
    const value = Number(localStorage.getItem(RENDER_DISTANCE_STORAGE));
    return validRenderDistance(value) ? value : DEFAULT_RENDER_DISTANCE;
  } catch { return DEFAULT_RENDER_DISTANCE; }
}

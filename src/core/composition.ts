export const MAX_COMPOSITION_DURATION = 60;
export const COMPOSITION_DURATIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 30, 45, 60];

export function compositionRulerTicks(duration: number) {
  const step = duration > 30 ? 10 : duration > 10 ? 5 : 1;
  const ticks = Array.from({ length: Math.floor(duration / step) + 1 }, (_, index) => index * step);
  if (ticks.at(-1) !== duration) ticks.push(duration);
  return ticks;
}

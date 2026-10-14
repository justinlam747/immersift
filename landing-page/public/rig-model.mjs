export const DURATION = 5;
export const TRAVEL = 160;
export const clamp = value => Math.max(0, Math.min(1, value));

// The diagram's five-second dolly take and its readouts share one source.
export function sampleShot(progress) {
  const position = clamp(progress);
  return { position, time: position * DURATION, offset: position * TRAVEL, meters: position * 3 };
}

/** Capture age includes camera processing and transport; receipt silence is a separate loss signal. */
export const MAX_HAND_CAPTURE_AGE = .3;
export const HAND_RECEIPT_TIMEOUT = .18;
export function isHandCaptureFresh(age: number): boolean {
  return Number.isFinite(age) && age >= 0 && age <= MAX_HAND_CAPTURE_AGE;
}

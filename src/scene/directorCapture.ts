import type { DirectorContext } from '../core/director';
export interface DirectorFrame { image: string; view: NonNullable<DirectorContext['view']> }
let prepare: (() => Promise<void>) | undefined;
let capture: (() => DirectorFrame) | undefined;
export function registerDirectorCapture(callback: () => DirectorFrame, warmup?: () => Promise<void>) { capture = callback; prepare = warmup; return () => { if (capture === callback) { capture = undefined; prepare = undefined; } }; }
export async function prepareDirectorFrame() { await prepare?.(); }
export function captureDirectorFrame() {
  if (!capture) throw new Error('The scene is still loading. Wait a moment, then try again.');
  return capture();
}

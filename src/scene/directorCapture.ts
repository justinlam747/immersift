import { uid, type Project } from '../core/project';
import { projectPreview } from '../core/projectPreview';
import type { CameraLens } from '../core/cameraOptics';
import type { DirectorContext } from '../core/director';
export interface DirectorFrame { image: string; view: NonNullable<DirectorContext['view']> }
export interface DirectorCaptureScene { project: Project; time: number }
export interface DirectorCaptureView { view: DirectorFrame['view']; lens?: CameraLens }
let prepare: ((scene?: DirectorCaptureScene) => Promise<void>) | undefined;
let camera: (() => DirectorCaptureView) | undefined;
let capture: ((scene?: DirectorCaptureScene) => DirectorFrame) | undefined;
export function registerDirectorCapture(callback: (scene?: DirectorCaptureScene) => DirectorFrame, warmup?: (scene?: DirectorCaptureScene) => Promise<void>, view?: () => DirectorCaptureView) { capture = callback; prepare = warmup; camera = view; return () => { if (capture === callback) { capture = undefined; prepare = undefined; camera = undefined; } }; }
export async function prepareDirectorFrame(scene?: DirectorCaptureScene) { await prepare?.(scene); }
export function captureDirectorFrame(scene?: DirectorCaptureScene) {
  if (!capture) throw new Error('The scene is still loading. Wait a moment, then try again.');
  return capture(scene);
}

export function captureDirectorView(): DirectorCaptureView | undefined { return camera?.(); }
export async function renderDirectorSnapshot(scene: DirectorCaptureScene, camera: DirectorCaptureView): Promise<DirectorFrame> {
  const preview = projectPreview(scene.project, scene.time);
  preview.camera = { position: camera.view.position, rotation: camera.view.rotation, lens: camera.lens };
  const { renderProjectPreview } = await import('./projectPreview');
  const image = await renderProjectPreview(`director-${uid()}`, preview, new AbortController().signal, camera.view.fov);
  if (!image) throw new Error('The Director snapshot could not be rendered.');
  return { image, view: camera.view };
}

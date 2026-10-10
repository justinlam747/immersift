export type CameraView = 'orbit' | 'shot';
type Navigate = (view: CameraView, cameraId?: string) => Promise<void>;
let navigate: Navigate | undefined;

// Inspector and viewport controls share the same camera-view transition path.
export function registerCameraNavigation(handler: Navigate) {
  navigate = handler;
  return () => { if (navigate === handler) navigate = undefined; };
}
export function changeCameraView(view: CameraView, cameraId?: string) { return navigate?.(view, cameraId); }

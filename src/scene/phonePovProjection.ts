import { MathUtils, PerspectiveCamera } from 'three';
import type { PhoneHands } from '../core/phoneHands';
import { SHOT_ASPECT } from './shotCamera';
import { cameraFrameInPane, type ViewPane } from './splitView';

export interface PhonePovOptics {
  intrinsics: PhoneHands['intrinsics'];
  aspect: number;
}

/** RGB dimensions provide the display aspect; absent images assume the capture has square pixels. */
export function phonePovOptics(intrinsics: PhoneHands['intrinsics'], image?: { width: number; height: number }): PhonePovOptics | undefined {
  const [fx, fy, cx, cy] = intrinsics;
  if (!intrinsics.every(Number.isFinite) || fx <= 0 || fy <= 0 || cx < 0 || cx > 1 || cy < 0 || cy > 1) return;
  const aspect = image && Number.isFinite(image.width) && Number.isFinite(image.height) && image.width > 0 && image.height > 0
    ? image.width / image.height : fy / fx;
  if (!Number.isFinite(aspect) || aspect <= 0) return;
  return { intrinsics: [...intrinsics], aspect };
}

/** A view window preserves both normalized focal lengths and principal point across near/far updates. */
export function applyPhonePovProjection(camera: PerspectiveCamera, optics?: PhonePovOptics) {
  const validated = optics && phonePovOptics(optics.intrinsics, { width: optics.aspect, height: 1 });
  camera.zoom = 1; camera.filmOffset = 0;
  if (!validated) {
    camera.view = null; camera.aspect = SHOT_ASPECT; camera.fov = 65;
  } else {
    const [fx, fy, cx, cy] = validated.intrinsics;
    camera.aspect = validated.aspect; camera.fov = MathUtils.radToDeg(2 * Math.atan(1 / (2 * fy)));
    // Three's full view is symmetric. This window gives left=-cx*near/fx and top=cy*near/fy,
    // including unequal pixel focal lengths without stretching the displayed RGB aspect.
    camera.view = { enabled: true, fullWidth: validated.aspect, fullHeight: 1,
      offsetX: validated.aspect / 2 - cx * fy / fx, offsetY: .5 - cy, width: fy / fx, height: 1 };
  }
  camera.updateProjectionMatrix();
}

/** Fit the complete sensor image into a viewport pane using the editor's existing preview controls. */
export function phonePovFrameInPane(pane: ViewPane, aspect = SHOT_ASPECT, scale = 1, offsetX = 0, offsetY = 0): ViewPane {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : SHOT_ASPECT;
  return cameraFrameInPane(pane, scale, offsetX, offsetY, ratio);
}

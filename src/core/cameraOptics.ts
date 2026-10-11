import { z } from 'zod';

/** Full-frame equivalent focal length, f-number, EV compensation and metric focus. */
export const cameraLensSchema = z.object({
  focalLength: z.number().finite().min(24).max(70),
  aperture: z.number().finite().min(1.4).max(16),
  exposure: z.number().finite().min(-2).max(2),
  focusDistance: z.number().finite().min(.5).max(10),
}).strict();
export type CameraLens = z.infer<typeof cameraLensSchema>;
export const defaultCameraLens: CameraLens = { focalLength: 35, aperture: 4, exposure: 0, focusDistance: 3 };

export function sameCameraLens(a: CameraLens, b: CameraLens) {
  return a.focalLength === b.focalLength && a.aperture === b.aperture
    && a.exposure === b.exposure && a.focusDistance === b.focusDistance;
}

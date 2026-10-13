import { z } from 'zod';
import { handSides, phoneHandsSchema } from './phoneHands';
import { decodeSensorBytes } from './sensorEncoding';
export { decodeSensorBytes, decodeSensorDepth, decodeSilhouette } from './sensorEncoding';

/** Sensor images use the same unmirrored landscape-right coordinates as PhoneHands. */
export const MAX_SENSOR_FRAME_BYTES = 700_000;
export const SENSOR_FRAME_MAX_AGE_MS = 250;
const integer = z.number().int().nonnegative();
const encoded = z.string().min(4).max(MAX_SENSOR_FRAME_BYTES)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);

const depthSchema = z.object({
  width: integer.min(1).max(320), height: integer.min(1).max(240),
  metres: encoded, confidence: encoded,
}).strict().superRefine((value, context) => {
  let bytes: Uint8Array, confidence: Uint8Array;
  try { bytes = decodeSensorBytes(value.metres); confidence = decodeSensorBytes(value.confidence); }
  catch { context.addIssue({ code: 'custom', message: 'Invalid encoded depth' }); return; }
  const pixels = value.width * value.height;
  if (bytes.length !== pixels * 4 || confidence.length !== pixels) {
    context.addIssue({ code: 'custom', message: 'Depth byte lengths must match dimensions' }); return;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < pixels; index++) {
    const distance = view.getFloat32(index * 4, true);
    if (!Number.isFinite(distance) || distance < 0 || distance > 20 || confidence[index] > 2
      || (distance === 0 && confidence[index] !== 0)) {
      context.addIssue({ code: 'custom', message: 'Depth samples must be finite metres with ARKit confidence' }); return;
    }
  }
});

const rgbSchema = z.object({ width: integer.min(1).max(640), height: integer.min(1).max(640), jpeg: encoded }).strict()
    .superRefine((value, context) => {
      try {
        const bytes = decodeSensorBytes(value.jpeg);
        if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8
          || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9)
          context.addIssue({ code: 'custom', message: 'RGB must contain a JPEG image' });
      } catch { context.addIssue({ code: 'custom', message: 'Invalid encoded RGB' }); }
    });

/** Preview capture has its own sequence; it never invents a matching landmark observation. */
export const phoneSensorVideoSchema = z.object({
  type: z.literal('sensor-video'), version: z.literal(1), seq: integer.max(Number.MAX_SAFE_INTEGER),
  time: z.number().finite().nonnegative(), rgb: rgbSchema, depth: depthSchema.optional(),
  camera: z.object({ intrinsics: phoneHandsSchema.shape.intrinsics,
    cameraPosition: phoneHandsSchema.shape.cameraPosition, cameraQuaternion: phoneHandsSchema.shape.cameraQuaternion }).strict().optional(),
}).strict();
export type PhoneSensorVideoFrame = z.infer<typeof phoneSensorVideoSchema>;

export const phoneSensorFrameSchema = z.object({
  type: z.literal('sensor-frame'), version: z.literal(1), seq: integer.max(Number.MAX_SAFE_INTEGER),
  time: z.number().finite().nonnegative(), hands: phoneHandsSchema, rgb: rgbSchema,
  depth: depthSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.seq !== value.hands.seq || value.time !== value.hands.time)
    context.addIssue({ code: 'custom', message: 'Images and hand observations must share one capture' });
  if (value.rgb.jpeg.length + (value.depth?.metres.length ?? 0) + (value.depth?.confidence.length ?? 0) > MAX_SENSOR_FRAME_BYTES - 16_000)
    context.addIssue({ code: 'custom', message: 'Sensor frame exceeds payload budget' });
});
export type PhoneSensorFrame = z.infer<typeof phoneSensorFrameSchema>;

export const handSilhouetteSchema = z.object({
  side: z.enum(handSides), width: integer.min(1).max(256), height: integer.min(1).max(256),
  runs: z.array(integer.max(256 * 256)).min(1).max(256 * 256 + 1), score: z.number().finite().min(0).max(1),
}).strict().refine(value => value.runs.reduce((sum, run) => sum + run, 0) === value.width * value.height
  && value.runs.every((run, index) => index === 0 || run > 0), 'Mask runs must cover the complete image');
export type HandSilhouette = z.infer<typeof handSilhouetteSchema>;

export const sensorAnalysisSchema = z.object({
  seq: integer.max(Number.MAX_SAFE_INTEGER), time: z.number().finite().nonnegative(),
  masks: z.array(handSilhouetteSchema).max(2).refine(masks => new Set(masks.map(mask => mask.side)).size === masks.length),
  inferenceMs: z.number().finite().nonnegative().max(60_000), model: z.literal('sam2.1-tiny'),
}).strict();
export type SensorAnalysis = z.infer<typeof sensorAnalysisSchema>;
export interface PerceptionStatus {
  state: 'disabled' | 'starting' | 'ready' | 'busy' | 'unavailable' | 'error';
  message: string;
  device?: string;
}
export interface PhoneSensorSnapshot {
  frame?: PhoneSensorFrame;
  /** Exact historical capture paired with analysis when it differs from the newest frame. */
  analysisFrame?: PhoneSensorFrame;
  analysis?: SensorAnalysis;
  video?: PhoneSensorVideoFrame;
  segmentation: PerceptionStatus;
  frameAgeMs?: number;
  analysisFrameAgeMs?: number;
  videoAgeMs?: number;
}

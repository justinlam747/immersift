import { z } from 'zod';
import { cameraLensSchema } from './cameraOptics';
import { handInputs, trackedHands, phoneHandsSchema } from './phoneHands';
import { handFilterModes } from './handSmoothing';
import { cameraRecordingPatchSchema, cameraRecordingSchema, handReachScaleSchema, locomotionPatchSchema, locomotionSettingsSchema, phonePreviewPatchSchema, phonePreviewSettingsSchema } from './phoneSettings';

export const MAX_PAIRED_PHONES = 8;

const coordinate = z.number().finite().min(-1000).max(1000);
export const translationScaleSchema = z.number().finite().min(.5).max(10);
export const handMountSchema = z.enum(['head', 'tripod']);
export const handCameraOffsetSchema = z.tuple([z.number().finite().min(-3).max(3), z.number().finite().min(-3).max(3), z.number().finite().min(-3).max(3)]);
export const handCameraYawSchema = z.number().finite().min(-Math.PI).max(Math.PI);
export type HandMount = z.infer<typeof handMountSchema>;
const takeId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const phoneTakeSchema = z.object({ id: takeId, duration: z.number().finite().min(1 / 30).max(10),
  lens: cameraLensSchema, mode: z.enum(['camera', 'pov']), name: z.string().min(1).max(120), translationScale: translationScaleSchema.optional() }).strict();
export const phoneStateSchema = z.object({ aligned: z.boolean(), recording: z.boolean(),
  mode: z.enum(['camera', 'pov', 'secondary']).optional(),
  modeRequestId: z.string().uuid().optional(),
  handTracking: z.boolean().optional(),
  bodyTracking: z.boolean().optional(),
  handInput: z.enum(handInputs).optional(),
  handFilter: z.enum(handFilterModes).optional(),
  handReachScale: handReachScaleSchema.optional(),
  trackedHand: z.enum(trackedHands).optional(), horizontalAssist: z.boolean().optional(),
  handMount: handMountSchema.optional(), handCameraOffset: handCameraOffsetSchema.optional(), handCameraYaw: handCameraYawSchema.optional(),
  recordingOptions: cameraRecordingSchema.optional(), preview: phonePreviewSettingsSchema.optional(), locomotion: locomotionSettingsSchema.optional(),
  paused: z.boolean().optional(), translationScale: translationScaleSchema.optional(),
  lens: cameraLensSchema.optional(), lensAvailable: z.boolean().optional(),
  elapsed: z.number().finite().min(0).max(10).optional(), cameraName: z.string().max(120).optional(),
  lastTake: phoneTakeSchema.nullable().optional(), reviewPlaying: z.boolean().optional(),
  reviewTime: z.number().finite().min(0).max(10).optional(), message: z.string().max(500).optional() }).strict();
export const phonePoseSchema = z.object({
  type: z.literal('pose'), version: z.literal(1),
  seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  time: z.number().finite().nonnegative(),
  tracking: z.enum(['normal', 'limited', 'unavailable']),
  position: z.tuple([coordinate, coordinate, coordinate]),
  rawQuaternion: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
    .refine(q => Math.abs(Math.hypot(...q) - 1) < .02, 'Expected a unit quaternion').optional(),
  quaternion: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
    .refine(q => Math.abs(Math.hypot(...q) - 1) < .02, 'Expected a unit quaternion'),
}).strict();
const streamId = z.string().uuid();
const candidate = z.object({ candidate: z.string().max(2048), sdpMid: z.string().max(80).nullable(), sdpMLineIndex: z.number().int().min(0).max(16).nullable() }).strict();
const signalBase = { type: z.literal('signal'), version: z.literal(1), streamId };
export const phoneSignalSchema = z.union([
  z.object({ ...signalBase, kind: z.literal('answer'), sdp: z.string().min(1).max(64_000) }).strict(),
  z.object({ ...signalBase, kind: z.literal('candidate'), candidate }).strict(),
]);
export const previewConfigSchema = phonePreviewSettingsSchema.pick({ mode: true, fps: true }).extend({
  type: z.literal('preview-config'), version: z.literal(1), streamId,
}).strict();
export const desktopSignalSchema = z.union([
  previewConfigSchema,
  z.object({ type: z.literal('render-stats'), version: z.literal(1), streamId,
    poseHz: z.number().finite().nonnegative(), receiveToRenderMs: z.number().finite().nonnegative().nullable(),
    copyMs: z.number().finite().nonnegative(), captureFps: z.number().finite().nonnegative() }).strict(),
  z.object({ ...signalBase, kind: z.literal('offer'), sdp: z.string().min(1).max(64_000) }).strict(),
  z.object({ ...signalBase, kind: z.literal('candidate'), candidate }).strict(),
]);
const milliseconds = z.number().finite().min(0).max(60_000);
export const phoneDiagnosticsSchema = z.object({ type: z.literal('diagnostics'), version: z.literal(1), streamId,
  fps: z.number().finite().min(0).max(240), dropped: z.number().int().nonnegative().nullable(),
  jitterMs: milliseconds.nullable(), rttMs: milliseconds.nullable(), path: z.string().max(240),
  samples: z.array(milliseconds).max(20), timedOut: z.number().int().min(0).max(20), status: z.string().max(240),
}).strict();
export const phoneSettingsMessageSchema = z.object({
  type: z.literal('settings'), mode: z.enum(['camera', 'pov']).optional(), translationScale: translationScaleSchema.optional(), lens: cameraLensSchema.optional(),
  modeRequestId: z.string().uuid().optional(),
  horizontalAssist: z.boolean().optional(), recordingOptions: cameraRecordingPatchSchema.optional(), preview: phonePreviewPatchSchema.optional(),
  handTracking: z.boolean().optional(), bodyTracking: z.boolean().optional(), handInput: z.enum(handInputs).optional(), handFilter: z.enum(handFilterModes).optional(), trackedHand: z.enum(trackedHands).optional(), locomotion: locomotionPatchSchema.optional(),
  handReachScale: handReachScaleSchema.optional(),
  handMount: handMountSchema.optional(), handCameraOffset: handCameraOffsetSchema.optional(), handCameraYaw: handCameraYawSchema.optional(),
}).strict()
  .refine(value => value.modeRequestId === undefined || value.mode !== undefined, 'Mode request IDs require a mode')
  .refine(value => Object.entries(value).some(([key, setting]) => key !== 'type' && key !== 'modeRequestId' && setting !== undefined), 'Settings must include a value');
export const phoneMessageSchema = z.union([phonePoseSchema, phoneHandsSchema, phoneSignalSchema, phoneDiagnosticsSchema,
  z.object({ type: z.literal('preview-ready'), version: z.literal(1) }).strict(),
  z.object({ type: z.literal('pulse'), version: z.literal(1), streamId, id: z.number().int().min(0).max(65535) }).strict(),
  phoneSettingsMessageSchema,
  z.object({ type: z.literal('control'), action: z.enum(['align', 'record', 'stop', 'pause', 'resume']) }).strict(),
  z.object({ type: z.literal('control'), action: z.enum(['review-play', 'review-pause', 'review-keep', 'review-retake']), takeId }).strict(),
  z.object({ type: z.literal('control'), action: z.literal('review-seek'), takeId,
    time: z.number().finite().min(0).max(10) }).strict(),
]);
export type PhonePose = z.infer<typeof phonePoseSchema>;
export type PhoneSignal = z.infer<typeof phoneSignalSchema>;
export type DesktopSignal = z.infer<typeof desktopSignalSchema>;
export type PreviewConfig = z.infer<typeof previewConfigSchema>;
export type PhoneDiagnostics = z.infer<typeof phoneDiagnosticsSchema>;
export type PhoneTake = z.infer<typeof phoneTakeSchema>;
export type PhoneEvent = z.infer<typeof phoneMessageSchema> | { type: 'connection'; connected: boolean; expiresAt?: number } | { type: 'pairing'; expiresAt: number } | { type: 'ended' };
export interface PhonePairing { id: string; code: string; addresses: string[]; expiresAt: number }

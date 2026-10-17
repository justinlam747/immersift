import { z } from 'zod';

const nonEmpty = (value: object) => Object.values(value).some(setting => setting !== undefined);
export const handReachScaleSchema = z.number().finite().min(1).max(2);
export const cameraRecordingSchema = z.object({
  intervalFrames: z.number().int().min(1).max(30),
  ease: z.enum(['linear', 'smooth', 'ease-in', 'ease-out']),
}).strict();
export const cameraRecordingPatchSchema = cameraRecordingSchema.partial().refine(nonEmpty, 'Recording settings must include a value');

export const phonePreviewSettingsSchema = z.object({
  mode: z.enum(['jpeg', 'webrtc']), quality: z.enum(['low', 'standard', 'high']),
  fps: z.union([z.literal(30), z.literal(60)]),
}).strict();
export const phonePreviewPatchSchema = phonePreviewSettingsSchema.partial().refine(nonEmpty, 'Preview settings must include a value');

const playbackMultiplier = z.number().finite().min(.25).max(2);
const locomotionPlaybackSchema = z.object({ idle: playbackMultiplier, walk: playbackMultiplier, jog: playbackMultiplier, run: playbackMultiplier }).strict();
const locomotionBaseSchema = z.object({
  idleThreshold: z.number().finite().min(.03).max(.5),
  jogThreshold: z.number().finite().min(.3).max(4),
  runThreshold: z.number().finite().min(.6).max(8),
  stride: z.number().finite().min(.4).max(1.4),
  playback: locomotionPlaybackSchema,
}).strict();
export const locomotionSettingsSchema = locomotionBaseSchema.refine(value => value.idleThreshold + .1 < value.jogThreshold && value.jogThreshold + .2 < value.runThreshold);
export const locomotionPatchSchema = locomotionBaseSchema.partial().extend({
  playback: locomotionPlaybackSchema.partial().refine(nonEmpty, 'Playback settings must include a value').optional(),
}).refine(nonEmpty, 'Walking settings must include a value');
export type CameraRecording = z.infer<typeof cameraRecordingSchema>;
export type LocomotionSettings = z.infer<typeof locomotionSettingsSchema>;

import { z } from 'zod';
import { MAX_COMPOSITION_DURATION } from './composition';

const vector = z.tuple([z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000), z.number().finite().min(-10000).max(10000)]);
export const surfaceProbeSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), label: z.string().max(120),
  origin: vector, direction: vector.refine(value => Math.abs(Math.hypot(...value) - 1) < .001, 'Probe direction must be normalized.'),
  hit: z.object({ position: vector, distance: z.number().finite().min(0).max(10000), normal: vector.optional(),
    source: z.enum(['collider', 'mesh', 'splat', 'ground']), approximate: z.boolean(),
  }).strict().nullable(),
}).strict();
export const surfaceProbeSnapshotSchema = z.object({
  projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), signature: z.string().max(100), time: z.number().finite().min(0).max(MAX_COMPOSITION_DURATION),
  probes: z.array(surfaceProbeSchema).max(12),
}).strict();
export type SurfaceProbe = z.infer<typeof surfaceProbeSchema>;
export type SurfaceProbeSnapshot = z.infer<typeof surfaceProbeSnapshotSchema>;

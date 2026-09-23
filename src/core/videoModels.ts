export const VIDEO_MODELS = [
  { id: 'seedance-fast', name: 'Seedance 2.0 Fast', label: 'Lower latency', model: 'bytedance/seedance-2.0/fast/reference-to-video', description: 'Lower latency for quick iterations, with the same motion-guide inputs.' },
  { id: 'seedance-mini', name: 'Seedance 2.0 Mini', label: 'Lightweight', model: 'bytedance/seedance-2.0/mini/reference-to-video', description: 'A smaller, faster version of Seedance for economical iterations.' },
  { id: 'seedance', name: 'Seedance 2.0 Standard', label: 'Full model', model: 'bytedance/seedance-2.0/reference-to-video', description: 'The full Seedance model. Allow more time for generation.' },
] as const;
export type VideoModelId = typeof VIDEO_MODELS[number]['id'];
export type VideoResolution = '480p' | '720p';
export const DEFAULT_VIDEO_MODEL: VideoModelId = 'seedance-fast';
export const DEFAULT_VIDEO_RESOLUTION: VideoResolution = '480p';
// Older projects omitted these fields and used Standard at 720p.
export function videoModel(id: VideoModelId = 'seedance') { return VIDEO_MODELS.find(model => model.id === id)!; }

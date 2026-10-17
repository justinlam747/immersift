export const VIDEO_MODELS = [
  { id: 'seedance-mini', name: 'Seedance 2.0 Mini', label: 'Lightweight · Lower cost', model: 'bytedance/seedance-2.0/mini/reference-to-video', minDuration: 4, maxDuration: 10, maxReferences: 9, description: 'A smaller, faster Seedance model for economical iterations.' },
  { id: 'seedance-fast', name: 'Seedance 2.0 Fast', label: 'Lower latency', model: 'bytedance/seedance-2.0/fast/reference-to-video', minDuration: 4, maxDuration: 10, maxReferences: 9, description: 'Lower latency for quick iterations, with the same motion-guide inputs.' },
  { id: 'seedance', name: 'Seedance 2.0 Standard', label: 'Full model', model: 'bytedance/seedance-2.0/reference-to-video', minDuration: 4, maxDuration: 10, maxReferences: 9, description: 'The full Seedance model. Allow more time for generation.' },
] as const;
export type VideoModelId = typeof VIDEO_MODELS[number]['id'];
export type VideoResolution = '480p' | '720p';
export const DEFAULT_VIDEO_MODEL: VideoModelId = 'seedance-fast';
export const DEFAULT_VIDEO_RESOLUTION: VideoResolution = '480p';
// The retained endpoints accept MP4 motion references and appearance images.
// Keep conditioning explicit: similarly named text/image endpoints are not interchangeable.
export function videoModelConditioning(id: string): { conditioning: ('text' | 'reference-video' | 'appearance-image')[]; referenceVideoFormats: 'mp4'[] } {
  return VIDEO_MODELS.some(model => model.id === id)
    ? { conditioning: ['text', 'reference-video', 'appearance-image'], referenceVideoFormats: ['mp4'] }
    : { conditioning: [], referenceVideoFormats: [] };
}
// Older projects omitted these fields and used Standard at 720p.
export function videoModel(id: string = 'seedance') { return VIDEO_MODELS.find(model => model.id === id) ?? VIDEO_MODELS.find(model => model.id === DEFAULT_VIDEO_MODEL)!; }

export function videoDurationValid(id: VideoModelId, duration: number) {
  const model = videoModel(id);
  return Number.isInteger(duration) && duration >= model.minDuration && duration <= model.maxDuration;
}

export const VIDEO_PRICING_CHECKED_AT = '2026-09-25';
export interface VideoCostEstimate {
  currency: 'USD'; totalUsd: number; outputUsd: number; guideUsd: number; pricingCheckedAt: string;
}

// Public fal endpoint pricing, checked on VIDEO_PRICING_CHECKED_AT.
// Sources: https://fal.ai/models/<model endpoint from VIDEO_MODELS>.
// Mini lists separate output/input
// second rates. Fast/Standard use tokens at $0.0112/$0.014 per 1K, multiplied
// by 0.6 when a guide is supplied, for BOTH input and output duration.
export function estimateVideoCost(id: VideoModelId, resolution: VideoResolution, duration: number, guideDuration = duration): VideoCostEstimate | null {
  if (!videoDurationValid(id, duration) || !Number.isFinite(guideDuration) || guideDuration <= 0) return null;
  let outputUsd: number, guideUsd: number;
  if (id === 'seedance-mini') {
    const rates = resolution === '480p' ? { output: .0721, guide: .0433 } : { output: .1547, guide: .0928 };
    outputUsd = duration * rates.output; guideUsd = guideDuration * rates.guide;
  } else {
    // 16:9 output; round 480p width to an even pixel. Provider dimensions can vary.
    const pixels = resolution === '480p' ? 854 * 480 : 1280 * 720;
    const rate = pixels * 24 / 1024 / 1000 * (id === 'seedance-fast' ? .0112 : .014) * .6;
    outputUsd = duration * rate; guideUsd = guideDuration * rate;
  }
  return { currency: 'USD', totalUsd: outputUsd + guideUsd, outputUsd, guideUsd, pricingCheckedAt: VIDEO_PRICING_CHECKED_AT };
}

export const formatVideoCost = (estimate: VideoCostEstimate | null) => estimate ? `$${estimate.totalUsd.toFixed(2)} USD` : 'Unavailable';

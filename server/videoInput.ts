import type { StoredJob } from './storage';

export function videoInput(job: StoredJob, guide: string, images: string[]) {
  const appearance = job.baselineAssetId ? `Use @Image1 as the chosen visual baseline for the scene's characters, environment, materials, lighting and color. Preserve this look throughout the video while following the motion in @Video1. ` : '';
  const endpoint = job.lastBaselineAssetId ? 'Use @Image1 as the first-frame appearance and @Image2 as the last-frame appearance. Transition between their poses following @Video1, maintaining the same character identity, materials and lighting. ' : '';
  const supporting = images.map((_, i) => `@Image${i + 1}`).slice(job.lastBaselineAssetId ? 2 : job.baselineAssetId ? 1 : 0);
  return { prompt: `Follow the animation, staging and camera framing in @Video1. ${appearance}${endpoint}${supporting.length ? 'Use ' + supporting.join(', ') + ' as supporting object appearance references. ' : ''}${job.prompt}`, video_urls: [guide], image_urls: images, duration: String(job.duration), resolution: job.resolution, aspect_ratio: job.aspectRatio ?? '16:9', generate_audio: false };
}

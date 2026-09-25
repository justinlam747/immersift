import type { StoredJob } from './storage';

export function videoInput(job: StoredJob, guide: string, images: string[]) {
  if (job.model === 'fal-ai/ltx-video-13b-distilled/multiconditioning') {
    const lastFrame = job.duration * 24;
    return {
      prompt: `Follow the motion, staging and camera framing of the supplied video. Use the conditioning images for the scene's appearance. ${job.prompt}`,
      videos: [{ video_url: guide, start_frame_num: 0, strength: .7, resample_fps: true, target_fps: 24, limit_num_frames: true, max_num_frames: lastFrame + 1 }],
      images: images.map((image_url, index) => ({ image_url, start_frame_num: index === 0 ? 0 : lastFrame, strength: .8 })),
      num_frames: lastFrame + 1, frame_rate: 24, resolution: job.resolution, aspect_ratio: '16:9',
      enable_detail_pass: false, expand_prompt: false,
    };
  }
  const appearance = job.baselineAssetId ? `Use @Image1 as the chosen visual baseline for the scene's characters, environment, materials, lighting and color. Preserve this look throughout the video while following the motion in @Video1. ` : '';
  const endpoint = job.lastBaselineAssetId ? 'Use @Image1 as the first-frame appearance and @Image2 as the last-frame appearance. Transition between their poses following @Video1, maintaining the same character identity, materials and lighting. ' : '';
  const supporting = images.map((_, i) => `@Image${i + 1}`).slice(job.lastBaselineAssetId ? 2 : job.baselineAssetId ? 1 : 0);
  return { prompt: `Follow the animation, staging and camera framing in @Video1. ${appearance}${endpoint}${supporting.length ? 'Use ' + supporting.join(', ') + ' as supporting object appearance references. ' : ''}${job.prompt}`, video_urls: [guide], image_urls: images, duration: String(job.duration), resolution: job.resolution, aspect_ratio: '16:9', generate_audio: false };
}

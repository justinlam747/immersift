import type { GuideExportOptions } from './guideExport';

export const GUIDE_FPS = 30;
export function guideFrameTiming(index: number, duration: number) {
  const timestamp = Math.round(index / GUIDE_FPS * 1_000_000);
  const end = Math.min(Math.round((index + 1) / GUIDE_FPS * 1_000_000), Math.round(duration * 1_000_000));
  return { time: index / GUIDE_FPS, timestamp, duration: end - timestamp };
}
export type GuideFrameEncoder = { add(frame: VideoFrame): Promise<void>; finish(): Promise<Blob>; dispose(): void };

export async function renderGuideFrames(canvas: HTMLCanvasElement, duration: number, draw: (time: number) => void | Promise<void>,
  encoder: GuideFrameEncoder, options: Pick<GuideExportOptions, 'onProgress' | 'signal'> = {}) {
  const total = Math.ceil(duration * GUIDE_FPS);
  try {
    options.onProgress?.({ stage: 'rendering', completed: 0, total });
    for (let index = 0; index < total; index++) {
      options.signal?.throwIfAborted();
      const timing = guideFrameTiming(index, duration);
      await draw(timing.time);
      options.signal?.throwIfAborted();
      const frame = new VideoFrame(canvas, { timestamp: timing.timestamp, duration: timing.duration });
      try { await encoder.add(frame); } finally { frame.close(); }
      options.onProgress?.({ stage: 'rendering', completed: index + 1, total });
    }
    options.signal?.throwIfAborted();
    options.onProgress?.({ stage: 'encoding', completed: 0, total: 1 });
    const blob = await encoder.finish();
    options.onProgress?.({ stage: 'encoding', completed: 1, total: 1 });
    return blob;
  } finally { encoder.dispose(); }
}

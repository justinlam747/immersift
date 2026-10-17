import type { GuideExportOptions } from './guideExport';

export const GUIDE_FPS = 30;
export function guideFrameTiming(index: number, duration: number, fps: 24 | 30 = GUIDE_FPS) {
  const timestamp = Math.round(index / fps * 1_000_000);
  const end = Math.min(Math.round((index + 1) / fps * 1_000_000), Math.round(duration * 1_000_000));
  return { time: index / fps, timestamp, duration: end - timestamp };
}
export type GuideFrameEncoder = { add(frame: VideoFrame): Promise<void>; finish(): Promise<Blob>; dispose(): void };

export async function renderGuideFrames(canvas: HTMLCanvasElement, duration: number, draw: (time: number) => void | Promise<void>,
  encoder: GuideFrameEncoder, options: Pick<GuideExportOptions, 'onProgress' | 'signal' | 'fps'> = {}) {
  const fps = options.fps ?? GUIDE_FPS, total = Math.ceil(duration * fps);
  try {
    options.onProgress?.({ stage: 'rendering', completed: 0, total });
    for (let index = 0; index < total; index++) {
      options.signal?.throwIfAborted();
      const timing = guideFrameTiming(index, duration, fps);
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

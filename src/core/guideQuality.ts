export type GuideResolution = '720p' | '1080p';
// A minute at 18 Mbps is 135 MB; reserve bounded headroom for variable bitrate.
export const MAX_GUIDE_UPLOAD_BYTES = 192 * 1024 * 1024;
export function guideDimensions(resolution: GuideResolution = '720p', aspectRatio: '16:9' | '9:16' = '16:9') {
  const [long, short] = resolution === '1080p' ? [1920, 1080] : [1280, 720];
  return aspectRatio === '9:16' ? { width: short, height: long } : { width: long, height: short };
}
// Preserve the 720p allocation and scale bitrate with encoded pixels.
export function guideBitrate(width: number, height: number) {
  return Math.round(8_000_000 * width * height / (1280 * 720));
}

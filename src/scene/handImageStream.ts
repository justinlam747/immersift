import type { PhoneSensorFrame, SensorAnalysis } from '../core/phoneSensors';

export interface HandImageSource {
  key: string;
  seq: number;
  time: number;
  rgb: PhoneSensorFrame['rgb'];
  frame?: PhoneSensorFrame;
  analysis?: SensorAnalysis;
}

/** One decode in flight; each successful image replaces the last complete frame. */
export function createHandImageStream() {
  let decoded: { image: HTMLImageElement; source: HandImageSource } | undefined, loading: HTMLImageElement | undefined, failed = '';
  return {
    request(source?: HandImageSource) {
      if (!source || loading || decoded?.source.key === source.key || failed === source.key || decoded && source.time < decoded.source.time) return;
      const image = new Image(); loading = image;
      image.onload = () => { if (loading === image) { decoded = { image, source }; loading = undefined; } };
      image.onerror = () => { if (loading === image) { failed = source.key; loading = undefined; } };
      image.src = 'data:image/jpeg;base64,' + source.rgb.jpeg;
    },
    current() { return decoded; },
    reset() { if (loading) { loading.onload = null; loading.onerror = null; } loading = undefined; decoded = undefined; failed = ''; },
  };
}

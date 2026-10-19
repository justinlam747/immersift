import { BufferTarget, getFirstEncodableVideoCodec, Output, Quality, VideoSample, VideoSampleSource, WebMOutputFormat } from 'mediabunny';
import type { GuideEncodingReply, GuideEncodingRequest } from './guideEncodingProtocol';
import { guideBitrate } from '../core/guideQuality';

// Each export has its own worker. The caller awaits every frame acknowledgement,
// so decoded frames cannot accumulate while encoding is slower than rendering.
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<GuideEncodingRequest>) => void) | null;
  postMessage: (message: GuideEncodingReply, transfer?: Transferable[]) => void;
};
let output: Output<WebMOutputFormat, BufferTarget> | undefined;
let source: VideoSampleSource | undefined;
let work = Promise.resolve();
scope.onmessage = event => {
  const message = event.data;
  work = work.then(async () => {
    try {
      if (message.command === 'start') {
        if (typeof VideoEncoder === 'undefined') { scope.postMessage({ id: message.id, available: false }); return; }
        const quality = new Quality({ bitrate: guideBitrate(message.width, message.height) });
        const codec = await getFirstEncodableVideoCodec(['vp8', 'vp9'], { width: message.width, height: message.height, frameRate: message.fps, quality });
        if (!codec) { scope.postMessage({ id: message.id, available: false }); return; }
        output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
        source = new VideoSampleSource({ codec, quality, latencyMode: 'quality', keyFrameInterval: 2 });
        output.addVideoTrack(source, { frameRate: message.fps });
        await output.start();
        scope.postMessage({ id: message.id, available: true });
      } else if (message.command === 'frame') {
        if (!source) throw new Error('Guide encoder is not ready.');
        const sample = new VideoSample(message.frame);
        try { await source.add(sample); } finally { sample.close(); }
        scope.postMessage({ id: message.id });
      } else {
        if (!output || !source) throw new Error('Guide encoder is not ready.');
        source.close(); await output.finalize();
        const buffer = output.target.buffer;
        if (!buffer?.byteLength) throw new Error('The guide encoding was empty.');
        scope.postMessage({ id: message.id, buffer, mimeType: output.format.mimeType }, [buffer]);
      }
    } catch (error) {
      if (message.command === 'frame') message.frame.close();
      await output?.cancel().catch(() => {});
      scope.postMessage({ id: message.id, error: error instanceof Error ? error.message : 'The browser could not encode this guide.' });
    }
  });
};

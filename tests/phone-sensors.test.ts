import { describe, expect, it } from 'vitest';
import { decodeSensorDepth, decodeSilhouette, handSilhouetteSchema, phoneSensorFrameSchema, phoneSensorVideoSchema, sensorAnalysisSchema,
  type PhoneSensorFrame } from '../src/core/phoneSensors';

function depthBytes(values: number[]) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes.toString('base64');
}
function frame(): PhoneSensorFrame {
  return { type: 'sensor-frame', version: 1, seq: 3, time: 10,
    hands: { type: 'hands', version: 1, seq: 3, time: 10, status: 'tracking', hands: [],
      intrinsics: [1, 1, .5, .5], cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] },
    rgb: { width: 640, height: 480, jpeg: Buffer.from([255, 216, 255, 217]).toString('base64') },
    depth: { width: 2, height: 2, metres: depthBytes([.4, .6, 0, 1.2]), confidence: Buffer.from([2, 1, 0, 2]).toString('base64') } };
}
describe('synchronized phone sensor protocol', () => {
  it('validates independent RGB captures without attaching landmarks from another capture', () => {
    const video = { type: 'sensor-video', version: 1, seq: 20, time: 10.5, rgb: frame().rgb };
    expect(phoneSensorVideoSchema.parse(video)).toEqual(video);
    expect(phoneSensorVideoSchema.safeParse({ ...video, hands: frame().hands }).success).toBe(false);
    expect(phoneSensorVideoSchema.safeParse({ ...video, rgb: { ...video.rgb, jpeg: 'AQIDBA==' } }).success).toBe(false);
    const camera = { intrinsics: frame().hands.intrinsics, cameraPosition: frame().hands.cameraPosition,
      cameraQuaternion: frame().hands.cameraQuaternion };
    expect(phoneSensorVideoSchema.parse({ ...video, camera, depth: frame().depth }).camera).toEqual(camera);
    expect(phoneSensorVideoSchema.safeParse({ ...video, camera: { ...camera, cameraQuaternion: [0, 0, 0, 2] } }).success).toBe(false);
    expect(phoneSensorVideoSchema.safeParse({ ...video, depth: { ...frame().depth, width: 3 } }).success).toBe(false);
  });
  it('decodes little-endian axial depth independently of the host byte order', () => {
    const parsed = phoneSensorFrameSchema.parse(frame()), decoded = decodeSensorDepth(parsed.depth!);
    expect([...decoded.metres]).toEqual([expect.closeTo(.4, 6), expect.closeTo(.6, 6), 0, expect.closeTo(1.2, 6)]);
    expect([...decoded.confidence]).toEqual([2, 1, 0, 2]);
    expect(phoneSensorFrameSchema.safeParse({ ...frame(), depth: undefined }).success).toBe(true);
  });
  it('rejects cross-frame hand metadata, invalid encodings and mismatched image dimensions', () => {
    const valid = frame();
    for (const invalid of [
      { ...valid, seq: 4 }, { ...valid, time: 10.1 },
      { ...valid, rgb: { ...valid.rgb, jpeg: 'not an image' } },
      { ...valid, rgb: { ...valid.rgb, width: 641 } },
      { ...valid, depth: { ...valid.depth, width: 3 } },
      { ...valid, depth: { ...valid.depth, metres: 'AQ==' } },
      { ...valid, depth: { ...valid.depth, confidence: 'AQ==' } },
    ]) expect(phoneSensorFrameSchema.safeParse(invalid).success).toBe(false);
  });
  it('rejects nonfinite, negative and implausible depth and unsupported confidence', () => {
    const valid = frame();
    for (const value of [NaN, Infinity, -1, 20.1])
      expect(phoneSensorFrameSchema.safeParse({ ...valid, depth: { ...valid.depth, metres: depthBytes([value, .6, 0, 1.2]) } }).success).toBe(false);
    for (const levels of [[3, 1, 0, 2], [2, 1, 2, 2]])
      expect(phoneSensorFrameSchema.safeParse({ ...valid, depth: { ...valid.depth, confidence: Buffer.from(levels).toString('base64') } }).success).toBe(false);
  });
  it('reconstructs alternating RLE mask runs including a foreground first pixel', () => {
    const mask = handSilhouetteSchema.parse({ side: 'Left', width: 3, height: 2, runs: [0, 2, 2, 2], score: .9 });
    expect([...decodeSilhouette(mask)]).toEqual([1, 1, 0, 0, 1, 1]);
    for (const runs of [[2, 2], [0, 0, 6], [7], [-1, 7]])
      expect(handSilhouetteSchema.safeParse({ ...mask, runs }).success).toBe(false);
    expect(handSilhouetteSchema.safeParse({ ...mask, width: 257, runs: [257 * 2] }).success).toBe(false);
  });
  it('retains capture identifiers on analysis and rejects duplicate silhouette identities', () => {
    const mask = { side: 'Left', width: 2, height: 2, runs: [1, 3], score: .9 };
    const analysis = { seq: 3, time: 10, masks: [mask], inferenceMs: 8.5, model: 'sam2.1-tiny' };
    expect(sensorAnalysisSchema.parse(analysis)).toEqual(analysis);
    expect(sensorAnalysisSchema.safeParse({ ...analysis, masks: [mask, mask] }).success).toBe(false);
    expect(sensorAnalysisSchema.safeParse({ ...analysis, inferenceMs: NaN }).success).toBe(false);
    expect(sensorAnalysisSchema.safeParse({ ...analysis, model: 'landmark-polygon' }).success).toBe(false);
  });
});

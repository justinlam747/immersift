import { describe, expect, it } from 'vitest';
import { createHandSceneMap, HAND_SCENE_MAX_PATH, HAND_SCENE_MAX_POINTS, type HandSceneCapture } from '../src/core/handSceneMap';
import { toQuaternion } from '../src/core/project';

function depth(values: number[], width: number, confidence = values.map(() => 2)) {
  const bytes = Buffer.alloc(values.length * 4); values.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return { width, height: values.length / width, metres: bytes.toString('base64'), confidence: Buffer.from(confidence).toString('base64') };
}
const capture = (changes: Partial<HandSceneCapture> = {}): HandSceneCapture => ({ seq: 0, time: 0,
  camera: { intrinsics: [1, 1, .5, .5], cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1] }, ...changes });

describe('observed AR world depth inspector', () => {
  it('unprojects axial depth into AR metres with camera translation and orientation', () => {
    const map = createHandSceneMap();
    const frame = capture({ camera: { intrinsics: [1, 1, .5, .5], cameraPosition: [2, 1.5, 3], cameraQuaternion: toQuaternion([0, 90, 0]).toArray() }, depth: depth([.6], 1) });
    expect(map.observe(frame)).toBe(true);
    const state = map.snapshot();
    expect(state.points[0][0]).toBeCloseTo(1.4, 6); expect(state.points[0][1]).toBe(1.5); expect(state.points[0][2]).toBeCloseTo(3, 6);
    expect(state.camera!.forward[0]).toBeCloseTo(-1, 6); expect(state.path).toEqual([[2, 1.5, 3]]);
  });

  it('uses pixel centres and intrinsics to place an observed wall at its correct physical size', () => {
    const map = createHandSceneMap(); map.observe(capture({ depth: depth([2, 2, 2, 2], 2) }));
    const points = map.snapshot().points;
    expect(points).toEqual([[-.5, .5, -2], [.5, .5, -2], [-.5, -.5, -2], [.5, -.5, -2]]);
  });

  it('includes only high-confidence observed depth and rejects holes, background ranges and invalid camera frames', () => {
    const map = createHandSceneMap(); map.observe(capture({ depth: depth([.6, .7, .8, 0, NaN, 7], 6, [2, 1, 0, 2, 2, 2]) }));
    expect(map.snapshot().points).toHaveLength(1);
    expect(map.observe(capture({ seq: 1, time: 1, camera: { ...capture().camera, intrinsics: [0, 1, .5, .5] } }))).toBe(false);
    expect(map.observe(capture({ seq: 1, time: 1, camera: { ...capture().camera, cameraPosition: [NaN, 0, 0] } }))).toBe(false);
    expect(map.observe(capture({ seq: 1, time: 1, camera: { ...capture().camera, cameraQuaternion: [0, 0, 0, 0] } }))).toBe(false);
    expect(map.snapshot().path).toEqual([[0, 0, 0]]);
  });

  it('never adds a duplicate or stale capture and keeps a stationary camera path stable', () => {
    const map = createHandSceneMap(), frame = capture({ depth: depth([1], 1) }); map.observe(frame);
    expect(map.observe(frame)).toBe(false); expect(map.observe(capture({ seq: 1, time: 0 }))).toBe(false);
    expect(map.observe(capture({ seq: 1, time: 1 }))).toBe(true);
    expect(map.observe(capture({ seq: 0, time: 2 }))).toBe(false);
    expect(map.snapshot().points).toHaveLength(1); expect(map.snapshot().path).toHaveLength(1);
  });

  it('shares one AR clock while keeping video and landmark sequence counters independent', () => {
    const map = createHandSceneMap();
    expect(map.observe(capture({ seq: 100, time: 1, source: 'video' }))).toBe(true);
    expect(map.observe(capture({ seq: 10, time: 1, source: 'hands' }))).toBe(false);
    expect(map.observe(capture({ seq: 11, time: 1.05, source: 'hands', depth: depth([1], 1) }))).toBe(true);
    expect(map.observe(capture({ seq: 101, time: 1.06, source: 'video' }))).toBe(true);
    expect(map.snapshot().points).toHaveLength(1);
  });

  it('bounds retained surfaces and camera history and starts a new AR session cleanly', () => {
    const map = createHandSceneMap();
    for (let frame = 0; frame < 350; frame++) map.observe(capture({ seq: frame, time: frame / 30,
      camera: { ...capture().camera, cameraPosition: [frame * .01, 0, 0] }, depth: depth(Array(64).fill(1), 8) }));
    expect(map.snapshot().path).toHaveLength(HAND_SCENE_MAX_PATH); expect(map.snapshot().points).toHaveLength(HAND_SCENE_MAX_POINTS);
    expect(map.snapshot().path.at(-1)![0]).toBeCloseTo(3.49);
    map.reset(); expect(map.snapshot()).toEqual({ points: [], path: [], camera: undefined });
    expect(map.observe(capture())).toBe(true); expect(map.snapshot().points).toHaveLength(0);
  });
});

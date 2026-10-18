import { describe, expect, it } from 'vitest';
import {
  BONES, CAMERA_ID, HUMANOID_ID, makeCamera, makeObject, makeProject, sample, sampleTrack,
  type AnimationClip, type Channel, type Project, type Track, type Vec3,
} from '../src/core/project';
import { createSceneSampler } from '../src/core/sceneSampler';

const channels: Channel[] = ['position', 'rotation', 'scale'];
function linearTrack(objectId: string, target: string, channel: Channel, duration = 4): Track {
  return { objectId, target, channel, keys: [
    { id: `${objectId}-${target}-${channel}-first`, time: 0, value: channel === 'scale' ? [1, 1, 1] : [0, 0, 0], ease: 'linear' },
    { id: `${objectId}-${target}-${channel}-last`, time: duration, value: channel === 'scale' ? [2, 3, 4] : [8, 360, -180], ease: 'smooth' },
  ] };
}
function expectParity(project: Project, times: number[]) {
  const scene = createSceneSampler(project);
  const ids = [...project.objects.map(object => object.id), CAMERA_ID, ...project.cameras?.map(camera => camera.id) ?? [], 'missing'];
  for (const time of times) {
    const frame = scene(time);
    for (const id of ids) for (const target of ['model', ...BONES.map(bone => bone.id)]) for (const channel of channels)
      expect(frame(target, channel, id), `${id}/${target}/${channel} at ${time}`).toEqual(sample(project, target, channel, time, id));
    expect(frame('model', 'position')).toEqual(sample(project, 'model', 'position', time));
  }
}

describe('compiled scene sampling', () => {
  it('preserves static poses, global offsets, bone defaults and both camera types', () => {
    const project = makeProject();
    project.objects[0].pose = { head: [12, -20, 7], 'arm.L': [0, 0, 45] };
    project.objects[0].globalPosition = [10, -2, 4];
    project.objects.push({ ...makeObject('box'), id: 'box', position: [2, 3, 4], rotation: [5, 6, 7], scale: [2, 2, 2], hidden: true });
    project.camera = makeCamera();
    project.cameras = [{ id: 'camera-two', name: 'Second camera', position: [-3, 5, 9], rotation: [10, 20, 30] }];
    expectParity(project, [-1, 0, 2.5, 5, 6]);
    const value = createSceneSampler(project)(2)('head', 'rotation');
    value[0] = 999;
    expect(project.objects[0].pose.head).toEqual([12, -20, 7]);
  });

  it('matches dense raw tracks, velocity holds, duration limits, routes and value handles', () => {
    const project = { ...makeProject(), duration: 10, camera: makeCamera() };
    project.cameras = [{ id: 'camera-two', name: 'Second camera', position: [3, 4, 5], rotation: [0, 0, 0] }];
    project.objects.push({ ...makeObject('box'), id: 'box', globalPosition: [-2, 3, 1] });
    const position = linearTrack(HUMANOID_ID, 'model', 'position', 10);
    position.keys = Array.from({ length: 301 }, (_, i) => ({ id: `dense-${i}`, time: i / 30, value: [i / 3, Math.sin(i), -i] as Vec3, ease: 'linear' }));
    const routed = linearTrack(HUMANOID_ID, 'head', 'rotation');
    routed.keys[1].rotationPath = [[0, 0, 0], [90, 180, -90], [8, 360, -180]];
    const handled = linearTrack(HUMANOID_ID, 'model', 'rotation');
    handled.keys[0].ease = 'ease-in';
    handled.keys[0].easePower = 3;
    handled.keys[0].valueHandles = { out: [.8, null, .2] };
    handled.keys[1].valueHandles = { in: [.1, .7, null] };
    project.tracks = [position, routed, handled, linearTrack('box', 'model', 'position'), linearTrack(CAMERA_ID, 'model', 'rotation'), linearTrack('camera-two', 'model', 'position')];
    project.velocities = [
      { objectId: HUMANOID_ID, duration: 4, keys: [{ id: 'a', time: 0, speed: 1 }, { id: 'b', time: 1, speed: 0 }, { id: 'c', time: 3, speed: 0 }, { id: 'd', time: 4, speed: 1 }] },
      { objectId: 'box', keys: [{ id: 'box-stop', time: 0, speed: 0 }] },
      { objectId: 'camera-two', duration: 4, keys: [{ id: 'camera-slow', time: 0, speed: 0 }, { id: 'camera-fast', time: 4, speed: 2 }] },
    ];
    expectParity(project, [-1, ...Array.from({ length: 301 }, (_, i) => i / 30), 4 + 1e-8, 11]);
  });

  it('holds clipped end poses in gaps and resolves independent source windows for each object', () => {
    const project: Project = { ...makeProject(), duration: 10, camera: makeCamera() };
    project.objects[0].globalPosition = [1, 2, 3];
    project.objects[0].pose = { head: [9, 8, 7] };
    project.objects.push({ ...makeObject('box'), id: 'box' });
    project.tracks = [linearTrack(HUMANOID_ID, 'model', 'position', 10), linearTrack(HUMANOID_ID, 'head', 'rotation', 10)];
    const makeClip = (id: string, objectId: string, start: number): AnimationClip => ({
      id, name: id, objectId, source: 'edited', start, duration: 2, sourceDuration: 4, sourceStart: 1, sourceEnd: 3,
      tracks: [linearTrack(objectId, 'model', 'position'), linearTrack(objectId, 'model', 'rotation')],
      velocityKeys: [{ id: `${id}-slow`, time: 0, speed: 0 }, { id: `${id}-fast`, time: 4, speed: 2 }],
      velocityWindow: { start: .5, end: 3.5, from: 1, to: 3 },
    });
    project.clips = [
      { ...makeClip('later', HUMANOID_ID, 6), tracks: [] },
      makeClip('box-motion', 'box', 2), makeClip('camera-motion', CAMERA_ID, 3), makeClip('first', HUMANOID_ID, 1),
    ];
    expectParity(project, [-1, ...Array.from({ length: 301 }, (_, i) => i / 30), 1 - 1e-8, 6 - 1e-8, 11]);
    const scene = createSceneSampler(project);
    expect(scene(3)('model', 'position')).toEqual(scene(5)('model', 'position'));
    expect(scene(6)('head', 'rotation')).toEqual([9, 8, 7]);
  });

  it('keeps frame samplers independent when seeking and recompiles mutable authoring drafts', () => {
    const project = makeProject();
    project.tracks = [linearTrack(HUMANOID_ID, 'model', 'position')];
    const scene = createSceneSampler(project), early = scene(1), late = scene(3);
    expect(late('model', 'position')).toEqual([6, 270, -135]);
    expect(early('model', 'position')).toEqual([2, 90, -45]);
    project.objects.push({ ...makeObject('box'), id: 'new-box', position: [1, 2, 3] });
    expect(createSceneSampler(project)(1)('model', 'position', 'new-box')).toEqual([1, 2, 3]);
  });
});

describe('keyframe interval lookup', () => {
  it('handles exact keys, adjacent intervals and endpoint holds in a dense track', () => {
    const track = linearTrack(HUMANOID_ID, 'model', 'position', 10);
    track.keys = Array.from({ length: 301 }, (_, i) => ({ id: `dense-${i}`, time: i / 30, value: [i, -i, i * 2] as Vec3, ease: 'linear' }));
    expect(sampleTrack(track, -1, [9, 9, 9])).toEqual(track.keys[0].value);
    expect(sampleTrack(track, 11, [9, 9, 9])).toEqual([300, -300, 600]);
    for (let i = 0; i < track.keys.length; i++) {
      expect(sampleTrack(track, i / 30, [0, 0, 0])).toEqual(track.keys[i].value);
      if (i === track.keys.length - 1) continue;
      const midpoint = (track.keys[i].time + track.keys[i + 1].time) / 2;
      sampleTrack(track, midpoint, [0, 0, 0]).forEach((value, axis) =>
        expect(value).toBeCloseTo((track.keys[i].value[axis] + track.keys[i + 1].value[axis]) / 2, 10));
    }
  });
});


describe('compiled rotation routes', () => {
  function routedProject(path: Vec3[]): Project {
    const project = makeProject(), track = linearTrack(HUMANOID_ID, 'head', 'rotation');
    track.keys[0].value = [...path[0]];
    track.keys[1].value = [...path[path.length - 1]];
    track.keys[1].rotationPath = path;
    project.tracks = [track];
    return project;
  }
  function expectRouteParity(project: Project, times: number[]) {
    const scene = createSceneSampler(project);
    for (const time of times) {
      const expected = sample(project, 'head', 'rotation', time), actual = scene(time)('head', 'rotation');
      actual.forEach((value, axis) => expect(value, `axis ${axis} at ${time}`).toBeCloseTo(expected[axis], 7));
    }
  }

  it('preserves dense routed rotations through forward playback, backward seeks, holds and eased value handles', () => {
    const path = Array.from({ length: 513 }, (_, index) => [Math.sin(index / 13) * 40, index * 3, Math.cos(index / 17) * 25] as Vec3);
    const project = routedProject(path), track = project.tracks[0];
    track.keys[0].ease = 'ease-in'; track.keys[0].easePower = 3;
    track.keys[0].valueHandles = { out: [.8, null, .2] };
    track.keys[1].valueHandles = { in: [.1, .7, null] };
    const times = Array.from({ length: 121 }, (_, index) => index / 30);
    expectRouteParity(project, [-1, ...times, ...times.reverse(), 4, 6]);
    project.tracks = [];
    project.clips = [{ id: 'route', name: 'Route', source: 'edited', objectId: HUMANOID_ID, start: 1, duration: 2, sourceDuration: 4, sourceStart: .5, sourceEnd: 3.5, tracks: [track],
      velocityKeys: [{ id: 'slow', time: 0, speed: 0 }, { id: 'fast', time: 4, speed: 2 }] }];
    expectRouteParity(project, [0, 1, 1.1, 2, 3, 5, 2.5, 1.3, 1]);
  });

  it('retains full turns and the existing zero-length segment behavior', () => {
    const times = [-1, 0, .01, .5, 1, 2, 3, 3.99, 4, 5];
    for (const path of [
      [[0, 0, 0], [0, 90, 0], [0, 90, 0], [0, 180, 0], [0, 360, 0], [0, 540, 0], [0, 720, 0]],
      [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
      [[0, 0, 0], [0, 360, 0], [0, 720, 0]],
      [[0, 0, 0], [0, 0, 0], [0, 90, 0], [0, 90, 0]],
    ] as Vec3[][]) expectRouteParity(routedProject(path), times);
  });

  it('bounds route reads after compilation rather than rebuilding all 4096 points per frame', () => {
    let reads = 0;
    const path = new Proxy(Array.from({ length: 4096 }, (_, index) => [Math.sin(index) * 5, index / 4, 0] as Vec3), {
      get(target, key, receiver) { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); },
    });
    const project = routedProject(path), scene = createSceneSampler(project);
    reads = 0;
    for (const time of [.1, 2.5, 1, 3.8]) scene(time)('head', 'rotation');
    expect(reads).toBeLessThan(40);
  });

  it('keeps mutable authoring samples fresh and rebuilds compiled routes after an edit', () => {
    const project = routedProject([[0, 0, 0], [0, 90, 0], [0, 180, 0]]);
    const before = sample(project, 'head', 'rotation', 1);
    const previous = createSceneSampler(project)(1)('head', 'rotation');
    previous[0] = 999;
    project.tracks[0].keys[1].rotationPath![1] = [45, -90, 30];
    expect(sample(project, 'head', 'rotation', 1)).not.toEqual(before);
    expectRouteParity(project, [.1, 1, 2, 3]);
    expect(project.tracks[0].keys[1].rotationPath![0]).toEqual([0, 0, 0]);
  });
});

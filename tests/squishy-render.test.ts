import { describe, expect, it } from 'vitest';
import { BufferAttribute, PerspectiveCamera, Vector3 } from 'three';
import { makeObject, makeProject } from '../src/core/project';
import { insertClip } from '../src/core/clips';
import { makeSquishAnimation, makeSquishyBall, sampleSquish } from '../src/core/squishyBall';
import { createProp } from '../src/scene/prop';
import { sampleGuideScene } from '../src/scene/guideScene';

const ball = () => makeSquishyBall();
const positions = (prop: ReturnType<typeof createProp>) => Array.from(prop.meshes[0].geometry.getAttribute('position').array);

describe('squishy prop lattice rendering', () => {
  it('dents the touched surface, bulges sideways and maintains finite normals and bounds', () => {
    const prop = createProp(ball()), mesh = prop.meshes[0], geometry = mesh.geometry;
    const rest = positions(prop), before = new Vector3(), after = new Vector3();
    try {
      let front = 0;
      for (let index = 0; index < rest.length / 3; index++) if (rest[index * 3 + 2] > rest[front * 3 + 2]) front = index;
      before.fromArray(rest, front * 3);
      prop.deform({ point: [0, 0, 1], amount: .65 });
      after.fromBufferAttribute(geometry.getAttribute('position'), front);
      expect(before.z - after.z).toBeGreaterThan(.08);
      expect(after.z).toBeGreaterThan(-.5);
      expect(Math.max(...positions(prop).filter((_, index) => index % 3 === 0))).toBeGreaterThan(.5);
      expect(positions(prop).every(Number.isFinite)).toBe(true);
      const normals = geometry.getAttribute('normal');
      for (let index = 0; index < normals.count; index++) expect(new Vector3().fromBufferAttribute(normals, index).length()).toBeCloseTo(1, 5);
      expect(geometry.boundingBox!.containsPoint(after)).toBe(true);
      expect(geometry.boundingSphere!.containsPoint(after)).toBe(true);
    } finally { prop.dispose(); }
  });

  it('applies every pose from rest and restores exact original vertices and normals on release', () => {
    const prop = createProp(ball()), geometry = prop.meshes[0].geometry;
    const rest = positions(prop), normals = Array.from(geometry.getAttribute('normal').array);
    try {
      prop.deform({ point: [0, 0, 1], amount: .4 }); const first = positions(prop);
      for (let index = 0; index < 20; index++) prop.deform({ point: [0, 0, 1], amount: .4 });
      expect(positions(prop)).toEqual(first);
      prop.deform({ point: [1, 0, 0], amount: .5 });
      prop.deform({ point: [0, 0, 1], amount: .4 });
      expect(positions(prop)).toEqual(first);
      prop.deform(undefined);
      expect(positions(prop)).toEqual(rest);
      expect(Array.from(geometry.getAttribute('normal').array)).toEqual(normals);
      const version = (geometry.getAttribute('position') as BufferAttribute).version;
      prop.deform(undefined);
      expect((geometry.getAttribute('position') as BufferAttribute).version).toBe(version);
    } finally { prop.dispose(); }
  });

  it('owns deformation geometry per instance and leaves ordinary props rigid', () => {
    const object = ball(), first = createProp(object), second = createProp(object), rigid = createProp(makeObject('box'));
    const rest = positions(second), rigidRest = positions(rigid);
    try {
      expect(first.meshes[0].geometry).not.toBe(second.meshes[0].geometry);
      first.deform({ point: [1, 0, 0], amount: .65 });
      expect(positions(first)).not.toEqual(rest);
      expect(positions(second)).toEqual(rest);
      rigid.deform({ point: [1, 0, 0], amount: .65 });
      expect(positions(rigid)).toEqual(rigidRest);
      first.dispose();
      second.deform({ point: [-1, 0, 0], amount: .5 });
      expect(positions(second)).not.toEqual(rest);
    } finally { second.dispose(); rigid.dispose(); }
  });

  it('replays the same recorded deformation in the owned export scene and restores it when seeking', () => {
    const object = makeSquishyBall(), project = insertClip({ ...makeProject(), objects: [object] },
      makeSquishAnimation(object, 2, [{ time: 0, point: [0, 0, 1], amount: 0 }, { time: 1, point: [0, 0, 1], amount: .65 }, { time: 2, point: [0, 0, 1], amount: 0 }]), object.id, 0);
    const original = structuredClone(project), live = createProp(object), exported = createProp(object), rest = positions(exported);
    const objects = { models: new Map(), props: new Map([[object.id, exported]]) };
    try {
      live.deform(sampleSquish(project, 1, object.id));
      sampleGuideScene(project, 1, objects, new PerspectiveCamera());
      expect(positions(exported)).toEqual(positions(live));
      expect(positions(exported)).not.toEqual(rest);
      sampleGuideScene(project, 0, objects, new PerspectiveCamera());
      expect(positions(exported)).toEqual(rest);
      expect(positions(live)).not.toEqual(rest);
      expect(project).toEqual(original);
    } finally { live.dispose(); exported.dispose(); }
  });
});

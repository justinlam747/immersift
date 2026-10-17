import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { handArticulation } from '../src/core/handPose';
import { smoothArticulation } from '../src/core/phoneHands';
import type { Vec3 } from '../src/core/project';
import { buildMannequin } from '../src/scene/mannequin';
import { createHandRetargeter } from '../src/scene/handRetarget';

const intrinsics = [1, 1, .5, .5] as const;
function thumbPose(side: 'Left' | 'Right', opposition = 0, curls: Vec3 = [0, 0, 0], depthNoise = 0) {
  const roots = [[.04, .025], [.035, .08], [0, .085], [-.025, .075], [-.045, .065]];
  const points = Array.from({ length: 21 }, () => new Vector3());
  roots.forEach(([x, y], finger) => {
    const root = 1 + finger * 4, direction = new Vector3(x, y, 0).normalize();
    if (finger === 0) direction.applyAxisAngle(new Vector3(0, 0, 1), opposition);
    const hinge = new Vector3(-direction.y, direction.x, 0);
    points[root].set(x, y, 0);
    for (let joint = 0; joint < 3; joint++) {
      if (finger === 0) direction.applyAxisAngle(hinge, curls[joint]);
      points[root + joint + 1].copy(points[root + joint]).addScaledVector(direction, .025 - joint * .004);
      if (finger === 0) points[root + joint + 1].z += depthNoise * (joint + 1);
    }
  });
  if (side === 'Right') points.forEach(point => { point.x *= -1; });
  const world = points.map(point => [point.x, -point.y, -point.z] as Vec3);
  const image = points.map(point => [.5 + point.x, .7 - point.y, -point.z] as Vec3);
  return { pose: handArticulation(image, intrinsics, side, world)!, points };
}
async function model() {
  const bytes = await readFile('public/models/humanoid.glb');
  return buildMannequin((await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene);
}

describe('thumb opposition and flexion', () => {
  it.each(['Left', 'Right'] as const)('moves the actual %s thumb across the palm with its observed base direction', async side => {
    const rig = await model(), suffix = side === 'Left' ? 'L' : 'R', other = suffix === 'L' ? 'R' : 'L';
    try {
      const oppositeBefore = rig.bones.get(`finger.thumb.2.${other}`)!.quaternion.clone();
      rig.handRetarget.apply(suffix, thumbPose(side).pose);
      const before = rig.bones.get(`finger.thumb.3.${suffix}`)!.getWorldPosition(new Vector3());
      const { pose, points } = thumbPose(side, Math.PI / 3, [.2, .3, .4]);
      rig.handRetarget.apply(suffix, pose);
      const base = rig.bones.get(`finger.thumb.1.${suffix}`)!.getWorldPosition(new Vector3());
      const middle = rig.bones.get(`finger.thumb.2.${suffix}`)!.getWorldPosition(new Vector3());
      const tip = rig.bones.get(`finger.thumb.3.${suffix}`)!.getWorldPosition(new Vector3());
      expect(tip.distanceTo(before)).toBeGreaterThan(.025);
      expect(middle.clone().sub(base).normalize().angleTo(points[2].clone().sub(points[1]).normalize())).toBeLessThan(.00001);
      expect(tip.clone().sub(middle).normalize().angleTo(points[3].clone().sub(points[2]).normalize())).toBeLessThan(.00001);
      pose.curls.thumb.forEach((value, joint) => expect(value).toBeCloseTo([.2, .3, .4][joint], 5));
      expect(rig.bones.get(`finger.thumb.2.${other}`)!.quaternion.angleTo(oppositeBefore)).toBeLessThan(.00001);
    } finally { rig.dispose(); }
  });

  it.each(['Left', 'Right'] as const)('does not turn submillimetre noise into a closed %s thumb at 90 degree opposition', async side => {
    const rig = await model(), suffix = side === 'Left' ? 'L' : 'R';
    try {
      const a = thumbPose(side, Math.PI / 2, [0, 0, 0], -.0001).pose;
      const b = thumbPose(side, Math.PI / 2, [0, 0, 0], .0001).pose;
      a.curls.thumb.forEach((value, joint) => expect(Math.abs(value - b.curls.thumb[joint])).toBeLessThan(.02));
      rig.handRetarget.apply(suffix, a);
      const before = rig.bones.get(`finger.thumb.3.${suffix}`)!.getWorldPosition(new Vector3());
      rig.handRetarget.apply(suffix, b);
      expect(before.distanceTo(rig.bones.get(`finger.thumb.3.${suffix}`)!.getWorldPosition(new Vector3()))).toBeLessThan(.002);
    } finally { rig.dispose(); }
  });

  it('smooths thumb direction alongside curl and palm rotation', () => {
    const open = thumbPose('Left').pose, opposed = thumbPose('Left', Math.PI / 3).pose;
    const result = smoothArticulation(opposed, open, .25);
    expect(result.thumbDirection).toBeDefined();
    const initial = new Vector3(...open.thumbDirection!), target = new Vector3(...opposed.thumbDirection!);
    const current = new Vector3(...result.thumbDirection!);
    expect(current.length()).toBeCloseTo(1);
    expect(initial.angleTo(current)).toBeCloseTo(initial.angleTo(target) * .25, 6);
    expect(smoothArticulation({ curls: open.curls }, opposed, .25).thumbDirection).toBeUndefined();
  });

  it('preserves authored thumb rotations when the thumb was unobserved or its rig chain is incomplete', async () => {
    const rig = await model();
    try {
      const bone = rig.bones.get('finger.thumb.1.L')!;
      bone.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), .4);
      const authored = bone.quaternion.clone(), pose = thumbPose('Left', Math.PI / 3).pose;
      rig.handRetarget.apply('L', { ...pose, trackedFingers: ['index', 'middle', 'ring', 'pinky'] });
      expect(bone.quaternion.angleTo(authored)).toBeLessThan(.00001);
      const bones = new Map(rig.bones); bones.delete('finger.thumb.3.L');
      const retarget = createHandRetargeter(bones);
      retarget.apply('L', pose);
      expect(bone.quaternion.angleTo(authored)).toBeLessThan(.00001);
    } finally { rig.dispose(); }
  });
});

import { AnimationClip, Bone, Group, NumberKeyframeTrack, VectorKeyframeTrack } from 'three';

// A small SMPL-H-shaped performance exercises retargeting without a paid FBX request.
export function motionFixture() {
  const root = new Group(), nodes = new Map<string, Bone>();
  const bone = (name: string, parent: string | null, position: [number, number, number]) => {
    const value = new Bone(); value.name = name; value.position.fromArray(position);
    (parent ? nodes.get(parent)! : root).add(value); nodes.set(name, value);
  };
  bone('Pelvis', null, [0, 1, 0]); bone('Spine1', 'Pelvis', [0, .15, 0]);
  bone('Spine2', 'Spine1', [0, .15, 0]); bone('Spine3', 'Spine2', [0, .15, 0]);
  bone('Neck', 'Spine3', [0, .15, 0]); bone('Head', 'Neck', [0, .15, 0]);
  for (const [side, sign] of [['L', 1], ['R', -1]] as const) {
    bone(`${side}_Shoulder`, 'Spine3', [sign * .2, .05, 0]);
    bone(`${side}_Elbow`, `${side}_Shoulder`, [sign * .3, 0, 0]);
    bone(`${side}_Wrist`, `${side}_Elbow`, [sign * .25, 0, 0]);
    bone(`${side}_Middle1`, `${side}_Wrist`, [sign * .08, 0, 0]);
    bone(`${side}_Hip`, 'Pelvis', [sign * .1, -.05, 0]);
    bone(`${side}_Knee`, `${side}_Hip`, [0, -.45, 0]);
    bone(`${side}_Ankle`, `${side}_Knee`, [0, -.45, 0]);
    bone(`${side}_Foot`, `${side}_Ankle`, [0, -.05, .12]);
  }
  root.animations = [new AnimationClip('Walk and wave', 2, [
    new VectorKeyframeTrack('Pelvis.position', [0, 1, 2], [0, 1, 0, 0, 1, .3, 0, 1, .6]),
    new NumberKeyframeTrack('L_Shoulder.rotation[z]', [0, 1, 2], [0, .5, 0]),
  ])];
  return root;
}

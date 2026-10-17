import { expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createHandPoseConstraints, constrainWristSwing } from '../src/core/handConstraints';
import { FINGERS } from '../src/core/fingerRig';
import { FINGER_FLEXION_LIMITS, type HandArticulation } from '../src/core/handPose';

const identity = new Quaternion(), rollAxis = new Vector3(0, 1, 0);
function pose(rotation = identity, curl = 0): HandArticulation {
  return { curls: Object.fromEntries(FINGERS.map(finger => [finger, [curl, curl, curl]])) as HandArticulation['curls'],
    palmQuaternion: rotation.toArray(), thumbDirection: [.8, .6, 0], trackedFingers: [...FINGERS] };
}
const palm = (value: HandArticulation) => new Quaternion(...value.palmQuaternion!);

it('rejects an isolated palm inversion before filtering and resumes the original orientation', () => {
  const constraints = createHandPoseConstraints(), first = constraints.constrain(pose(), 0);
  const inversion = new Quaternion().setFromAxisAngle(rollAxis, Math.PI);
  expect(palm(constraints.constrain(pose(inversion), 1 / 30)).angleTo(palm(first))).toBeLessThan(1e-8);
  expect(palm(constraints.constrain(pose(), 2 / 30)).angleTo(identity)).toBeLessThan(1e-8);
});

it('retains a deliberate continuous palm turn while bounding a confirmed orientation discontinuity', () => {
  const constraints = createHandPoseConstraints(); constraints.constrain(pose(), 0);
  for (let frame = 1; frame <= 60; frame++) {
    const requested = new Quaternion().setFromAxisAngle(rollAxis, Math.PI * frame / 60);
    expect(palm(constraints.constrain(pose(requested), frame / 60)).angleTo(requested)).toBeLessThan(1e-7);
  }
  constraints.reset(); constraints.constrain(pose(), 0);
  const inversion = new Quaternion().setFromAxisAngle(rollAxis, Math.PI);
  let previous = identity;
  for (let frame = 1; frame <= 20; frame++) {
    const current = palm(constraints.constrain(pose(inversion), frame / 30));
    expect(current.angleTo(previous)).toBeLessThanOrEqual(8 / 30 + 1e-7);
    previous = current;
  }
  expect(previous.angleTo(inversion)).toBeLessThan(1e-7);
});

it('bounds finger flexion and closure speed while retaining thumb opposition and tracked-finger metadata', () => {
  const constraints = createHandPoseConstraints(), first = constraints.constrain(pose(identity, -1), 0);
  for (const finger of FINGERS) expect(first.curls[finger]).toEqual([0, 0, 0]);
  let current = constraints.constrain(pose(identity, 10), 1 / 30);
  for (const finger of FINGERS) for (const curl of current.curls[finger]) expect(curl).toBeCloseTo(8 / 30);
  for (let frame = 2; frame <= 15; frame++) current = constraints.constrain(pose(identity, 10), frame / 30);
  for (const finger of FINGERS) expect(current.curls[finger]).toEqual([...FINGER_FLEXION_LIMITS[finger]]);
  expect(current.thumbDirection).toEqual([.8, .6, 0]); expect(current.trackedFingers).toEqual(FINGERS);
  constraints.reset();
  expect(constraints.constrain(pose(identity, .7), 10).curls.index).toEqual([.7, .7, .7]);
});

it('limits wrist swing without preventing legal palm roll along the forearm axis', () => {
  const twist = new Quaternion().setFromAxisAngle(rollAxis, Math.PI);
  const swing = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI * 110 / 180);
  const requested = swing.clone().multiply(twist), result = constrainWristSwing(requested, rollAxis);
  const remainingSwing = result.clone().multiply(twist.clone().invert());
  expect(identity.angleTo(remainingSwing)).toBeCloseTo(Math.PI * 75 / 180, 7);
  const expected = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI * 75 / 180).multiply(twist);
  expect(result.angleTo(expected)).toBeLessThan(1e-7);
  expect(constrainWristSwing(twist, rollAxis).angleTo(twist)).toBeLessThan(1e-7);
  const mild = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), .3).multiply(twist);
  expect(constrainWristSwing(mild, rollAxis).angleTo(mild)).toBeLessThan(1e-7);
  expect(requested.angleTo(swing.clone().multiply(twist))).toBeLessThan(1e-7);
});

it('rejects a thumb-only inversion while retaining continuous thumb opposition', () => {
  const constraints = createHandPoseConstraints(), initial = pose();
  constraints.constrain(initial, 0);
  const reversed = { ...pose(), thumbDirection: [-.8, -.6, 0] as [number, number, number] };
  expect(constraints.constrain(reversed, 1 / 30).thumbDirection).toEqual(initial.thumbDirection);
  expect(constraints.constrain(initial, 2 / 30).thumbDirection).toEqual(initial.thumbDirection);
  for (let frame = 3; frame <= 62; frame++) {
    const direction = new Vector3(...initial.thumbDirection!).applyAxisAngle(new Vector3(0, 0, 1), (frame - 2) / 60 * Math.PI / 2);
    const result = constraints.constrain({ ...pose(), thumbDirection: direction.toArray() }, frame / 30);
    expect(new Vector3(...result.thumbDirection!).angleTo(direction)).toBeLessThan(1e-7);
  }
});

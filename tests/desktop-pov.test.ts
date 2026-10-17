import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { BONES, toQuaternion, type Vec3 } from '../src/core/project';
import { createDesktopPov, type DesktopPovAnchor, type DesktopPovInput } from '../src/scene/desktopPov';

const anchor = (changes: Partial<DesktopPovAnchor> = {}): DesktopPovAnchor => ({ objectId: 'humanoid', position: [2, .15, 3], rotation: [0, 0, 0], scale: [1, 1, 1],
  joints: Object.fromEntries(BONES.map(bone => [bone.id, [...bone.rest] as Vec3])), ...changes });
function travel(input: DesktopPovInput, value = anchor(), seconds = 1, fps = 60) {
  const controller = createDesktopPov(); controller.activate(value);
  for (let frame = 0; frame < seconds * fps; frame++) controller.step(1 / fps, input);
  return controller;
}
const distance = (value: ReturnType<typeof createDesktopPov>, start = anchor().position) => new Vector3(...value.pose()!.position).distanceTo(new Vector3(...start));

describe('desktop character POV exploration', () => {
  it('walks from the eyes at an authored heading and scales eye placement to the actual rig', () => {
    const start = anchor({ rotation: [0, 90, 0], scale: [1.2, 2, .8], eyeOffset: [0, 1.9, .12] });
    const controller = createDesktopPov(), first = controller.activate(start);
    const expectedEye = new Vector3(0, 3.8, .096).applyQuaternion(toQuaternion(start.rotation)).add(new Vector3(...start.position));
    expect(new Vector3(...first.view.position).distanceTo(expectedEye)).toBeLessThan(1e-8);
    const cameraForward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...first.view.quaternion));
    expect(cameraForward.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-7);
    for (let frame = 0; frame < 60; frame++) controller.step(1 / 60, { forward: 1 });
    expect(controller.pose()!.position[0]).toBeCloseTo(start.position[0] + 2.4, 6);
    expect(controller.pose()!.position[1]).toBe(start.position[1]);
    expect(controller.pose()!.position[2]).toBeCloseTo(start.position[2], 6);
  });

  it.each([30, 60, 120])('normalizes diagonal speed and keeps pitch out of ground travel at %s Hz', fps => {
    const straight = travel({ forward: 1 }, anchor(), 1, fps), diagonal = travel({ forward: 1, right: 1 }, anchor(), 1, fps);
    expect(distance(straight)).toBeCloseTo(1.2, 7);
    expect(distance(diagonal)).toBeCloseTo(distance(straight), 7);
    expect(diagonal.pose()!.position[0]).toBeLessThan(anchor().position[0]);
    const tilted = createDesktopPov(); tilted.activate(anchor()); tilted.aim(0, Math.PI / 2);
    for (let frame = 0; frame < fps; frame++) tilted.step(1 / fps, { forward: 1 });
    expect(tilted.pose()!.position).toEqual(straight.pose()!.position);
    expect(tilted.pose()!.phoneAngles.pitch).toBeCloseTo(50 * Math.PI / 180);
    expect(tilted.pose()!.headRotation.every(Number.isFinite)).toBe(true);
  });

  it('steers toward a new view while keeping the neck bounded and carrying the torso through the turn', () => {
    const controller = createDesktopPov(); controller.activate(anchor()); controller.aim(Math.PI / 2, .2);
    const turned = controller.step(1 / 60, { forward: 1 })!;
    expect(turned.position[0]).toBeGreaterThan(anchor().position[0]);
    expect(turned.position[2]).toBeCloseTo(anchor().position[2], 8);
    const body = new Quaternion(...turned.quaternion), head = new Quaternion(...turned.headQuaternion);
    expect(body.angleTo(new Quaternion())).toBeGreaterThan(.4);
    expect(head.angleTo(new Quaternion())).toBeLessThan(1.15);
    for (let frame = 0; frame < 120; frame++) controller.step(1 / 60);
    expect(new Quaternion(...controller.pose()!.quaternion).angleTo(toQuaternion([0, 90, 0]))).toBeLessThan(.001);
    // The composed torso/neck/head pose must retain the exact camera direction.
    const settled = controller.pose()!, composed = new Quaternion(...settled.quaternion);
    for (const id of ['hips', 'spine', 'chest', 'neck']) composed.multiply(toQuaternion(settled.joints[id]));
    composed.multiply(new Quaternion(...settled.headQuaternion)).multiply(toQuaternion([0, 180, 0]));
    expect(composed.angleTo(new Quaternion(...settled.view.quaternion))).toBeLessThan(1e-7);
  });

  it('advances an authored walking cycle with speed, reverses it backward, and settles after releasing movement', () => {
    const forward = travel({ forward: 1 }, anchor(), .5), backward = travel({ forward: -1 }, anchor(), .5), fast = travel({ forward: 1, sprint: true }, anchor(), .5);
    expect(forward.status().mode).toBe('walk'); expect(fast.status().mode).toBe('run');
    expect(fast.status().speed).toBeGreaterThan(forward.status().speed * 2.8);
    expect(backward.pose()!.travelDirection).toBe(-1);
    expect(toQuaternion(forward.pose()!.joints['thigh.L']).angleTo(toQuaternion(backward.pose()!.joints['thigh.L']))).toBeGreaterThan(.05);
    expect(toQuaternion(forward.pose()!.joints['thigh.L']).angleTo(toQuaternion(anchor().joints['thigh.L']))).toBeGreaterThan(.02);
    const stop = [...forward.pose()!.position]; forward.release();
    for (let frame = 0; frame < 120; frame++) forward.step(1 / 60);
    expect(forward.pose()!.position).toEqual(stop); expect(forward.status().mode).toBe('idle');
    expect(forward.status().speed).toBeLessThan(.001);
  });

  it('preserves authored wrists and finger articulation without any sensor hands or project mutation', () => {
    const start = anchor(); start.joints['hand.L'] = [25, -30, 10]; start.joints['hand.R'] = [-12, 8, -15]; start.joints['finger.index.1.L'] = [40, 6, 9];
    const original = structuredClone(start), controller = travel({ forward: 1, sprint: true }, start);
    for (const id of ['hand.L', 'hand.R', 'finger.index.1.L']) expect(controller.pose()!.joints[id]).toEqual(start.joints[id]);
    expect(start).toEqual(original);
    const previous = structuredClone(controller.pose()); controller.step(1 / 60, { forward: 1 });
    expect(previous!.position).not.toEqual(controller.pose()!.position);
    expect(previous!.joints['hand.L']).toEqual(original.joints['hand.L']);
  });

  it('holds during disabled input, discards hidden look, bounds a suspended frame, and clears on reset/target activation', () => {
    const controller = createDesktopPov(); expect(controller.step(.1, { forward: 1 })).toBeUndefined();
    const first = controller.activate(anchor()); controller.aim(1, .3);
    expect(controller.step(.1, { forward: 1, enabled: false })).toEqual(first);
    controller.step(10, { forward: 1 }); expect(distance(controller)).toBeCloseTo(.12, 7);
    expect(new Quaternion(...controller.pose()!.view.quaternion).angleTo(new Quaternion(...first.view.quaternion))).toBeLessThan(1e-7);
    const second = anchor({ objectId: 'new-character', position: [-4, .5, 6] });
    controller.activate(second); expect(controller.pose()!.objectId).toBe('new-character'); expect(controller.pose()!.position).toEqual(second.position);
    controller.reset(); expect(controller.pose()).toBeUndefined(); expect(controller.status().objectId).toBeUndefined(); expect(controller.status().speed).toBe(0);
  });

  it('ignores invalid input rates and refuses invalid starting transforms before they can reach the renderer', () => {
    const controller = createDesktopPov(); controller.activate(anchor());
    controller.aim(NaN, Infinity); controller.step(1 / 60, { turn: Infinity, forward: NaN, look: NaN });
    expect(controller.pose()!.position).toEqual(anchor().position); expect(controller.pose()!.view.quaternion.every(Number.isFinite)).toBe(true);
    expect(() => controller.activate(anchor({ scale: [1, 0, 1] }))).toThrow('Invalid desktop POV');
    expect(() => controller.activate(anchor({ position: [Infinity, 0, 0] }))).toThrow('Invalid desktop POV');
  });
});

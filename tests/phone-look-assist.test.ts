import { describe, expect, it } from 'vitest';
import { Euler, Quaternion } from 'three';
import { createHorizontalLookAssist, gazeAngles } from '../src/core/phoneLook';
import { alignPhone, cameraTake } from '../src/core/phoneMotion';
import { alignPhonePov } from '../src/core/phonePov';
import { makeCamera, fromQuaternion } from '../src/core/project';
import type { PhonePose } from '../src/core/phoneProtocol';

const radians = (degrees: number) => degrees * Math.PI / 180;
const rotation = (yaw: number, pitch = 0, roll = 0) => new Quaternion().setFromEuler(new Euler(radians(pitch), radians(yaw), radians(roll), 'YXZ'));
const pose = (yaw: number, pitch = 0, time = 0): PhonePose => ({ type: 'pose', version: 1, seq: Math.round(time * 100), time, tracking: 'normal', position: [1, 2, 3], quaternion: rotation(yaw, pitch).toArray() });

describe('horizontal look assistance', () => {
  it.each([-1, 1])('holds the existing elevation while panning in direction %i, without delaying yaw or changing roll', direction => {
    const assist = createHorizontalLookAssist();
    assist(rotation(0, 20, 12), 0);
    for (let i = 1; i <= 20; i++) {
      const angles = gazeAngles(assist(rotation(direction * i * 2, 20 + i * .2, 12), i / 30));
      expect(angles.heading).toBeCloseTo(radians(direction * i * 2), 8);
      expect(angles.pitch).toBeCloseTo(radians(20), 8);
      expect(angles.roll).toBeCloseTo(radians(12), 8);
    }
  });
  it('allows pure vertical looks and full turns past vertical', () => {
    const assist = createHorizontalLookAssist();
    for (let i = 0; i <= 180; i++) {
      const input = rotation(0, i * 2);
      expect(assist(input, i / 30).angleTo(input)).toBeLessThan(1e-7);
    }
  });
  it.each([20, 30, 60])('assists a slow pan consistently with %i Hz pose delivery', hz => {
    const assist = createHorizontalLookAssist(); assist(rotation(0), 0);
    for (let i = 1; i <= hz * 2; i++) {
      const angles = gazeAngles(assist(rotation(i / hz, i * .1 / hz), i / hz));
      expect(angles.pitch).toBeCloseTo(0, 8);
      expect(angles.heading).toBeCloseTo(radians(i / hz), 8);
    }
  });
  it('opens deliberate diagonal looks progressively and does not repeatedly relock within that gesture', () => {
    const assist = createHorizontalLookAssist(); assist(rotation(0), 0);
    expect(gazeAngles(assist(rotation(20, 4), 1 / 30)).pitch).toBeCloseTo(0);
    const middle = gazeAngles(assist(rotation(25, 8), 2 / 30));
    expect(middle.pitch).toBeCloseTo(radians(4), 8);
    for (const [i, pitch] of [10, 12, 14, 16].entries()) {
      const input = rotation(30 + i * 5, pitch);
      expect(assist(input, (i + 3) / 30).angleTo(input)).toBeLessThan(1e-7);
    }
  });
  it('keeps the held elevation when the pan stops, and follows yaw across its wrap', () => {
    const assist = createHorizontalLookAssist(); assist(rotation(175, 10), 0);
    assist(rotation(179, 11), 1 / 30);
    const held = assist(rotation(183, 13), 2 / 30);
    expect(gazeAngles(held).pitch).toBeCloseTo(radians(10), 8);
    expect(gazeAngles(held).heading).toBeCloseTo(radians(-177), 8);
    for (let i = 3; i < 10; i++) expect(assist(rotation(183, 13), i / 30).angleTo(held)).toBeLessThan(1e-7);
  });
  it('starts fresh after a tracking gap', () => {
    const assist = createHorizontalLookAssist(); assist(rotation(0), 0); assist(rotation(20, 3), .03);
    const resumed = rotation(35, 20);
    expect(assist(resumed, 1).angleTo(resumed)).toBeLessThan(1e-7);
  });
  it('rearms after a diagonal gesture pauses while tracking packets continue', () => {
    const assist = createHorizontalLookAssist(); assist(rotation(0), 0);
    assist(rotation(20, 4), 1 / 30); assist(rotation(25, 12), 2 / 30);
    for (let i = 3; i <= 12; i++) assist(rotation(25, 12), i / 30);
    const nextPan = gazeAngles(assist(rotation(30, 14), 13 / 30));
    expect(nextPan.pitch).toBeCloseTo(radians(12), 8);
    expect(nextPan.heading).toBeCloseTo(radians(30), 8);
  });
  it('maps and records assisted camera rotation without changing translation, and supports unassisted mapping', () => {
    const origin = pose(0), camera = { ...makeCamera(), rotation: [0, 0, 0] as [number, number, number] };
    const assisted = alignPhone(origin, camera, 1, true), raw = alignPhone(origin, camera);
    const samples = [assisted(origin)];
    for (let i = 1; i <= 8; i++) {
      const next = { ...pose(i * 3, i * .5, i / 30), position: [1 + i * .1, 2, 3] as [number, number, number] };
      const result = assisted(next); samples.push(result);
      expect(result.position).toEqual(raw(next).position);
      expect(gazeAngles(new Quaternion(...result.quaternion)).pitch).toBeCloseTo(0);
    }
    const recorded = cameraTake(samples).tracks.find(track => track.channel === 'rotation')!;
    expect(recorded.keys.every(key => Math.abs(key.value[0]) < 1e-7)).toBe(true);
    expect(gazeAngles(new Quaternion(...raw(pose(24, 4, 8 / 30)).quaternion)).pitch).toBeCloseTo(radians(4));
  });
  it('keeps POV gaze, head rotation and travel heading consistent with the assisted view', () => {
    const map = alignPhonePov(pose(0), { position: [0, 0, 0], rotation: [0, 0, 0] }, 1, true);
    const first = map(pose(0))!, pan = map(pose(20, 4, .1))!;
    expect(gazeAngles(new Quaternion(...pan.view.quaternion)).pitch).toBeCloseTo(gazeAngles(new Quaternion(...first.view.quaternion)).pitch);
    expect(Math.abs(pan.viewHeading - first.viewHeading)).toBeCloseTo(radians(20));
    expect(pan.headRotation).toEqual(fromQuaternion(new Quaternion(...pan.headQuaternion)));
  });
});

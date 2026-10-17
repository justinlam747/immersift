import { Quaternion, Vector3 } from 'three';
import type { PhoneHands, HandSide } from '../../src/core/phoneHands';
import type { Vec3 } from '../../src/core/project';

export function reachHandPacket(seq: number, time: number, curl: number | Vec3 = 0, side: HandSide = 'Left', wrist: Vec3 = [-.15, -.18, -.45]): PhoneHands {
  const roots = [[.04, .025], [.035, .08], [0, .085], [-.025, .075], [-.045, .065]];
  const points = Array.from({ length: 21 }, () => new Vector3());
  roots.forEach(([x, y], finger) => {
    const root = 1 + finger * 4, direction = new Vector3(x, y, 0).normalize();
    const axis = new Vector3(-direction.y, direction.x, 0).normalize(); points[root].set(x, y, 0);
    for (let joint = 0; joint < 3; joint++) {
      direction.applyAxisAngle(axis, typeof curl === 'number' ? curl : curl[joint]);
      points[root + joint + 1].copy(points[root + joint]).addScaledVector(direction, .025 - joint * .003);
    }
  });
  return { type: 'hands', version: 1, seq, time, status: 'tracking', intrinsics: [1, 1, .5, .5], cameraPosition: [0, 0, 0], cameraQuaternion: new Quaternion().toArray(),
    hands: [{ side, confidence: .95, worldLandmarks: points.map(point => [point.x, -point.y, -point.z]), landmarks: points.map(point => {
      const world = point.clone().add(new Vector3(...wrist)); return [.5 + world.x / -world.z, .5 - world.y / -world.z, point.z] as Vec3;
    }) }] };
}
